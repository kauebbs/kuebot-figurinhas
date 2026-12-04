// kuebot · painel
// Nomes de chats e logs vêm de fora (qualquer um pode dar nome a um grupo):
// tudo é inserido com textContent, nunca como HTML.

'use strict';

const $ = (id) => document.getElementById(id);

function el(tag, attrs = {}, ...children) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (k === 'class') node.className = v;
    else if (k === 'text') node.textContent = v;
    else if (k.startsWith('data-')) node.setAttribute(k, v);
    else if (k === 'style') Object.assign(node.style, v);
    else node[k] = v;
  }
  for (const c of children) if (c != null) node.append(c);
  return node;
}

// ---------------------------------------------------------------------------
// API
// ---------------------------------------------------------------------------

async function api(path, { method = 'GET', body } = {}) {
  const res = await fetch(path, {
    method,
    headers: method === 'POST' ? { 'Content-Type': 'application/json', 'X-Kuebot': '1' } : {},
    body: body ? JSON.stringify(body) : undefined,
    credentials: 'same-origin',
  });
  if (res.status === 401 && path !== '/api/login') {
    showLogin();
    throw new Error('login necessário');
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `erro ${res.status}`);
  return data;
}

// ---------------------------------------------------------------------------
// Formatação
// ---------------------------------------------------------------------------

const nf = new Intl.NumberFormat('pt-BR');
const fmtInt = (n) => nf.format(n);

function fmtDuration(ms) {
  const s = Math.floor(ms / 1000);
  const d = Math.floor(s / 86400);
  const h = Math.floor((s % 86400) / 3600);
  const m = Math.floor((s % 3600) / 60);
  if (d) return `${d}d ${h}h`;
  if (h) return `${h}h ${String(m).padStart(2, '0')}min`;
  if (m) return `${m} min`;
  return `${s}s`;
}

const fmtSeconds = (ms) => (ms == null ? '–' : `${(ms / 1000).toLocaleString('pt-BR', { maximumFractionDigits: 1 })}s`);
const fmtTime = (ts) => new Date(ts).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
const fmtPct = (part, total) => (total ? `${Math.round((part / total) * 100)}%` : '–');

// "C:\...\chrome.exe" -> "Google Chrome"
function browserLabel(p) {
  if (!p) return 'navegador: Chromium do puppeteer';
  const file = p.split(/[\\/]/).pop().toLowerCase();
  if (file.includes('msedge')) return 'navegador: Microsoft Edge';
  if (file.includes('chromium')) return 'navegador: Chromium';
  if (file.includes('chrome')) return 'navegador: Google Chrome';
  return `navegador: ${file}`;
}

const STATE_LABEL = {
  iniciando: 'Abrindo o WhatsApp Web…',
  qr: 'Aguardando QR Code',
  autenticado: 'Carregando conversas…',
  pronto: 'Conectado',
  desconectado: 'Desconectado',
  offline: 'Sem resposta do bot',
};

const FAILURE = {
  usuario: { label: 'pedido inválido', icon: '⚠️', cls: 'warn' },
  tempo: { label: 'demorou demais', icon: '⌛', cls: 'fail' },
  fila: { label: 'fila cheia', icon: '✋', cls: 'warn' },
  interno: { label: 'erro', icon: '❌', cls: 'fail' },
};

// ---------------------------------------------------------------------------
// Tooltip (gráficos e barras)
// ---------------------------------------------------------------------------

const tip = $('tooltip');
document.addEventListener('mouseover', (e) => {
  const t = e.target.closest('[data-tip]');
  if (!t) return;
  tip.textContent = t.getAttribute('data-tip');
  tip.hidden = false;
});
document.addEventListener('mousemove', (e) => {
  if (tip.hidden) return;
  const x = Math.min(e.clientX + 14, window.innerWidth - tip.offsetWidth - 8);
  const y = Math.max(8, e.clientY - tip.offsetHeight - 10);
  tip.style.left = `${x}px`;
  tip.style.top = `${y}px`;
});
document.addEventListener('mouseout', (e) => {
  if (e.target.closest('[data-tip]') && !e.relatedTarget?.closest?.('[data-tip]')) tip.hidden = true;
});

// ---------------------------------------------------------------------------
// Status
// ---------------------------------------------------------------------------

let lastStatus = null;
let qrShownAt = 0;

function renderStatus(s) {
  lastStatus = s;
  const pill = $('state-pill');
  pill.dataset.state = s.state;
  $('state-label').textContent = STATE_LABEL[s.state] || s.state;

  $('t-uptime').textContent = fmtDuration(s.uptimeMs);
  $('t-version').textContent = `v${s.version} · WhatsApp Web ${s.waVersion || '–'}`;
  $('t-queue').textContent = `${s.queue.running} / ${s.queue.waiting}`;
  $('t-queue-sub').textContent = `processando / esperando · máx. ${s.queue.maxConcurrent} por vez`;
  $('t-mem').textContent = `${fmtInt(s.memoryMB)} MB`;
  $('t-browser').textContent = browserLabel(s.browser);

  // QR Code: recarrega a imagem quando muda
  const qrCard = $('qr-card');
  if (s.state === 'qr' && s.qrAt) {
    qrCard.hidden = false;
    if (s.qrAt !== qrShownAt) {
      qrShownAt = s.qrAt;
      $('qr-img').src = `/api/qr.svg?t=${s.qrAt}`;
    }
  } else {
    qrCard.hidden = true;
    qrShownAt = 0;
  }

  renderAccess(s.access);
}

function renderAccess(access) {
  const list = $('access-list');
  list.replaceChildren();
  const items = [];
  if (access.global) items.push({ id: '*', name: '🌐 Todos os chats', remaining: access.global.remaining });
  for (const c of access.chats) items.push({ id: c.id, name: `${c.id.endsWith('@g.us') ? '👥' : '💬'} ${c.name || c.id}`, remaining: c.remaining });

  if (!items.length) {
    list.append(el('li', {}, el('span', { class: 'grow muted', text: '🔴 Desligado em todos os chats' })));
    return;
  }
  for (const item of items) {
    const off = el('button', { class: 'btn ghost small danger', type: 'button', text: 'Desligar' });
    off.addEventListener('click', () => setAccess({ action: 'desligar', chatId: item.id, name: item.name }));
    list.append(el('li', {},
      el('span', { class: 'grow', text: item.name, title: item.name }),
      el('span', { class: 'time', text: item.remaining }),
      off));
  }
}

async function refreshStatus() {
  try {
    renderStatus(await api('/api/status'));
  } catch (err) {
    if (err.message !== 'login necessário') {
      $('state-pill').dataset.state = 'offline';
      $('state-label').textContent = STATE_LABEL.offline;
    }
  }
}

// ---------------------------------------------------------------------------
// Ligar / desligar
// ---------------------------------------------------------------------------

async function setAccess(body) {
  try {
    renderStatus(await api('/api/access', { method: 'POST', body }));
  } catch (err) {
    alert(`Não deu certo: ${err.message}`);
  }
}

$('access-form').addEventListener('submit', (e) => {
  e.preventDefault();
  const sel = $('chat-select');
  const opt = sel.selectedOptions[0];
  const minutes = $('minutes-select').value;
  setAccess({
    action: 'ligar',
    chatId: sel.value,
    name: opt ? opt.dataset.name : undefined,
    minutes: minutes ? Number(minutes) : null,
  });
});

$('off-all').addEventListener('click', () => {
  if (confirm('Desligar o bot em todos os chats?')) setAccess({ action: 'desligar', chatId: '*' });
});

$('load-chats').addEventListener('click', async () => {
  const btn = $('load-chats');
  btn.disabled = true;
  btn.textContent = 'Carregando…';
  try {
    const chats = await api('/api/chats');
    const sel = $('chat-select');
    sel.replaceChildren(el('option', { value: '*', text: '🌐 Todos os chats' }));
    for (const c of chats) {
      const label = `${c.isGroup ? '👥' : '💬'} ${c.name}`;
      sel.append(el('option', { value: c.id, text: label, 'data-name': c.name }));
    }
    btn.textContent = `${chats.length} conversas`;
  } catch (err) {
    btn.textContent = 'Carregar conversas';
    alert(`Não consegui carregar as conversas: ${err.message}`);
  } finally {
    btn.disabled = false;
  }
});

// ---------------------------------------------------------------------------
// Estatísticas
// ---------------------------------------------------------------------------

function renderColumns(chartId, axisId, values, { labelFor, axisLabel, tipFor, summary }) {
  const chart = $(chartId);
  const axis = $(axisId);
  const max = Math.max(1, ...values);
  chart.replaceChildren();
  axis.replaceChildren();
  chart.setAttribute('aria-label', summary);
  values.forEach((v, i) => {
    const h = v ? Math.max(2, (v / max) * 100) : 0;
    chart.append(el('div', { class: 'col', 'data-tip': tipFor(v, i) },
      el('div', { class: 'bar', style: { height: `${h}%` } })));
    axis.append(el('span', { text: axisLabel(i) ? labelFor(i) : '' }));
  });
}

function renderStats(st) {
  $('t-today').textContent = fmtInt(st.today.total);
  $('t-today-sub').textContent = st.today.total
    ? `${fmtPct(st.today.ok, st.today.total)} com sucesso · ${fmtInt(st.total)} no total`
    : `${fmtInt(st.total)} no total`;
  $('stats-since').textContent = `desde ${new Date(st.since).toLocaleDateString('pt-BR')}`;

  // Comandos
  const body = $('cmd-body');
  body.replaceChildren();
  $('cmd-empty').hidden = st.commands.length > 0;
  const max = Math.max(1, ...st.commands.map((c) => c.count));
  for (const c of st.commands.slice(0, 12)) {
    const fails = Object.entries(c.failures)
      .map(([k, n]) => `${FAILURE[k] ? FAILURE[k].label : k}: ${n}`).join('\n');
    const tipText = `!${c.name}\n${fmtInt(c.count)} pedidos · ${fmtInt(c.ok)} ok${fails ? `\n${fails}` : ''}`;
    body.append(el('tr', {},
      el('td', { text: `!${c.name}` }),
      el('td', {}, el('div', { class: 'barcell' },
        el('div', { class: 'hbar', 'data-tip': tipText, style: { width: `${(c.count / max) * 75}%` } }),
        el('span', { class: 'val', text: fmtInt(c.count) }))),
      el('td', { class: 'num', text: fmtPct(c.ok, c.count) }),
      el('td', { class: 'num', text: fmtSeconds(c.avgMs) })));
  }

  // Por hora
  const peak = st.hours.indexOf(Math.max(...st.hours));
  const hoursTotal = st.hours.reduce((a, b) => a + b, 0);
  $('hours-peak').textContent = hoursTotal ? `pico às ${peak}h` : '';
  renderColumns('hours-chart', 'hours-axis', st.hours, {
    labelFor: (i) => `${i}h`,
    axisLabel: (i) => i % 3 === 0,
    tipFor: (v, i) => `${i}h–${i + 1}h: ${fmtInt(v)} pedido${v === 1 ? '' : 's'}`,
    summary: hoursTotal ? `Pedidos por hora do dia; pico às ${peak}h.` : 'Ainda sem pedidos.',
  });

  // Por dia
  const daysTotal = st.days.reduce((a, d) => a + d.total, 0);
  $('days-total').textContent = `${fmtInt(daysTotal)} no período`;
  const dayLabel = (key) => { const [, m, d] = key.split('-'); return `${d}/${m}`; };
  renderColumns('days-chart', 'days-axis', st.days.map((d) => d.total), {
    labelFor: (i) => dayLabel(st.days[i].day),
    axisLabel: (i) => i % 2 === 1,
    tipFor: (v, i) => `${dayLabel(st.days[i].day)}: ${fmtInt(v)} pedido${v === 1 ? '' : 's'} · ${fmtPct(st.days[i].ok, v)} ok`,
    summary: `Pedidos por dia nos últimos 14 dias; ${daysTotal} no total.`,
  });

  // Últimos pedidos
  const recent = $('recent-list');
  recent.replaceChildren();
  $('recent-empty').hidden = st.recent.length > 0;
  for (const r of st.recent.slice(0, 12)) {
    const f = r.failure ? FAILURE[r.failure] || { label: r.failure, icon: '❌', cls: 'fail' } : null;
    const result = f ? `${f.icon} ${f.label}` : '✅ ok';
    const extra = r.waitedMs > 1000 ? ` · esperou ${fmtSeconds(r.waitedMs)}` : '';
    recent.append(el('li', {},
      el('span', { class: 'time', text: fmtTime(r.at) }),
      el('span', { class: 'grow', text: `!${r.command}` }),
      el('span', { class: `tag ${f ? f.cls : 'ok'}`, text: result }),
      el('span', { class: 'time', text: `${fmtSeconds(r.ms)}${extra}` })));
  }
}

async function refreshStats() {
  try { renderStats(await api('/api/stats')); } catch (_) { /* tenta de novo no próximo ciclo */ }
}

// ---------------------------------------------------------------------------
// Logs
// ---------------------------------------------------------------------------

let lastLogId = 0;
const logLines = [];

function renderLogs() {
  const box = $('logs');
  const atBottom = box.scrollHeight - box.scrollTop - box.clientHeight < 40;
  const only = $('only-problems').checked;
  box.replaceChildren(...logLines
    .filter((l) => !only || l.level !== 'log')
    .map((l) => el('div', { class: l.level },
      el('span', { class: 't', text: `${fmtTime(l.at)} ` }),
      l.text)));
  if (atBottom) box.scrollTop = box.scrollHeight;
}

async function refreshLogs() {
  try {
    const fresh = await api(`/api/logs?after=${lastLogId}`);
    if (!fresh.length) return;
    lastLogId = fresh[fresh.length - 1].id;
    logLines.push(...fresh);
    if (logLines.length > 400) logLines.splice(0, logLines.length - 400);
    renderLogs();
  } catch (_) { /* próximo ciclo */ }
}
$('only-problems').addEventListener('change', renderLogs);

// ---------------------------------------------------------------------------
// Login / ciclo
// ---------------------------------------------------------------------------

let timers = [];

function showLogin() {
  timers.forEach(clearInterval);
  timers = [];
  $('app').hidden = true;
  $('login').hidden = false;
  $('password').focus();
}

function showApp() {
  $('login').hidden = true;
  $('app').hidden = false;
  refreshStatus();
  refreshStats();
  refreshLogs();
  timers = [
    setInterval(refreshStatus, 3000),
    setInterval(refreshStats, 10000),
    setInterval(refreshLogs, 3000),
  ];
}

$('login-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  $('login-error').textContent = '';
  try {
    await api('/api/login', { method: 'POST', body: { password: $('password').value } });
    $('password').value = '';
    showApp();
  } catch (err) {
    $('login-error').textContent = err.message;
  }
});

$('logout').addEventListener('click', async () => {
  try { await api('/api/logout', { method: 'POST' }); } catch (_) { /* sai mesmo assim */ }
  showLogin();
});

// Já tem sessão? Vai direto para o painel.
fetch('/api/status', { credentials: 'same-origin' })
  .then((res) => (res.ok ? showApp() : showLogin()))
  .catch(showLogin);
