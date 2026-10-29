// HTTP: статика, вход через Telegram, таблица рекордов, аватарки. WebSocket: игра.

import http from 'node:http';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { WebSocketServer } from 'ws';
import { Game, TICK } from './game.js';
import { W, H, WALLS, GARAGES, VAULT } from './map.js';
import { Telegram, displayName } from './telegram.js';
import { Db } from './db.js';
import { startBot } from './bot.js';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const PUBLIC = path.join(ROOT, 'public');
const env = process.env;
const PORT = Number(env.PORT) || 3000;
const BOT_TOKEN = env.BOT_TOKEN || '';
const TG = Boolean(BOT_TOKEN);
// Вход из обычного браузера по имени — только для разработки. В проде (NODE_ENV=production) без токена бота никто не войдёт.
const DEV = (!TG && env.NODE_ENV !== 'production') || env.DEV === '1';
const CHANNEL = env.CHANNEL || '@antonkulakovcom';
const CHANNEL_URL = `https://t.me/${CHANNEL.replace('@', '')}`;
// Вход только для подписчиков канала — по флагу. По умолчанию играть может любой из Telegram.
const REQUIRE_SUB = env.REQUIRE_SUBSCRIPTION === '1';
const BOT_USERNAME = env.BOT_USERNAME || '';
const APP_SHORT_NAME = env.APP_SHORT_NAME || '';
const DATA_DIR = env.DATA_DIR || path.join(ROOT, 'data');
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png' };

const tg = new Telegram({ token: BOT_TOKEN || 'dev', api: env.TELEGRAM_API || undefined, channel: CHANNEL, dataDir: DATA_DIR });
const db = new Db(DATA_DIR);

const game = new Game({ onRoundEnd: ({ results }) => db.saveRound(results) });
game.fillBots();

function shareUrl(tgId) {
  if (!BOT_USERNAME) return '';
  return APP_SHORT_NAME
    ? `https://t.me/${BOT_USERNAME}/${APP_SHORT_NAME}?startapp=ref_${tgId}`
    : `https://t.me/${BOT_USERNAME}?start=ref_${tgId}`;
}

// ---------- HTTP ----------

function json(res, status, body) {
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' }).end(JSON.stringify(body));
}

async function readBody(req, limit = 16_384) {
  let size = 0;
  const chunks = [];
  for await (const c of req) {
    size += c.length;
    if (size > limit) throw new Error('too large');
    chunks.push(c);
  }
  return JSON.parse(Buffer.concat(chunks).toString() || '{}');
}

async function auth(req, res) {
  let body;
  try { body = await readBody(req); } catch { return json(res, 400, { error: 'bad-request' }); }
  const common = { channelUrl: CHANNEL_URL, channel: CHANNEL };

  if (body.initData && TG) {
    const v = tg.validateInitData(body.initData);
    if (!v) return json(res, 401, { error: 'bad-init-data' });
    const u = v.user;
    const player = { id: `tg${u.id}`, tgId: u.id, name: displayName(u), avatar: `avatar/${u.id}.jpg` };
    const ref = (v.startParam || String(body.ref || '')).slice(0, 64);
    db.seen({ ...player, username: u.username, ref });
    if (REQUIRE_SUB) {
      const sub = await tg.isSubscribed(u.id);
      if (sub === null) return json(res, 503, { error: 'check-failed' });
      if (!sub) return json(res, 200, { ...common, subscribed: false });
    }
    return json(res, 200, { ...common, subscribed: true, token: tg.signSession(player), player, shareUrl: shareUrl(u.id) });
  }

  if (DEV && body.name) {
    const name = String(body.name).trim().slice(0, 20) || 'Аноним';
    const player = { id: `dev_${Buffer.from(name).toString('base64url').slice(0, 24)}`, name, avatar: '' };
    db.seen(player);
    return json(res, 200, { ...common, subscribed: true, token: tg.signSession(player), player, shareUrl: '', dev: true });
  }

  return json(res, 403, { error: 'open-in-telegram', botUrl: BOT_USERNAME ? `https://t.me/${BOT_USERNAME}` : '' });
}

async function avatar(res, tgId) {
  if (!TG || !db.knownTgUser(tgId)) return res.writeHead(404).end();
  try {
    const buf = await tg.avatar(tgId);
    if (!buf) return res.writeHead(404).end();
    res.writeHead(200, { 'content-type': 'image/jpeg', 'cache-control': 'public, max-age=86400' }).end(buf);
  } catch (e) {
    console.error('avatar:', e.message);
    res.writeHead(404).end();
  }
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x');
  if (url.pathname === '/api/health') return json(res, 200, { ok: true, players: sockets.size });
  if (req.method === 'POST' && url.pathname === '/api/auth') return auth(req, res);
  if (url.pathname === '/api/leaderboard') {
    const me = tg.verifySession((req.headers.authorization || '').replace('Bearer ', ''));
    return json(res, 200, db.leaderboard(me?.id));
  }
  const av = url.pathname.match(/^\/avatar\/(\d{1,15})\.jpg$/);
  if (av) return avatar(res, Number(av[1]));

  const file = path.normalize(path.join(PUBLIC, url.pathname === '/' ? 'index.html' : url.pathname));
  if (!file.startsWith(PUBLIC)) return res.writeHead(403).end();
  try {
    const body = await readFile(file);
    res.writeHead(200, { 'content-type': TYPES[path.extname(file)] || 'application/octet-stream', 'cache-control': 'no-cache' }).end(body);
  } catch {
    res.writeHead(404).end('not found');
  }
});

// ---------- WebSocket ----------

const wss = new WebSocketServer({ server, path: '/ws' });
const sockets = new Map(); // id -> ws

wss.on('connection', async (ws, req) => {
  const session = tg.verifySession(new URL(req.url, 'http://x').searchParams.get('token'));
  if (!session) return ws.close(4001, 'no session');
  // сессию выдали только подписчику; если Telegram сейчас не отвечает, не выгоняем его
  if (REQUIRE_SUB && session.tgId && (await tg.isSubscribed(session.tgId)) === false) return ws.close(4003, 'not subscribed');
  if (ws.readyState !== 1) return;

  const id = session.id;
  if (sockets.has(id)) sockets.get(id).close(4000, 'opened elsewhere');
  game.addPlayer({ id, name: session.name, avatar: session.avatar });
  sockets.set(id, ws);
  game.fillBots();
  ws.send(JSON.stringify({ t: 'hello', id, map: { W, H, walls: WALLS, garages: GARAGES, vault: VAULT } }));

  ws.on('message', (raw) => {
    let m;
    try { m = JSON.parse(raw); } catch { return; }
    if (m.t === 'in') game.setInput(id, +m.dx || 0, +m.dy || 0);
    else if (m.t === 'shove') game.shove(id);
  });
  ws.on('close', () => {
    if (sockets.get(id) !== ws) return;
    sockets.delete(id);
    game.removePlayer(id);
    game.fillBots();
  });
});

let tick = 0;
let sentRoster = -1;
setInterval(() => {
  game.step();
  if (++tick % 2) return; // снапшот 15 раз в секунду
  const msgs = [];
  if (sentRoster !== game.rosterVersion) {
    sentRoster = game.rosterVersion;
    msgs.push(JSON.stringify({ t: 'roster', players: game.roster() }));
  }
  const events = game.drainEvents();
  if (events.length) msgs.push(JSON.stringify({ t: 'ev', events }));
  msgs.push(JSON.stringify(game.snapshot()));
  for (const ws of sockets.values()) {
    if (ws.readyState !== 1) continue;
    for (const m of msgs) ws.send(m);
  }
}, TICK * 1000);

server.listen(PORT, () => {
  console.log(`Укради токены у Дарио: http://localhost:${PORT}  (telegram: ${TG ? 'on' : 'off'}, подписка: ${REQUIRE_SUB ? 'нужна' : 'не нужна'}, dev login: ${DEV ? 'on' : 'off'})`);
  if (TG && env.WEBAPP_URL && env.NO_BOT !== '1') startBot(tg, { webAppUrl: env.WEBAPP_URL, channelUrl: CHANNEL_URL });
});
