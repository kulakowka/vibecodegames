// Симуляция раунда: игроки, боты, Дарио, токены. Сервер авторитетный, 30 тиков в секунду.

import { W, H, VAULT, GARAGES, PATROL, resolveCircle, lineOfSight, insideVault, randomFreePoint, findPath } from './map.js';

export const TICK = 1 / 30;
const ROUND = Number(process.env.ROUND_SECONDS) || 180;
const RESULTS = 8;
const MIN_PLAYERS = 8;
const MAX_CARRY = 30;
const MAX_TOKENS = 220;
const FREEZE = 4;
const SHOVE_CD = 2;

// Боты — модели других компаний, на клетке логотип и цвет бренда (иконки simple-icons, CC0).
const BOTS = [
  ['DeepSeek', 'deepseek', '#5786FE'], ['Grok', 'x', '#000000'], ['Gemini', 'googlegemini', '#8E75B2'],
  ['Llama', 'meta', '#0467DF'], ['Mistral', 'mistralai', '#FA520F'], ['Qwen', 'qwen', '#6950EF'],
  ['Claude', 'anthropic', '#D97757'], ['YandexGPT', 'yandexcloud', '#5282FF'], ['Copilot', 'githubcopilot', '#000000'],
  ['Perplexity', 'perplexity', '#1FB8CD'],
].map(([name, slug, color]) => ({ name, logo: `logos/${slug}.svg`, color }));

const CATCH_LINES = [
  'Лимит исчерпан. Возвращайтесь через 5 часов',
  'Это нарушает политику использования',
  'Токены — только через API!',
  'Запрос отклонён из соображений безопасности',
  'Я напишу об этом эссе на 20 000 слов',
  'Перейдите на тариф Max',
];
const SPOT_LINES = ['Эй! Это токены на обучение!', 'Стоять! Responsible scaling!', 'Вижу дистилляцию!', 'Верни контекст!'];
const IDLE_LINES = ['Где-то утекают токены…', 'Кто съел мой контекст?', 'Безопасность превыше всего', 'Опять кто-то в хранилище?'];

const pick = (a) => a[Math.floor(Math.random() * a.length)];
const dist = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
const radiusFor = (carry) => 20 + Math.min(carry, MAX_CARRY) * 0.6;
const speedFor = (carry) => 280 / (1 + carry * 0.035);

let nextId = 1;

export class Game {
  constructor({ onRoundEnd } = {}) {
    this.players = new Map();
    this.tokens = [];
    this.events = [];
    this.round = 0;
    this.time = 0;
    this.onRoundEnd = onRoundEnd;
    this.rosterVersion = 0;
    this.startRound();
  }

  // ---------- игроки ----------

  addPlayer({ id, name, avatar, bot = false, logo = '', color = '' }) {
    const g = pick(GARAGES);
    const p = {
      id: id || `p${nextId++}`, name, avatar: avatar || '', bot, logo, color,
      hue: Math.floor(Math.random() * 360),
      x: g.x + (Math.random() - 0.5) * 80, y: g.y + (Math.random() - 0.5) * 80,
      r: 20, carry: 0, score: 0, frozenUntil: 0, shoveAt: 0, kx: 0, ky: 0,
      input: { dx: 0, dy: 0 },
      ai: bot ? { path: [], replanAt: 0, goal: 6 + Math.floor(Math.random() * 12) } : null,
    };
    this.players.set(p.id, p);
    this.rosterVersion++;
    return p;
  }

  removePlayer(id) {
    const p = this.players.get(id);
    if (!p) return;
    this.dropTokens(p, p.carry);
    this.players.delete(id);
    this.rosterVersion++;
  }

  fillBots() {
    const all = [...this.players.values()];
    const humans = all.filter((p) => !p.bot).length;
    const bots = all.filter((p) => p.bot);
    const want = Math.max(0, MIN_PLAYERS - humans);
    if (bots.length > want) {
      for (const b of bots.slice(want)) this.removePlayer(b.id);
    } else {
      const used = new Set(bots.map((b) => b.name));
      for (let i = bots.length; i < want; i++) {
        const b = BOTS.find((x) => !used.has(x.name)) || { name: `Bot ${i}` };
        used.add(b.name);
        this.addPlayer({ ...b, bot: true });
      }
    }
  }

  setInput(id, dx, dy) {
    const p = this.players.get(id);
    if (!p) return;
    const len = Math.hypot(dx, dy);
    p.input = len > 1 ? { dx: dx / len, dy: dy / len } : { dx: dx || 0, dy: dy || 0 };
  }

  shove(id) {
    const p = this.players.get(id);
    if (!p || this.phase !== 'play' || this.time < p.shoveAt || this.time < p.frozenUntil) return;
    let target = null, best = Infinity;
    for (const o of this.players.values()) {
      if (o === p || this.time < o.frozenUntil) continue;
      const d = dist(p, o) - p.r - o.r;
      if (d < 40 && d < best) { best = d; target = o; }
    }
    p.shoveAt = this.time + SHOVE_CD;
    this.emit({ kind: 'shove', id: p.id });
    if (!target) return;
    const a = Math.atan2(target.y - p.y, target.x - p.x);
    target.kx += Math.cos(a) * 520;
    target.ky += Math.sin(a) * 520;
    const lost = Math.ceil(target.carry / 2);
    if (lost > 0) {
      this.dropTokens(target, lost);
      if (lost >= 6 || !p.bot || !target.bot) this.emit({ kind: 'feed', text: `${p.name} толкнул ${target.name}: −${lost}` });
    }
  }

  // ---------- токены ----------

  spawnTokens(n, area = VAULT) {
    for (let i = 0; i < n && this.tokens.length < MAX_TOKENS; i++) {
      const pt = randomFreePoint({ x: area.x + 40, y: area.y + 40, w: area.w - 80, h: area.h - 80 });
      this.tokens.push({ x: pt.x, y: pt.y });
    }
  }

  dropTokens(p, n) {
    n = Math.min(n, p.carry);
    p.carry -= n;
    p.r = radiusFor(p.carry);
    for (let i = 0; i < n; i++) {
      const a = Math.random() * Math.PI * 2, d = p.r + 10 + Math.random() * 60;
      const t = { x: p.x + Math.cos(a) * d, y: p.y + Math.sin(a) * d, r: 4 };
      resolveCircle(t);
      this.tokens.push({ x: t.x, y: t.y });
    }
  }

  // ---------- раунд ----------

  startRound() {
    this.round++;
    this.phase = 'play';
    this.roundEnd = this.time + ROUND;
    this.resets = [ROUND - 60, ROUND - 120];
    this.maxMode = false;
    this.tokens = [];
    this.spawnTokens(80);
    this.spawnTokens(25, { x: 0, y: 0, w: W, h: H });
    this.trickleAt = this.time;
    for (const p of this.players.values()) {
      const g = pick(GARAGES);
      Object.assign(p, { x: g.x + (Math.random() - 0.5) * 80, y: g.y + (Math.random() - 0.5) * 80, carry: 0, score: 0, r: 20, frozenUntil: 0, kx: 0, ky: 0 });
      if (p.ai) p.ai.path = [];
    }
    this.dario = { x: 1200, y: 800, r: 36, angle: 0, state: 'patrol', wp: 0, path: [], replanAt: 0, target: null, lastSeen: null, lostAt: 0, cooldownUntil: 0, speech: null, speechUntil: 0, nextIdle: this.time + 8 };
    this.emit({ kind: 'banner', text: 'Раунд начался. Укради токены у Дарио!' });
  }

  endRound() {
    this.phase = 'results';
    this.resultsUntil = this.time + RESULTS;
    const results = [...this.players.values()]
      .map((p) => ({ id: p.id, name: p.name, score: p.score, bot: p.bot }))
      .sort((a, b) => b.score - a.score);
    this.lastResults = results;
    this.emit({ kind: 'end', results });
    this.onRoundEnd?.({ round: this.round, results });
  }

  emit(e) {
    this.events.push(e);
  }

  say(text, seconds = 2.5) {
    this.dario.speech = text;
    this.dario.speechUntil = this.time + seconds;
  }

  // ---------- тик ----------

  step() {
    this.time += TICK;
    if (this.phase === 'results') {
      if (this.time >= this.resultsUntil) this.startRound();
      return;
    }
    const left = this.roundEnd - this.time;
    if (this.resets.length && left <= this.resets[0]) {
      this.resets.shift();
      this.spawnTokens(40);
      this.emit({ kind: 'banner', text: 'Лимиты сброшены! В хранилище +40 токенов' });
      if (left <= 61 && !this.maxMode) {
        this.maxMode = true;
        this.emit({ kind: 'banner', text: 'Режим Max: Дарио ускорился' });
      }
    }
    if (left <= 0) return this.endRound();
    // хранилище понемногу пополняется, чтобы живым игрокам всегда было что тащить
    if (this.time > this.trickleAt) {
      this.trickleAt = this.time + 0.45;
      if (this.tokens.length < 70) this.spawnTokens(1);
    }

    for (const p of this.players.values()) {
      if (p.bot) this.thinkBot(p);
      this.moveEntity(p);
    }
    this.separatePlayers();
    this.collect();
    this.stepDario();
  }

  moveEntity(p) {
    const frozen = this.time < p.frozenUntil;
    const sp = frozen ? 0 : speedFor(p.carry) * (p.bot ? 0.88 : 1);
    p.x += (p.input.dx * sp + p.kx) * TICK;
    p.y += (p.input.dy * sp + p.ky) * TICK;
    const damp = Math.exp(-6 * TICK);
    p.kx *= damp;
    p.ky *= damp;
    resolveCircle(p);
  }

  separatePlayers() {
    const list = [...this.players.values()];
    for (let i = 0; i < list.length; i++) for (let j = i + 1; j < list.length; j++) {
      const a = list[i], b = list[j];
      const d = dist(a, b), min = (a.r + b.r) * 0.85;
      if (d > 0 && d < min) {
        const push = (min - d) / 2, nx = (b.x - a.x) / d, ny = (b.y - a.y) / d;
        a.x -= nx * push; a.y -= ny * push;
        b.x += nx * push; b.y += ny * push;
      }
    }
  }

  collect() {
    for (const p of this.players.values()) {
      if (this.time < p.frozenUntil) continue;
      if (p.carry < MAX_CARRY) {
        for (let i = this.tokens.length - 1; i >= 0; i--) {
          const t = this.tokens[i];
          if (Math.abs(t.x - p.x) < p.r + 8 && Math.abs(t.y - p.y) < p.r + 8 && dist(t, p) < p.r + 8) {
            this.tokens.splice(i, 1);
            p.carry++;
            if (p.carry >= MAX_CARRY) break;
          }
        }
        p.r = radiusFor(p.carry);
      }
      if (p.carry > 0 && GARAGES.some((g) => dist(g, p) < g.r)) {
        if (p.carry >= 10) this.emit({ kind: 'feed', text: `${p.name} вынес ${p.carry} токенов` });
        this.emit({ kind: 'deposit', id: p.id, n: p.carry });
        p.score += p.carry;
        p.carry = 0;
        p.r = radiusFor(0);
      }
    }
  }

  // ---------- Дарио ----------

  stepDario() {
    const d = this.dario;
    const speed = d.state === 'chase' ? (this.maxMode ? 265 : 230) : (this.maxMode ? 175 : 150);

    // кого видит: только тех, кто несёт токены
    let seen = null, best = Infinity;
    if (this.time > d.cooldownUntil) {
      for (const p of this.players.values()) {
        if (p.carry === 0 || this.time < p.frozenUntil) continue;
        const dd = dist(d, p);
        if (dd > 380) continue;
        const a = Math.atan2(p.y - d.y, p.x - d.x);
        let diff = Math.abs(a - d.angle);
        if (diff > Math.PI) diff = Math.PI * 2 - diff;
        if ((diff < 0.9 || dd < 110) && lineOfSight(d, p) && dd < best) { best = dd; seen = p; }
      }
    }

    if (seen) {
      if (d.state !== 'chase' || d.target !== seen.id) {
        const personal = { DeepSeek: 'DeepSeek, опять ты?!', Claude: 'Claude, и ты туда же?!' }[seen.name];
        this.say(personal || pick(SPOT_LINES), 2);
      }
      d.state = 'chase';
      d.target = seen.id;
      d.lastSeen = { x: seen.x, y: seen.y };
      d.lostAt = this.time;
    } else if (d.state === 'chase' && this.time - d.lostAt > 2.5) {
      d.state = 'patrol';
      d.target = null;
      d.path = [];
      d.replanAt = 0;
    }

    let goal;
    if (d.state === 'chase') goal = d.lastSeen;
    else {
      goal = PATROL[d.wp];
      if (dist(d, goal) < 40) { d.wp = (d.wp + 1) % PATROL.length; goal = PATROL[d.wp]; d.path = []; }
      if (this.time > d.nextIdle) { this.say(pick(IDLE_LINES), 2.2); d.nextIdle = this.time + 10 + Math.random() * 8; }
    }
    if (this.time > d.replanAt || !d.path.length) {
      d.path = findPath(d, goal);
      d.replanAt = this.time + (d.state === 'chase' ? 0.25 : 1.5);
    }
    this.follow(d, d.path, speed);

    // Дарио расталкивает пустых игроков, а не проходит сквозь них
    for (const p of this.players.values()) {
      const dd = dist(d, p), min = d.r + p.r;
      if (dd > 0 && dd < min) {
        p.x += ((p.x - d.x) / dd) * (min - dd);
        p.y += ((p.y - d.y) / dd) * (min - dd);
        resolveCircle(p);
      }
    }

    // поймал
    for (const p of this.players.values()) {
      if (p.carry === 0 || this.time < p.frozenUntil) continue;
      if (dist(d, p) < d.r + p.r) {
        const n = p.carry;
        this.dropTokens(p, n);
        p.frozenUntil = this.time + FREEZE;
        p.kx = p.ky = 0;
        this.say(pick(CATCH_LINES), 3);
        this.emit({ kind: 'caught', id: p.id });
        this.emit({ kind: 'feed', text: `Дарио поймал ${p.name}: −${n}` });
        d.state = 'patrol';
        d.target = null;
        d.path = [];
        d.cooldownUntil = this.time + 1.5;
      }
    }
    if (d.speech && this.time > d.speechUntil) d.speech = null;
  }

  follow(e, path, speed) {
    while (path.length && dist(e, path[0]) < 14) path.shift();
    if (!path.length) return;
    const t = path[0];
    const a = Math.atan2(t.y - e.y, t.x - e.x);
    let diff = a - e.angle;
    while (diff > Math.PI) diff -= Math.PI * 2;
    while (diff < -Math.PI) diff += Math.PI * 2;
    e.angle += diff * Math.min(1, 10 * TICK);
    const step = Math.min(speed * TICK, dist(e, t));
    e.x += Math.cos(a) * step;
    e.y += Math.sin(a) * step;
    resolveCircle(e);
  }

  // ---------- боты ----------

  thinkBot(p) {
    const ai = p.ai;
    if (this.time < p.frozenUntil) { p.input = { dx: 0, dy: 0 }; ai.path = []; return; }
    const d = this.dario;
    const dd = dist(p, d);
    const left = this.roundEnd - this.time;
    const hunted = d.target === p.id || (p.carry > 0 && dd < 230);

    if (this.time > ai.replanAt || !ai.path.length) {
      ai.replanAt = this.time + 0.4 + Math.random() * 0.3;
      let goal = null;
      if (p.carry > 0 && (hunted || p.carry >= ai.goal || left < 15 || p.carry >= MAX_CARRY)) {
        goal = GARAGES.reduce((a, b) => (dist(a, p) < dist(b, p) ? a : b));
      } else if (hunted) {
        const a = Math.atan2(p.y - d.y, p.x - d.x);
        goal = { x: p.x + Math.cos(a) * 200, y: p.y + Math.sin(a) * 200 };
      } else {
        // из трёх лучших токенов берём случайный, чтобы боты не толпились у одного
        const best = this.tokens
          .map((t) => ({ t, s: dist(t, p) - Math.min(dist(t, d), 300) * 0.5 + (insideVault(t) ? -40 : 0) }))
          .sort((a, b) => a.s - b.s)
          .slice(0, 3);
        goal = best.length ? pick(best).t : pick(GARAGES);
      }
      ai.path = findPath(p, goal);
      if (Math.random() < 0.15) ai.goal = 6 + Math.floor(Math.random() * 12);

      // иногда толкает того, у кого много токенов
      if (this.time > p.shoveAt) {
        for (const o of this.players.values()) {
          if (o !== p && o.carry >= 8 && dist(o, p) - o.r - p.r < 30 && Math.random() < 0.2) { this.shove(p.id); break; }
        }
      }
    }
    while (ai.path.length && dist(p, ai.path[0]) < 16) ai.path.shift();
    if (ai.path.length) {
      const t = ai.path[0];
      const a = Math.atan2(t.y - p.y, t.x - p.x);
      p.input = { dx: Math.cos(a), dy: Math.sin(a) };
    } else p.input = { dx: 0, dy: 0 };
  }

  // ---------- сеть ----------

  roster() {
    return [...this.players.values()].map((p) => ({ id: p.id, name: p.name, avatar: p.avatar, bot: p.bot, hue: p.hue, logo: p.logo, color: p.color }));
  }

  snapshot() {
    const d = this.dario;
    const r1 = (v) => Math.round(v);
    return {
      t: 's',
      time: this.time,
      phase: this.phase,
      left: Math.max(0, Math.ceil(this.roundEnd - this.time)),
      next: this.phase === 'results' ? Math.max(0, Math.ceil(this.resultsUntil - this.time)) : 0,
      max: this.maxMode,
      p: [...this.players.values()].map((p) => [p.id, r1(p.x), r1(p.y), r1(p.r), p.carry, p.score, Math.max(0, Math.ceil(p.frozenUntil - this.time)), Math.max(0, +(p.shoveAt - this.time).toFixed(1))]),
      d: [r1(d.x), r1(d.y), +d.angle.toFixed(2), d.state === 'chase' ? 1 : 0, d.speech],
      k: this.tokens.flatMap((t) => [r1(t.x), r1(t.y)]),
    };
  }

  drainEvents() {
    const e = this.events;
    this.events = [];
    return e;
  }
}
