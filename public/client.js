// Клиент: интерполяция снапшотов, отрисовка на canvas, клавиатура и джойстик.

const C = { ink: '#17171a', floor: '#1c1c20', tile: '#232328', wall: '#3b3b42', rack: '#26262c', paper: '#f4efe6', yellow: '#ffd43b', red: '#ff5a4e', dim: '#8a857b' };
const INTERP = 110; // мс задержки отрисовки для плавности

const cv = document.getElementById('c');
const darioImg = new Image();
darioImg.src = 'dario.png';
const ctx = cv.getContext('2d');
const startEl = document.getElementById('start');
const nameEl = document.getElementById('name');
const shoveBtn = document.getElementById('shove');
const gateEl = document.getElementById('gate');
const shareEndBtn = document.getElementById('share-end');
const tgApp = window.Telegram?.WebApp;
const inTelegram = Boolean(tgApp?.initData);
const haptic = inTelegram ? tgApp.HapticFeedback : null;

const params = new URLSearchParams(location.search);
let ws, myId, map;
let roster = new Map();
const avatars = new Map();
const snaps = [];
let last = null; // последний снапшот
const feed = [];
const banners = [];
let results = null;
const fx = []; // вспышки толчков и депозитов
let caughtAt = -1e9;
let cam = { x: 1200, y: 800, init: false };
let session = null; // { token, player, shareUrl } из /api/auth
let channelUrl = 'https://t.me/antonkulakovcom';
let board = null; // таблица рекордов
let online = false; // есть ли живое соединение с игрой
let touchUsed = false; // игрок уже трогал джойстик — подсказку больше не показываем

// ---------- подключение ----------

function connect() {
  // адреса относительные: игра может жить под подпутём, например /game/vibecodegames/
  const url = new URL(`ws?token=${encodeURIComponent(session.token)}`, location.href);
  url.protocol = location.protocol === 'https:' ? 'wss:' : 'ws:';
  url.hash = '';
  ws = new WebSocket(url);
  ws.onmessage = (e) => onMessage(JSON.parse(e.data));
  ws.onclose = (e) => {
    online = false;
    if (e.code === 4000) return; // игра открыта в другой вкладке
    if (e.code === 4001 || e.code === 4003) return login(); // сессия истекла или отписался от канала
    setTimeout(connect, 1500);
  };
}

function onMessage(m) {
  if (m.t === 'hello') {
    myId = m.id;
    map = m.map;
    online = true;
    tgApp?.enableClosingConfirmation?.(); // случайный свайп не закроет игру посреди раунда
  } else if (m.t === 'roster') {
    roster = new Map(m.players.map((p) => [p.id, p]));
    for (const p of m.players) for (const src of [p.avatar, p.logo]) if (src && !avatars.has(src)) {
      const img = new Image();
      img.src = src;
      avatars.set(src, img);
    }
  } else if (m.t === 'ev') {
    for (const e of m.events) onEvent(e);
  } else if (m.t === 's') {
    m.at = performance.now();
    m.pm = new Map(m.p.map((a) => [a[0], a]));
    snaps.push(m);
    while (snaps.length > 30) snaps.shift();
    last = m;
    if (m.phase === 'play') results = null;
  }
}

function onEvent(e) {
  const now = performance.now();
  if (e.kind === 'feed') { feed.push({ text: e.text, at: now }); if (feed.length > 5) feed.shift(); }
  else if (e.kind === 'banner') banners.push({ text: e.text });
  else if (e.kind === 'end') { results = e.results; setTimeout(loadBoard, 400); }
  else if (e.kind === 'caught' && e.id === myId) { caughtAt = now; haptic?.notificationOccurred('error'); }
  else if (e.kind === 'shove' || e.kind === 'deposit') {
    if (e.id === myId) e.kind === 'deposit' ? haptic?.notificationOccurred('success') : haptic?.impactOccurred('medium');
    const p = last?.pm.get(e.id);
    if (p) fx.push({ kind: e.kind, x: p[1], y: p[2], r: p[3], n: e.n, at: now });
  }
}

// ---------- ввод ----------

const keys = new Set();
let joy = null; // { id, x0, y0, x, y }
let lastSent = { dx: 9, dy: 9, at: 0 };

addEventListener('keydown', (e) => {
  if (e.target === nameEl) return;
  keys.add(e.code);
  if (e.code === 'Space') { send({ t: 'shove' }); e.preventDefault(); }
});
addEventListener('keyup', (e) => keys.delete(e.code));

// Мышь: клетка бежит к курсору, клик — толкнуть. Чем дальше курсор от игрока, тем быстрее.
let mouse = null; // { x, y } в пикселях экрана, пока курсор над игрой
let meScreen = null; // где на экране сейчас мой игрок
cv.addEventListener('pointermove', (e) => { if (e.pointerType === 'mouse') mouse = { x: e.clientX, y: e.clientY }; });
cv.addEventListener('pointerdown', (e) => {
  if (e.pointerType !== 'mouse' || e.button !== 0) return;
  mouse = { x: e.clientX, y: e.clientY };
  send({ t: 'shove' });
});
document.addEventListener('mouseleave', () => { mouse = null; });
addEventListener('blur', () => { mouse = null; keys.clear(); });

cv.addEventListener('touchstart', (e) => {
  document.body.classList.add('touch');
  for (const t of e.changedTouches) {
    if (!joy && t.clientX < innerWidth * 0.65) { joy = { id: t.identifier, x0: t.clientX, y0: t.clientY, x: t.clientX, y: t.clientY }; touchUsed = true; }
  }
  e.preventDefault();
}, { passive: false });
cv.addEventListener('touchmove', (e) => {
  for (const t of e.changedTouches) if (joy && t.identifier === joy.id) { joy.x = t.clientX; joy.y = t.clientY; }
  e.preventDefault();
}, { passive: false });
const endTouch = (e) => { for (const t of e.changedTouches) if (joy && t.identifier === joy.id) joy = null; };
cv.addEventListener('touchend', endTouch);
cv.addEventListener('touchcancel', endTouch);
shoveBtn.addEventListener('touchstart', (e) => { send({ t: 'shove' }); e.preventDefault(); }, { passive: false });
shoveBtn.addEventListener('click', () => send({ t: 'shove' }));

function readInput() {
  let dx = 0, dy = 0;
  if (keys.has('KeyA') || keys.has('ArrowLeft')) dx -= 1;
  if (keys.has('KeyD') || keys.has('ArrowRight')) dx += 1;
  if (keys.has('KeyW') || keys.has('ArrowUp')) dy -= 1;
  if (keys.has('KeyS') || keys.has('ArrowDown')) dy += 1;
  if (joy) {
    const jx = joy.x - joy.x0, jy = joy.y - joy.y0, len = Math.hypot(jx, jy);
    if (len > 8) { const k = Math.min(1, len / 50) / len; dx = jx * k; dy = jy * k; }
  } else if (!dx && !dy && mouse && meScreen) {
    // клавиши важнее мыши: нажал стрелку — курсор не мешает
    const mx = mouse.x - meScreen.x, my = mouse.y - meScreen.y, len = Math.hypot(mx, my);
    if (len > 14) { const k = Math.min(1, (len - 14) / 110) / len; dx = mx * k; dy = my * k; }
  }
  const len = Math.hypot(dx, dy);
  if (len > 1) { dx /= len; dy /= len; }
  return { dx, dy };
}

function send(m) { if (ws?.readyState === 1) ws.send(JSON.stringify(m)); }

setInterval(() => {
  const { dx, dy } = readInput();
  const now = performance.now();
  if (Math.abs(dx - lastSent.dx) > 0.05 || Math.abs(dy - lastSent.dy) > 0.05 || now - lastSent.at > 500) {
    send({ t: 'in', dx: +dx.toFixed(2), dy: +dy.toFixed(2) });
    lastSent = { dx, dy, at: now };
  }
}, 50);

// ---------- вход ----------

const msgEl = document.getElementById('msg');
const gmsgEl = document.getElementById('gmsg');
const show = (el) => { for (const s of [startEl, gateEl]) s.classList.toggle('hidden', s !== el); };

if (inTelegram) {
  tgApp.ready();
  tgApp.expand();
  tgApp.disableVerticalSwipes?.();
  tgApp.setHeaderColor?.('#17171a');
  tgApp.setBackgroundColor?.('#17171a');
  document.body.classList.add('tg');
}

async function login() {
  msgEl.textContent = gmsgEl.textContent = '';
  const name = nameEl.value.trim() || `Гость ${Math.floor(Math.random() * 900 + 100)}`;
  if (!inTelegram) try { localStorage.setItem('name', name); } catch {}
  const body = inTelegram ? { initData: tgApp.initData, ref: params.get('ref') || '' } : { name };
  let r;
  try {
    const res = await fetch('api/auth', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
    r = await res.json();
  } catch {
    msgEl.textContent = gmsgEl.textContent = 'Нет связи с сервером, попробуй ещё раз';
    return;
  }
  if (r.error === 'open-in-telegram') { msgEl.textContent = `Игра открывается в Telegram${r.botUrl ? `: ${r.botUrl}` : ''}`; return; }
  if (r.error === 'check-failed') {
    msgEl.textContent = gmsgEl.textContent = 'Не получается проверить подписку. Уже чиним, попробуй через пару минут';
    return;
  }
  if (r.error) { msgEl.textContent = 'Не получилось войти, попробуй ещё раз'; return; }
  channelUrl = r.channelUrl;
  document.getElementById('chan').textContent = r.channel;
  if (!r.subscribed) {
    if (!gateEl.classList.contains('hidden')) gmsgEl.textContent = 'Пока не видим подписку. Подпишись и нажми ещё раз';
    show(gateEl);
    return;
  }
  const first = !session;
  session = r;
  show(null);
  loadBoard();
  if (first || ws?.readyState !== 1) connect();
}

async function loadBoard() {
  try {
    const res = await fetch('api/leaderboard', { headers: session ? { authorization: `Bearer ${session.token}` } : {} });
    board = await res.json();
  } catch { return; }
  const lb = document.getElementById('lb');
  if (!board.today.length) { lb.innerHTML = '<div class="lb-title">Рекорды сегодня</div><div class="lb-empty">Пока никто ничего не вынес. Будь первым</div>'; return; }
  lb.innerHTML = '<div class="lb-title">Рекорды сегодня</div>' + board.today.slice(0, 5)
    .map((r, i) => `<div class="lb-row"><span>${i + 1}. ${escapeHtml(r.name)}</span><b>${r.score}</b></div>`).join('');
}

function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
}

function openLink(url) {
  if (inTelegram) tgApp.openTelegramLink(url); else open(url, '_blank');
}

function invite() {
  if (!session?.shareUrl) return;
  const text = 'Выношу токены у Дарио. Заходи, пока он не поднял лимиты';
  openLink(`https://t.me/share/url?url=${encodeURIComponent(session.shareUrl)}&text=${encodeURIComponent(text)}`);
}

nameEl.value = params.get('name') || (() => { try { return localStorage.getItem('name'); } catch { return ''; } })() || '';
document.getElementById('play').onclick = login;
nameEl.addEventListener('keydown', (e) => { if (e.key === 'Enter') login(); });
document.getElementById('subscribe').onclick = () => openLink(channelUrl);
document.getElementById('chan-link').onclick = (e) => { e.preventDefault(); openLink(e.currentTarget.href); };
document.getElementById('recheck').onclick = login;
shareEndBtn.onclick = invite;
// вернулся из канала — проверяем подписку сами
document.addEventListener('visibilitychange', () => { if (!document.hidden && !gateEl.classList.contains('hidden')) login(); });
loadBoard();
if (params.get('name') && !inTelegram) login();

// ---------- интерполяция ----------

function view() {
  if (snaps.length < 2) return null;
  const t = performance.now() - INTERP;
  let a = snaps[0], b = snaps[1];
  for (let i = 0; i < snaps.length - 1; i++) {
    if (snaps[i + 1].at >= t) { a = snaps[i]; b = snaps[i + 1]; break; }
    a = snaps[i]; b = snaps[i + 1];
  }
  const k = Math.max(0, Math.min(1, (t - a.at) / (b.at - a.at || 1)));
  const lerp = (x, y) => x + (y - x) * k;
  const players = b.p.map((pb) => {
    const pa = a.pm.get(pb[0]) || pb;
    return { id: pb[0], x: lerp(pa[1], pb[1]), y: lerp(pa[2], pb[2]), r: lerp(pa[3], pb[3]), carry: pb[4], score: pb[5], frozen: pb[6], cd: pb[7] };
  });
  let ang = b.d[2] - a.d[2];
  while (ang > Math.PI) ang -= Math.PI * 2;
  while (ang < -Math.PI) ang += Math.PI * 2;
  const dario = { x: lerp(a.d[0], b.d[0]), y: lerp(a.d[1], b.d[1]), angle: a.d[2] + ang * k, chase: b.d[3], speech: b.d[4] };
  return { ...last, players, dario };
}

// ---------- отрисовка ----------

function resize() {
  const dpr = Math.min(devicePixelRatio || 1, 2);
  cv.width = innerWidth * dpr;
  cv.height = innerHeight * dpr;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
}
addEventListener('resize', resize);
resize();

function frame() {
  requestAnimationFrame(frame);
  const now = performance.now();
  ctx.fillStyle = C.ink;
  ctx.fillRect(0, 0, innerWidth, innerHeight);
  const v = view();
  if (!map || !v) {
    if (session) drawStatus('Подключаемся к дата-центру…');
    return;
  }
  const me = v.players.find((p) => p.id === myId);
  // по короткой стороне экрана видно ~540 единиц карты: на телефоне клетки и подписи читаются
  const scale = Math.max(0.6, Math.min(1.4, Math.min(innerWidth, innerHeight) / 540));
  if (me) {
    if (!cam.init) { cam = { x: me.x, y: me.y, init: true }; }
    cam.x += (me.x - cam.x) * 0.15;
    cam.y += (me.y - cam.y) * 0.15;
    // не показываем пустоту за краем карты, кроме полос под верхней панелью и кнопками внизу:
    // иначе игрок в угловом гараже прячется под счётом и таймером
    const hw = innerWidth / 2 / scale, hh = innerHeight / 2 / scale;
    const padTop = 120 / scale, padBottom = (document.body.classList.contains('touch') ? 130 : 40) / scale;
    cam.x = hw * 2 >= map.W ? map.W / 2 : Math.max(hw, Math.min(map.W - hw, cam.x));
    cam.y = Math.max(hh - padTop, Math.min(map.H - hh + padBottom, cam.y));
    meScreen = { x: innerWidth / 2 + (me.x - cam.x) * scale, y: innerHeight / 2 + (me.y - cam.y) * scale };
  }
  ctx.save();
  ctx.translate(innerWidth / 2, innerHeight / 2);
  ctx.scale(scale, scale);
  ctx.translate(-cam.x, -cam.y);
  drawWorld(now);
  drawTokens(v.k, now);
  drawFx(now);
  for (const p of [...v.players].sort((a, b) => (a.id === myId) - (b.id === myId) || a.r - b.r)) drawPlayer(p, p.id === myId, now);
  drawDario(v.dario, now);
  ctx.restore();
  drawPointers(v, me, scale);
  drawHud(v, me, now);
  if (joy) drawJoystick();
  else if (document.body.classList.contains('touch') && !touchUsed && v.phase === 'play') drawTouchHint(now);
  if (!online) drawStatus('Связь пропала, переподключаемся…');
}

function drawWorld(now) {
  // пол-плитка
  ctx.fillStyle = C.floor;
  ctx.fillRect(0, 0, map.W, map.H);
  ctx.strokeStyle = C.tile;
  ctx.lineWidth = 2;
  ctx.beginPath();
  for (let x = 0; x <= map.W; x += 80) { ctx.moveTo(x, 0); ctx.lineTo(x, map.H); }
  for (let y = 0; y <= map.H; y += 80) { ctx.moveTo(0, y); ctx.lineTo(map.W, y); }
  ctx.stroke();

  // хранилище
  const V = map.vault;
  ctx.fillStyle = 'rgba(255,212,59,0.07)';
  ctx.fillRect(V.x, V.y, V.w, V.h);
  ctx.save();
  ctx.fillStyle = 'rgba(255,212,59,0.16)';
  ctx.font = '700 44px Oswald, sans-serif';
  ctx.textAlign = 'center';
  ctx.fillText('ХРАНИЛИЩЕ', V.x + V.w / 2, V.y + V.h / 2 - 6);
  ctx.font = '700 44px Oswald, sans-serif';
  ctx.fillText('ТОКЕНОВ', V.x + V.w / 2, V.y + V.h / 2 + 40);
  ctx.restore();

  // гаражи
  for (const g of map.garages) {
    ctx.save();
    ctx.fillStyle = 'rgba(255,212,59,0.08)';
    ctx.beginPath(); ctx.arc(g.x, g.y, g.r, 0, Math.PI * 2); ctx.fill();
    ctx.setLineDash([16, 12]);
    ctx.lineDashOffset = -now / 40;
    ctx.strokeStyle = C.yellow;
    ctx.lineWidth = 4;
    ctx.stroke();
    ctx.fillStyle = C.yellow;
    ctx.font = '700 30px Oswald, sans-serif';
    ctx.textAlign = 'center';
    ctx.fillText('ГАРАЖ', g.x, g.y + 4);
    ctx.font = '500 16px "JetBrains Mono", monospace';
    ctx.fillStyle = 'rgba(255,212,59,0.7)';
    ctx.fillText('сдать токены', g.x, g.y + 30);
    ctx.restore();
  }

  // стены и стойки
  for (const w of map.walls) {
    if (w.kind === 'wall') {
      ctx.fillStyle = C.wall;
      ctx.fillRect(w.x, w.y, w.w, w.h);
      ctx.fillStyle = 'rgba(255,212,59,0.5)';
      // жёлто-чёрная разметка по краю
      const horiz = w.w > w.h;
      for (let i = 0; i < (horiz ? w.w : w.h); i += 28) {
        if (horiz) ctx.fillRect(w.x + i, w.y + w.h / 2 - 3, 14, 6);
        else ctx.fillRect(w.x + w.w / 2 - 3, w.y + i, 6, 14);
      }
    } else {
      ctx.fillStyle = '#0f0f12';
      ctx.fillRect(w.x + 4, w.y + 6, w.w, w.h);
      ctx.fillStyle = C.rack;
      ctx.fillRect(w.x, w.y, w.w, w.h);
      ctx.strokeStyle = '#34343c';
      ctx.lineWidth = 2;
      ctx.strokeRect(w.x + 1, w.y + 1, w.w - 2, w.h - 2);
      // мигающие диоды
      const horiz = w.w > w.h;
      const n = Math.floor((horiz ? w.w : w.h) / 14);
      for (let i = 1; i < n; i++) {
        const seed = (w.x * 7 + w.y * 13 + i * 31) % 97;
        const on = Math.sin(now / (180 + seed * 9) + seed) > 0.2;
        ctx.fillStyle = on ? (seed % 5 === 0 ? C.yellow : '#4ade80') : '#2f3a31';
        if (horiz) ctx.fillRect(w.x + i * 14, w.y + w.h / 2 - 2, 4, 4);
        else ctx.fillRect(w.x + w.w / 2 - 2, w.y + i * 14, 4, 4);
      }
    }
  }
}

function drawTokens(k, now) {
  if (!k) return;
  for (let i = 0; i < k.length; i += 2) {
    const x = k[i], y = k[i + 1] + Math.sin(now / 300 + x * 0.05) * 2;
    ctx.fillStyle = '#b8901a';
    ctx.beginPath(); ctx.arc(x, y + 2, 9, 0, Math.PI * 2); ctx.fill();
    ctx.fillStyle = C.yellow;
    ctx.beginPath(); ctx.arc(x, y, 9, 0, Math.PI * 2); ctx.fill();
    ctx.fillStyle = '#7a5d00';
    ctx.font = '700 11px "JetBrains Mono", monospace';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText('T', x, y + 1);
  }
  ctx.textBaseline = 'alphabetic';
}

function drawFx(now) {
  for (let i = fx.length - 1; i >= 0; i--) {
    const f = fx[i], t = (now - f.at) / 450;
    if (t > 1) { fx.splice(i, 1); continue; }
    ctx.save();
    ctx.globalAlpha = 1 - t;
    if (f.kind === 'shove') {
      ctx.strokeStyle = C.paper;
      ctx.lineWidth = 6;
      ctx.beginPath(); ctx.arc(f.x, f.y, f.r + 10 + t * 60, 0, Math.PI * 2); ctx.stroke();
    } else {
      ctx.fillStyle = C.yellow;
      ctx.font = '700 34px Oswald, sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText(`+${f.n}`, f.x, f.y - f.r - 20 - t * 50);
    }
    ctx.restore();
  }
}

function initials(name) {
  return name.split(/\s+/).map((s) => s[0]).join('').slice(0, 2).toUpperCase();
}

function drawPlayer(p, isMe, now) {
  const info = roster.get(p.id) || { name: '?', hue: 0 };
  const frozen = p.frozen > 0;
  ctx.save();
  // тень
  ctx.fillStyle = 'rgba(0,0,0,0.35)';
  ctx.beginPath(); ctx.ellipse(p.x + 3, p.y + p.r * 0.5, p.r, p.r * 0.55, 0, 0, Math.PI * 2); ctx.fill();
  // тело
  const img = info.avatar && avatars.get(info.avatar);
  const logo = info.logo && avatars.get(info.logo);
  ctx.beginPath(); ctx.arc(p.x, p.y, p.r, 0, Math.PI * 2);
  if (logo && logo.complete && logo.naturalWidth) {
    // бот: логотип компании на её фирменном цвете
    ctx.fillStyle = frozen ? '#55555c' : info.color;
    ctx.fill();
    const s = p.r * 1.15;
    ctx.globalAlpha = frozen ? 0.5 : 1;
    ctx.drawImage(logo, p.x - s / 2, p.y - s / 2, s, s);
    ctx.globalAlpha = 1;
  } else if (img && img.complete && img.naturalWidth) {
    ctx.save(); ctx.clip();
    ctx.drawImage(img, p.x - p.r, p.y - p.r, p.r * 2, p.r * 2);
    ctx.restore();
  } else {
    ctx.fillStyle = frozen ? '#55555c' : `hsl(${info.hue} 70% 58%)`;
    ctx.fill();
    ctx.fillStyle = 'rgba(23,23,26,0.85)';
    ctx.font = `800 ${Math.round(p.r * 0.8)}px Inter, sans-serif`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(initials(info.name), p.x, p.y + 1);
    ctx.textBaseline = 'alphabetic';
  }
  ctx.lineWidth = isMe ? 5 : 3;
  ctx.strokeStyle = isMe ? C.paper : 'rgba(0,0,0,0.5)';
  ctx.beginPath(); ctx.arc(p.x, p.y, p.r, 0, Math.PI * 2); ctx.stroke();
  // мешок токенов на плече
  if (p.carry > 0) {
    const br = 8 + Math.min(p.carry, 30) * 0.45;
    ctx.fillStyle = '#c99a18';
    ctx.beginPath(); ctx.arc(p.x + p.r * 0.75, p.y - p.r * 0.55, br, 0, Math.PI * 2); ctx.fill();
    ctx.fillStyle = C.ink;
    ctx.font = `700 ${Math.round(br * 1.05)}px "JetBrains Mono", monospace`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(p.carry, p.x + p.r * 0.75, p.y - p.r * 0.55 + 1);
    ctx.textBaseline = 'alphabetic';
  }
  // имя
  ctx.font = `${isMe ? 800 : 600} 17px Inter, sans-serif`;
  ctx.textAlign = 'center';
  ctx.lineWidth = 4;
  ctx.strokeStyle = 'rgba(23,23,26,0.9)';
  const label = info.bot ? `${info.name} 🤖` : info.name;
  ctx.strokeText(label, p.x, p.y - p.r - 10);
  ctx.fillStyle = isMe ? C.yellow : C.paper;
  ctx.fillText(label, p.x, p.y - p.r - 10);
  // заморозка: 429
  if (frozen) {
    ctx.fillStyle = 'rgba(255,90,78,0.92)';
    const w = 96, h = 30;
    ctx.beginPath(); ctx.roundRect(p.x - w / 2, p.y + p.r + 6, w, h, 8); ctx.fill();
    ctx.fillStyle = C.paper;
    ctx.font = '700 17px "JetBrains Mono", monospace';
    ctx.fillText(`429 · ${p.frozen}с`, p.x, p.y + p.r + 27);
  }
  ctx.restore();
}

function drawDario(d, now) {
  ctx.save();
  // конус зрения
  const R = 380, half = 0.9;
  const grad = ctx.createRadialGradient(d.x, d.y, 20, d.x, d.y, R);
  const col = d.chase ? '255,90,78' : '255,212,59';
  grad.addColorStop(0, `rgba(${col},${d.chase ? 0.32 : 0.2})`);
  grad.addColorStop(1, `rgba(${col},0)`);
  ctx.fillStyle = grad;
  ctx.beginPath();
  ctx.moveTo(d.x, d.y);
  ctx.arc(d.x, d.y, R, d.angle - half, d.angle + half);
  ctx.closePath();
  ctx.fill();

  const r = 36;
  const bob = Math.sin(now / 120) * (d.chase ? 3 : 1.5);
  const x = d.x, y = d.y + bob;
  ctx.fillStyle = 'rgba(0,0,0,0.4)';
  ctx.beginPath(); ctx.ellipse(x + 3, d.y + r * 0.9, r * 1.1, r * 0.45, 0, 0, Math.PI * 2); ctx.fill();
  if (d.chase) {
    // в погоне: красное свечение и лёгкая тряска
    ctx.fillStyle = 'rgba(255,90,78,0.28)';
    ctx.beginPath(); ctx.arc(x, y, r * 1.45, 0, Math.PI * 2); ctx.fill();
  }
  if (darioImg.complete && darioImg.naturalWidth) {
    const s = r * 3.2;
    const shake = d.chase ? Math.sin(now / 45) * 0.06 : 0;
    ctx.save();
    ctx.translate(x, y - 6);
    ctx.rotate(shake);
    if (Math.cos(d.angle) < -0.2) ctx.scale(-1, 1); // смотрит туда, куда идёт
    ctx.drawImage(darioImg, -s / 2, -s / 2, s, s);
    ctx.restore();
  } else {
    ctx.fillStyle = '#f0c6a0';
    ctx.beginPath(); ctx.arc(x, y, r, 0, Math.PI * 2); ctx.fill();
  }
  // подпись
  ctx.font = '700 18px Oswald, sans-serif';
  ctx.textAlign = 'center';
  ctx.lineWidth = 4;
  ctx.strokeStyle = C.ink;
  ctx.strokeText('ДАРИО', x, y + r + 34);
  ctx.fillStyle = d.chase ? C.red : C.paper;
  ctx.fillText('ДАРИО', x, y + r + 34);
  if (d.chase) {
    ctx.font = '700 40px Oswald, sans-serif';
    ctx.fillStyle = C.red;
    ctx.fillText('!', x, y - r - 30);
  }
  if (d.speech) drawBubble(d.speech, x, y - r - (d.chase ? 74 : 34));
  ctx.restore();
}

function drawBubble(text, x, y) {
  ctx.font = '600 18px Inter, sans-serif';
  const words = text.split(' ');
  const lines = [];
  let line = '';
  for (const w of words) {
    const t = line ? `${line} ${w}` : w;
    if (ctx.measureText(t).width > 230 && line) { lines.push(line); line = w; } else line = t;
  }
  lines.push(line);
  const w = Math.max(...lines.map((l) => ctx.measureText(l).width)) + 28;
  const h = lines.length * 23 + 18;
  ctx.fillStyle = C.paper;
  ctx.beginPath(); ctx.roundRect(x - w / 2, y - h, w, h, 12); ctx.fill();
  ctx.beginPath(); ctx.moveTo(x - 9, y - 1); ctx.lineTo(x + 9, y - 1); ctx.lineTo(x, y + 11); ctx.fill();
  ctx.fillStyle = C.ink;
  ctx.textAlign = 'center';
  lines.forEach((l, i) => ctx.fillText(l, x, y - h + 29 + i * 23));
}

// стрелки к гаражу и к Дарио, если они за краем экрана
function drawPointers(v, me, scale) {
  if (!me) return;
  const toScreen = (p) => ({ x: innerWidth / 2 + (p.x - cam.x) * scale, y: innerHeight / 2 + (p.y - cam.y) * scale });
  const arrow = (target, color, label) => {
    const s = toScreen(target);
    const m = 46;
    if (s.x > m && s.x < innerWidth - m && s.y > m + 40 && s.y < innerHeight - m) return;
    const cx = innerWidth / 2, cy = innerHeight / 2;
    const a = Math.atan2(s.y - cy, s.x - cx);
    const kx = (innerWidth / 2 - m) / Math.abs(Math.cos(a) || 1e-6), ky = (innerHeight / 2 - m) / Math.abs(Math.sin(a) || 1e-6);
    const k = Math.min(kx, ky);
    const x = cx + Math.cos(a) * k, y = cy + Math.sin(a) * k;
    ctx.save();
    ctx.translate(x, y);
    ctx.fillStyle = color;
    ctx.font = '700 13px Oswald, sans-serif';
    ctx.textAlign = 'center';
    ctx.fillText(label, 0, -20);
    ctx.rotate(a);
    ctx.beginPath(); ctx.moveTo(14, 0); ctx.lineTo(-8, -10); ctx.lineTo(-8, 10); ctx.closePath(); ctx.fill();
    ctx.restore();
  };
  if (me.carry > 0) {
    const g = map.garages.reduce((a, b) => (Math.hypot(a.x - me.x, a.y - me.y) < Math.hypot(b.x - me.x, b.y - me.y) ? a : b));
    arrow(g, C.yellow, 'ГАРАЖ');
  }
  if (v.dario.chase) arrow(v.dario, C.red, 'ДАРИО');
}

function drawHud(v, me, now) {
  const top = 14 + (tgApp?.safeAreaInset?.top || 0) + (tgApp?.contentSafeAreaInset?.top || 0);
  ctx.save();
  const shade = ctx.createLinearGradient(0, 0, 0, 110);
  shade.addColorStop(0, 'rgba(23,23,26,0.85)');
  shade.addColorStop(1, 'rgba(23,23,26,0)');
  ctx.fillStyle = shade;
  ctx.fillRect(0, 0, innerWidth, 110);
  ctx.textBaseline = 'top';
  // таймер
  const m = Math.floor(v.left / 60), s = String(v.left % 60).padStart(2, '0');
  ctx.font = '700 30px Oswald, sans-serif';
  ctx.textAlign = 'center';
  ctx.fillStyle = v.left <= 10 ? C.red : C.paper;
  ctx.fillText(`${m}:${s}`, innerWidth / 2, top);
  if (v.max) {
    ctx.font = '700 13px "JetBrains Mono", monospace';
    ctx.fillStyle = C.red;
    ctx.fillText('РЕЖИМ MAX', innerWidth / 2, top + 36);
  }
  // мой счёт
  if (me) {
    ctx.textAlign = 'left';
    ctx.font = '500 12px "JetBrains Mono", monospace';
    ctx.fillStyle = C.dim;
    ctx.fillText('ВЫНЕСЕНО', 16, top);
    ctx.font = '700 34px Oswald, sans-serif';
    ctx.fillStyle = C.yellow;
    ctx.fillText(me.score, 16, top + 14);
    ctx.font = '500 12px "JetBrains Mono", monospace';
    ctx.fillStyle = C.dim;
    ctx.fillText(`в мешке ${me.carry}/30`, 16, top + 54);
  }
  // таблица
  const list = [...v.players].sort((a, b) => b.score - a.score).slice(0, 5);
  ctx.textAlign = 'right';
  list.forEach((p, i) => {
    const info = roster.get(p.id) || { name: '?' };
    ctx.font = `${p.id === myId ? 800 : 500} 14px Inter, sans-serif`;
    ctx.fillStyle = p.id === myId ? C.yellow : C.paper;
    const name = info.name.length > 11 ? info.name.slice(0, 10) + '…' : info.name;
    ctx.fillText(`${i + 1}. ${name}  ${p.score}`, innerWidth - 16, top + i * 20);
  });
  // лента событий
  ctx.textAlign = 'left';
  ctx.textBaseline = 'alphabetic';
  const feedBottom = innerHeight - (document.body.classList.contains('touch') ? 150 : 24);
  // пока на экране «429», лента событий не нужна и мешает надписи
  if (now - caughtAt > 4000) feed.filter((f) => now - f.at < 6000).slice(-4).reverse().forEach((f, i) => {
    ctx.globalAlpha = Math.min(1, (6000 - (now - f.at)) / 800);
    ctx.font = '500 14px Inter, sans-serif';
    ctx.lineWidth = 4;
    ctx.strokeStyle = C.ink;
    ctx.strokeText(f.text, 16, feedBottom - i * 20);
    ctx.fillStyle = C.paper;
    ctx.fillText(f.text, 16, feedBottom - i * 20);
  });
  ctx.globalAlpha = 1;
  // баннер
  if (banners.length) {
    const b = banners[0];
    b.at ??= now;
    const t = now - b.at;
    if (t > 2600) banners.shift();
    else {
      ctx.globalAlpha = Math.min(1, t / 200, (2600 - t) / 300);
      ctx.font = `700 ${Math.min(28, innerWidth / 15)}px Oswald, sans-serif`;
      const w = Math.min(ctx.measureText(b.text).width + 40, innerWidth - 24);
      const by = top + 112;
      ctx.fillStyle = C.yellow;
      ctx.beginPath(); ctx.roundRect(innerWidth / 2 - w / 2, by, w, 46, 10); ctx.fill();
      ctx.fillStyle = C.ink;
      ctx.textAlign = 'center';
      ctx.fillText(b.text, innerWidth / 2, by + 33, w - 24);
      ctx.globalAlpha = 1;
    }
  }
  // меня поймали
  const ct = now - caughtAt;
  if (ct < 4000) {
    ctx.fillStyle = `rgba(255,90,78,${Math.max(0, 0.35 - ct / 1500)})`;
    ctx.fillRect(0, 0, innerWidth, innerHeight);
    ctx.globalAlpha = Math.min(1, (4000 - ct) / 400);
    ctx.textAlign = 'center';
    ctx.font = `700 ${Math.min(64, innerWidth / 7)}px Oswald, sans-serif`;
    ctx.fillStyle = C.red;
    ctx.lineWidth = 6;
    ctx.strokeStyle = C.ink;
    const oy = innerHeight * 0.74;
    ctx.strokeText('429 TOO MANY REQUESTS', innerWidth / 2, oy, innerWidth - 32);
    ctx.fillText('429 TOO MANY REQUESTS', innerWidth / 2, oy, innerWidth - 32);
    ctx.font = `600 ${Math.min(20, innerWidth / 20)}px Inter, sans-serif`;
    ctx.fillStyle = C.paper;
    ctx.strokeText('Токены отобраны. Ждём 4 секунды, а не 5 часов', innerWidth / 2, oy + 34, innerWidth - 32);
    ctx.fillText('Токены отобраны. Ждём 4 секунды, а не 5 часов', innerWidth / 2, oy + 34, innerWidth - 32);
    ctx.globalAlpha = 1;
  }
  // итоги раунда
  if (v.phase === 'results' && results) drawResults();
  shareEndBtn.classList.toggle('hidden', !(v.phase === 'results' && results && session?.shareUrl));
  document.body.classList.toggle('results', v.phase === 'results');
  // кулдаун толчка
  if (me) {
    shoveBtn.classList.toggle('cd', me.cd > 0);
    shoveBtn.style.setProperty('--cd', Math.min(1, me.cd / 2).toFixed(2));
  }
  ctx.restore();
}

function drawResults() {
  ctx.fillStyle = 'rgba(23,23,26,0.88)';
  ctx.fillRect(0, 0, innerWidth, innerHeight);
  ctx.textAlign = 'center';
  ctx.textBaseline = 'alphabetic';
  const cx = innerWidth / 2;
  let y = Math.max(80, innerHeight * 0.18);
  ctx.font = `700 ${Math.min(44, innerWidth / 9)}px Oswald, sans-serif`;
  ctx.fillStyle = C.yellow;
  ctx.fillText('РАУНД ОКОНЧЕН', cx, y);
  y += 24;
  ctx.font = '500 14px "JetBrains Mono", monospace';
  ctx.fillStyle = C.dim;
  ctx.fillText('сколько токенов вынесли у Дарио', cx, y);
  y += 40;
  const half = Math.min(170, innerWidth / 2 - 24);
  const size = innerWidth < 360 ? 17 : 20;
  results.slice(0, 8).forEach((r, i) => {
    const mine = r.id === myId;
    ctx.font = `${mine || i === 0 ? 800 : 500} ${size}px Inter, sans-serif`;
    ctx.fillStyle = mine ? C.yellow : C.paper;
    ctx.textAlign = 'right';
    ctx.fillText(r.score, cx + half, y);
    const scoreW = ctx.measureText(String(r.score)).width + 14;
    ctx.textAlign = 'left';
    ctx.fillText(fit(`${i === 0 ? '👑' : `${i + 1}.`}  ${r.name}${r.bot ? ' 🤖' : ''}`, half * 2 - scoreW), cx - half, y);
    y += size + 12;
  });
  if (board?.me) {
    y += 12;
    ctx.textAlign = 'center';
    ctx.font = '500 15px "JetBrains Mono", monospace';
    ctx.fillStyle = C.yellow;
    ctx.fillText(`твой рекорд сегодня: ${board.me.best} · место ${board.me.place}`, cx, y);
  }
  if (last?.next) {
    y += 34;
    ctx.textAlign = 'center';
    ctx.font = '600 16px Inter, sans-serif';
    ctx.fillStyle = C.paper;
    ctx.fillText(`Следующий раунд через ${last.next}`, cx, y);
  }
}

// обрезает строку с многоточием под ширину (шрифт уже выставлен)
function fit(text, maxW) {
  if (ctx.measureText(text).width <= maxW) return text;
  while (text.length > 1 && ctx.measureText(`${text}…`).width > maxW) text = text.slice(0, -1);
  return `${text}…`;
}

function drawStatus(text) {
  ctx.save();
  ctx.fillStyle = 'rgba(23,23,26,0.75)';
  ctx.fillRect(0, 0, innerWidth, innerHeight);
  ctx.fillStyle = C.paper;
  ctx.font = '600 16px Inter, sans-serif';
  ctx.textAlign = 'center';
  ctx.fillText(text, innerWidth / 2, innerHeight / 2);
  ctx.restore();
}

function drawTouchHint(now) {
  const x = Math.min(110, innerWidth * 0.3), y = innerHeight - 300;
  const t = (now % 1600) / 1600;
  ctx.save();
  ctx.globalAlpha = 0.9;
  ctx.strokeStyle = 'rgba(244,239,230,0.35)';
  ctx.lineWidth = 3;
  ctx.beginPath(); ctx.arc(x, y, 44, 0, Math.PI * 2); ctx.stroke();
  ctx.fillStyle = 'rgba(255,212,59,0.75)';
  ctx.beginPath(); ctx.arc(x + Math.cos(t * Math.PI * 2) * 26, y + Math.sin(t * Math.PI * 2) * 26, 18, 0, Math.PI * 2); ctx.fill();
  ctx.fillStyle = C.paper;
  ctx.font = '600 14px Inter, sans-serif';
  ctx.textAlign = 'center';
  ctx.fillText('Веди пальцем по экрану', x + 20, y - 62);
  ctx.restore();
}

function drawJoystick() {
  ctx.save();
  ctx.strokeStyle = 'rgba(244,239,230,0.35)';
  ctx.lineWidth = 3;
  ctx.beginPath(); ctx.arc(joy.x0, joy.y0, 50, 0, Math.PI * 2); ctx.stroke();
  const jx = joy.x - joy.x0, jy = joy.y - joy.y0, len = Math.hypot(jx, jy), k = len > 50 ? 50 / len : 1;
  ctx.fillStyle = 'rgba(255,212,59,0.7)';
  ctx.beginPath(); ctx.arc(joy.x0 + jx * k, joy.y0 + jy * k, 22, 0, Math.PI * 2); ctx.fill();
  ctx.restore();
}

requestAnimationFrame(frame);
