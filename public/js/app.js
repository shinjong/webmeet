'use strict';
(async function () {
  const user = await requireUser();
  $('#topbar').replaceWith(topbar(user));

  let directory = [];
  let editing = null; // 正在編輯的會議代碼
  const selected = new Set();

  const pad = (n) => String(n).padStart(2, '0');
  const toLocalInput = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
  const defaultStart = () => {
    const d = new Date(Date.now() + 60 * 60000);
    d.setMinutes(d.getMinutes() < 30 ? 30 : 60, 0, 0);
    return d;
  };
  $('#s-start').value = toLocalInput(defaultStart());

  // ---------- 立即開會 / 加入 ----------
  $('#instant-btn').addEventListener('click', async (e) => {
    e.target.disabled = true;
    try {
      const { meeting } = await API.post('/api/meetings', { type: 'instant', title: $('#instant-title').value.trim() });
      location.href = `/room/${meeting.code}`;
    } catch (err) { toast(err.message, 'error'); e.target.disabled = false; }
  });

  const join = async () => {
    const code = $('#join-code').value.replace(/\D/g, '');
    if (code.length !== 9) { toast('會議代碼為 9 位數字', 'error'); return; }
    try {
      await API.get(`/api/meetings/${code}`);
      location.href = `/room/${code}`;
    } catch (err) { toast(err.message, 'error'); }
  };
  $('#join-btn').addEventListener('click', join);
  $('#join-code').addEventListener('keydown', (e) => { if (e.key === 'Enter') join(); });
  $('#join-code').addEventListener('input', (e) => {
    const d = e.target.value.replace(/\D/g, '').slice(0, 9);
    e.target.value = d.replace(/^(\d{3})(\d{1,3})?(\d{1,3})?$/, (m, a, b, c) => [a, b, c].filter(Boolean).join('-'));
  });

  // ---------- 邀請名單 ----------
  async function loadDirectory() {
    const { users } = await API.get('/api/users');
    directory = users.filter((u) => u.id !== user.id);
    renderPicker();
  }
  function renderPicker() {
    const f = $('#s-filter').value.trim().toLowerCase();
    const box = $('#s-picker');
    box.replaceChildren();
    const list = directory.filter((u) => !f || u.displayName.toLowerCase().includes(f) || u.username.toLowerCase().includes(f));
    if (!list.length) box.append(h('div', { class: 'muted small', style: 'padding:8px' }, directory.length ? '沒有符合的成員' : '目前沒有其他成員'));
    for (const u of list) {
      const cb = h('input', { type: 'checkbox', checked: selected.has(u.id) });
      cb.addEventListener('change', () => { cb.checked ? selected.add(u.id) : selected.delete(u.id); updateCount(); });
      box.append(h('label', {}, cb, h('span', {}, u.displayName), h('span', { class: 'muted small' }, `@${u.username}`)));
    }
    updateCount();
  }
  const updateCount = () => { $('#invite-count').textContent = selected.size ? `（已選 ${selected.size} 人）` : ''; };
  $('#s-filter').addEventListener('input', renderPicker);

  // ---------- 預約 / 編輯 ----------
  function resetForm() {
    editing = null;
    $('#schedule-form').reset();
    $('#s-start').value = toLocalInput(defaultStart());
    $('#s-dur').value = 60;
    selected.clear();
    $('#form-title').textContent = '📅 預約會議';
    $('#s-submit').textContent = '建立預約';
    $('#s-cancel-edit').classList.add('hidden');
    $('#s-err').textContent = '';
    renderPicker();
  }
  $('#s-cancel-edit').addEventListener('click', resetForm);

  function startEdit(m) {
    editing = m.code;
    $('#s-title').value = m.title;
    $('#s-desc').value = m.description || '';
    $('#s-dur').value = m.durationMin;
    $('#s-start').value = toLocalInput(new Date(m.scheduledStart));
    selected.clear();
    m.invitees.forEach((u) => selected.add(u.id));
    $('#form-title').textContent = `✏️ 編輯會議 ${formatCode(m.code)}`;
    $('#s-submit').textContent = '儲存變更';
    $('#s-cancel-edit').classList.remove('hidden');
    renderPicker();
    $('#s-title').scrollIntoView({ behavior: 'smooth', block: 'center' });
    $('#s-title').focus();
  }

  $('#schedule-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    $('#s-err').textContent = '';
    const start = new Date($('#s-start').value);
    if (Number.isNaN(start.getTime())) { $('#s-err').textContent = '請選擇有效的開始時間'; return; }
    if (!editing && start.getTime() < Date.now() - 5 * 60000) { $('#s-err').textContent = '開始時間不能早於現在'; return; }
    const payload = {
      title: $('#s-title').value.trim(),
      description: $('#s-desc').value.trim(),
      scheduledStart: start.toISOString(),
      durationMin: Number($('#s-dur').value),
      invitees: [...selected],
    };
    const btn = $('#s-submit'); btn.disabled = true;
    try {
      if (editing) {
        await API.patch(`/api/meetings/${editing}`, payload);
        toast('會議已更新', 'success');
      } else {
        const { meeting } = await API.post('/api/meetings', { ...payload, type: 'scheduled' });
        toast(`已建立預約，會議代碼 ${formatCode(meeting.code)}`, 'success');
      }
      resetForm();
      loadMeetings();
    } catch (err) { $('#s-err').textContent = err.message; }
    btn.disabled = false;
  });

  // ---------- 會議清單 ----------
  const STATUS = { live: '進行中', scheduled: '已預約', ended: '已結束', cancelled: '已取消' };

  function meetingItem(m, isPast) {
    const when = new Date(m.scheduledStart || m.createdAt);
    const live = m.status === 'live';
    const link = `${location.origin}/room/${m.code}`;
    const statusLabel = m.type === 'instant' && m.status === 'scheduled' ? '尚未開始' : STATUS[m.status];
    const actions = [];
    if (!isPast) {
      actions.push(h('a', { class: 'btn sm', href: `/room/${m.code}` }, live ? '加入（進行中）' : '進入會議'));
      actions.push(h('button', { class: 'btn secondary sm', type: 'button', onclick: async () => { await copyText(`${m.title}\n會議代碼：${formatCode(m.code)}\n加入連結：${link}`); toast('已複製邀請資訊'); } }, '複製邀請'));
      if (m.type === 'scheduled') actions.push(h('a', { class: 'btn secondary sm', href: `/api/meetings/${m.code}/ics` }, '加入行事曆'));
      if (m.canManage && m.type === 'scheduled') actions.push(h('button', { class: 'btn ghost sm', type: 'button', onclick: () => startEdit(m) }, '編輯'));
      if (m.canManage) {
        actions.push(h('button', {
          class: 'btn ghost sm', style: 'color:var(--danger)', type: 'button',
          onclick: async () => {
            if (!confirm(live ? `會議「${m.title}」正在進行中，確定要結束嗎？所有人都會被中斷。` : `確定要取消會議「${m.title}」嗎？`)) return;
            try { await API.del(`/api/meetings/${m.code}`); toast(live ? '會議已結束' : '會議已取消'); loadMeetings(); }
            catch (err) { toast(err.message, 'error'); }
          },
        }, live ? '結束會議' : '取消會議'));
      }
    }
    const metaTime = m.type === 'scheduled'
      ? `🕒 ${fmtDateTime(m.scheduledStart)}・${m.durationMin} 分鐘`
      : `⚡ 即時會議・建立於 ${fmtDateTime(m.createdAt)}`;
    return h('div', { class: 'meeting-item' },
      h('div', { class: `meeting-date ${live ? 'live' : ''}` },
        h('div', { class: 'm' }, `${when.getMonth() + 1} 月`),
        h('div', { class: 'd' }, when.getDate()),
        h('div', { class: 'm' }, fmtTime(when))),
      h('div', { class: 'meeting-body' },
        h('div', { class: 'meeting-title' }, m.title, ' ', h('span', { class: `badge ${m.status}` }, statusLabel),
          live ? h('span', { class: 'muted small' }, ` ${m.participantCount} 人在線`) : null),
        h('div', { class: 'meeting-meta' },
          h('span', {}, metaTime),
          h('span', {}, `代碼 ${formatCode(m.code)}`),
          h('span', {}, m.isHost ? '👑 由我主持' : `主持人：${m.hostName}`)),
        m.description ? h('div', { class: 'small', style: 'white-space:pre-wrap;margin-bottom:8px' }, m.description) : null,
        m.invitees.length ? h('div', { class: 'chips', style: 'margin-bottom:8px' }, m.invitees.slice(0, 12).map((u) => h('span', { class: 'chip' }, u.displayName)),
          m.invitees.length > 12 ? h('span', { class: 'chip' }, `+${m.invitees.length - 12}`) : null) : null,
        h('div', { class: 'meeting-actions' }, actions)));
  }

  async function loadMeetings() {
    try {
      const { upcoming, past } = await API.get('/api/meetings');
      const up = $('#upcoming');
      up.replaceChildren(...(upcoming.length ? upcoming.map((m) => meetingItem(m, false)) : [h('div', { class: 'empty' }, '目前沒有即將到來的會議')]));
      $('#past').replaceChildren(...(past.length ? past.map((m) => meetingItem(m, true)) : [h('div', { class: 'empty' }, '沒有紀錄')]));
    } catch (err) {
      if (err.status === 401) location.href = '/';
      else toast(err.message, 'error');
    }
  }
  $('#refresh-btn').addEventListener('click', loadMeetings);

  await Promise.all([loadDirectory().catch((e) => toast(e.message, 'error')), loadMeetings()]);
  setInterval(() => { if (!document.hidden) loadMeetings(); }, 20000);
})();
