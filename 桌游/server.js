const path = require('path');
const http = require('http');
const express = require('express');
const { Server } = require('socket.io');
const engine = require('./src/gameEngine');

const PORT = Number(process.env.PORT) || 3000;
const ROOM_TTL_MS = 6 * 60 * 60 * 1000; // 6 小时无活动自动清理

const app = express();
const server = http.createServer(app);
const io = new Server(server, {
  cors: { origin: '*' },
  pingInterval: 20000,
  pingTimeout: 25000
});

app.use(express.static(path.join(__dirname, 'public')));

app.get('/health', (_req, res) => {
  res.json({ ok: true, rooms: rooms.size, uptime: Math.floor(process.uptime()) });
});

app.get('*', (_req, res) => {
  res.sendFile(path.join(__dirname, 'public', 'index.html'));
});

// 内存状态：roomCode -> room 对象
const rooms = new Map();
// socket.id -> { roomCode, playerId }
const socketMeta = new Map();
// `${roomCode}:${playerId}` -> socket.id（用于精准推送和重连覆盖）
const playerSocketMap = new Map();

function playerKey(roomCode, playerId) {
  return `${roomCode}:${playerId}`;
}

function generateUniqueRoomCode() {
  for (let i = 0; i < 30; i++) {
    const temp = engine.createRoom();
    if (!rooms.has(temp.code)) return temp.code;
  }
  return engine.createRoom().code + Math.floor(Math.random() * 10);
}

function broadcastRoom(room) {
  for (const player of room.players) {
    const sid = playerSocketMap.get(playerKey(room.code, player.id));
    if (!sid) continue;
    const sock = io.sockets.sockets.get(sid);
    if (!sock) continue;
    sock.emit('room:state', engine.getPlayerView(room, player.id));
  }
}

function bindSocketToPlayer(socket, room, player) {
  // 清理当前 socket 旧绑定
  unbindSocket(socket.id, false);

  // 如果该玩家已有旧 socket 连接（例如刷新了页面），断开旧绑定映射
  const key = playerKey(room.code, player.id);
  const prevSid = playerSocketMap.get(key);
  if (prevSid && prevSid !== socket.id) {
    socketMeta.delete(prevSid);
    const prevSock = io.sockets.sockets.get(prevSid);
    if (prevSock) {
      prevSock.emit('room:replaced', { message: '你已在其他页面或标签页重新连接' });
    }
  }

  socketMeta.set(socket.id, { roomCode: room.code, playerId: player.id });
  playerSocketMap.set(key, socket.id);
  engine.setPlayerConnection(room, player.id, true);
}

function unbindSocket(socketId, markDisconnected = true) {
  const meta = socketMeta.get(socketId);
  if (!meta) return;
  socketMeta.delete(socketId);

  const key = playerKey(meta.roomCode, meta.playerId);
  if (playerSocketMap.get(key) === socketId) {
    playerSocketMap.delete(key);
  }

  if (markDisconnected) {
    const room = rooms.get(meta.roomCode);
    if (room) {
      engine.setPlayerConnection(room, meta.playerId, false);
      broadcastRoom(room);
    }
  }
}

function getContext(socket) {
  const meta = socketMeta.get(socket.id);
  if (!meta) return { error: '你当前未加入任何房间' };
  const room = rooms.get(meta.roomCode);
  if (!room) return { error: '房间不存在或已过期' };
  return { room, playerId: meta.playerId };
}

function safeAck(ack, payload) {
  if (typeof ack === 'function') ack(payload);
}

io.on('connection', socket => {
  socket.on('room:create', (payload, ack) => {
    const name = payload && payload.name;
    const code = generateUniqueRoomCode();
    const room = engine.createRoom(code);
    const res = engine.addPlayer(room, name);
    if (res.error) return safeAck(ack, { ok: false, error: res.error });

    rooms.set(room.code, room);
    bindSocketToPlayer(socket, room, res.player);
    broadcastRoom(room);
    return safeAck(ack, {
      ok: true,
      roomCode: room.code,
      playerId: res.player.id,
      token: res.player.token
    });
  });

  socket.on('room:join', (payload, ack) => {
    const rawCode = String((payload && payload.roomCode) || '').trim().toUpperCase();
    const name = payload && payload.name;
    const token = payload && payload.token;

    if (!rawCode) return safeAck(ack, { ok: false, error: '请输入房间号' });
    const room = rooms.get(rawCode);
    if (!room) return safeAck(ack, { ok: false, error: `房间 ${rawCode} 不存在，请核对房间号` });

    const res = engine.addPlayer(room, name, token);
    if (res.error) return safeAck(ack, { ok: false, error: res.error });

    bindSocketToPlayer(socket, room, res.player);
    broadcastRoom(room);
    return safeAck(ack, {
      ok: true,
      roomCode: room.code,
      playerId: res.player.id,
      token: res.player.token,
      reconnected: res.reconnected
    });
  });

  socket.on('room:leave', (_payload, ack) => {
    const ctx = getContext(socket);
    if (ctx.error) return safeAck(ack, { ok: false, error: ctx.error });
    const { room, playerId } = ctx;

    const res = engine.removePlayer(room, playerId);
    if (res.error) return safeAck(ack, { ok: false, error: res.error });

    unbindSocket(socket.id, false);
    if (room.players.length === 0) {
      rooms.delete(room.code);
    } else {
      broadcastRoom(room);
    }
    return safeAck(ack, { ok: true });
  });

  socket.on('room:kick', (payload, ack) => {
    const ctx = getContext(socket);
    if (ctx.error) return safeAck(ack, { ok: false, error: ctx.error });
    const { room, playerId } = ctx;

    const actor = room.players.find(p => p.id === playerId);
    if (!actor || !actor.isHost) {
      return safeAck(ack, { ok: false, error: '只有房主可以移出玩家' });
    }
    const targetId = payload && payload.targetPlayerId;
    if (!targetId || targetId === playerId) {
      return safeAck(ack, { ok: false, error: '不能移出自己' });
    }

    const key = playerKey(room.code, targetId);
    const targetSid = playerSocketMap.get(key);
    const res = engine.removePlayer(room, targetId);
    if (res.error) return safeAck(ack, { ok: false, error: res.error });

    if (targetSid) {
      socketMeta.delete(targetSid);
      playerSocketMap.delete(key);
      const targetSock = io.sockets.sockets.get(targetSid);
      if (targetSock) {
        targetSock.emit('room:kicked', { message: '你已被房主移出房间' });
      }
    }
    broadcastRoom(room);
    return safeAck(ack, { ok: true });
  });

  socket.on('room:config', (payload, ack) => {
    const ctx = getContext(socket);
    if (ctx.error) return safeAck(ack, { ok: false, error: ctx.error });
    const res = engine.updateConfig(ctx.room, ctx.playerId, payload || {});
    if (res.error) return safeAck(ack, { ok: false, error: res.error });
    broadcastRoom(ctx.room);
    return safeAck(ack, { ok: true });
  });

  socket.on('game:start', (_payload, ack) => {
    const ctx = getContext(socket);
    if (ctx.error) return safeAck(ack, { ok: false, error: ctx.error });
    const res = engine.startGame(ctx.room, ctx.playerId);
    if (res.error) return safeAck(ack, { ok: false, error: res.error });
    broadcastRoom(ctx.room);
    return safeAck(ack, { ok: true });
  });

  socket.on('game:murderChoice', (payload, ack) => {
    const ctx = getContext(socket);
    if (ctx.error) return safeAck(ack, { ok: false, error: ctx.error });
    const res = engine.submitMurderChoice(
      ctx.room,
      ctx.playerId,
      payload && payload.means,
      payload && payload.clue
    );
    if (res.error) return safeAck(ack, { ok: false, error: res.error });
    broadcastRoom(ctx.room);
    return safeAck(ack, { ok: true });
  });

  socket.on('game:witnessConfirm', (_payload, ack) => {
    const ctx = getContext(socket);
    if (ctx.error) return safeAck(ack, { ok: false, error: ctx.error });
    const res = engine.confirmWitness(ctx.room, ctx.playerId);
    if (res.error) return safeAck(ack, { ok: false, error: res.error });
    broadcastRoom(ctx.room);
    return safeAck(ack, { ok: true });
  });

  socket.on('game:setBullet', (payload, ack) => {
    const ctx = getContext(socket);
    if (ctx.error) return safeAck(ack, { ok: false, error: ctx.error });
    const res = engine.setTileBullet(
      ctx.room,
      ctx.playerId,
      payload && payload.tileId,
      payload && payload.optionIndex
    );
    if (res.error) return safeAck(ack, { ok: false, error: res.error });
    broadcastRoom(ctx.room);
    return safeAck(ack, { ok: true });
  });

  socket.on('game:replaceTile', (payload, ack) => {
    const ctx = getContext(socket);
    if (ctx.error) return safeAck(ack, { ok: false, error: ctx.error });
    const res = engine.replaceSceneTile(ctx.room, ctx.playerId, payload && payload.tileId);
    if (res.error) return safeAck(ack, { ok: false, error: res.error });
    broadcastRoom(ctx.room);
    return safeAck(ack, { ok: true });
  });

  socket.on('game:publishClues', (_payload, ack) => {
    const ctx = getContext(socket);
    if (ctx.error) return safeAck(ack, { ok: false, error: ctx.error });
    const res = engine.publishClues(ctx.room, ctx.playerId);
    if (res.error) return safeAck(ack, { ok: false, error: res.error });
    broadcastRoom(ctx.room);
    return safeAck(ack, { ok: true });
  });

  socket.on('game:accuse', (payload, ack) => {
    const ctx = getContext(socket);
    if (ctx.error) return safeAck(ack, { ok: false, error: ctx.error });
    const res = engine.submitAccusation(
      ctx.room,
      ctx.playerId,
      payload && payload.targetPlayerId,
      payload && payload.means,
      payload && payload.clue
    );
    if (res.error) return safeAck(ack, { ok: false, error: res.error });
    broadcastRoom(ctx.room);
    return safeAck(ack, { ok: true, record: res.record });
  });

  socket.on('game:nextRound', (_payload, ack) => {
    const ctx = getContext(socket);
    if (ctx.error) return safeAck(ack, { ok: false, error: ctx.error });
    const res = engine.advanceRound(ctx.room, ctx.playerId);
    if (res.error) return safeAck(ack, { ok: false, error: res.error });
    broadcastRoom(ctx.room);
    return safeAck(ack, { ok: true });
  });

  socket.on('game:counterWitness', (payload, ack) => {
    const ctx = getContext(socket);
    if (ctx.error) return safeAck(ack, { ok: false, error: ctx.error });
    const res = engine.submitCounterWitness(
      ctx.room,
      ctx.playerId,
      payload && payload.targetPlayerId
    );
    if (res.error) return safeAck(ack, { ok: false, error: res.error });
    broadcastRoom(ctx.room);
    return safeAck(ack, { ok: true });
  });

  socket.on('game:reset', (_payload, ack) => {
    const ctx = getContext(socket);
    if (ctx.error) return safeAck(ack, { ok: false, error: ctx.error });
    const res = engine.resetToLobby(ctx.room, ctx.playerId);
    if (res.error) return safeAck(ack, { ok: false, error: res.error });
    broadcastRoom(ctx.room);
    return safeAck(ack, { ok: true });
  });

  socket.on('disconnect', () => {
    unbindSocket(socket.id, true);
  });
});

// 定期清理过期房间
setInterval(() => {
  const now = Date.now();
  for (const [code, room] of rooms.entries()) {
    if (now - room.updatedAt > ROOM_TTL_MS) {
      rooms.delete(code);
    }
  }
}, 30 * 60 * 1000);

server.listen(PORT, '0.0.0.0', () => {
  console.log(`犯罪现场 H5 服务端已启动: http://localhost:${PORT}`);
});
