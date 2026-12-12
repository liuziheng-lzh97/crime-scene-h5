(() => {
  'use strict';

  const SESSION_KEY = 'cs_files_session_v1';
  const NOTES_PREFIX = 'cs_files_notes_v1_';

  const ROLE_TIPS = {
    forensic: '你是主持人，知道凶手与真相。你不能直接透露答案，只能通过在 6 张场景图版上放置子弹来引导警察破案。',
    murderer: '你是真凶！开局秘密选定自己的 1 张手法牌（蓝）和 1 张证物牌（红），讨论时误导大家，撑过 3 轮即可获胜。',
    accomplice: '你是帮凶！你知道真凶与真相，请隐蔽身份、混淆视听，掩护凶手逃脱！',
    witness: '你是好人阵营的目击者！你知道嫌疑人名单（凶手与帮凶），请暗中引导大家破案，同时隐藏自己别被凶手反杀！',
    investigator: '你是调查员！结合鉴证专家的 6 颗子弹提示，找出真凶面前的 1 张蓝牌与 1 张红牌，使用警徽破案！'
  };

  const PHASE_LABELS = {
    LOBBY: '等待大厅',
    NIGHT_MURDERER: '天黑 · 凶手行凶',
    NIGHT_WITNESS: '天黑 · 目击者睁眼',
    DAY_CLUE: '专家布置线索',
    DAY_DISCUSS: '自由讨论与破案',
    COUNTER_WITNESS: '终局 · 凶手反指目击者',
    GAME_OVER: '案件结案'
  };

  const socket = io({ autoConnect: true, reconnection: true });

  // 客户端本地 UI 状态
  const ui = {
    state: null,
    session: loadSession(),
    urlRoomCode: getUrlRoomCode(),
    hideSecret: false,
    tilesExpanded: true,
    showForensicBoards: false,
    murderPick: { means: null, clue: null },
    counterPickId: null,
    accuseModal: { open: false, targetId: null, means: null, clue: null },
    lastSeenAccusationId: null,
    notes: {},
    connected: false,
    autoRejoinTried: false
  };

  const mainEl = document.getElementById('mainContent');
  const bottomBarEl = document.getElementById('bottomBar');
  const roomHeaderMetaEl = document.getElementById('roomHeaderMeta');
  const btnCopyRoomEl = document.getElementById('btnCopyRoom');
  const btnRulesEl = document.getElementById('btnRules');
  const modalOverlayEl = document.getElementById('modalOverlay');
  const modalBoxEl = document.getElementById('modalBox');
  const toastEl = document.getElementById('toast');

  let toastTimer = null;

  function escapeHtml(str) {
    return String(str == null ? '' : str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function getCardIcon(cardText, kind) {
    const map = window.CARD_ICONS || {};
    if (map[cardText]) return map[cardText];
    return kind === 'means' ? '🔪' : '🔍';
  }

  function renderCardInner(kind, cardText) {
    const icon = getCardIcon(cardText, kind);
    const sub = kind === 'means' ? 'MEANS' : 'CLUE';
    return `<span class="card-icon">${icon}</span><span class="card-name">${escapeHtml(cardText)}</span><span class="card-sub">${sub}</span>`;
  }

  function getTilePrefix(type) {
    if (type === 'cause') return '💀 ';
    if (type === 'location') return '📍 ';
    return '🔎 ';
  }

  function showToast(msg, duration = 2600) {
    toastEl.textContent = msg;
    toastEl.classList.remove('hidden');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => {
      toastEl.classList.add('hidden');
    }, duration);
  }

  function getUrlRoomCode() {
    try {
      const params = new URLSearchParams(window.location.search);
      const raw = params.get('room');
      return raw ? raw.trim().toUpperCase().slice(0, 8) : '';
    } catch (_e) {
      return '';
    }
  }

  function setUrlRoomCode(code) {
    try {
      const url = new URL(window.location.href);
      if (code) {
        url.searchParams.set('room', code);
      } else {
        url.searchParams.delete('room');
      }
      window.history.replaceState({}, '', url.toString());
    } catch (_e) {
      // 忽略
    }
  }

  function loadSession() {
    try {
      const raw = localStorage.getItem(SESSION_KEY);
      return raw ? JSON.parse(raw) : null;
    } catch (_e) {
      return null;
    }
  }

  function saveSession(sess) {
    ui.session = sess;
    try {
      if (sess) {
        localStorage.setItem(SESSION_KEY, JSON.stringify(sess));
      } else {
        localStorage.removeItem(SESSION_KEY);
      }
    } catch (_e) {
      // 忽略隐私模式存储限制
    }
  }

  function loadNotes(roomCode) {
    try {
      const raw = localStorage.getItem(NOTES_PREFIX + roomCode);
      return raw ? JSON.parse(raw) : {};
    } catch (_e) {
      return {};
    }
  }

  function saveNotes(roomCode, notes) {
    try {
      localStorage.setItem(NOTES_PREFIX + roomCode, JSON.stringify(notes));
    } catch (_e) {
      // 忽略
    }
  }

  function clearNotes(roomCode) {
    ui.notes = {};
    if (!roomCode) return;
    try {
      localStorage.removeItem(NOTES_PREFIX + roomCode);
    } catch (_e) {
      // 忽略
    }
  }

  function buildInviteUrl(code) {
    const url = new URL(window.location.href);
    url.searchParams.set('room', code);
    return url.toString();
  }

  function copyText(text, successMsg = '已复制到剪贴板') {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text).then(
        () => showToast(successMsg),
        () => fallbackCopy(text, successMsg)
      );
    } else {
      fallbackCopy(text, successMsg);
    }
  }

  function fallbackCopy(text, successMsg) {
    try {
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.focus();
      ta.select();
      const ok = document.execCommand('copy');
      document.body.removeChild(ta);
      if (ok) {
        showToast(successMsg);
      } else {
        openCopyFallbackModal(text);
      }
    } catch (_e) {
      openCopyFallbackModal(text);
    }
  }

  function openCopyFallbackModal(text) {
    openModal(
      '复制邀请链接',
      `<p class="muted">请长按或全选下方链接复制发到微信群：</p>
       <input class="input" readonly value="${escapeHtml(text)}" onclick="this.select()" />
       <div style="margin-top:12px;">
         <button class="btn btn-secondary btn-full" data-action="close-modal">关闭</button>
       </div>`
    );
  }

  function emitAsync(event, payload = {}) {
    return new Promise(resolve => {
      socket.emit(event, payload, res => {
        resolve(res || { ok: false, error: '请求无响应' });
      });
    });
  }

  function openModal(title, bodyHtml) {
    modalBoxEl.innerHTML = `
      <div class="modal-header">
        <h3>${escapeHtml(title)}</h3>
        <button class="modal-close" data-action="close-modal" aria-label="关闭">&times;</button>
      </div>
      <div>${bodyHtml}</div>
    `;
    modalOverlayEl.classList.remove('hidden');
  }

  function closeModal() {
    ui.accuseModal.open = false;
    modalOverlayEl.classList.add('hidden');
    modalBoxEl.innerHTML = '';
  }

  function showRulesModal() {
    openModal(
      '犯罪现场 · 极简规则',
      `
      <div class="card-title" style="margin-top:0;">一、阵营与角色</div>
      <ul class="rules-list">
        <li><b>鉴证专家（1人）</b>：主持人，知道凶手和真相牌，不能说话提示，只能通过在 6 张图版上放子弹引导大家。</li>
        <li><b>凶手（1人）</b>：天黑时从自己面前选 <b>1 张蓝牌（手法）+ 1 张红牌（证物）</b> 作为真相。</li>
        <li><b>帮凶（6人+）</b>：知道凶手与真相，帮凶手带节奏、混淆视听。</li>
        <li><b>目击者（6人+）</b>：属于好人，知道凶手和帮凶是谁（不知真相）。要小心别暴露！</li>
        <li><b>调查员（其余人）</b>：分析子弹提示，找出真凶面前的那 1 蓝 + 1 红。</li>
      </ul>
      <div class="card-title">二、核心流程（最多 3 轮）</div>
      <ul class="rules-list">
        <li>每轮专家在 6 张场景图版上各放 1 颗子弹（第 2、3 轮可先换掉 1 张棕色图版）。</li>
        <li>大家自由语音讨论。点击任意玩家的卡牌可以在本地做 <b>排除（划线）</b> 或 <b>怀疑（星标）</b> 笔记，仅自己可见。</li>
        <li>每位非专家玩家整局有 <b>1 枚警徽</b>，可随时指认某位玩家的 1 蓝 + 1 红。全中即破案，猜错消耗警徽。</li>
      </ul>
      <div class="card-title">三、胜负条件</div>
      <ul class="rules-list">
        <li><b>警察阵营胜</b>：3 轮内有人成功破案（若开启目击者，还需凶手反指目击者失败）。</li>
        <li><b>凶手阵营胜</b>：撑过 3 轮或警徽用尽仍未破案；或破案后凶手精准反指出目击者，实现逆转！</li>
      </ul>
      <button class="btn btn-secondary btn-full" data-action="close-modal">我知道了</button>
      `
    );
  }

  // ===== Socket 事件监听 =====

  socket.on('connect', () => {
    ui.connected = true;
    // 如果有有效 session，且 URL 没有指向另一个新房间，则自动重连
    if (ui.session && ui.session.roomCode && ui.session.token) {
      if (!ui.urlRoomCode || ui.urlRoomCode === ui.session.roomCode) {
        tryAutoRejoin();
        return;
      }
    }
    render();
  });

  socket.on('disconnect', () => {
    ui.connected = false;
    showToast('连接已断开，正在尝试重连...', 3000);
  });

  socket.on('room:state', newState => {
    const prevPhase = ui.state ? ui.state.phase : null;
    ui.state = newState;
    setUrlRoomCode(newState.code);

    if (prevPhase !== newState.phase) {
      if (newState.phase === 'LOBBY') {
        clearNotes(newState.code);
        ui.murderPick = { means: null, clue: null };
        ui.counterPickId = null;
        ui.lastSeenAccusationId = null;
      } else if (prevPhase === 'LOBBY' || !prevPhase) {
        ui.notes = loadNotes(newState.code);
        ui.murderPick = { means: null, clue: null };
        ui.counterPickId = null;
      }
      if (newState.phase === 'DAY_DISCUSS') {
        ui.tilesExpanded = true;
      }
    }

    // 检测到新的破案记录时全员提示
    if (
      newState.lastAccusation &&
      newState.lastAccusation.id !== ui.lastSeenAccusationId
    ) {
      const isInitialSync = !prevPhase;
      ui.lastSeenAccusationId = newState.lastAccusation.id;
      if (!isInitialSync) {
        const rec = newState.lastAccusation;
        if (rec.isCorrect) {
          showToast(`🚨 ${rec.accuserName} 破案成功！锁定了 ${rec.targetName} 的「${rec.means} + ${rec.clue}」`, 4200);
        } else {
          showToast(`❌ ${rec.accuserName} 指认 ${rec.targetName} 的「${rec.means} + ${rec.clue}」失败，警徽已消耗`, 3800);
        }
      }
    }

    render();
  });

  socket.on('room:kicked', data => {
    saveSession(null);
    ui.state = null;
    setUrlRoomCode('');
    showToast((data && data.message) || '你已被移出房间', 3500);
    render();
  });

  socket.on('room:replaced', data => {
    ui.state = null;
    showToast((data && data.message) || '你已在其他页面重连', 3500);
    render();
  });

  async function tryAutoRejoin() {
    if (!ui.session) return;
    const res = await emitAsync('room:join', {
      roomCode: ui.session.roomCode,
      name: ui.session.name,
      token: ui.session.token
    });
    if (!res.ok) {
      // 房间可能已过期，清除旧 session
      saveSession(null);
      ui.state = null;
      render();
    }
  }

  // ===== 渲染主入口 =====

  function render() {
    const st = ui.state;
    if (!st) {
      roomHeaderMetaEl.classList.add('hidden');
      btnCopyRoomEl.classList.add('hidden');
      bottomBarEl.classList.add('hidden');
      bottomBarEl.innerHTML = '';
      renderHome();
      return;
    }

    roomHeaderMetaEl.textContent = `房间 ${st.code} · ${st.players.length} 人`;
    roomHeaderMetaEl.classList.remove('hidden');
    btnCopyRoomEl.classList.remove('hidden');

    if (st.phase === 'LOBBY') {
      renderLobby(st);
    } else if (st.phase === 'GAME_OVER') {
      renderGameOver(st);
    } else {
      renderInGame(st);
    }

    if (ui.accuseModal.open) {
      renderAccuseModalContent();
    }
  }

  // ===== 首页 =====

  function renderHome() {
    const invitedCode = ui.urlRoomCode;
    const savedName = (ui.session && ui.session.name) || '';
    const canResumeOld =
      ui.session && ui.session.roomCode && ui.session.token && (!invitedCode || invitedCode === ui.session.roomCode);

    mainEl.innerHTML = `
      <div class="hero">
        <span class="hero-tag">4–12 人阵营推理 · 微信点开即玩</span>
        <h1>犯罪现场</h1>
        <p>配合微信群语音 / 会议开黑，手机轻松还原 CS-Files 推理体验</p>
      </div>

      <div class="card">
        ${invitedCode ? `<div class="invite-banner">你受邀加入房间 <b>${escapeHtml(invitedCode)}</b>，输入昵称即可入座</div>` : ''}

        ${canResumeOld ? `
          <div style="margin-bottom:14px;">
            <button class="btn btn-gold btn-full" data-action="resume-session">
              回到上次房间 ${escapeHtml(ui.session.roomCode)}（${escapeHtml(ui.session.name)}）
            </button>
          </div>
        ` : ''}

        <div class="field">
          <label for="inputName">你的昵称</label>
          <input id="inputName" class="input" maxlength="12" placeholder="输入 1~12 字昵称（如：福尔摩斯）" value="${escapeHtml(savedName)}" />
        </div>

        ${invitedCode ? `
          <button class="btn btn-primary btn-full" data-action="join-invited" data-code="${escapeHtml(invitedCode)}">
            立即加入房间 ${escapeHtml(invitedCode)}
          </button>
          <div class="divider">或者自己建房</div>
          <button class="btn btn-secondary btn-full" data-action="create-room">创建新房间</button>
        ` : `
          <button class="btn btn-primary btn-full" data-action="create-room">创建新房间</button>
          <div class="divider">或加入朋友的房间</div>
          <div class="join-row">
            <input id="inputRoomCode" class="input input-code" maxlength="6" placeholder="4位房间号" />
            <button class="btn btn-blue" data-action="join-room">加入</button>
          </div>
        `}
      </div>

      <div class="card">
        <div class="card-title">开黑小贴士</div>
        <div class="muted">
          1. 建议拉微信群语音或腾讯会议边聊边玩，手机端专注看牌与推理。<br/>
          2. 6~8 人体验最佳（自动开启帮凶与目击者，支持 4~12 人）。<br/>
          3. 切后台接电话或误刷新页面，重新打开会自动回到原座位。
        </div>
      </div>
    `;
  }

  // ===== 等待大厅 =====

  function renderLobby(st) {
    const isHost = Boolean(st.me && st.me.isHost);
    const count = st.players.length;
    const eff = st.effectiveRoles;
    const invCount = Math.max(
      0,
      count - 2 - (eff.useAccomplice ? 1 : 0) - (eff.useWitness ? 1 : 0)
    );

    const roleSummary =
      count < 4
        ? `当前 ${count} 人，至少需要 4 人即可开局`
        : `本局配置预览：1 鉴证专家 + 1 凶手` +
          (eff.useAccomplice ? ` + 1 帮凶` : '') +
          (eff.useWitness ? ` + 1 目击者` : '') +
          ` + ${invCount} 调查员`;

    const playersHtml = st.players
      .map(p => {
        const isMe = st.me && p.id === st.me.id;
        return `
          <div class="lobby-player">
            <div class="lobby-player-left">
              <span class="dot ${p.connected ? 'dot-on' : 'dot-off'}"></span>
              <span class="player-name-ellipsis">${escapeHtml(p.name)}${isMe ? ' (我)' : ''}</span>
            </div>
            <div style="display:flex;align-items:center;gap:4px;">
              ${p.isHost ? '<span class="tag tag-gold">房主</span>' : ''}
              ${isHost && !isMe ? `<button class="btn btn-ghost btn-sm" style="padding:2px 6px;font-size:11px;" data-action="kick-player" data-id="${escapeHtml(p.id)}">移出</button>` : ''}
            </div>
          </div>
        `;
      })
      .join('');

    const forensicOptions = [
      `<option value="" ${!st.config.forensicPlayerId ? 'selected' : ''}>随机抽选</option>`,
      ...st.players.map(
        p => `<option value="${escapeHtml(p.id)}" ${st.config.forensicPlayerId === p.id ? 'selected' : ''}>指定：${escapeHtml(p.name)}</option>`
      )
    ].join('');

    mainEl.innerHTML = `
      <div class="room-code-box">
        <div>
          <div class="dim">房间号（发给朋友即可加入）</div>
          <div class="room-code-big">${escapeHtml(st.code)}</div>
        </div>
        <button class="btn btn-gold btn-sm" data-action="copy-invite">复制邀请链接</button>
      </div>

      <div class="card">
        <div class="card-title">
          <span>已加入玩家 (${count}/12)</span>
          <span class="dim">推荐 6–8 人</span>
        </div>
        <div class="lobby-players">${playersHtml}</div>
        <div class="role-preview">${escapeHtml(roleSummary)}</div>
      </div>

      <div class="card">
        <div class="card-title">
          <span>对局设置</span>
          <span class="dim">${isHost ? '房主可调整' : '仅房主可修改'}</span>
        </div>
        <div class="config-grid">
          <div class="field" style="margin:0;">
            <label>每人手牌数</label>
            <select class="select" data-config="cardsPerType" ${isHost ? '' : 'disabled'}>
              <option value="4" ${st.config.cardsPerType === 4 ? 'selected' : ''}>4 蓝 + 4 红（标准）</option>
              <option value="5" ${st.config.cardsPerType === 5 ? 'selected' : ''}>5 蓝 + 5 红（进阶）</option>
            </select>
          </div>
          <div class="field" style="margin:0;">
            <label>鉴证专家</label>
            <select class="select" data-config="forensicPlayerId" ${isHost ? '' : 'disabled'}>
              ${forensicOptions}
            </select>
          </div>
          <div class="field" style="margin:0;">
            <label>帮凶角色（6人+）</label>
            <select class="select" data-config="useAccomplice" ${isHost ? '' : 'disabled'}>
              <option value="auto" ${st.config.useAccomplice === 'auto' ? 'selected' : ''}>自动（≥6人开启）</option>
              <option value="true" ${st.config.useAccomplice === true ? 'selected' : ''}>开启（≥6人有效）</option>
              <option value="false" ${st.config.useAccomplice === false ? 'selected' : ''}>关闭</option>
            </select>
          </div>
          <div class="field" style="margin:0;">
            <label>目击者（需配帮凶）</label>
            <select class="select" data-config="useWitness" ${isHost ? '' : 'disabled'}>
              <option value="auto" ${st.config.useWitness === 'auto' ? 'selected' : ''}>自动（≥6人开启）</option>
              <option value="true" ${st.config.useWitness === true ? 'selected' : ''}>开启（需开帮凶）</option>
              <option value="false" ${st.config.useWitness === false ? 'selected' : ''}>关闭</option>
            </select>
          </div>
        </div>
        <div class="dim" style="margin-top:10px;">
          完整词库：90 张手法蓝牌 + 200 张证物红牌 + 32 张场景图版。<br/>
          标准人数玩法：4–5 人为「专家 + 凶手 + 调查员」；6–12 人自动加入「帮凶 + 目击者」开启终局反指逆转机制。
        </div>
      </div>
    `;

    bottomBarEl.classList.remove('hidden');
    bottomBarEl.innerHTML = isHost
      ? `
        <button class="btn btn-secondary" data-action="leave-room">退出</button>
        <button class="btn btn-primary" style="flex:1;" data-action="start-game" ${count < 4 ? 'disabled' : ''}>
          ${count < 4 ? `等待更多玩家 (${count}/4)` : '发牌开始游戏'}
        </button>
      `
      : `
        <button class="btn btn-secondary" data-action="leave-room">退出房间</button>
        <button class="btn btn-ghost" style="flex:1;" disabled>等待房主开始游戏...</button>
      `;
  }

  // ===== 游戏中主视图 =====

  function renderInGame(st) {
    const me = st.me;
    const isForensic = me && me.role === 'forensic';
    const isMurderer = me && me.role === 'murderer';
    const isWitness = me && me.role === 'witness';

    const headerHtml = `
      <div class="phase-bar">
        <span class="phase-badge">第 ${st.round}/${st.maxRounds} 轮 · ${escapeHtml(PHASE_LABELS[st.phase] || st.phase)}</span>
        <span class="dim">${isForensic ? '主持人视角' : (me && me.hasBadge ? '🪙 警徽可用' : '警徽已消耗')}</span>
      </div>
      ${renderIdentityCard(st)}
    `;

    let bodyHtml = '';
    let footerHtml = '';

    if (st.phase === 'NIGHT_MURDERER') {
      if (isMurderer) {
        const meFull = st.players.find(p => p.id === me.id);
        bodyHtml = renderMurdererPickPanel(meFull);
        const ready = ui.murderPick.means && ui.murderPick.clue;
        footerHtml = `
          <button class="btn btn-primary btn-full" data-action="submit-murder-choice" ${ready ? '' : 'disabled'}>
            ${ready ? `确认作案：${escapeHtml(ui.murderPick.means)} + ${escapeHtml(ui.murderPick.clue)}` : '请在上方选择 1 张蓝牌和 1 张红牌'}
          </button>
        `;
      } else {
        bodyHtml = `
          <div class="night-panel">
            <div class="night-icon">🌙</div>
            <h3 style="margin:0 0 6px;">天黑请闭眼</h3>
            <p class="muted" style="margin:0;">
              ${isForensic
                ? '凶手正在秘密选定作案手法与关键证物，选好后将立刻同步给你。'
                : '凶手正在秘密挑选作案手法（蓝）和关键证物（红），请稍候...'}
            </p>
          </div>
          ${renderAllPlayerBoards(st, { allowNotes: !isForensic, allowQuickAccuse: false })}
        `;
      }
    } else if (st.phase === 'NIGHT_WITNESS') {
      if (isWitness) {
        const suspectNames = (st.witnessSuspectIds || [])
          .map(id => {
            const p = st.players.find(item => item.id === id);
            return p ? p.name : '';
          })
          .filter(Boolean);
        bodyHtml = `
          <div class="night-panel" style="border-color: var(--gold-border);">
            <div class="night-icon">👁️</div>
            <h3 style="margin:0 0 8px;color:#fde68a;">目击者睁眼</h3>
            <p class="muted" style="margin:0 0 12px;">你在暗处看到了可疑人物（顺序已打乱，无法区分凶手与帮凶）：</p>
            <div style="display:flex;justify-content:center;gap:8px;flex-wrap:wrap;margin-bottom:10px;">
              ${suspectNames.map(n => `<span class="tag tag-red" style="font-size:16px;padding:6px 14px;">${escapeHtml(n)}</span>`).join('')}
            </div>
            <p class="dim" style="margin:0;">请默默记住他们！白天讨论时引导大家破案，但千万别暴露自己的目击者身份。</p>
          </div>
        `;
        footerHtml = `
          <button class="btn btn-gold btn-full" data-action="confirm-witness">我已记住，天亮！</button>
        `;
      } else {
        bodyHtml = `
          <div class="night-panel">
            <div class="night-icon">🌙</div>
            <h3 style="margin:0 0 6px;">目击者确认中</h3>
            <p class="muted" style="margin:0;">凶手已完成作案，等待目击者确认嫌疑人后天亮...</p>
          </div>
        `;
      }
    } else if (st.phase === 'DAY_CLUE') {
      if (isForensic) {
        const placedCount = st.tiles.filter(t => t.bulletIndex !== null).length;
        const canReplace = st.round > 1 && !st.replacedThisRound && st.remainingSceneCount > 0;
        bodyHtml = `
          <div class="card">
            <div class="card-title">
              <span>放置线索子弹 (${placedCount}/6)</span>
              ${st.round > 1 ? `<span class="tag ${canReplace ? 'tag-gold' : 'tag-gray'}">${canReplace ? '本轮可换 1 张棕色图版' : '本轮换牌已用'}</span>` : ''}
            </div>
            <p class="muted" style="margin:0 0 10px;">
              点击每张图版的 1 个选项放置黄铜子弹。${canReplace ? '如需替换某张不好提示的棕色常规图版，请点该图版右上角「换一张」。' : ''}
            </p>
            ${renderSceneTilesGrid(st, true)}
          </div>

          <div class="card">
            <div class="card-title">
              <span>场上玩家手牌对照</span>
              <button class="btn btn-secondary btn-sm" data-action="toggle-forensic-boards">
                ${ui.showForensicBoards ? '收起' : '展开查看'}
              </button>
            </div>
            ${ui.showForensicBoards
              ? renderAllPlayerBoards(st, { allowNotes: false, allowQuickAccuse: false, compact: true })
              : '<div class="muted">展开后可对照所有玩家的红蓝手牌，避免提示词产生歧义。</div>'}
          </div>
        `;
        footerHtml = `
          <button class="btn btn-gold btn-full" data-action="publish-clues" ${placedCount < 6 ? 'disabled' : ''}>
            ${placedCount < 6 ? `还差 ${6 - placedCount} 颗子弹未放置` : `发布第 ${st.round} 轮线索，开始讨论`}
          </button>
        `;
      } else {
        bodyHtml = `
          <div class="night-panel">
            <div class="night-icon">🔍</div>
            <h3 style="margin:0 0 6px;">鉴证专家正在勘查现场</h3>
            <p class="muted" style="margin:0;">等待鉴证专家布置第 ${st.round} 轮的 6 颗线索子弹，你现在可以先提前浏览下方全员手牌。</p>
          </div>
          ${renderAllPlayerBoards(st, { allowNotes: true, allowQuickAccuse: false })}
        `;
      }
    } else if (st.phase === 'DAY_DISCUSS') {
      const canAdvance = isForensic || (me && me.isHost);
      bodyHtml = `
        <div class="card">
          <div class="card-title">
            <span>现场线索图版（第 ${st.round}/${st.maxRounds} 轮）</span>
            <button class="btn btn-secondary btn-sm" data-action="toggle-tiles">
              ${ui.tilesExpanded ? '精简视图' : '展开全部选项'}
            </button>
          </div>
          ${ui.tilesExpanded ? renderSceneTilesGrid(st, false) : renderSceneTilesCompact(st)}
        </div>

        ${st.accusations.length > 0 ? renderAccusationsCard(st.accusations) : ''}

        <div class="card" style="padding:10px 12px;">
          <div class="card-title" style="margin-bottom:4px;">
            <span>全员桌面证物</span>
            ${!isForensic ? '<button class="btn btn-ghost btn-sm" data-action="clear-notes">清除我的标记</button>' : ''}
          </div>
          <div class="dim">
            ${isForensic
              ? '金色边框为凶手的真实作案牌（仅你与凶手阵营可见）。请保持沉默，不要用语言暗示！'
              : '提示：轻点任意卡牌可在本地标记「排除（划线）」或「怀疑（★）」，仅你自己可见。'}
          </div>
        </div>

        ${renderAllPlayerBoards(st, { allowNotes: !isForensic, allowQuickAccuse: !isForensic && me && me.hasBadge })}
      `;

      const btns = [];
      if (!isForensic) {
        btns.push(`
          <button class="btn btn-gold" style="flex:1;" data-action="open-accuse" ${me && me.hasBadge ? '' : 'disabled'}>
            ${me && me.hasBadge ? '🪙 使用警徽破案' : '你的警徽已用完'}
          </button>
        `);
      }
      if (canAdvance) {
        btns.push(`
          <button class="btn ${st.round < st.maxRounds ? 'btn-blue' : 'btn-primary'}" style="${isForensic ? 'flex:1;' : ''}" data-action="next-round">
            ${st.round < st.maxRounds ? `进入第 ${st.round + 1} 轮` : '结束第 3 轮结算'}
          </button>
        `);
      }
      footerHtml = btns.join('');
    } else if (st.phase === 'COUNTER_WITNESS') {
      const murderer = st.players.find(p => st.solution && p.id === st.solution.murdererId);
      const candidates = st.players.filter(
        p => p.role !== 'forensic' && p.role !== 'murderer' && p.role !== 'accomplice' && (!st.solution || p.id !== st.solution.murdererId)
      );

      bodyHtml = `
        <div class="winner-banner murderer">
          <span class="tag tag-red">终局逆转时刻</span>
          <h2>真相已破！凶手发起最后反扑</h2>
          <p class="muted" style="margin:0;">
            真凶 <b>${escapeHtml(murderer ? murderer.name : '')}</b> 的作案手法「<b>${escapeHtml(st.solution ? st.solution.means : '')}</b> + <b>${escapeHtml(st.solution ? st.solution.clue : '')}</b>」已被识破！<br/>
            如果凶手能精准指认谁是<b>目击者</b>，凶手阵营将绝地逆转获胜！
          </p>
        </div>

        ${isMurderer
          ? `
            <div class="card">
              <div class="card-title">请指认你怀疑的「目击者」</div>
              <p class="muted" style="margin:0;">你可以和帮凶语音商量，选定 1 位好人玩家进行反杀：</p>
              <div class="target-pick-grid">
                ${candidates
                  .map(
                    c => `
                      <button class="target-pick-btn ${ui.counterPickId === c.id ? 'selected' : ''}" data-action="pick-counter" data-id="${escapeHtml(c.id)}">
                        ${escapeHtml(c.name)}
                      </button>
                    `
                  )
                  .join('')}
              </div>
            </div>
          `
          : `
            <div class="night-panel">
              <div class="night-icon">🎯</div>
              <h3 style="margin:0 0 6px;">等待凶手指认目击者...</h3>
              <p class="muted" style="margin:0;">所有好人请保持淡定，不要露出破绽！</p>
            </div>
          `}
      `;

      if (isMurderer) {
        footerHtml = `
          <button class="btn btn-primary btn-full" data-action="submit-counter" ${ui.counterPickId ? '' : 'disabled'}>
            ${ui.counterPickId ? '确认暗杀此人' : '请先选择一位玩家'}
          </button>
        `;
      }
    }

    mainEl.innerHTML = headerHtml + bodyHtml;
    if (footerHtml) {
      bottomBarEl.classList.remove('hidden');
      bottomBarEl.innerHTML = footerHtml;
    } else {
      bottomBarEl.classList.add('hidden');
      bottomBarEl.innerHTML = '';
    }
  }

  function renderIdentityCard(st) {
    const me = st.me;
    if (!me || !me.role) return '';

    const roleClass = `role-${me.role}`;
    if (ui.hideSecret) {
      return `
        <div class="identity-card" data-action="toggle-secret">
          <div class="secret-masked">🔒 身份与秘密信息已隐藏（点击展开查看）</div>
        </div>
      `;
    }

    let extraSecret = '';
    if (st.solution && (me.role === 'forensic' || me.role === 'murderer' || me.role === 'accomplice')) {
      const m = st.players.find(p => p.id === st.solution.murdererId);
      const acc = st.players.find(p => p.role === 'accomplice');
      extraSecret = `
        <div class="secret-box">
          <div><b>真相档案：</b>凶手 <span style="color:#fca5a5;">${escapeHtml(m ? m.name : '')}</span> · 蓝牌 <span style="color:#93c5fd;">「${escapeHtml(st.solution.means)}」</span> + 红牌 <span style="color:#fca5a5;">「${escapeHtml(st.solution.clue)}」</span></div>
          ${acc ? `<div style="margin-top:4px;"><b>帮凶：</b><span style="color:#fca5a5;">${escapeHtml(acc.name)}</span></div>` : ''}
        </div>
      `;
    } else if (me.role === 'murderer' || me.role === 'accomplice') {
      const m = st.players.find(p => p.role === 'murderer');
      const acc = st.players.find(p => p.role === 'accomplice');
      if (m || acc) {
        extraSecret = `
          <div class="secret-box">
            ${m ? `<span><b>凶手：</b>${escapeHtml(m.name)}</span>` : ''}
            ${acc ? `<span style="margin-left:10px;"><b>帮凶：</b>${escapeHtml(acc.name)}</span>` : ''}
          </div>
        `;
      }
    } else if (me.role === 'witness' && st.witnessSuspectIds && st.witnessSuspectIds.length > 0) {
      const names = st.witnessSuspectIds
        .map(id => {
          const p = st.players.find(item => item.id === id);
          return p ? p.name : '';
        })
        .filter(Boolean);
      extraSecret = `
        <div class="secret-box">
          <b>你目击的嫌疑人（不分凶手/帮凶）：</b>
          <span style="color:#fde68a;">${escapeHtml(names.join('、'))}</span>
        </div>
      `;
    }

    return `
      <div class="identity-card ${roleClass}" data-action="toggle-secret">
        <div class="identity-header">
          <span class="identity-role">你的身份：${escapeHtml(me.roleLabel)}</span>
          <span class="dim">点击隐藏防偷窥</span>
        </div>
        <div class="muted" style="margin-top:4px;">${escapeHtml(ROLE_TIPS[me.role] || '')}</div>
        ${extraSecret}
      </div>
    `;
  }

  function renderMurdererPickPanel(meFull) {
    if (!meFull) return '';
    const colsClass = meFull.meansCards.length >= 5 ? 'cols-5' : '';
    return `
      <div class="card" style="border-color: var(--red-border);">
        <div class="card-title">
          <span>秘密选择你的作案真相</span>
          <span class="tag tag-red">1 蓝 + 1 红</span>
        </div>
        <p class="muted" style="margin:0 0 8px;">从你自己面前的手牌中选出 1 张「作案手法（蓝）」和 1 张「关键证物（红）」。</p>

        <div class="card-row-label means">作案手法（蓝牌，选 1 张）</div>
        <div class="cards-grid ${colsClass}">
          ${meFull.meansCards
            .map(
              c => `
                <div class="game-card means ${ui.murderPick.means === c ? 'selected' : ''}" data-action="pick-murder-means" data-card="${escapeHtml(c)}">
                  ${renderCardInner('means', c)}
                </div>
              `
            )
            .join('')}
        </div>

        <div class="card-row-label clues" style="margin-top:12px;">关键证物（红牌，选 1 张）</div>
        <div class="cards-grid ${colsClass}">
          ${meFull.clueCards
            .map(
              c => `
                <div class="game-card clue ${ui.murderPick.clue === c ? 'selected' : ''}" data-action="pick-murder-clue" data-card="${escapeHtml(c)}">
                  ${renderCardInner('clue', c)}
                </div>
              `
            )
            .join('')}
        </div>
      </div>
    `;
  }

  function renderSceneTilesGrid(st, interactive) {
    const canReplace =
      interactive && st.round > 1 && !st.replacedThisRound && st.remainingSceneCount > 0;

    return `
      <div class="tiles-grid">
        ${st.tiles
          .map(tile => {
            const typeClass = `type-${tile.type}`;
            const showReplaceBtn = canReplace && tile.type === 'scene';
            return `
              <div class="scene-tile ${typeClass}">
                <div class="tile-head">
                  <span class="tile-title">${getTilePrefix(tile.type)}${escapeHtml(tile.title)}</span>
                  ${showReplaceBtn ? `<button class="btn btn-secondary btn-sm" style="padding:2px 7px;font-size:11px;" data-action="replace-tile" data-tile-id="${escapeHtml(tile.id)}">换一张</button>` : ''}
                </div>
                <div class="tile-options">
                  ${tile.options
                    .map((opt, idx) => {
                      const active = tile.bulletIndex === idx;
                      return `
                        <div class="tile-opt ${interactive ? 'clickable' : ''} ${active ? 'has-bullet' : ''}"
                          ${interactive ? `data-action="set-bullet" data-tile-id="${escapeHtml(tile.id)}" data-idx="${idx}"` : ''}>
                          ${active ? '● ' : ''}${escapeHtml(opt)}
                        </div>
                      `;
                    })
                    .join('')}
                </div>
              </div>
            `;
          })
          .join('')}
      </div>
    `;
  }

  function renderSceneTilesCompact(st) {
    return `
      <div class="clue-summary-grid">
        ${st.tiles
          .map(tile => {
            const val = tile.bulletIndex !== null ? tile.options[tile.bulletIndex] : '待定';
            return `
              <div class="clue-pill type-${tile.type}">
                <span class="clue-pill-label">${getTilePrefix(tile.type)}${escapeHtml(tile.title)}</span>
                <span class="clue-pill-val">● ${escapeHtml(val)}</span>
              </div>
            `;
          })
          .join('')}
      </div>
    `;
  }

  function renderAccusationsCard(accusations) {
    const list = accusations.slice().reverse();
    return `
      <div class="card">
        <div class="card-title">破案记录 (${accusations.length})</div>
        ${list
          .map(
            a => `
              <div class="accusation-item ${a.isCorrect ? 'correct' : ''}">
                <b>第 ${a.round} 轮</b> · <b>${escapeHtml(a.accuserName)}</b> 指认 <b>${escapeHtml(a.targetName)}</b>：
                <span style="color:#93c5fd;">「${escapeHtml(a.means)}」</span> +
                <span style="color:#fca5a5;">「${escapeHtml(a.clue)}」</span>
                — <b>${a.isCorrect ? '✅ 破案成功' : '❌ 指认错误'}</b>
              </div>
            `
          )
          .join('')}
      </div>
    `;
  }

  function renderAllPlayerBoards(st, opts = {}) {
    const { allowNotes = false, allowQuickAccuse = false } = opts;
    const nonForensic = st.players.filter(p => p.role !== 'forensic');
    const meId = st.me ? st.me.id : null;

    return `
      <div class="player-board-list">
        ${nonForensic
          .map(p => {
            const isMe = p.id === meId;
            const isMurdererVisible = st.solution && st.solution.murdererId === p.id;
            const colsClass = p.meansCards.length >= 5 ? 'cols-5' : '';
            const roleTag = p.roleLabel
              ? `<span class="tag ${p.role === 'murderer' || p.role === 'accomplice' ? 'tag-red' : (p.role === 'witness' ? 'tag-gold' : 'tag-blue')}">${escapeHtml(p.roleLabel)}</span>`
              : '';

            return `
              <div class="player-board ${isMe ? 'is-me' : ''} ${isMurdererVisible ? 'is-murderer-highlight' : ''}">
                <div class="player-board-head">
                  <div class="player-board-name">
                    <span class="dot ${p.connected ? 'dot-on' : 'dot-off'}"></span>
                    <span>${escapeHtml(p.name)}${isMe ? ' (我)' : ''}</span>
                    ${roleTag}
                    <span class="tag ${p.hasBadge ? 'tag-gold' : 'tag-gray'}">${p.hasBadge ? '🪙 有警徽' : '无警徽'}</span>
                  </div>
                  ${allowQuickAccuse ? `<button class="btn btn-secondary btn-sm" data-action="quick-accuse" data-id="${escapeHtml(p.id)}">指认TA</button>` : ''}
                </div>

                <div class="card-row-label means">作案手法（蓝）</div>
                <div class="cards-grid ${colsClass}">
                  ${p.meansCards
                    .map(c => renderSingleDeskCard(p.id, 'means', c, st.solution, allowNotes))
                    .join('')}
                </div>

                <div class="card-row-label clues">关键证物（红）</div>
                <div class="cards-grid ${colsClass}">
                  ${p.clueCards
                    .map(c => renderSingleDeskCard(p.id, 'clue', c, st.solution, allowNotes))
                    .join('')}
                </div>
              </div>
            `;
          })
          .join('')}
      </div>
    `;
  }

  function renderSingleDeskCard(playerId, kind, cardText, solution, allowNotes) {
    const key = `${playerId}:${kind}:${cardText}`;
    const note = allowNotes ? ui.notes[key] : null;
    const isSolutionCard =
      solution &&
      solution.murdererId === playerId &&
      ((kind === 'means' && solution.means === cardText) ||
        (kind === 'clue' && solution.clue === cardText));

    const classes = [
      'game-card',
      kind,
      note === 'exclude' ? 'note-exclude' : '',
      note === 'suspect' ? 'note-suspect' : '',
      isSolutionCard ? 'solution-card' : ''
    ]
      .filter(Boolean)
      .join(' ');

    return `
      <div class="${classes}" ${allowNotes ? `data-action="toggle-note" data-key="${escapeHtml(key)}"` : ''}>
        ${renderCardInner(kind, cardText)}
      </div>
    `;
  }

  // ===== 结算复盘 =====

  function renderGameOver(st) {
    const isHost = Boolean(st.me && st.me.isHost);
    const murderer = st.players.find(p => st.solution && p.id === st.solution.murdererId);
    const solver = st.players.find(p => p.id === st.solvedBy);

    const roleTagClass = role => {
      if (role === 'murderer' || role === 'accomplice') return 'tag-red';
      if (role === 'forensic') return 'tag-purple';
      if (role === 'witness') return 'tag-gold';
      return 'tag-blue';
    };

    mainEl.innerHTML = `
      <div class="winner-banner ${st.winner === 'police' ? 'police' : 'murderer'}">
        <span class="tag ${st.winner === 'police' ? 'tag-blue' : 'tag-red'}">案件结案</span>
        <h2>${st.winner === 'police' ? '🚓 警察阵营胜利！' : '🗡️ 凶手阵营胜利！'}</h2>
        <p class="muted" style="margin:0;">${escapeHtml(st.winReason)}</p>
      </div>

      ${st.solution ? `
        <div class="card" style="border-color: var(--gold-border);">
          <div class="card-title">案件真相档案</div>
          <div style="font-size:15px;">
            真凶：<b>${escapeHtml(murderer ? murderer.name : '')}</b><br/>
            作案手法：<span class="tag tag-blue" style="font-size:14px;">${escapeHtml(st.solution.means)}</span>
            关键证物：<span class="tag tag-red" style="font-size:14px;">${escapeHtml(st.solution.clue)}</span>
            ${solver ? `<div class="muted" style="margin-top:6px;">破案功臣：<b>${escapeHtml(solver.name)}</b></div>` : ''}
          </div>
        </div>
      ` : ''}

      <div class="card">
        <div class="card-title">全员真实身份</div>
        <div class="lobby-players">
          ${st.players
            .map(
              p => `
                <div class="lobby-player">
                  <span class="player-name-ellipsis">${escapeHtml(p.name)}</span>
                  <span class="tag ${roleTagClass(p.role)}">${escapeHtml(p.roleLabel || '')}</span>
                </div>
              `
            )
            .join('')}
        </div>
      </div>

      ${st.accusations.length > 0 ? renderAccusationsCard(st.accusations) : ''}

      <div class="card">
        <div class="card-title">最终线索图版回顾</div>
        ${renderSceneTilesCompact(st)}
      </div>
    `;

    bottomBarEl.classList.remove('hidden');
    bottomBarEl.innerHTML = isHost
      ? `<button class="btn btn-gold btn-full" data-action="reset-lobby">返回大厅，再来一局</button>`
      : `<button class="btn btn-secondary btn-full" disabled>等待房主开启下一局...</button>`;
  }

  // ===== 破案弹窗 =====

  function openAccuseModal(preselectTargetId = null) {
    const st = ui.state;
    if (!st) return;
    const candidates = st.players.filter(p => p.role !== 'forensic');
    const targetId = preselectTargetId || (candidates[0] && candidates[0].id) || null;
    ui.accuseModal = {
      open: true,
      targetId,
      means: null,
      clue: null
    };
    renderAccuseModalContent();
    modalOverlayEl.classList.remove('hidden');
  }

  function renderAccuseModalContent() {
    const st = ui.state;
    if (!st) return;
    const candidates = st.players.filter(p => p.role !== 'forensic');
    const selectedTarget = candidates.find(p => p.id === ui.accuseModal.targetId) || candidates[0];
    if (selectedTarget && ui.accuseModal.targetId !== selectedTarget.id) {
      ui.accuseModal.targetId = selectedTarget.id;
      ui.accuseModal.means = null;
      ui.accuseModal.clue = null;
    }

    const ready = selectedTarget && ui.accuseModal.means && ui.accuseModal.clue;
    const colsClass = selectedTarget && selectedTarget.meansCards.length >= 5 ? 'cols-5' : '';

    const bodyHtml = `
      <p class="muted" style="margin-top:0;">每位玩家整局只有 <b>1 次</b> 破案机会，请确认后再提交！</p>

      <div class="field">
        <label>1. 选择你怀疑的凶手</label>
        <select class="select" id="accuseTargetSelect">
          ${candidates
            .map(
              c => `<option value="${escapeHtml(c.id)}" ${selectedTarget && c.id === selectedTarget.id ? 'selected' : ''}>${escapeHtml(c.name)}</option>`
            )
            .join('')}
        </select>
      </div>

      ${selectedTarget ? `
        <div class="card-row-label means">2. 选择 ${escapeHtml(selectedTarget.name)} 的作案手法（蓝）</div>
        <div class="cards-grid ${colsClass}" style="margin-bottom:10px;">
          ${selectedTarget.meansCards
            .map(
              c => `
                <div class="game-card means ${ui.accuseModal.means === c ? 'selected' : ''}" data-action="accuse-pick-means" data-card="${escapeHtml(c)}">
                  ${renderCardInner('means', c)}
                </div>
              `
            )
            .join('')}
        </div>

        <div class="card-row-label clues">3. 选择 ${escapeHtml(selectedTarget.name)} 的关键证物（红）</div>
        <div class="cards-grid ${colsClass}" style="margin-bottom:14px;">
          ${selectedTarget.clueCards
            .map(
              c => `
                <div class="game-card clue ${ui.accuseModal.clue === c ? 'selected' : ''}" data-action="accuse-pick-clue" data-card="${escapeHtml(c)}">
                  ${renderCardInner('clue', c)}
                </div>
              `
            )
            .join('')}
        </div>
      ` : ''}

      <div style="display:flex;gap:8px;">
        <button class="btn btn-secondary" data-action="close-modal">取消</button>
        <button class="btn btn-gold" style="flex:1;" data-action="submit-accuse" ${ready ? '' : 'disabled'}>
          ${ready ? `确认指认：${escapeHtml(ui.accuseModal.means)} + ${escapeHtml(ui.accuseModal.clue)}` : '请选齐 1 蓝 + 1 红'}
        </button>
      </div>
    `;

    openModal('🪙 使用警徽破案', bodyHtml);
  }

  // ===== 事件委托 =====

  btnRulesEl.addEventListener('click', showRulesModal);

  btnCopyRoomEl.addEventListener('click', () => {
    if (!ui.state) return;
    const url = buildInviteUrl(ui.state.code);
    copyText(url, `邀请链接已复制（房间号 ${ui.state.code}），快发到微信群吧！`);
  });

  modalOverlayEl.addEventListener('click', e => {
    if (e.target === modalOverlayEl) closeModal();
  });

  document.addEventListener('change', async e => {
    const target = e.target;
    if (target.id === 'accuseTargetSelect') {
      ui.accuseModal.targetId = target.value;
      ui.accuseModal.means = null;
      ui.accuseModal.clue = null;
      renderAccuseModalContent();
      return;
    }

    const cfgKey = target.getAttribute('data-config');
    if (cfgKey && ui.state) {
      let val = target.value;
      if (cfgKey === 'cardsPerType') val = Number(val);
      if (cfgKey === 'useAccomplice' || cfgKey === 'useWitness') {
        if (val === 'true') val = true;
        else if (val === 'false') val = false;
      }
      if (cfgKey === 'forensicPlayerId' && val === '') val = null;

      const res = await emitAsync('room:config', { [cfgKey]: val });
      if (!res.ok) showToast(res.error || '修改设置失败');
    }
  });

  document.addEventListener('click', async e => {
    const el = e.target.closest('[data-action]');
    if (!el) return;
    const action = el.getAttribute('data-action');

    if (action === 'close-modal') {
      closeModal();
      return;
    }

    if (action === 'create-room') {
      const nameInput = document.getElementById('inputName');
      const name = nameInput ? nameInput.value.trim() : '';
      if (!name) return showToast('请先输入你的昵称');
      const res = await emitAsync('room:create', { name });
      if (!res.ok) return showToast(res.error || '创建房间失败');
      saveSession({ roomCode: res.roomCode, playerId: res.playerId, token: res.token, name });
      showToast(`房间 ${res.roomCode} 创建成功！`);
      return;
    }

    if (action === 'join-room' || action === 'join-invited') {
      const nameInput = document.getElementById('inputName');
      const name = nameInput ? nameInput.value.trim() : '';
      const code =
        action === 'join-invited'
          ? el.getAttribute('data-code')
          : (document.getElementById('inputRoomCode')?.value || '').trim().toUpperCase();
      if (!name) return showToast('请先输入你的昵称');
      if (!code) return showToast('请输入房间号');
      const res = await emitAsync('room:join', { roomCode: code, name });
      if (!res.ok) return showToast(res.error || '加入房间失败');
      saveSession({ roomCode: res.roomCode, playerId: res.playerId, token: res.token, name });
      showToast(`已加入房间 ${res.roomCode}`);
      return;
    }

    if (action === 'resume-session') {
      if (!ui.session) return;
      const res = await emitAsync('room:join', {
        roomCode: ui.session.roomCode,
        name: ui.session.name,
        token: ui.session.token
      });
      if (!res.ok) {
        saveSession(null);
        showToast(res.error || '原房间已失效');
        render();
      }
      return;
    }

    if (action === 'copy-invite') {
      if (!ui.state) return;
      const url = buildInviteUrl(ui.state.code);
      copyText(url, `邀请链接已复制（房间号 ${ui.state.code}）！`);
      return;
    }

    if (action === 'leave-room') {
      const res = await emitAsync('room:leave');
      if (!res.ok) return showToast(res.error || '退出失败');
      saveSession(null);
      ui.state = null;
      ui.urlRoomCode = '';
      setUrlRoomCode('');
      render();
      return;
    }

    if (action === 'kick-player') {
      const targetPlayerId = el.getAttribute('data-id');
      const res = await emitAsync('room:kick', { targetPlayerId });
      if (!res.ok) showToast(res.error || '移出失败');
      return;
    }

    if (action === 'start-game') {
      const res = await emitAsync('game:start');
      if (!res.ok) showToast(res.error || '无法开始游戏');
      return;
    }

    if (action === 'toggle-secret') {
      ui.hideSecret = !ui.hideSecret;
      render();
      return;
    }

    if (action === 'toggle-tiles') {
      ui.tilesExpanded = !ui.tilesExpanded;
      render();
      return;
    }

    if (action === 'toggle-forensic-boards') {
      ui.showForensicBoards = !ui.showForensicBoards;
      render();
      return;
    }

    if (action === 'pick-murder-means') {
      ui.murderPick.means = el.getAttribute('data-card');
      render();
      return;
    }

    if (action === 'pick-murder-clue') {
      ui.murderPick.clue = el.getAttribute('data-card');
      render();
      return;
    }

    if (action === 'submit-murder-choice') {
      const { means, clue } = ui.murderPick;
      if (!means || !clue) return;
      const res = await emitAsync('game:murderChoice', { means, clue });
      if (!res.ok) showToast(res.error || '提交失败');
      return;
    }

    if (action === 'confirm-witness') {
      const res = await emitAsync('game:witnessConfirm');
      if (!res.ok) showToast(res.error || '确认失败');
      return;
    }

    if (action === 'set-bullet') {
      const tileId = el.getAttribute('data-tile-id');
      const optionIndex = Number(el.getAttribute('data-idx'));
      const res = await emitAsync('game:setBullet', { tileId, optionIndex });
      if (!res.ok) showToast(res.error || '放子弹失败');
      return;
    }

    if (action === 'replace-tile') {
      const tileId = el.getAttribute('data-tile-id');
      if (!window.confirm('每轮只能替换 1 张棕色常规图版，确定替换这张图版吗？')) return;
      const res = await emitAsync('game:replaceTile', { tileId });
      if (!res.ok) showToast(res.error || '替换失败');
      else showToast('已抽取一张新的常规场景图版，请重新放上子弹');
      return;
    }

    if (action === 'publish-clues') {
      const res = await emitAsync('game:publishClues');
      if (!res.ok) showToast(res.error || '发布线索失败');
      return;
    }

    if (action === 'toggle-note') {
      if (!ui.state) return;
      const key = el.getAttribute('data-key');
      const cur = ui.notes[key];
      if (!cur) ui.notes[key] = 'exclude';
      else if (cur === 'exclude') ui.notes[key] = 'suspect';
      else delete ui.notes[key];
      saveNotes(ui.state.code, ui.notes);
      render();
      return;
    }

    if (action === 'clear-notes') {
      if (!ui.state) return;
      clearNotes(ui.state.code);
      showToast('已清除本地推理标记');
      render();
      return;
    }

    if (action === 'open-accuse') {
      openAccuseModal();
      return;
    }

    if (action === 'quick-accuse') {
      openAccuseModal(el.getAttribute('data-id'));
      return;
    }

    if (action === 'accuse-pick-means') {
      ui.accuseModal.means = el.getAttribute('data-card');
      renderAccuseModalContent();
      return;
    }

    if (action === 'accuse-pick-clue') {
      ui.accuseModal.clue = el.getAttribute('data-card');
      renderAccuseModalContent();
      return;
    }

    if (action === 'submit-accuse') {
      const { targetId, means, clue } = ui.accuseModal;
      if (!targetId || !means || !clue) return;
      const res = await emitAsync('game:accuse', {
        targetPlayerId: targetId,
        means,
        clue
      });
      if (!res.ok) {
        showToast(res.error || '破案提交失败');
      } else {
        closeModal();
      }
      return;
    }

    if (action === 'next-round') {
      if (!ui.state) return;
      const msg =
        ui.state.round < ui.state.maxRounds
          ? `确定结束第 ${ui.state.round} 轮讨论，进入第 ${ui.state.round + 1} 轮（专家换图版/调子弹）吗？`
          : '确定结束第 3 轮吗？结束将直接判定凶手阵营获胜！';
      if (!window.confirm(msg)) return;
      const res = await emitAsync('game:nextRound');
      if (!res.ok) showToast(res.error || '操作失败');
      return;
    }

    if (action === 'pick-counter') {
      ui.counterPickId = el.getAttribute('data-id');
      render();
      return;
    }

    if (action === 'submit-counter') {
      if (!ui.counterPickId) return;
      if (!window.confirm('只有 1 次指认机会，确定指认这位玩家是目击者吗？')) return;
      const res = await emitAsync('game:counterWitness', { targetPlayerId: ui.counterPickId });
      if (!res.ok) showToast(res.error || '指认失败');
      return;
    }

    if (action === 'reset-lobby') {
      const res = await emitAsync('game:reset');
      if (!res.ok) showToast(res.error || '重置失败');
      return;
    }
  });

  // 首次渲染
  render();
})();
