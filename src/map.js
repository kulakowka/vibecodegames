// Дата-центр: стены, стойки, хранилище, гаражи и поиск пути по сетке.

export const W = 2400;
export const H = 1600;

const T = 24; // толщина стен хранилища
export const VAULT = { x: 950, y: 550, w: 500, h: 500 };

const V = VAULT;
const vaultWalls = [
  [V.x, V.y, 170, T], [V.x + 330, V.y, 170, T],
  [V.x, V.y + V.h - T, 170, T], [V.x + 330, V.y + V.h - T, 170, T],
  [V.x, V.y, T, 170], [V.x, V.y + 330, T, 170],
  [V.x + V.w - T, V.y, T, 170], [V.x + V.w - T, V.y + 330, T, 170],
];

const racks = [];
for (const y of [300, 480, 1084, 1264]) {
  racks.push([230, y, 240, 36], [590, y, 240, 36]);
  racks.push([W - 470, y, 240, 36], [W - 830, y, 240, 36]);
}
racks.push([600, 680, 36, 240], [W - 636, 680, 36, 240]);
racks.push([1020, 300, 360, 36], [1020, 1264, 360, 36]);

export const WALLS = [
  ...vaultWalls.map(([x, y, w, h]) => ({ x, y, w, h, kind: 'wall' })),
  ...racks.map(([x, y, w, h]) => ({ x, y, w, h, kind: 'rack' })),
];

export const GARAGES = [
  { x: 150, y: 150 }, { x: W - 150, y: 150 },
  { x: 150, y: H - 150 }, { x: W - 150, y: H - 150 },
].map((g) => ({ ...g, r: 130 }));

// Маршрут патруля Дарио: вокруг хранилища и через него.
export const PATROL = [
  { x: 1200, y: 800 }, { x: 1200, y: 480 }, { x: 1500, y: 420 }, { x: 1700, y: 800 },
  { x: 1500, y: 1180 }, { x: 1200, y: 1130 }, { x: 900, y: 1180 }, { x: 700, y: 800 },
  { x: 900, y: 420 }, { x: 1200, y: 480 },
];

// ---------- геометрия ----------

export function resolveCircle(e) {
  for (const w of WALLS) {
    const cx = Math.max(w.x, Math.min(e.x, w.x + w.w));
    const cy = Math.max(w.y, Math.min(e.y, w.y + w.h));
    let dx = e.x - cx, dy = e.y - cy;
    const d2 = dx * dx + dy * dy;
    if (d2 >= e.r * e.r) continue;
    if (d2 > 0.0001) {
      const d = Math.sqrt(d2);
      e.x += (dx / d) * (e.r - d);
      e.y += (dy / d) * (e.r - d);
    } else {
      // центр внутри стены: выталкиваем по кратчайшей оси
      const left = e.x - w.x, right = w.x + w.w - e.x, top = e.y - w.y, bottom = w.y + w.h - e.y;
      const m = Math.min(left, right, top, bottom);
      if (m === left) e.x = w.x - e.r; else if (m === right) e.x = w.x + w.w + e.r;
      else if (m === top) e.y = w.y - e.r; else e.y = w.y + w.h + e.r;
    }
  }
  e.x = Math.max(e.r, Math.min(W - e.r, e.x));
  e.y = Math.max(e.r, Math.min(H - e.r, e.y));
}

function segHitsRect(x1, y1, x2, y2, r, pad = 0) {
  const minX = r.x - pad, maxX = r.x + r.w + pad, minY = r.y - pad, maxY = r.y + r.h + pad;
  let t0 = 0, t1 = 1;
  const dx = x2 - x1, dy = y2 - y1;
  for (const [p, q] of [[-dx, x1 - minX], [dx, maxX - x1], [-dy, y1 - minY], [dy, maxY - y1]]) {
    if (p === 0) { if (q < 0) return false; continue; }
    const t = q / p;
    if (p < 0) { if (t > t1) return false; if (t > t0) t0 = t; }
    else { if (t < t0) return false; if (t < t1) t1 = t; }
  }
  return true;
}

export function lineOfSight(a, b, pad = 0) {
  return !WALLS.some((w) => segHitsRect(a.x, a.y, b.x, b.y, w, pad));
}

export function insideVault(p) {
  return p.x > V.x + T && p.x < V.x + V.w - T && p.y > V.y + T && p.y < V.y + V.h - T;
}

export function randomFreePoint(area, margin = 20) {
  for (let i = 0; i < 50; i++) {
    const p = { x: area.x + Math.random() * area.w, y: area.y + Math.random() * area.h };
    if (!WALLS.some((w) => p.x > w.x - margin && p.x < w.x + w.w + margin && p.y > w.y - margin && p.y < w.y + w.h + margin)) return p;
  }
  return { x: area.x + area.w / 2, y: area.y + area.h / 2 };
}

// ---------- поиск пути ----------

const C = 40;
const GW = W / C, GH = H / C;
const AGENT = 14; // запас вокруг стен для навигации
const blocked = new Uint8Array(GW * GH);
for (let gy = 0; gy < GH; gy++) {
  for (let gx = 0; gx < GW; gx++) {
    const x = gx * C, y = gy * C;
    blocked[gy * GW + gx] = WALLS.some((w) =>
      x + C > w.x - AGENT && x < w.x + w.w + AGENT && y + C > w.y - AGENT && y < w.y + w.h + AGENT) ? 1 : 0;
  }
}

function cellOf(p) {
  return [Math.max(0, Math.min(GW - 1, Math.floor(p.x / C))), Math.max(0, Math.min(GH - 1, Math.floor(p.y / C)))];
}

function nearestOpen(gx, gy) {
  if (!blocked[gy * GW + gx]) return [gx, gy];
  for (let r = 1; r < 6; r++) {
    for (let dy = -r; dy <= r; dy++) for (let dx = -r; dx <= r; dx++) {
      const x = gx + dx, y = gy + dy;
      if (x >= 0 && y >= 0 && x < GW && y < GH && !blocked[y * GW + x]) return [x, y];
    }
  }
  return [gx, gy];
}

export function findPath(from, to) {
  if (lineOfSight(from, to, 18)) return [{ x: to.x, y: to.y }];
  const [sx, sy] = nearestOpen(...cellOf(from));
  const [tx, ty] = nearestOpen(...cellOf(to));
  const start = sy * GW + sx, goal = ty * GW + tx;
  const g = new Float32Array(GW * GH).fill(Infinity);
  const came = new Int32Array(GW * GH).fill(-1);
  const open = [start];
  const inOpen = new Uint8Array(GW * GH);
  inOpen[start] = 1;
  g[start] = 0;
  const h = (i) => Math.hypot((i % GW) - tx, Math.floor(i / GW) - ty);
  while (open.length) {
    let bi = 0;
    for (let i = 1; i < open.length; i++) if (g[open[i]] + h(open[i]) < g[open[bi]] + h(open[bi])) bi = i;
    const cur = open[bi];
    open[bi] = open[open.length - 1];
    open.pop();
    inOpen[cur] = 0;
    if (cur === goal) break;
    const cx = cur % GW, cy = Math.floor(cur / GW);
    for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
      if (!dx && !dy) continue;
      const nx = cx + dx, ny = cy + dy;
      if (nx < 0 || ny < 0 || nx >= GW || ny >= GH) continue;
      const ni = ny * GW + nx;
      if (blocked[ni]) continue;
      if (dx && dy && (blocked[cy * GW + nx] || blocked[ny * GW + cx])) continue;
      const ng = g[cur] + (dx && dy ? 1.414 : 1);
      if (ng < g[ni]) {
        g[ni] = ng;
        came[ni] = cur;
        if (!inOpen[ni]) { open.push(ni); inOpen[ni] = 1; }
      }
    }
  }
  if (came[goal] === -1 && goal !== start) return [{ x: to.x, y: to.y }];
  const cells = [];
  for (let i = goal; i !== -1 && i !== start; i = came[i]) cells.push(i);
  cells.reverse();
  const pts = cells.map((i) => ({ x: (i % GW) * C + C / 2, y: Math.floor(i / GW) * C + C / 2 }));
  pts[pts.length - 1] = { x: to.x, y: to.y };
  // срезаем лишние точки, если между ними прямая видимость
  const out = [];
  let anchor = from;
  for (let i = 0; i < pts.length; i++) {
    const next = pts[i + 1];
    if (next && lineOfSight(anchor, next, 18)) continue;
    out.push(pts[i]);
    anchor = pts[i];
  }
  return out;
}
