'use strict';
/*
 * 會議室：WebRTC 網狀（mesh）連線
 * - 新加入者對每位既有成員發出 offer；既有成員回覆 answer。
 * - 每條連線固定一個 audio、一個 video transceiver；切換攝影機 / 分享畫面皆用 replaceTrack，不需重新協商。
 */
(async function () {
  const code = decodeURIComponent(location.pathname.split('/').pop() || '').replace(/\D/g, '');
  const user = await requireUser();

  const AUDIO = { echoCancellation: true, noiseSuppression: true, autoGainControl: true };
  const VIDEO = { width: { ideal: 1280 }, height: { ideal: 720 }, frameRate: { ideal: 24, max: 30 } };

  // ───────── 狀態 ─────────
  let meeting = null;
  let iceServers = [];
  let audioTrack = null;
  let camTrack = null;
  let screenTrack = null;
  let micOn = false;
  let camOn = false;
  let sharing = false;
  let wantJoin = false;
  let joined = false;
  let joinedOnce = false;
  let ended = false;
  let self = null;
  let pinned = null;
  let shareOrder = [];
  let sidePanel = null;
  let unread = 0;
  const peers = new Map(); // socketId -> peer
  let selfT = null;

  const gUM = (c) => navigator.mediaDevices.getUserMedia(c);
  const currentVideoTrack = () => (sharing && screenTrack ? screenTrack : camTrack);

  function mediaErrMsg(e, what) {
    if (!e) return `無法使用${what}`;
    if (e.name === 'NotAllowedError' || e.name === 'SecurityError') return `${what}權限被拒絕，請在瀏覽器網址列旁的設定中允許`;
    if (e.name === 'NotFoundError' || e.name === 'OverconstrainedError') return `找不到可用的${what}`;
    if (e.name === 'NotReadableError') return `${what}正被其他程式使用中`;
    return `無法使用${what}（${e.name || e.message}）`;
  }

  // ───────── 進入前：讀取會議資訊 ─────────
  try {
    ({ meeting } = await API.get(`/api/meetings/${code}`));
  } catch (e) {
    $('#lobby-title').textContent = '無法進入會議';
    $('#lobby-err').textContent = e.message;
    return;
  }
  if (meeting.status === 'ended' || meeting.status === 'cancelled') {
    $('#lobby-title').textContent = meeting.title;
    $('#lobby-err').textContent = meeting.status === 'ended' ? '此會議已結束' : '此會議已取消';
    return;
  }
  document.title = `${meeting.title} – WebMeet`;
  $('#lobby-title').textContent = meeting.title;
  renderLobbyInfo();
  const pa = $('#preview-avatar');
  pa.textContent = initial(user.displayName);
  pa.style.background = colorFor(user.displayName);

  function renderLobbyInfo() {
    const info = $('#lobby-info');
    info.replaceChildren(
      h('div', {}, `會議代碼 ${formatCode(meeting.code)}・主持人 ${meeting.hostName}`),
      meeting.scheduledStart ? h('div', {}, `🕒 ${fmtDateTime(meeting.scheduledStart)}（${meeting.durationMin} 分鐘）`) : null,
      h('div', {}, meeting.participantCount ? `目前有 ${meeting.participantCount} 人在會議中` : '目前還沒有人在會議中'),
      meeting.description ? h('div', { style: 'white-space:pre-wrap;margin-top:6px' }, meeting.description) : null,
    );
  }

  // ───────── 媒體裝置 ─────────
  async function initMedia() {
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      notice('目前不是安全連線（HTTPS），瀏覽器不允許使用攝影機與麥克風。您仍可加入會議觀看與聊天。');
      return;
    }
    let lastErr = null;
    try {
      const s = await gUM({ audio: AUDIO, video: VIDEO });
      audioTrack = s.getAudioTracks()[0] || null;
      camTrack = s.getVideoTracks()[0] || null;
    } catch (e) { lastErr = e; }
    if (!audioTrack && (!lastErr || lastErr.name !== 'NotAllowedError')) {
      try { audioTrack = (await gUM({ audio: AUDIO })).getAudioTracks()[0]; } catch (e) { lastErr = e; }
    }
    if (!camTrack && (!lastErr || lastErr.name !== 'NotAllowedError')) {
      try { camTrack = (await gUM({ video: VIDEO })).getVideoTracks()[0]; } catch (e) { lastErr = e; }
    }
    micOn = !!audioTrack;
    camOn = !!camTrack;
    if (camTrack) camTrack.onended = () => setCam(false);
    if (!audioTrack && !camTrack) notice(`${mediaErrMsg(lastErr, '麥克風與攝影機')}。您仍可加入會議觀看與聊天。`);
    else if (!audioTrack) notice(mediaErrMsg(lastErr, '麥克風'));
    else if (!camTrack) notice(`${mediaErrMsg(lastErr, '攝影機')}，將以語音加入。`);
  }

  function notice(msg) {
    const n = $('#media-notice');
    n.textContent = msg;
    n.classList.remove('hidden');
  }

  async function setMic(on) {
    if (on && !audioTrack) {
      try {
        audioTrack = (await gUM({ audio: AUDIO })).getAudioTracks()[0];
        for (const p of peers.values()) if (p.audioSender) p.audioSender.replaceTrack(audioTrack).catch(() => {});
      } catch (e) { toast(mediaErrMsg(e, '麥克風'), 'error'); return; }
    }
    micOn = !!on && !!audioTrack;
    if (audioTrack) audioTrack.enabled = micOn;
    if (audioTrack && joined) attachMeter('self', new MediaStream([audioTrack]));
    refreshSelf();
    emitState();
  }

  async function setCam(on) {
    if (on) {
      if (!camTrack) {
        try {
          camTrack = (await gUM({ video: VIDEO })).getVideoTracks()[0];
          camTrack.onended = () => setCam(false);
        } catch (e) { toast(mediaErrMsg(e, '攝影機'), 'error'); return; }
      }
      camOn = true;
    } else {
      camOn = false;
      if (camTrack) { camTrack.onended = null; camTrack.stop(); camTrack = null; } // 關閉後攝影機指示燈也會熄滅
    }
    if (!sharing) replaceVideoAll();
    refreshSelf();
    emitState();
  }

  function replaceVideoAll() {
    const t = currentVideoTrack();
    for (const p of peers.values()) if (p.videoSender) p.videoSender.replaceTrack(t).catch(() => {});
  }

  async function toggleShare() {
    if (sharing) { stopShare(); return; }
    if (!navigator.mediaDevices || !navigator.mediaDevices.getDisplayMedia) {
      toast('此瀏覽器不支援分享畫面（行動裝置多半不支援）', 'error');
      return;
    }
    try {
      const s = await navigator.mediaDevices.getDisplayMedia({ video: { frameRate: { ideal: 15, max: 30 } }, audio: false });
      screenTrack = s.getVideoTracks()[0];
      try { screenTrack.contentHint = 'detail'; } catch { /* 不支援 */ }
      screenTrack.onended = stopShare; // 使用瀏覽器的「停止分享」按鈕
      sharing = true;
      replaceVideoAll();
      refreshSelf();
      emitState();
      toast('正在分享畫面');
    } catch (e) {
      if (e.name !== 'NotAllowedError' && e.name !== 'AbortError') toast(mediaErrMsg(e, '分享畫面'), 'error');
    }
  }

  function stopShare() {
    if (!sharing) return;
    sharing = false;
    if (screenTrack) { screenTrack.onended = null; screenTrack.stop(); screenTrack = null; }
    replaceVideoAll();
    refreshSelf();
    emitState();
  }

  function emitState() {
    if (joined) socket.emit('media-state', { audio: micOn, video: camOn, sharing });
  }

  // ───────── 畫面元件 ─────────
  function makeTile(name, isSelf) {
    const video = h('video', { autoplay: true, playsinline: true });
    if (isSelf) video.muted = true;
    const avatar = h('span', { style: `background:${colorFor(name)}` }, initial(name));
    const nameEl = h('span', { class: 'name' }, name);
    const pinBtn = h('button', { type: 'button', title: '釘選到主畫面' }, '📌');
    const fsBtn = h('button', { type: 'button', title: '全螢幕' }, '⛶');
    const connEl = h('div', { class: 'conn' }, '連線中…');
    const tile = h('div', { class: 'tile video-off' },
      video,
      h('div', { class: 'avatar' }, avatar),
      h('div', { class: 'share-badge' }, '🖥️ 分享畫面中'),
      connEl,
      h('div', { class: 'tile-tools' }, pinBtn, fsBtn),
      h('div', { class: 'label' }, h('span', { class: 'mic-off' }, '🔇'), nameEl));
    fsBtn.addEventListener('click', () => {
      if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
      else if (tile.requestFullscreen) tile.requestFullscreen().catch(() => {});
    });
    tile.addEventListener('dblclick', () => fsBtn.click());
    return { tile, video, avatar, nameEl, pinBtn, connEl };
  }

  function tileOf(key) { return key === 'self' ? selfT : (peers.get(key) || null); }

  function bindPin(key, t) {
    t.pinBtn.addEventListener('click', () => { pinned = pinned === key ? null : key; layout(); });
  }

  function refreshSelf() {
    // 大廳預覽
    const pv = $('#preview');
    pv.srcObject = camTrack ? new MediaStream([camTrack]) : null;
    $('#preview-tile').classList.toggle('video-off', !camTrack);
    setCtrl($('#lobby-mic'), micOn, '🎤', '🔇', '麥克風', '麥克風');
    setCtrl($('#lobby-cam'), camOn, '📷', '🚫', '攝影機', '攝影機');
    // 控制列
    setCtrl($('#btn-mic'), micOn, '🎤', '🔇', '靜音', '取消靜音');
    setCtrl($('#btn-cam'), camOn, '📷', '🚫', '關閉視訊', '開啟視訊');
    const sb = $('#btn-share');
    sb.classList.toggle('on', sharing);
    sb.querySelector('.ctrl-label').textContent = sharing ? '停止分享' : '分享畫面';
    if (!selfT) return;
    const t = currentVideoTrack();
    const cur = selfT.video.srcObject && selfT.video.srcObject.getVideoTracks()[0];
    if (cur !== t) selfT.video.srcObject = t ? new MediaStream([t]) : null;
    selfT.tile.classList.toggle('video-off', !t);
    selfT.tile.classList.toggle('mirror', !sharing);
    selfT.tile.classList.toggle('muted', !micOn);
    selfT.tile.classList.toggle('sharing', sharing);
    if (sharing && !shareOrder.includes('self')) shareOrder.push('self');
    refreshPeople();
    layout();
  }

  function setCtrl(btn, on, icoOn, icoOff, labelOn, labelOff) {
    btn.classList.toggle('off', !on);
    btn.querySelector('.ico').textContent = on ? icoOn : icoOff;
    btn.querySelector('.ctrl-label').textContent = on ? labelOn : labelOff;
  }

  function refreshPeerTile(p) {
    const i = p.info;
    p.tile.classList.toggle('video-off', !(i.video || i.sharing));
    p.tile.classList.toggle('muted', !i.audio);
    p.tile.classList.toggle('sharing', !!i.sharing);
    p.nameEl.textContent = i.isOwner ? `${i.name}（主持人）` : i.name;
  }

  function layout() {
    const stage = $('#stage');
    const grid = $('#grid');
    const spotEl = $('#spotlight');
    if (!selfT) return;
    const keys = ['self', ...peers.keys()];
    shareOrder = shareOrder.filter((k) => (k === 'self' ? sharing : peers.has(k) && peers.get(k).info.sharing));
    if (pinned && !tileOf(pinned)) pinned = null;
    let spot = pinned;
    if (!spot) {
      const remoteSharers = shareOrder.filter((k) => k !== 'self');
      if (remoteSharers.length) spot = remoteSharers[remoteSharers.length - 1];
    }
    if (keys.length === 1 && !pinned) spot = null;
    stage.classList.toggle('has-spotlight', !!spot);
    for (const k of keys) {
      const t = tileOf(k);
      const target = k === spot ? spotEl : grid;
      if (t.tile.parentNode !== target) target.append(t.tile);
      t.pinBtn.style.background = pinned === k ? 'var(--primary)' : '';
      if (t.video.srcObject && t.video.paused) t.video.play().catch(() => {});
    }
    if (spot) {
      grid.style.gridTemplateColumns = '';
      grid.style.gridAutoRows = '';
      return;
    }
    // 依可用空間計算最佳欄數，讓每格維持 16:9 並盡量放大
    const n = keys.length;
    const gap = 8;
    const W = grid.clientWidth;
    const H = grid.clientHeight;
    if (!W || !H) return;
    let best = { cols: 1, w: 0, h: 0 };
    for (let cols = 1; cols <= n; cols++) {
      const rows = Math.ceil(n / cols);
      let w = (W - gap * (cols - 1)) / cols;
      let hh = w * 9 / 16;
      const maxH = (H - gap * (rows - 1)) / rows;
      if (hh > maxH) { hh = maxH; w = hh * 16 / 9; }
      if (w > best.w) best = { cols, w, h: hh };
    }
    grid.style.gridTemplateColumns = `repeat(${best.cols}, ${Math.floor(best.w)}px)`;
    grid.style.gridAutoRows = `${Math.floor(best.h)}px`;
    grid.style.justifyContent = 'center';
  }
  new ResizeObserver(() => layout()).observe($('#stage'));

  // ───────── 成員清單 ─────────
  function refreshPeople() {
    const list = $('#people-list');
    if (!list) return;
    const rows = [];
    const row = (name, info, isMe, id) => {
      const actions = [];
      if (self && self.isHost && !isMe) {
        if (info.audio) actions.push(h('button', { class: 'btn ghost sm', type: 'button', onclick: () => socket.emit('host:mute', { target: id }) }, '靜音'));
        if (!info.isOwner || self.isOwner) {
          actions.push(h('button', {
            class: 'btn ghost sm', style: 'color:var(--danger)', type: 'button',
            onclick: () => { if (confirm(`確定要將「${info.name}」移出會議嗎？`)) socket.emit('host:remove', { target: id }); },
          }, '移出'));
        }
      }
      return h('div', { class: 'person' },
        h('span', { class: 'avatar-sm', style: `background:${colorFor(name)};color:#fff` }, initial(name)),
        h('span', { class: 'name' }, name, isMe ? '（我）' : '', info.isOwner ? h('span', { class: 'badge admin', style: 'margin-left:6px' }, '主持人') : null),
        h('span', { class: 'icons' },
          info.sharing ? h('span', { title: '分享畫面中' }, '🖥️') : null,
          h('span', { class: info.video ? '' : 'off', title: info.video ? '視訊開啟' : '視訊關閉' }, info.video ? '📷' : '🚫'),
          h('span', { class: info.audio ? '' : 'off', title: info.audio ? '麥克風開啟' : '已靜音' }, info.audio ? '🎤' : '🔇')),
        ...actions);
    };
    if (self) rows.push(row(user.displayName, { ...self, audio: micOn, video: camOn, sharing }, true, self.id));
    for (const p of peers.values()) rows.push(row(p.info.name, p.info, false, p.id));
    list.replaceChildren(...rows);
    $('#people-count').textContent = String(peers.size + 1);
  }

  // ───────── 聊天 ─────────
  const URL_RE = /(https?:\/\/[^\s<>"']+)/g;
  function linkify(text) {
    const parts = text.split(URL_RE);
    return parts.map((s, i) => (i % 2 ? h('a', { href: s, target: '_blank', rel: 'noopener noreferrer' }, s) : s));
  }
  function appendMsg(m, { history = false } = {}) {
    const list = $('#chat-list');
    const nearBottom = list.scrollHeight - list.scrollTop - list.clientHeight < 80;
    const mine = m.userId === user.id;
    list.append(h('div', { class: `chat-msg ${mine ? 'mine' : ''}` },
      h('div', { class: 'meta' }, h('b', {}, mine ? `${m.name}（我）` : m.name), fmtTime(m.createdAt)),
      h('div', { class: 'body' }, linkify(m.body))));
    if (nearBottom || mine || history) list.scrollTop = list.scrollHeight;
    if (!history && !mine && sidePanel !== 'chat') {
      unread++;
      updateUnread();
      if (!sidePanel) toast(`💬 ${m.name}：${m.body.length > 40 ? m.body.slice(0, 40) + '…' : m.body}`);
    }
  }
  function updateUnread() {
    const d = $('#unread');
    d.textContent = unread > 99 ? '99+' : String(unread);
    d.classList.toggle('hidden', unread === 0);
  }

  $('#chat-form').addEventListener('submit', (e) => {
    e.preventDefault();
    const input = $('#chat-input');
    const body = input.value.trim();
    if (!body || !joined) return;
    socket.emit('chat', { body }, (res) => {
      if (res && res.error) toast(res.error, 'error');
    });
    input.value = '';
    input.style.height = '';
  });
  $('#chat-input').addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing && e.keyCode !== 229) { // 229：中文輸入法選字中
      e.preventDefault();
      $('#chat-form').requestSubmit();
    }
  });
  $('#chat-input').addEventListener('input', (e) => {
    e.target.style.height = 'auto';
    e.target.style.height = Math.min(e.target.scrollHeight, 120) + 'px';
  });

  function openSide(panel) {
    sidePanel = sidePanel === panel ? null : panel;
    $('#side').classList.toggle('hidden', !sidePanel);
    document.querySelectorAll('#side .tab').forEach((t) => t.classList.toggle('active', t.dataset.panel === sidePanel));
    $('#panel-chat').classList.toggle('hidden', sidePanel !== 'chat');
    $('#panel-people').classList.toggle('hidden', sidePanel !== 'people');
    $('#btn-chat').classList.toggle('on', sidePanel === 'chat');
    $('#btn-people').classList.toggle('on', sidePanel === 'people');
    if (sidePanel === 'chat') {
      unread = 0;
      updateUnread();
      const list = $('#chat-list');
      list.scrollTop = list.scrollHeight;
      setTimeout(() => $('#chat-input').focus(), 0);
    }
    requestAnimationFrame(layout);
  }
  document.querySelectorAll('#side .tab').forEach((t) => t.addEventListener('click', () => { if (sidePanel !== t.dataset.panel) openSide(t.dataset.panel); }));
  $('#side-close').addEventListener('click', () => openSide(sidePanel));

  // ───────── 說話偵測（亮起綠框） ─────────
  let audioCtx = null;
  const meters = new Map();
  function ensureAudioCtx() {
    try {
      if (!audioCtx) audioCtx = new (window.AudioContext || window.webkitAudioContext)();
      if (audioCtx.state === 'suspended') audioCtx.resume();
    } catch { audioCtx = null; }
  }
  function attachMeter(key, stream) {
    detachMeter(key);
    if (!audioCtx || !stream.getAudioTracks().length) return;
    try {
      const src = audioCtx.createMediaStreamSource(stream);
      const an = audioCtx.createAnalyser();
      an.fftSize = 512;
      src.connect(an);
      meters.set(key, { src, an, data: new Uint8Array(an.fftSize), last: 0 });
    } catch { /* 部分瀏覽器不支援 */ }
  }
  function detachMeter(key) {
    const m = meters.get(key);
    if (m) { try { m.src.disconnect(); } catch { /* ignore */ } meters.delete(key); }
  }
  setInterval(() => {
    const now = Date.now();
    for (const [key, m] of meters) {
      const t = tileOf(key);
      if (!t) { detachMeter(key); continue; }
      m.an.getByteTimeDomainData(m.data);
      let sum = 0;
      for (const v of m.data) { const x = (v - 128) / 128; sum += x * x; }
      const rms = Math.sqrt(sum / m.data.length);
      const allowed = key === 'self' ? micOn : (peers.get(key) && peers.get(key).info.audio);
      if (rms > 0.035 && allowed) m.last = now;
      t.tile.classList.toggle('speaking', now - m.last < 450);
    }
  }, 150);

  // ───────── WebRTC ─────────
  const socket = io({ autoConnect: false });

  function addPeer(info) {
    let p = peers.get(info.id);
    if (p) { p.info = info; refreshPeerTile(p); return p; }
    const t = makeTile(info.name, false);
    p = { id: info.id, info, ...t, pc: null, remoteStream: new MediaStream(), pending: [], queue: Promise.resolve(), audioSender: null, videoSender: null, initiator: false, lastRestart: 0 };
    p.video.srcObject = p.remoteStream;
    p.tile.classList.add('connecting');
    peers.set(info.id, p);
    bindPin(info.id, p);
    if (info.sharing) shareOrder.push(info.id);
    refreshPeerTile(p);
    return p;
  }

  function removePeer(id) {
    const p = peers.get(id);
    if (!p) return;
    if (p.pc) p.pc.close();
    detachMeter(id);
    p.tile.remove();
    peers.delete(id);
    if (pinned === id) pinned = null;
    refreshPeople();
    layout();
  }

  function createPC(p) {
    const pc = new RTCPeerConnection({ iceServers });
    p.pc = pc;
    pc.onicecandidate = (e) => {
      if (e.candidate) socket.emit('signal', { to: p.id, data: { candidate: e.candidate.toJSON() } });
    };
    pc.ontrack = (e) => {
      const ms = p.remoteStream;
      for (const t of ms.getTracks()) if (t.kind === e.track.kind && t !== e.track) ms.removeTrack(t);
      if (!ms.getTracks().includes(e.track)) ms.addTrack(e.track);
      p.video.srcObject = ms;
      p.video.play().catch(() => {});
      if (e.track.kind === 'audio') attachMeter(p.id, new MediaStream([e.track]));
    };
    pc.onconnectionstatechange = () => {
      const st = pc.connectionState;
      p.tile.classList.toggle('connecting', st !== 'connected');
      p.connEl.textContent = st === 'failed' ? '連線失敗，重試中…' : st === 'disconnected' ? '連線不穩…' : '連線中…';
      if (st === 'failed' && p.initiator) restartIce(p);
    };
    return pc;
  }

  async function sendOffer(p, opts) {
    const offer = await p.pc.createOffer(opts);
    await p.pc.setLocalDescription(offer);
    socket.emit('signal', { to: p.id, data: { description: { type: 'offer', sdp: p.pc.localDescription.sdp } } });
  }

  function startCall(p) {
    p.initiator = true;
    p.queue = p.queue.then(async () => {
      const pc = createPC(p);
      p.audioSender = pc.addTransceiver(audioTrack || 'audio', { direction: 'sendrecv' }).sender;
      p.videoSender = pc.addTransceiver(currentVideoTrack() || 'video', { direction: 'sendrecv' }).sender;
      await sendOffer(p);
    }).catch((err) => console.warn('startCall', err));
  }

  function restartIce(p) {
    if (Date.now() - p.lastRestart < 5000) return;
    p.lastRestart = Date.now();
    p.queue = p.queue.then(async () => {
      if (p.pc && p.pc.signalingState === 'stable') await sendOffer(p, { iceRestart: true });
    }).catch((err) => console.warn('restartIce', err));
  }

  async function processSignal(p, data) {
    if (data.description) {
      const d = data.description;
      if (d.type === 'offer') {
        if (!p.pc) createPC(p);
        const pc = p.pc;
        await pc.setRemoteDescription(d);
        for (const t of pc.getTransceivers()) {
          const kind = t.receiver.track.kind;
          if (t.direction !== 'sendrecv') t.direction = 'sendrecv';
          if (kind === 'audio') { p.audioSender = t.sender; await t.sender.replaceTrack(audioTrack); }
          if (kind === 'video') { p.videoSender = t.sender; await t.sender.replaceTrack(currentVideoTrack()); }
        }
        await pc.setLocalDescription(await pc.createAnswer());
        socket.emit('signal', { to: p.id, data: { description: { type: 'answer', sdp: pc.localDescription.sdp } } });
      } else if (d.type === 'answer') {
        if (p.pc && p.pc.signalingState === 'have-local-offer') await p.pc.setRemoteDescription(d);
      }
      if (p.pc && p.pc.remoteDescription) {
        for (const c of p.pending.splice(0)) await p.pc.addIceCandidate(c).catch(() => {});
      }
    } else if (data.candidate) {
      if (p.pc && p.pc.remoteDescription) await p.pc.addIceCandidate(data.candidate).catch(() => {});
      else p.pending.push(data.candidate);
    }
  }

  socket.on('signal', ({ from, data } = {}) => {
    const p = peers.get(from);
    if (!p || !data) return;
    p.queue = p.queue.then(() => processSignal(p, data)).catch((err) => console.warn('signal', err));
  });

  socket.on('peer-joined', (info) => {
    addPeer(info);
    toast(`${info.name} 加入了會議`);
    refreshPeople();
    layout();
  });
  socket.on('peer-left', ({ id }) => {
    const p = peers.get(id);
    if (p) toast(`${p.info.name} 離開了會議`);
    removePeer(id);
  });
  socket.on('peer-updated', (info) => {
    if (self && info.id === self.id) return;
    const p = peers.get(info.id);
    if (!p) return;
    const wasSharing = p.info.sharing;
    p.info = info;
    if (info.sharing && !wasSharing) {
      shareOrder.push(info.id);
      toast(`${info.name} 開始分享畫面`);
    }
    refreshPeerTile(p);
    refreshPeople();
    layout();
  });
  socket.on('chat', (m) => appendMsg(m));
  socket.on('force-mute', ({ by } = {}) => {
    if (micOn) { setMic(false); toast(`主持人${by ? ` ${by} ` : ''}已將您靜音`); }
  });
  socket.on('removed', ({ by } = {}) => showEnded('您已被移出會議', `主持人 ${by || ''} 將您移出了此會議。`));
  socket.on('meeting-ended', () => showEnded('會議已結束', '主持人已結束此會議。'));
  socket.on('kicked', ({ reason } = {}) => showEnded('連線已中斷', reason || ''));
  socket.on('connect_error', (err) => {
    if (err && err.message === 'unauthorized') location.href = '/?next=' + encodeURIComponent(location.pathname);
  });
  socket.on('connect', () => { if (wantJoin && !ended) doJoin(); });
  socket.on('disconnect', (reason) => {
    if (ended || !joined) return;
    joined = false;
    for (const id of [...peers.keys()]) removePeer(id);
    if (reason !== 'io client disconnect') toast('與伺服器的連線中斷，正在重新連線…', 'error');
  });

  function doJoin() {
    socket.emit('join', { code, audio: micOn, video: camOn }, (res) => {
      if (!res || res.error) {
        const msg = (res && res.error) || '無法加入會議';
        if (!joinedOnce) {
          $('#lobby-err').textContent = msg;
          $('#join-now').disabled = false;
          wantJoin = false;
          socket.disconnect();
        } else {
          showEnded('無法重新加入', msg);
        }
        return;
      }
      joined = true;
      iceServers = res.iceServers || [];
      self = res.self;
      meeting = res.meeting;
      if (!joinedOnce) {
        joinedOnce = true;
        enterRoom();
      }
      $('#chat-list').replaceChildren();
      for (const m of res.messages) appendMsg(m, { history: true });
      for (const info of res.peers) startCall(addPeer(info));
      if (sharing) emitState();
      if (audioTrack) attachMeter('self', new MediaStream([audioTrack]));
      $('#btn-end').classList.toggle('hidden', !self.isHost);
      $('#host-actions').classList.toggle('hidden', !self.isHost);
      refreshSelf();
    });
  }

  function enterRoom() {
    $('#lobby').classList.add('hidden');
    $('#preview').srcObject = null;
    $('#room-title').textContent = meeting.title;
    $('#room-code').textContent = `代碼 ${formatCode(meeting.code)}`;
    selfT = makeTile(`${user.displayName}（我）`, true);
    selfT.avatar.textContent = initial(user.displayName);
    selfT.avatar.style.background = colorFor(user.displayName);
    bindPin('self', selfT);
    $('#grid').append(selfT.tile);
    const started = new Date(meeting.startedAt || Date.now()).getTime();
    const pad = (n) => String(n).padStart(2, '0');
    setInterval(() => {
      const s = Math.max(0, Math.floor((Date.now() - started) / 1000));
      $('#room-clock').textContent = `${s >= 3600 ? Math.floor(s / 3600) + ':' : ''}${pad(Math.floor(s / 60) % 60)}:${pad(s % 60)}`;
    }, 1000);
  }

  function cleanupMedia() {
    for (const t of [audioTrack, camTrack, screenTrack]) if (t) { t.onended = null; t.stop(); }
    audioTrack = camTrack = screenTrack = null;
  }

  function showEnded(title, msg, canRejoin = false) {
    if (ended) return;
    ended = true;
    wantJoin = false;
    joined = false;
    for (const id of [...peers.keys()]) removePeer(id);
    cleanupMedia();
    socket.disconnect();
    if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
    $('#ended-title').textContent = title;
    $('#ended-msg').textContent = msg;
    $('#rejoin').classList.toggle('hidden', !canRejoin);
    $('#lobby').classList.add('hidden');
    $('#ended').classList.remove('hidden');
  }

  // ───────── 按鈕 ─────────
  $('#lobby-mic').addEventListener('click', () => setMic(!micOn));
  $('#lobby-cam').addEventListener('click', () => setCam(!camOn));
  $('#btn-mic').addEventListener('click', () => setMic(!micOn));
  $('#btn-cam').addEventListener('click', () => setCam(!camOn));
  $('#btn-share').addEventListener('click', toggleShare);
  if (!navigator.mediaDevices || !navigator.mediaDevices.getDisplayMedia) {
    $('#btn-share').disabled = true;
    $('#btn-share').title = '此裝置不支援分享畫面';
    $('#btn-share').style.opacity = '.4';
  }
  $('#btn-chat').addEventListener('click', () => openSide('chat'));
  $('#btn-people').addEventListener('click', () => openSide('people'));
  $('#btn-invite').addEventListener('click', async () => {
    await copyText(`${meeting.title}\n會議代碼：${formatCode(meeting.code)}\n加入連結：${location.origin}/room/${meeting.code}`);
    toast('已複製邀請資訊，可貼給其他人');
  });
  $('#btn-leave').addEventListener('click', () => {
    socket.emit('leave');
    showEnded('您已離開會議', '', true);
  });
  $('#btn-end').addEventListener('click', () => {
    if (confirm('確定要結束會議嗎？所有參與者都會被中斷連線。')) socket.emit('host:end');
  });
  $('#mute-all').addEventListener('click', () => { socket.emit('host:mute-all'); toast('已要求所有人靜音'); });
  $('#rejoin').addEventListener('click', () => location.reload());
  $('#join-now').addEventListener('click', () => {
    $('#join-now').disabled = true;
    $('#lobby-err').textContent = '';
    ensureAudioCtx();
    wantJoin = true;
    if (socket.connected) doJoin(); else socket.connect();
  });
  document.addEventListener('keydown', (e) => {
    if (!joined || !(e.ctrlKey || e.metaKey)) return;
    if (e.key === 'd' || e.key === 'D') { e.preventDefault(); setMic(!micOn); }
    if (e.key === 'e' || e.key === 'E') { e.preventDefault(); setCam(!camOn); }
  });
  window.addEventListener('pagehide', () => { if (joined) socket.emit('leave'); });

  // ───────── 啟動 ─────────
  await initMedia();
  refreshSelf();
  $('#join-now').disabled = false;
})();
