'use strict';
/* 前端共用工具 */

const API = {
  async req(method, url, body) {
    const opt = { method, credentials: 'same-origin', headers: {} };
    if (body !== undefined) {
      opt.headers['Content-Type'] = 'application/json';
      opt.body = JSON.stringify(body);
    }
    let r;
    try { r = await fetch(url, opt); } catch { throw new Error('無法連線到伺服器'); }
    let data = {};
    try { data = await r.json(); } catch { /* 非 JSON */ }
    if (!r.ok) {
      const err = new Error(data.error || `發生錯誤（${r.status}）`);
      err.status = r.status;
      throw err;
    }
    return data;
  },
  get(u) { return this.req('GET', u); },
  post(u, b) { return this.req('POST', u, b || {}); },
  put(u, b) { return this.req('PUT', u, b || {}); },
  patch(u, b) { return this.req('PATCH', u, b || {}); },
  del(u) { return this.req('DELETE', u); },
};

/** 建立元素：h('div', {class:'x', onclick: fn}, '文字', childEl) */
function h(tag, attrs, ...children) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v === undefined || v === null || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k === 'dataset') Object.assign(el.dataset, v);
    else if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2), v);
    else if (v === true) el.setAttribute(k, '');
    else el.setAttribute(k, v);
  }
  for (const c of children.flat()) {
    if (c === null || c === undefined || c === false) continue;
    el.append(c instanceof Node ? c : document.createTextNode(String(c)));
  }
  return el;
}

const $ = (sel, root = document) => root.querySelector(sel);

function formatCode(c) {
  return String(c || '').replace(/\D/g, '').replace(/^(\d{3})(\d{3})(\d{3})$/, '$1-$2-$3');
}

function fmtDateTime(iso) {
  if (!iso) return '';
  const d = new Date(iso);
  return d.toLocaleString('zh-TW', { year: 'numeric', month: '2-digit', day: '2-digit', weekday: 'short', hour: '2-digit', minute: '2-digit', hour12: false });
}
function fmtTime(iso) {
  return new Date(iso).toLocaleTimeString('zh-TW', { hour: '2-digit', minute: '2-digit', hour12: false });
}

/** 依名稱產生固定的頭像顏色 */
function colorFor(name) {
  let x = 0;
  for (const ch of String(name)) x = (x * 31 + ch.codePointAt(0)) >>> 0;
  return `hsl(${x % 360} 55% 45%)`;
}
function initial(name) { return (String(name || '?').trim()[0] || '?').toUpperCase(); }

function toast(msg, type = '') {
  let box = document.getElementById('toasts');
  if (!box) { box = h('div', { id: 'toasts' }); document.body.append(box); }
  const t = h('div', { class: `toast ${type}` }, msg);
  box.append(t);
  setTimeout(() => t.remove(), type === 'error' ? 5000 : 3000);
}

async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
  } catch {
    const ta = h('textarea', { style: 'position:fixed;opacity:0' });
    ta.value = text;
    document.body.append(ta);
    ta.select();
    document.execCommand('copy');
    ta.remove();
  }
}

/** 需要登入；未登入時導向登入頁 */
async function requireUser() {
  try {
    const { user } = await API.get('/api/auth/me');
    return user;
  } catch (e) {
    location.href = '/?next=' + encodeURIComponent(location.pathname + location.search);
    throw e;
  }
}

async function logout() {
  await API.post('/api/auth/logout').catch(() => {});
  location.href = '/';
}

/** 簡易對話框，回傳 { el, close } */
function openModal(title, bodyEl, actions) {
  const backdrop = h('div', { class: 'modal-backdrop' });
  const close = () => backdrop.remove();
  const modal = h('div', { class: 'modal', role: 'dialog', 'aria-modal': 'true' },
    h('h2', {}, title), bodyEl,
    h('div', { class: 'modal-actions' }, ...actions.map((a) =>
      h('button', { class: `btn ${a.class || ''}`, type: 'button', onclick: () => a.onClick(close) }, a.label))));
  backdrop.append(modal);
  backdrop.addEventListener('mousedown', (e) => { if (e.target === backdrop) close(); });
  document.body.append(backdrop);
  const first = modal.querySelector('input,textarea,select');
  if (first) first.focus();
  return { el: modal, close };
}

function topbar(user, { active } = {}) {
  return h('header', { class: 'topbar' },
    h('a', { class: 'brand', href: '/app' }, h('span', { class: 'brand-logo' }, '▶'), 'WebMeet 視訊會議'),
    h('div', { class: 'spacer' }),
    user.role === 'admin' && active !== 'admin' ? h('a', { class: 'btn ghost', href: '/admin' }, '系統管理') : null,
    active === 'admin' ? h('a', { class: 'btn ghost', href: '/app' }, '回到會議') : null,
    h('button', { class: 'btn ghost', type: 'button', onclick: () => openAccountModal(user) }, '帳號設定'),
    h('div', { class: 'user-chip' },
      h('span', { class: 'avatar-sm', style: `background:${colorFor(user.displayName)};color:#fff` }, initial(user.displayName)),
      h('span', { id: 'me-name' }, user.displayName),
      user.role === 'admin' ? h('span', { class: 'badge admin' }, '管理員') : null),
    h('button', { class: 'btn secondary sm', type: 'button', onclick: logout }, '登出'));
}

function openAccountModal(user) {
  const name = h('input', { type: 'text', maxlength: 40, value: user.displayName });
  const cur = h('input', { type: 'password', autocomplete: 'current-password', placeholder: '變更密碼時才需填寫' });
  const pw1 = h('input', { type: 'password', autocomplete: 'new-password', placeholder: '至少 8 個字元' });
  const pw2 = h('input', { type: 'password', autocomplete: 'new-password' });
  const err = h('div', { class: 'error-text' });
  const body = h('div', { class: 'stack' },
    h('div', {}, h('label', {}, '帳號'), h('div', { class: 'muted' }, user.username)),
    h('div', {}, h('label', {}, '顯示名稱'), name),
    h('hr', { style: 'border:none;border-top:1px solid var(--border)' }),
    h('div', {}, h('label', {}, '目前密碼'), cur),
    h('div', {}, h('label', {}, '新密碼'), pw1),
    h('div', {}, h('label', {}, '確認新密碼'), pw2),
    err);
  openModal('帳號設定', body, [
    { label: '取消', class: 'secondary', onClick: (close) => close() },
    {
      label: '儲存', onClick: async (close) => {
        err.textContent = '';
        try {
          if (name.value.trim() !== user.displayName) {
            const r = await API.put('/api/auth/profile', { displayName: name.value });
            user.displayName = r.user.displayName;
            const el = document.getElementById('me-name');
            if (el) el.textContent = user.displayName;
          }
          if (pw1.value || cur.value) {
            if (pw1.value !== pw2.value) { err.textContent = '兩次輸入的新密碼不一致'; return; }
            await API.put('/api/auth/password', { currentPassword: cur.value, newPassword: pw1.value });
          }
          close();
          toast('已儲存', 'success');
        } catch (e) { err.textContent = e.message; }
      },
    },
  ]);
}
