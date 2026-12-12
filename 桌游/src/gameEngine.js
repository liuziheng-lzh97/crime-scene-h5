const {
  MEANS_CARDS,
  CLUE_CARDS,
  CAUSE_OF_DEATH_TILE,
  LOCATION_TILES,
  SCENE_TILES
} = require('../data/cards');

const PHASES = {
  LOBBY: 'LOBBY',
  NIGHT_MURDERER: 'NIGHT_MURDERER',
  NIGHT_WITNESS: 'NIGHT_WITNESS',
  DAY_CLUE: 'DAY_CLUE',
  DAY_DISCUSS: 'DAY_DISCUSS',
  COUNTER_WITNESS: 'COUNTER_WITNESS',
  GAME_OVER: 'GAME_OVER'
};

const ROLES = {
  FORENSIC: 'forensic',       // 鉴证专家
  MURDERER: 'murderer',       // 凶手
  ACCOMPLICE: 'accomplice',   // 帮凶
  WITNESS: 'witness',         // 目击者
  INVESTIGATOR: 'investigator'// 调查员
};

const ROLE_LABELS = {
  [ROLES.FORENSIC]: '鉴证专家',
  [ROLES.MURDERER]: '凶手',
  [ROLES.ACCOMPLICE]: '帮凶',
  [ROLES.WITNESS]: '目击者',
  [ROLES.INVESTIGATOR]: '调查员'
};

function shuffle(arr) {
  const copy = arr.slice();
  for (let i = copy.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy;
}

function randomCode(length = 4) {
  // 去掉易混淆字符 I/O/0/1
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let out = '';
  for (let i = 0; i < length; i++) {
    out += chars[Math.floor(Math.random() * chars.length)];
  }
  return out;
}

function randomId(prefix = 'id') {
  return `${prefix}_${Math.random().toString(36).slice(2, 10)}${Date.now().toString(36).slice(-4)}`;
}

function cloneTile(tile) {
  return {
    id: tile.id,
    type: tile.type,
    title: tile.title,
    options: tile.options.slice(),
    bulletIndex: null // 0..5 或 null
  };
}

function createRoom(code) {
  return {
    code: code || randomCode(4),
    createdAt: Date.now(),
    updatedAt: Date.now(),
    phase: PHASES.LOBBY,
    players: [],
    config: {
      cardsPerType: 4,          // 每人 4 蓝 4 红（可选 4 或 5）
      useAccomplice: 'auto',    // 'auto' (6+人开启) | true | false
      useWitness: 'auto',       // 'auto' (6+人开启) | true | false
      forensicPlayerId: null    // null 表示随机，或指定某位玩家当专家
    },
    round: 1,
    maxRounds: 3,
    tiles: [],                  // 当前桌面上 6 张图版
    sceneDeck: [],              // 剩余未抽的常规图版
    replacedThisRound: false,
    solution: null,             // { murdererId, means, clue }
    witnessSuspectIds: [],      // 目击者看到的嫌疑人列表（乱序，含凶手和帮凶）
    accusations: [],            // 破案记录
    lastAccusation: null,       // 最近一次破案结果（用于弹窗提示）
    solvedBy: null,             // 破案成功的玩家 id
    counterGuessTargetId: null, // 凶手反指目击者的目标
    winner: null,               // 'police' | 'murderer'
    winReason: ''
  };
}

function addPlayer(room, name, existingToken = null) {
  const cleanName = String(name || '').trim().slice(0, 12);
  if (!cleanName) {
    return { error: '请输入玩家昵称' };
  }

  // 如果带有 token，尝试重连
  if (existingToken) {
    const found = room.players.find(p => p.token === existingToken);
    if (found) {
      found.connected = true;
      room.updatedAt = Date.now();
      return { player: found, reconnected: true };
    }
  }

  if (room.phase !== PHASES.LOBBY) {
    return { error: '游戏已经开始，暂时无法加入新玩家' };
  }

  if (room.players.length >= 12) {
    return { error: '房间人数已满（最多 12 人）' };
  }

  if (room.players.some(p => p.name === cleanName)) {
    return { error: '房间内已有相同昵称，请换一个名字' };
  }

  const player = {
    id: randomId('p'),
    token: randomId('tk'),
    name: cleanName,
    isHost: room.players.length === 0,
    connected: true,
    role: null,
    meansCards: [],
    clueCards: [],
    hasBadge: false
  };

  room.players.push(player);
  room.updatedAt = Date.now();
  return { player, reconnected: false };
}

function setPlayerConnection(room, playerId, connected) {
  const p = room.players.find(item => item.id === playerId);
  if (!p) return;
  p.connected = connected;
  room.updatedAt = Date.now();
}

function removePlayer(room, playerId) {
  const idx = room.players.findIndex(p => p.id === playerId);
  if (idx === -1) return { error: '玩家不存在' };
  if (room.phase !== PHASES.LOBBY) {
    return { error: '游戏进行中无法移出玩家' };
  }
  const [removed] = room.players.splice(idx, 1);
  if (room.config.forensicPlayerId === playerId) {
    room.config.forensicPlayerId = null;
  }
  if (removed.isHost && room.players.length > 0) {
    room.players[0].isHost = true;
  }
  room.updatedAt = Date.now();
  return { ok: true, removed };
}

function updateConfig(room, actorId, patch) {
  const actor = room.players.find(p => p.id === actorId);
  if (!actor || !actor.isHost) return { error: '只有房主可以修改规则设置' };
  if (room.phase !== PHASES.LOBBY) return { error: '只能在等待大厅修改规则' };

  if (patch.cardsPerType !== undefined) {
    const num = Number(patch.cardsPerType);
    if (num === 4 || num === 5) room.config.cardsPerType = num;
  }
  if (patch.useAccomplice !== undefined) {
    room.config.useAccomplice = patch.useAccomplice;
  }
  if (patch.useWitness !== undefined) {
    room.config.useWitness = patch.useWitness;
  }
  if (patch.forensicPlayerId !== undefined) {
    if (patch.forensicPlayerId === null || room.players.some(p => p.id === patch.forensicPlayerId)) {
      room.config.forensicPlayerId = patch.forensicPlayerId;
    }
  }
  room.updatedAt = Date.now();
  return { ok: true };
}

function resolveEffectiveRoles(room) {
  const count = room.players.length;
  // 原版规则：4-5人仅用专家+凶手+调查员；6-12人可加入帮凶与目击者（且目击者必须搭配帮凶）
  const useAccomplice = room.config.useAccomplice === 'auto'
    ? count >= 6
    : (Boolean(room.config.useAccomplice) && count >= 6);
  const useWitness = !useAccomplice
    ? false
    : (room.config.useWitness === 'auto'
        ? count >= 6
        : (Boolean(room.config.useWitness) && count >= 6));
  return { useAccomplice, useWitness };
}

function startGame(room, actorId) {
  const actor = room.players.find(p => p.id === actorId);
  if (!actor || !actor.isHost) return { error: '只有房主可以开始游戏' };
  if (room.phase !== PHASES.LOBBY) return { error: '游戏已经开始' };

  const count = room.players.length;
  if (count < 4) return { error: '至少需要 4 名玩家才能开始游戏' };
  if (count > 12) return { error: '最多支持 12 名玩家' };

  const { useAccomplice, useWitness } = resolveEffectiveRoles(room);

  // 决定鉴证专家
  let forensicPlayer = room.players.find(p => p.id === room.config.forensicPlayerId);
  if (!forensicPlayer) {
    forensicPlayer = room.players[Math.floor(Math.random() * count)];
  }

  const others = shuffle(room.players.filter(p => p.id !== forensicPlayer.id));

  // 分配其余身份
  const rolePool = [ROLES.MURDERER];
  if (useAccomplice) rolePool.push(ROLES.ACCOMPLICE);
  if (useWitness) rolePool.push(ROLES.WITNESS);
  while (rolePool.length < others.length) {
    rolePool.push(ROLES.INVESTIGATOR);
  }
  const shuffledRoles = shuffle(rolePool);

  // 洗牌发红蓝卡
  const meansDeck = shuffle(MEANS_CARDS);
  const clueDeck = shuffle(CLUE_CARDS);
  const perType = room.config.cardsPerType || 4;

  forensicPlayer.role = ROLES.FORENSIC;
  forensicPlayer.meansCards = [];
  forensicPlayer.clueCards = [];
  forensicPlayer.hasBadge = false;

  let meansCursor = 0;
  let clueCursor = 0;
  others.forEach((p, idx) => {
    p.role = shuffledRoles[idx];
    p.meansCards = meansDeck.slice(meansCursor, meansCursor + perType);
    p.clueCards = clueDeck.slice(clueCursor, clueCursor + perType);
    meansCursor += perType;
    clueCursor += perType;
    p.hasBadge = true;
  });

  // 准备场景图版：1 死因 + 1 随机地点 + 4 随机常规图版
  const locationTile = cloneTile(shuffle(LOCATION_TILES)[0]);
  const shuffledScenes = shuffle(SCENE_TILES).map(cloneTile);
  const activeScenes = shuffledScenes.slice(0, 4);
  const remainingScenes = shuffledScenes.slice(4);

  room.tiles = [
    cloneTile(CAUSE_OF_DEATH_TILE),
    locationTile,
    ...activeScenes
  ];
  room.sceneDeck = remainingScenes;
  room.round = 1;
  room.replacedThisRound = false;
  room.solution = null;
  room.accusations = [];
  room.lastAccusation = null;
  room.solvedBy = null;
  room.counterGuessTargetId = null;
  room.winner = null;
  room.winReason = '';

  // 计算目击者嫌疑人列表（打乱凶手和帮凶顺序，不泄露谁是主凶）
  const badGuys = room.players
    .filter(p => p.role === ROLES.MURDERER || p.role === ROLES.ACCOMPLICE)
    .map(p => p.id);
  room.witnessSuspectIds = shuffle(badGuys);

  room.phase = PHASES.NIGHT_MURDERER;
  room.updatedAt = Date.now();
  return { ok: true };
}

function submitMurderChoice(room, playerId, meansCard, clueCard) {
  if (room.phase !== PHASES.NIGHT_MURDERER) {
    return { error: '当前不是凶手选牌阶段' };
  }
  const player = room.players.find(p => p.id === playerId);
  if (!player || player.role !== ROLES.MURDERER) {
    return { error: '只有凶手可以执行此操作' };
  }
  if (!player.meansCards.includes(meansCard) || !player.clueCards.includes(clueCard)) {
    return { error: '必须从你自己的红蓝手牌中各选 1 张' };
  }

  room.solution = {
    murdererId: player.id,
    means: meansCard,
    clue: clueCard
  };

  const hasWitness = room.players.some(p => p.role === ROLES.WITNESS);
  room.phase = hasWitness ? PHASES.NIGHT_WITNESS : PHASES.DAY_CLUE;
  room.updatedAt = Date.now();
  return { ok: true };
}

function confirmWitness(room, playerId) {
  if (room.phase !== PHASES.NIGHT_WITNESS) {
    return { error: '当前不是目击者确认阶段' };
  }
  const player = room.players.find(p => p.id === playerId);
  if (!player || player.role !== ROLES.WITNESS) {
    return { error: '只有目击者可以确认' };
  }
  room.phase = PHASES.DAY_CLUE;
  room.updatedAt = Date.now();
  return { ok: true };
}

function setTileBullet(room, playerId, tileId, optionIndex) {
  if (room.phase !== PHASES.DAY_CLUE) {
    return { error: '当前阶段无法放置子弹' };
  }
  const player = room.players.find(p => p.id === playerId);
  if (!player || player.role !== ROLES.FORENSIC) {
    return { error: '只有鉴证专家可以放置子弹' };
  }
  const tile = room.tiles.find(t => t.id === tileId);
  if (!tile) return { error: '图版不存在' };
  const idx = Number(optionIndex);
  if (!Number.isInteger(idx) || idx < 0 || idx >= tile.options.length) {
    return { error: '无效的选项' };
  }
  tile.bulletIndex = idx;
  room.updatedAt = Date.now();
  return { ok: true };
}

function replaceSceneTile(room, playerId, tileId) {
  if (room.phase !== PHASES.DAY_CLUE) {
    return { error: '只能在布线索阶段更换图版' };
  }
  if (room.round <= 1) {
    return { error: '第 1 轮不能更换图版，第 2、3 轮可各换 1 张常规图版' };
  }
  if (room.replacedThisRound) {
    return { error: '本轮已经更换过 1 张场景图版了' };
  }
  const player = room.players.find(p => p.id === playerId);
  if (!player || player.role !== ROLES.FORENSIC) {
    return { error: '只有鉴证专家可以更换图版' };
  }
  const tileIdx = room.tiles.findIndex(t => t.id === tileId);
  if (tileIdx === -1) return { error: '图版不存在' };
  if (room.tiles[tileIdx].type !== 'scene') {
    return { error: '只能更换棕色常规场景图版（死因与案发现场不可更换）' };
  }
  if (room.sceneDeck.length === 0) {
    return { error: '没有更多可替换的图版了' };
  }

  const nextTile = room.sceneDeck.shift();
  room.tiles[tileIdx] = nextTile;
  room.replacedThisRound = true;
  room.updatedAt = Date.now();
  return { ok: true, newTile: nextTile };
}

function publishClues(room, playerId) {
  if (room.phase !== PHASES.DAY_CLUE) {
    return { error: '当前不是布线索阶段' };
  }
  const player = room.players.find(p => p.id === playerId);
  if (!player || player.role !== ROLES.FORENSIC) {
    return { error: '只有鉴证专家可以发布线索' };
  }
  const unfinished = room.tiles.some(t => t.bulletIndex === null);
  if (unfinished) {
    return { error: '请先在全部 6 张图版上各放置 1 颗子弹' };
  }
  room.phase = PHASES.DAY_DISCUSS;
  room.updatedAt = Date.now();
  return { ok: true };
}

function submitAccusation(room, playerId, targetPlayerId, meansCard, clueCard) {
  if (room.phase !== PHASES.DAY_DISCUSS) {
    return { error: '只能在讨论搜证阶段使用警徽破案' };
  }
  const accuser = room.players.find(p => p.id === playerId);
  if (!accuser) return { error: '玩家不存在' };
  if (accuser.role === ROLES.FORENSIC) {
    return { error: '鉴证专家不能参与破案指认' };
  }
  if (!accuser.hasBadge) {
    return { error: '你的警徽已用完，本局无法再次破案' };
  }

  const target = room.players.find(p => p.id === targetPlayerId);
  if (!target || target.role === ROLES.FORENSIC) {
    return { error: '请选择一位有效的嫌疑玩家' };
  }
  if (!target.meansCards.includes(meansCard) || !target.clueCards.includes(clueCard)) {
    return { error: '请选择目标玩家面前的 1 张蓝牌和 1 张红牌' };
  }

  accuser.hasBadge = false;
  const isCorrect =
    room.solution &&
    target.id === room.solution.murdererId &&
    meansCard === room.solution.means &&
    clueCard === room.solution.clue;

  const record = {
    id: randomId('acc'),
    round: room.round,
    accuserId: accuser.id,
    accuserName: accuser.name,
    targetId: target.id,
    targetName: target.name,
    means: meansCard,
    clue: clueCard,
    isCorrect,
    timestamp: Date.now()
  };

  room.accusations.push(record);
  room.lastAccusation = record;

  if (isCorrect) {
    room.solvedBy = accuser.id;
    const hasWitness = room.players.some(p => p.role === ROLES.WITNESS);
    if (hasWitness) {
      room.phase = PHASES.COUNTER_WITNESS;
    } else {
      room.phase = PHASES.GAME_OVER;
      room.winner = 'police';
      room.winReason = `${accuser.name} 精准锁定了真凶与作案真相，警察阵营获胜！`;
    }
  } else {
    // 若场上所有非专家玩家的警徽都已用完，直接判凶手阵营胜
    const anyBadgeLeft = room.players.some(p => p.role !== ROLES.FORENSIC && p.hasBadge);
    if (!anyBadgeLeft) {
      room.phase = PHASES.GAME_OVER;
      room.winner = 'murderer';
      room.winReason = '所有警徽已耗尽仍未破案，凶手成功脱罪！';
    }
  }

  room.updatedAt = Date.now();
  return { ok: true, record };
}

function advanceRound(room, playerId) {
  if (room.phase !== PHASES.DAY_DISCUSS) {
    return { error: '当前阶段无法推进回合' };
  }
  const actor = room.players.find(p => p.id === playerId);
  if (!actor || (actor.role !== ROLES.FORENSIC && !actor.isHost)) {
    return { error: '只有鉴证专家或房主可以推进回合' };
  }

  if (room.round < room.maxRounds) {
    room.round += 1;
    room.replacedThisRound = false;
    room.phase = PHASES.DAY_CLUE;
  } else {
    room.phase = PHASES.GAME_OVER;
    room.winner = 'murderer';
    room.winReason = '三轮搜证全部结束，调查员未能破案，凶手阵营获胜！';
  }
  room.updatedAt = Date.now();
  return { ok: true };
}

function submitCounterWitness(room, playerId, targetPlayerId) {
  if (room.phase !== PHASES.COUNTER_WITNESS) {
    return { error: '当前不是反指目击者阶段' };
  }
  const actor = room.players.find(p => p.id === playerId);
  if (!actor || actor.role !== ROLES.MURDERER) {
    return { error: '只有凶手可以指认目击者' };
  }
  const target = room.players.find(p => p.id === targetPlayerId);
  if (
    !target ||
    target.role === ROLES.FORENSIC ||
    target.role === ROLES.MURDERER ||
    target.role === ROLES.ACCOMPLICE
  ) {
    return { error: '请在调查员与目击者中指认 1 人' };
  }

  room.counterGuessTargetId = target.id;
  room.phase = PHASES.GAME_OVER;
  if (target.role === ROLES.WITNESS) {
    room.winner = 'murderer';
    room.winReason = `真相虽已揭晓，但凶手精准指认了目击者「${target.name}」，凶手阵营惊险逆转！`;
  } else {
    const realWitness = room.players.find(p => p.role === ROLES.WITNESS);
    room.winner = 'police';
    room.winReason = `凶手误指了「${target.name}」（真正的目击者是 ${realWitness ? realWitness.name : ''}），警察阵营锁定胜利！`;
  }
  room.updatedAt = Date.now();
  return { ok: true };
}

function resetToLobby(room, actorId) {
  const actor = room.players.find(p => p.id === actorId);
  if (!actor || !actor.isHost) {
    return { error: '只有房主可以开启新一局' };
  }
  room.phase = PHASES.LOBBY;
  room.round = 1;
  room.tiles = [];
  room.sceneDeck = [];
  room.replacedThisRound = false;
  room.solution = null;
  room.witnessSuspectIds = [];
  room.accusations = [];
  room.lastAccusation = null;
  room.solvedBy = null;
  room.counterGuessTargetId = null;
  room.winner = null;
  room.winReason = '';
  room.players.forEach(p => {
    p.role = null;
    p.meansCards = [];
    p.clueCards = [];
    p.hasBadge = false;
  });
  room.updatedAt = Date.now();
  return { ok: true };
}

// 核心安全脱敏视图：按玩家身份裁剪可见信息
function getPlayerView(room, viewerId) {
  const viewer = room.players.find(p => p.id === viewerId);
  const isGameOver = room.phase === PHASES.GAME_OVER;
  const isCounterPhase = room.phase === PHASES.COUNTER_WITNESS;
  const viewerRole = viewer ? viewer.role : null;

  const canSeeSolution =
    isGameOver ||
    isCounterPhase ||
    viewerRole === ROLES.FORENSIC ||
    viewerRole === ROLES.MURDERER ||
    viewerRole === ROLES.ACCOMPLICE;

  const canSeeBadTeam =
    isGameOver ||
    viewerRole === ROLES.FORENSIC ||
    viewerRole === ROLES.MURDERER ||
    viewerRole === ROLES.ACCOMPLICE;

  const canSeeWitnessSuspects =
    !isGameOver && viewerRole === ROLES.WITNESS;

  const effectiveRoles = resolveEffectiveRoles(room);

  // 公开玩家列表（严格隐藏他人身份和 token）
  const playersView = room.players.map(p => {
    let visibleRole = null;
    if (isGameOver) {
      visibleRole = p.role;
    } else if (p.id === viewerId) {
      visibleRole = p.role;
    } else if (p.role === ROLES.FORENSIC) {
      visibleRole = ROLES.FORENSIC;
    } else if (canSeeBadTeam && (p.role === ROLES.MURDERER || p.role === ROLES.ACCOMPLICE)) {
      visibleRole = p.role;
    } else if (isCounterPhase && room.solution && p.id === room.solution.murdererId) {
      visibleRole = ROLES.MURDERER;
    }

    return {
      id: p.id,
      name: p.name,
      isHost: p.isHost,
      connected: p.connected,
      role: visibleRole,
      roleLabel: visibleRole ? ROLE_LABELS[visibleRole] : null,
      meansCards: p.meansCards,
      clueCards: p.clueCards,
      hasBadge: p.hasBadge
    };
  });

  // 在 DAY_CLUE 阶段，非专家玩家暂不看到专家调整中的子弹位置，发布后统一公开
  const hideBullets = room.phase === PHASES.DAY_CLUE && viewerRole !== ROLES.FORENSIC;
  const tilesView = room.tiles.map(t => ({
    id: t.id,
    type: t.type,
    title: t.title,
    options: t.options,
    bulletIndex: hideBullets ? null : t.bulletIndex
  }));

  return {
    code: room.code,
    phase: room.phase,
    round: room.round,
    maxRounds: room.maxRounds,
    config: room.config,
    effectiveRoles,
    replacedThisRound: room.replacedThisRound,
    remainingSceneCount: room.sceneDeck.length,
    me: viewer
      ? {
          id: viewer.id,
          name: viewer.name,
          isHost: viewer.isHost,
          role: viewer.role,
          roleLabel: viewer.role ? ROLE_LABELS[viewer.role] : null,
          hasBadge: viewer.hasBadge
        }
      : null,
    players: playersView,
    tiles: tilesView,
    solution: canSeeSolution ? room.solution : null,
    witnessSuspectIds: canSeeWitnessSuspects ? room.witnessSuspectIds : [],
    accusations: room.accusations,
    lastAccusation: room.lastAccusation,
    solvedBy: room.solvedBy,
    counterGuessTargetId: room.counterGuessTargetId,
    winner: room.winner,
    winReason: room.winReason
  };
}

module.exports = {
  PHASES,
  ROLES,
  ROLE_LABELS,
  createRoom,
  addPlayer,
  setPlayerConnection,
  removePlayer,
  updateConfig,
  resolveEffectiveRoles,
  startGame,
  submitMurderChoice,
  confirmWitness,
  setTileBullet,
  replaceSceneTile,
  publishClues,
  submitAccusation,
  advanceRound,
  submitCounterWitness,
  resetToLobby,
  getPlayerView
};
