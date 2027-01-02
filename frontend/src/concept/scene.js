// PeerFile concept film: one pure function, drawScene(ctx, seconds).
// No state, no clock, no randomness at draw time, so the website player and the
// video export show exactly the same frames. Stage is 1920x1080 units.
export const W = 1920, H = 1080, DURATION = 8, POSTER_TIME = 4.25;
export const FONT = 'PeerFile Concept';

const VIOLET = [139, 92, 246], CYAN = [34, 211, 238], GREEN = [52, 211, 153], CORAL = [255, 107, 129], WHITE = [255, 255, 255], ICE = [214, 224, 255];
const TAU = Math.PI * 2;
const clamp = (x, a = 0, b = 1) => x < a ? a : x > b ? b : x;
const lerp = (a, b, k) => a + (b - a) * k;
const mix = (a, b, k) => a.map((v, i) => lerp(v, b[i], k));
const rgba = (c, a) => `rgba(${c[0] | 0},${c[1] | 0},${c[2] | 0},${clamp(a)})`;
const seg = (t, a, b) => clamp((t - a) / (b - a));
const outExpo = x => x >= 1 ? 1 : 1 - 2 ** (-10 * x);
const outCubic = x => 1 - (1 - x) ** 3;
const inOut = x => x < .5 ? 4 * x ** 3 : 1 - (-2 * x + 2) ** 3 / 2;
const smooth = x => x * x * (3 - 2 * x);
const window_ = (t, a, b, c, d) => smooth(seg(t, a, b)) * (1 - smooth(seg(t, c, d)));
const rand = n => { const x = Math.sin(n * 127.1 + 311.7) * 43758.5453; return x - Math.floor(x); };

// ---- camera -------------------------------------------------------------
// [time, x, y, z, targetX, targetY]; first and last are equal for the loop.
const CAM = [[0, 0, 2.1, 11.6, 0, 1.45], [1.5, 0, 1.9, 10.2, 0, 1.5], [2.5, -.5, 1.8, 9.7, -.35, 1.5], [3.2, -1.3, 2.1, 9.5, -.3, 1.68],
  [5.1, 1.3, 2, 9.5, .3, 1.68], [5.9, .9, 1.8, 9.6, .2, 1.45], [6.9, .1, 1.9, 10.3, 0, 1.45], [8, 0, 2.1, 11.6, 0, 1.45]];
function camera(t) {
  let i = 0; while (i < CAM.length - 2 && t > CAM[i + 1][0]) i++;
  const at = n => CAM[clamp(n, 0, CAM.length - 1)];
  const p = at(i - 1), a = at(i), b = at(i + 1), q = at(i + 2), dt = b[0] - a[0], k = (t - a[0]) / dt;
  const v = [1, 2, 3, 4, 5].map(j => { // Hermite: velocity stays continuous through every scene
    const m0 = i === 0 ? 0 : (b[j] - p[j]) / (b[0] - p[0]), m1 = i === CAM.length - 2 ? 0 : (q[j] - a[j]) / (q[0] - a[0]);
    const k2 = k * k, k3 = k2 * k;
    return (2 * k3 - 3 * k2 + 1) * a[j] + (k3 - 2 * k2 + k) * dt * m0 + (3 * k2 - 2 * k3) * b[j] + (k3 - k2) * dt * m1;
  });
  const [x, y, z, tx, ty] = v; let f = [tx - x, ty - y, -z]; const l = Math.hypot(...f); f = f.map(n => n / l);
  const rl = Math.hypot(f[0], f[2]), r = [-f[2] / rl, 0, f[0] / rl];
  const u = [r[1] * f[2] - r[2] * f[1], r[2] * f[0] - r[0] * f[2], r[0] * f[1] - r[1] * f[0]];
  return ([X, Y, Z]) => { const d = [X - x, Y - y, Z - z]; const dot = n => d[0] * n[0] + d[1] * n[1] + d[2] * n[2];
    const s = 1780 / Math.max(.1, dot(f)); return [W / 2 + dot(r) * s, H / 2 - dot(u) * s, s]; };
}

// ---- primitives ---------------------------------------------------------
const sprites = new Map();
function glow(ctx, x, y, r, c, a) { // soft light from a cached sprite: no blur filters
  if (a <= .004 || r <= 0) return;
  const key = c.join(); let s = sprites.get(key);
  if (!s) {
    s = document.createElement('canvas'); s.width = s.height = 128; const g = s.getContext('2d');
    const grad = g.createRadialGradient(64, 64, 0, 64, 64, 64);
    for (let i = 0; i <= 10; i++) { const k = i / 10; grad.addColorStop(k, rgba(c, (1 - k) ** 2.6)); }
    g.fillStyle = grad; g.fillRect(0, 0, 128, 128); sprites.set(key, s);
  }
  ctx.globalCompositeOperation = 'lighter'; ctx.globalAlpha = clamp(a);
  ctx.drawImage(s, x - r, y - r, r * 2, r * 2);
  ctx.globalAlpha = 1; ctx.globalCompositeOperation = 'source-over';
}
function poly(ctx, pts) { ctx.beginPath(); pts.forEach((p, i) => i ? ctx.lineTo(p[0], p[1]) : ctx.moveTo(p[0], p[1])); ctx.closePath(); }
function roundPoly(ctx, pts, k) { // rounded corners on any projected quad
  ctx.beginPath(); const n = pts.length, len = pts.map((p, i) => Math.hypot(pts[(i + 1) % n][0] - p[0], pts[(i + 1) % n][1] - p[1]) || 1), rad = Math.min(...len) * k;
  for (let i = 0; i < n; i++) {
    const p = pts[i], a = pts[(i + n - 1) % n], b = pts[(i + 1) % n], ka = rad / len[(i + n - 1) % n], kb = rad / len[i];
    ctx[i ? 'lineTo' : 'moveTo'](lerp(p[0], a[0], ka), lerp(p[1], a[1], ka));
    ctx.quadraticCurveTo(p[0], p[1], lerp(p[0], b[0], kb), lerp(p[1], b[1], kb));
  }
  ctx.closePath();
}
function lin(ctx, a, b, stops) { const g = ctx.createLinearGradient(a[0], a[1], b[0], b[1]); stops.forEach(([k, c]) => g.addColorStop(k, c)); return g; }

// ---- type ---------------------------------------------------------------
/** Letters rise into place one after another; leave is 0..1 for the exit. */
function type(ctx, text, x, y, size, { k = 1, leave = 0, weight = 700, track = 0, color = WHITE, align = .5, stagger = .5 } = {}) {
  if (k <= 0 || leave >= 1) return;
  ctx.font = `${weight} ${size}px "${FONT}", Inter, system-ui, sans-serif`; ctx.textBaseline = 'alphabetic'; ctx.textAlign = 'left';
  const at = i => ctx.measureText(text.slice(0, i)).width + i * track * size;
  const left = x - (at(text.length) - track * size) * align, n = text.length;
  for (let i = 0; i < n; i++) {
    if (text[i] === ' ') continue;
    const e = outExpo(clamp((k - i / n * stagger) / (1 - stagger)));
    if (e <= 0) continue;
    ctx.fillStyle = rgba(color, e * (1 - smooth(leave)));
    ctx.fillText(text[i], left + at(i), y + (1 - e) * size * .55 - leave * size * .25);
  }
}

// ---- brand mark: a "P" made of file chunks -------------------------------
const MARK = [[0, 0], [1, 0], [2, 0], [0, 1], [2, 1], [0, 2], [1, 2], [2, 2], [0, 3]];
const markColor = ([c, r]) => mix(VIOLET, CYAN, (c + (3 - r) * .35) / 3.05);
function markCell([c, r], x, y, s) { const g = s * .235, p = s * .255, X = x + c * p, Y = y + r * p; return [[X, Y], [X + g, Y], [X + g, Y + g], [X, Y + g]]; }
function chunk(ctx, q, color, a, glowA = 0) {
  if (a <= .01) return;
  const cx = (q[0][0] + q[2][0]) / 2, cy = (q[0][1] + q[2][1]) / 2, r = Math.hypot(q[0][0] - q[2][0], q[0][1] - q[2][1]);
  if (glowA) glow(ctx, cx, cy, r * 1.9, color, glowA * a);
  roundPoly(ctx, q, .22);
  ctx.fillStyle = lin(ctx, q[0], q[2], [[0, rgba(mix(color, WHITE, .38), a)], [.55, rgba(color, a)], [1, rgba(mix(color, [10, 12, 40], .32), a)]]); ctx.fill();
  ctx.strokeStyle = rgba(mix(color, WHITE, .65), a * .55); ctx.lineWidth = Math.max(.8, r * .028); ctx.stroke();
}
const LOCK = { mark: 150, gap: 34, word: 128 };
function lockup(ctx, cy, scale) { // geometry of mark + wordmark, centred
  const size = LOCK.word * scale; ctx.font = `700 ${size}px "${FONT}", Inter, system-ui, sans-serif`;
  const mw = LOCK.mark * .745 * scale, ww = ctx.measureText('PeerFile').width - size * .16, x = (W - mw - LOCK.gap * scale - ww) / 2;
  return { x, y: cy - LOCK.mark * scale / 2, s: LOCK.mark * scale, wx: x + mw + LOCK.gap * scale, wy: cy + size * .36, size };
}

// ---- world --------------------------------------------------------------
const LX = 3.15, YAW = .42, FILE_Y = 2.72, COLS = 5, ROWS = 6, CELL = .2, N = COLS * ROWS;
function laptop(side, lift, dx) {
  const a = -side * YAW, ca = Math.cos(a), sa = Math.sin(a);
  const place = (x, y, z) => [side * LX + dx + x * ca + z * sa, y + lift, -x * sa + z * ca];
  const tilt = .2, ct = Math.cos(tilt), st = Math.sin(tilt);
  return { base: (x, y, z) => place(x, y, z), screen: (x, h, o = 0) => place(x, .1 + h * ct, -.78 - h * st + o) };
}
function drawLaptop(ctx, P, side, t, power, pulse, progress, alpha, mirror) {
  const c = side < 0 ? VIOLET : CYAN, enter = outExpo(seg(t, .1, 1.35));
  const L = laptop(side, 0, side * (1 - enter) * 1.6), m = p => P(mirror ? [p[0], -p[1] - .02, p[2]] : p);
  const b = (x, y, z) => m(L.base(x, y, z)), s = (x, h, o) => m(L.screen(x, h, o));
  const A = alpha * enter; if (A <= .01) return;
  const hw = 1.32, d0 = -.82, d1 = .92, th = .085, sh = 1.72;
  ctx.globalAlpha = A;
  // lid back edge gives the panel thickness
  const back = [s(-hw, 0, -.05), s(hw, 0, -.05), s(hw, sh, -.05), s(-hw, sh, -.05)];
  roundPoly(ctx, back, .035); ctx.fillStyle = '#070a18'; ctx.fill(); ctx.strokeStyle = rgba(mix(c, WHITE, .3), .55); ctx.lineWidth = 2.5; if (!mirror) ctx.stroke();
  const lid = [s(-hw, 0), s(hw, 0), s(hw, sh), s(-hw, sh)];
  roundPoly(ctx, lid, .035); ctx.fillStyle = lin(ctx, lid[3], lid[1], [[0, '#2b3358'], [.5, '#131834'], [1, '#0a0d20']]); ctx.fill();
  ctx.strokeStyle = lin(ctx, lid[3], lid[2], side < 0 ? [[0, rgba(c, .25)], [1, rgba(mix(c, WHITE, .5), .95)]] : [[0, rgba(mix(c, WHITE, .5), .95)], [1, rgba(c, .25)]]); ctx.lineWidth = 2; if (!mirror) ctx.stroke();
  // display
  const e = .055, dq = [s(-hw + e, e + .03), s(hw - e, e + .03), s(hw - e, sh - e), s(-hw + e, sh - e)];
  roundPoly(ctx, dq, .025); ctx.fillStyle = '#04060f'; ctx.fill();
  const on = power;
  ctx.fillStyle = lin(ctx, dq[3], dq[1], [[0, rgba(mix(c, [8, 10, 30], .35), .9 * on)], [.5, rgba(mix(c, [8, 10, 30], .74), .95 * on)], [1, rgba([9, 12, 34], on)]]); ctx.fill();
  if (!mirror) {
    // interface: header, file row, transfer bar. Abstract on purpose.
    const rect = (x, y, w, h, col, a, r = .5) => { roundPoly(ctx, [s(x, y + h, .004), s(x + w, y + h, .004), s(x + w, y, .004), s(x, y, .004)], r); ctx.fillStyle = rgba(col, a * on); ctx.fill(); };
    for (let i = 0; i < 3; i++) rect(-1.16 + i * .1, 1.5, .05, .05, WHITE, .35, .5);
    rect(-1.16, .36, 2.32, .98, WHITE, .07, .09);
    rect(-1.02, .84, .3, .34, mix(c, WHITE, .35), .85, .22);
    rect(-.58, 1.06, 1.05, .085, WHITE, .75); rect(-.58, .89, .66, .06, WHITE, .3);
    rect(-1.02, .55, 2.04, .075, WHITE, .14);
    if (progress > .005) rect(-1.02, .55, 2.04 * progress, .075, mix(c, WHITE, .3), 1);
    // diagonal sheen
    ctx.save(); roundPoly(ctx, dq, .025); ctx.clip(); poly(ctx, [s(-.1, sh), s(.55, sh), s(-.35, 0), s(-1, 0)]); ctx.fillStyle = rgba(WHITE, .035 * on); ctx.fill(); ctx.restore();
  }
  // base: front edge, side edge, deck
  const deck = [b(-hw, th, d0), b(hw, th, d0), b(hw, th, d1), b(-hw, th, d1)];
  const front = [b(-hw, th, d1), b(hw, th, d1), b(hw, 0, d1), b(-hw, 0, d1)];
  const sx = -side * hw, edge = [b(sx, th, d0), b(sx, th, d1), b(sx, 0, d1), b(sx, 0, d0)];
  poly(ctx, edge); ctx.fillStyle = rgba(mix(c, [16, 20, 44], .55), 1); ctx.fill();
  poly(ctx, front); ctx.fillStyle = lin(ctx, front[0], front[1], side < 0 ? [[0, '#151a36'], [1, rgba(mix(c, [30, 36, 70], .45), 1)]] : [[0, rgba(mix(c, [30, 36, 70], .45), 1)], [1, '#151a36']]); ctx.fill();
  roundPoly(ctx, deck, .03); ctx.fillStyle = lin(ctx, deck[0], deck[3], [[0, rgba(mix([26, 32, 62], c, .22 * on), 1)], [1, '#1b2142']]); ctx.fill();
  ctx.strokeStyle = rgba(mix(c, WHITE, .45), .5); ctx.lineWidth = 1.4; ctx.stroke();
  if (!mirror) {
    for (let r = 0; r < 5; r++) for (let k = 0; k < 13; k++) {
      const x = -1.12 + k * .1745, z = -.62 + r * .15, q = [b(x, th + .004, z), b(x + .145, th + .004, z), b(x + .145, th + .004, z + .115), b(x, th + .004, z + .115)];
      poly(ctx, q); ctx.fillStyle = rgba(mix([10, 13, 30], c, .1 + .14 * on), .95); ctx.fill();
    }
    roundPoly(ctx, [b(-.42, th + .004, .22), b(.42, th + .004, .22), b(.42, th + .004, .78), b(-.42, th + .004, .78)], .08); ctx.fillStyle = rgba(WHITE, .05); ctx.fill(); ctx.strokeStyle = rgba(WHITE, .1); ctx.lineWidth = 1; ctx.stroke();
  }
  ctx.globalAlpha = 1;
  const g = m(L.screen(0, .9)); glow(ctx, g[0], g[1], 430, c, A * (on * (mirror ? .1 : .2) + pulse * .34));
}

const cellHome = (side, i, bob) => [side * LX + (i % COLS - (COLS - 1) / 2) * CELL, FILE_Y + bob + ((ROWS - 1) / 2 - Math.floor(i / COLS)) * CELL, .25];
// Chunks nearest the other device leave first; a little disorder keeps it organic.
const ORDER = Array.from({ length: N }, (_, i) => i).sort((a, b) => (b % COLS - a % COLS) * .8 + (rand(a) - rand(b)) * 2.4);
const RANK = ORDER.reduce((m, i, n) => (m[i] = n, m), []);
const launch = i => 3.0 + RANK[i] * .05, FLIGHT = 1.02;
function arc(k, peak = 1) { // the connection: cubic between the two file positions
  const a = [-LX + .62, FILE_Y, .25], b = [-1.15, FILE_Y + .98 * peak, .9], c = [1.15, FILE_Y + .98 * peak, .9], d = [LX - .62, FILE_Y, .25], q = 1 - k;
  return [0, 1, 2].map(j => q ** 3 * a[j] + 3 * q * q * k * b[j] + 3 * q * k * k * c[j] + k ** 3 * d[j]);
}
function chunkState(i, t) {
  const bob = Math.sin(t * TAU / 4) * .035, from = cellHome(-1, i, bob), to = cellHome(1, i, bob);
  const k = seg(t, launch(i), launch(i) + FLIGHT), e = inOut(k) * .55 + smooth(k) * .45, f = Math.sin(Math.PI * k);
  const path = arc(e), blendIn = smooth(seg(e, 0, .28)), blendOut = smooth(seg(e, .72, 1));
  const spread = [0, (rand(i + 40) - .5) * .5 * f, (rand(i + 80) - .5) * .9 * f];
  const pos = [0, 1, 2].map(j => lerp(lerp(from[j] + (j ? 0 : 0), path[j] + spread[j], blendIn), to[j], blendOut));
  return { k, e, pos, spin: f * (rand(i + 7) - .5) * 5, flip: f * (rand(i + 3) * 2.4), size: 1 - f * .18 };
}
function tile3d(P, s, h = .088) {
  const c = Math.cos(s.spin), n = Math.sin(s.spin), fl = Math.cos(s.flip), fz = Math.sin(s.flip), r = h * s.size;
  return [[-r, r], [r, r], [r, -r], [-r, -r]].map(([x, y]) => P([s.pos[0] + (x * c - y * n) * fl, s.pos[1] + x * n + y * c, s.pos[2] + (x * c - y * n) * fz]));
}
function sheet(ctx, P, side, t, a, color, fill) { // glass document behind the chunks
  if (a <= .01) return;
  const bob = Math.sin(t * TAU / 4) * .035, x = side * LX, y = FILE_Y + bob, w = .6, h = .72, f = .24;
  const p = [[x - w, y + h], [x + w - f, y + h], [x + w, y + h - f], [x + w, y - h], [x - w, y - h]].map(([X, Y]) => P([X, Y, .2]));
  glow(ctx, ...P([x, y, .2]).slice(0, 2), 300, color, a * .28 * (.35 + fill * .65));
  poly(ctx, p); ctx.lineJoin = 'round';
  ctx.fillStyle = lin(ctx, p[0], p[3], [[0, rgba(WHITE, .15 * a)], [.5, rgba(color, .09 * a)], [1, rgba(color, .03 * a)]]); ctx.fill();
  ctx.strokeStyle = lin(ctx, p[0], p[3], [[0, rgba(WHITE, .75 * a)], [.5, rgba(color, .35 * a)], [1, rgba(color, .7 * a)]]); ctx.lineWidth = 2; ctx.stroke();
  const fold = [[x + w - f, y + h], [x + w - f, y + h - f], [x + w, y + h - f]].map(([X, Y]) => P([X, Y, .2]));
  poly(ctx, fold); ctx.fillStyle = rgba(WHITE, .16 * a); ctx.fill(); ctx.stroke();
}

function background(ctx, t) {
  ctx.fillStyle = lin(ctx, [0, 0], [0, H], [[0, '#03040b'], [.55, '#070a1a'], [1, '#04050d']]); ctx.fillRect(0, 0, W, H);
  const th = t / DURATION * TAU;
  glow(ctx, 380 + Math.sin(th) * 50, 520, 900, VIOLET, .11); glow(ctx, 1540 + Math.cos(th) * 50, 520, 900, CYAN, .075);
  for (let i = 0; i < 90; i++) { // dust; whole turns per loop so the seam is invisible
    const z = rand(i + 500), turns = 1 + (i % 2), y = (rand(i + 200) * H - t / DURATION * turns * H * .5 * (z > .5 ? 0 : 1) + H * 4) % H;
    const yy = z > .5 ? rand(i + 200) * H + Math.sin(th * turns + i) * 24 : y, wrap = z > .5 ? 1 : 0;
    if (!wrap && turns % 2) continue;
    const a = (.1 + .28 * rand(i + 900)) * (.6 + .4 * Math.sin(th * 2 + i * 2.1)) * Math.min(1, yy / 120, (H - yy) / 120);
    if (a <= 0) continue;
    ctx.fillStyle = rgba(mix(VIOLET, CYAN, rand(i + 100) * .5 + (rand(i) > .5 ? .5 : 0)).map(v => lerp(v, 255, .35)), a);
    ctx.beginPath(); ctx.arc(rand(i) * W + Math.sin(th + i) * 18, yy, 1 + z * 1.7, 0, TAU); ctx.fill();
  }
}

function cloud(ctx, P, t) {
  const a = window_(t, 1.42, 1.72, 2.16, 2.5); if (a <= 0) return;
  const gone = smooth(seg(t, 2.14, 2.5)), grow = .86 + .14 * outExpo(seg(t, 1.42, 1.9)) + gone * .12;
  const [x, y, s] = P([0, 2.95, 0]), r = s * .5 * grow;
  for (const side of [-1, 1]) { // the detour a file would take
    const p = P([side * (LX - .5), 1.75, 0]), q = [x + side * r * 1.05, y + r * .3], k = outCubic(seg(t, 1.55, 1.85));
    ctx.setLineDash([3, 13]); ctx.lineCap = 'round'; ctx.lineWidth = 4; ctx.strokeStyle = rgba(ICE, .5 * a); ctx.beginPath(); ctx.moveTo(p[0], p[1]);
    ctx.lineTo(lerp(p[0], q[0], k), lerp(p[1], q[1], k)); ctx.stroke(); ctx.setLineDash([]);
  }
  glow(ctx, x, y, r * 2.3, ICE, .16 * a);
  const body = () => { ctx.beginPath(); ctx.moveTo(x - r * .8, y + r * .55);
    ctx.arc(x - r * .74, y + r * .13, r * .42, Math.PI * .5, Math.PI * 1.42); ctx.arc(x - r * .2, y - r * .24, r * .58, Math.PI * 1.08, Math.PI * 1.78);
    ctx.arc(x + r * .5, y - r * .02, r * .38, Math.PI * 1.35, Math.PI * 1.98); ctx.arc(x + r * .82, y + r * .22, r * .33, Math.PI * 1.55, Math.PI * .5); ctx.closePath(); };
  body(); ctx.fillStyle = lin(ctx, [x, y - r], [x, y + r * .6], [[0, rgba([150, 166, 220], .42 * a)], [1, rgba([40, 48, 92], .5 * a)]]); ctx.fill();
  ctx.lineWidth = 3.5; ctx.lineJoin = 'round'; ctx.strokeStyle = rgba(ICE, .9 * a); ctx.stroke();
  const k = inOut(seg(t, 1.82, 2.08)); // strike
  if (k > 0) {
    const x0 = x - r * 1.15, y0 = y + r * .88, x1 = x + r * 1.15, y1 = y - r * .98, ex = lerp(x0, x1, k), ey = lerp(y0, y1, k);
    ctx.lineCap = 'round'; ctx.strokeStyle = rgba([7, 10, 26], a); ctx.lineWidth = 26; ctx.beginPath(); ctx.moveTo(x0, y0); ctx.lineTo(ex, ey); ctx.stroke();
    ctx.strokeStyle = rgba(CORAL, a); ctx.lineWidth = 9; ctx.stroke(); glow(ctx, ex, ey, 70, CORAL, a * .8 * (1 - seg(t, 2.05, 2.2)));
  }
  for (let i = 0; i < 46 && gone > 0; i++) { // leaves as vapour
    const an = rand(i) * TAU, d = r * (.25 + rand(i + 9) * .9), px = x + Math.cos(an) * d * (1 + gone * .7), py = y + Math.sin(an) * d * .6 - gone * r * (.2 + rand(i + 5) * .6);
    ctx.fillStyle = rgba(ICE, Math.sin(Math.PI * gone) * .7); ctx.beginPath(); ctx.arc(px, py, 1.5 + rand(i + 2) * 3, 0, TAU); ctx.fill();
  }
}

function connection(ctx, P, t) {
  const draw = inOut(seg(t, 2.34, 2.82)), a = smooth(seg(t, 2.34, 2.5)) * (1 - smooth(seg(t, 6.2, 6.8))); if (a <= 0) return;
  const lift = lerp(-.55, 1, inOut(seg(t, 2.5, 3.15))), busy = window_(t, 2.9, 3.4, 5.2, 5.8), n = 72, pts = [];
  for (let i = 0; i <= n * draw; i++) pts.push(P(arc(i / n, lift)));
  if (pts.length < 2) return;
  const g = lin(ctx, P(arc(0, lift)), P(arc(1, lift)), [[0, rgba(VIOLET, 1)], [.5, rgba([116, 150, 255], 1)], [1, rgba(CYAN, 1)]]);
  ctx.globalCompositeOperation = 'lighter'; ctx.lineCap = 'round'; ctx.lineJoin = 'round'; ctx.strokeStyle = g;
  for (const [w, al] of [[34, .045], [16, .09], [6, .22], [2.2, .95]]) { ctx.globalAlpha = a * al * (.55 + busy * .45); ctx.lineWidth = w; ctx.beginPath(); pts.forEach((p, i) => i ? ctx.lineTo(p[0], p[1]) : ctx.moveTo(p[0], p[1])); ctx.stroke(); }
  ctx.globalAlpha = 1; ctx.globalCompositeOperation = 'source-over';
  if (draw < 1) { const e = pts.at(-1); glow(ctx, e[0], e[1], 90, ICE, a * .9); }
  if (busy > 0) for (let i = 0; i < 130; i++) { // data stream hugging the line
    const sp = .5 + rand(i + 31) * .5, k = (rand(i) + (t - 2.9) * sp * .62) % 1; if ((t - 2.9) * sp * .62 + .02 < k) continue;
    const p = arc(k, lift), w = Math.sin(Math.PI * k), q = P([p[0], p[1] + (rand(i + 60) - .5) * .62 * w, p[2] + (rand(i + 90) - .5) * .9 * w]);
    const c = mix(VIOLET, CYAN, smooth(k)), al = busy * smooth(seg(k, 0, .08)) * (1 - smooth(seg(k, .9, 1))), r = (1.3 + rand(i + 12) * 2.6) * q[2] / 200;
    ctx.fillStyle = rgba(mix(c, WHITE, .45), al); ctx.beginPath(); ctx.arc(q[0], q[1], r, 0, TAU); ctx.fill(); if (i % 3 === 0) glow(ctx, q[0], q[1], r * 7, c, al * .5);
  }
}

/** Draw the film at time t (seconds). textScale enlarges type for small players. */
export function drawScene(ctx, t, { textScale = 1 } = {}) {
  t = clamp(t, 0, DURATION); const P = camera(t), ts = textScale;
  const out = smooth(seg(t, 6.55, 7.1)), stage = 1 - out, seam = 1 - smooth(seg(t, 7.72, 8));
  background(ctx, t);

  const power = smooth(seg(t, .35, 1)) * (.92 + .08 * smooth(seg(t, 1, 1.2)));
  const received = ORDER.reduce((n, i) => n + (t >= launch(i) + FLIGHT - .06 ? 1 : 0), 0) / N;
  const sent = ORDER.reduce((n, i) => n + seg(t, launch(i), launch(i) + .25), 0) / N;
  const done = window_(t, 5.55, 5.72, 5.9, 6.6);
  // floor: light pools, then mirrored devices fading with depth
  for (const side of [-1, 1]) { const f = P([side * LX, 0, .6]); ctx.save(); ctx.translate(f[0], f[1] + 26); ctx.scale(1, .2); glow(ctx, 0, 0, 620, side < 0 ? VIOLET : CYAN, stage * power * (.42 + done * .3)); ctx.restore(); }
  for (const side of [-1, 1]) drawLaptop(ctx, P, side, t, power, done, 0, stage * .2, true);
  const fy = P([0, 0, 0])[1]; ctx.fillStyle = lin(ctx, [0, fy - 20], [0, fy + 230], [[0, 'rgba(5,7,18,0)'], [1, 'rgba(5,6,16,.97)']]); ctx.fillRect(0, fy - 20, W, H - fy + 20);
  for (const side of [-1, 1]) drawLaptop(ctx, P, side, t, power, done, side < 0 ? sent : received, stage, false);

  cloud(ctx, P, t); connection(ctx, P, t);

  // the file
  const born = outExpo(seg(t, 2.35, 2.95)), srcA = born * stage * lerp(1, .6, smooth(seg(t, 4.2, 4.75))), dstA = smooth(seg(t, 3.1, 3.7)) * stage;
  sheet(ctx, P, -1, t, srcA, VIOLET, 1 - sent); sheet(ctx, P, 1, t, dstA, mix(CYAN, GREEN, smooth(seg(t, 5.55, 5.8)) * .7), received);
  if (dstA > 0 && received < 1) for (let i = 0; i < N; i++) { const q = tile3d(P, { pos: cellHome(1, i, Math.sin(t * TAU / 4) * .035), spin: 0, flip: 0, size: 1 }); roundPoly(ctx, q, .22); ctx.strokeStyle = rgba(CYAN, .2 * dstA); ctx.lineWidth = 1; ctx.stroke(); }

  // Sharing copies: the sender keeps its file while chunks fly out of it.
  if (srcA > 0) for (let i = 0; i < N; i++) { const k = seg(t, launch(i), launch(i) + .5); if (k > 0) chunk(ctx, tile3d(P, { pos: cellHome(-1, i, Math.sin(t * TAU / 4) * .035), spin: 0, flip: 0, size: 1 }), mix(VIOLET, [30, 28, 74], .5), .62 * smooth(k) * stage); }

  const end = lockup(ctx, 470, 1.25);
  if (born > 0 && t < DURATION) for (const i of [...ORDER].reverse()) {
    const s = chunkState(i, t), flying = s.k > 0 && s.k < 1;
    let color = mix(mix(VIOLET, [167, 139, 250], rand(i) * .8), mix(CYAN, [56, 189, 248], rand(i) * .8), smooth(seg(s.e, .25, .8)));
    if (s.k === 0) { s.pos[1] -= (1 - born) * 1.25; s.size *= .4 + .6 * born; }
    if (flying) for (let n = 4; n > 0; n--) { const g = chunkState(i, t - n * .022); if (g.k > 0) { roundPoly(ctx, tile3d(P, g), .22); ctx.fillStyle = rgba(color, .2 * (1 - n / 5)); ctx.fill(); } }
    const row = Math.floor(i / COLS), sweep = window_(t, 5.5 + row * .035, 5.56 + row * .035, 5.62 + row * .035, 5.95 + row * .035);
    color = mix(color, GREEN, sweep * .9);
    let q = tile3d(P, s), a = s.k === 0 ? born : 1; const land = seg(t, launch(i) + FLIGHT, launch(i) + FLIGHT + .3), flash = s.k === 1 ? (1 - land) * .8 : 0;
    // finale: the delivered chunks become the logo
    const cell = MARK[RANK[i] % MARK.length], m = inOut(seg(t, 6.55 + RANK[i] * .006, 7.1 + RANK[i] * .006));
    if (m > 0) { const target = markCell(cell, end.x, end.y, end.s), bend = Math.sin(Math.PI * m) * (rand(i + 20) - .5) * 190;
      q = q.map((p, j) => [lerp(p[0], target[j][0], m), lerp(p[1], target[j][1], m) + bend]); color = mix(color, markColor(cell), m); if (m === 1 && RANK[i] >= MARK.length) continue; }
    a *= seam; chunk(ctx, q, mix(color, WHITE, flash * .5 + sweep * .2), a, flying ? .5 : .12 + flash + sweep * .4);
  }

  // verification mark
  const ck = seg(t, 5.72, 6.12), ca = smooth(seg(t, 5.68, 5.8)) * (1 - smooth(seg(t, 6.5, 6.75)));
  if (ca > 0) {
    const [x, y, sc] = P([LX + .6, FILE_Y - .66, .3]), r = sc * .25 * (.7 + .3 * outExpo(ck)), ring = outCubic(seg(t, 5.72, 6.5));
    ctx.strokeStyle = rgba(GREEN, (1 - ring) * .7); ctx.lineWidth = 3; ctx.beginPath(); ctx.arc(x, y, r * (1 + ring * 2.6), 0, TAU); ctx.stroke();
    glow(ctx, x, y, r * 3, GREEN, ca * .5); ctx.beginPath(); ctx.arc(x, y, r, 0, TAU); ctx.fillStyle = lin(ctx, [x, y - r], [x, y + r], [[0, rgba([94, 234, 190], ca)], [1, rgba([16, 150, 105], ca)]]); ctx.fill();
    const p = [[-.42, .02], [-.12, .32], [.45, -.3]].map(([a, b]) => [x + a * r, y + b * r]), k = outCubic(seg(t, 5.84, 6.1)) * 3; ctx.lineCap = ctx.lineJoin = 'round'; ctx.strokeStyle = rgba(WHITE, ca); ctx.lineWidth = r * .17;
    if (k > 0) { ctx.beginPath(); ctx.moveTo(...p[0]); const a = Math.min(1, k), b = clamp((k - 1) / 2); ctx.lineTo(lerp(p[0][0], p[1][0], a), lerp(p[0][1], p[1][1], a)); if (b > 0) ctx.lineTo(lerp(p[1][0], p[2][0], b), lerp(p[1][1], p[2][1], b)); ctx.stroke(); }
  }

  // ---- titles ----
  const introOut = seg(t, 1.3, 1.58);
  if (t < 1.6) {
    const l = lockup(ctx, 190, .92 * Math.min(ts, 1.25)), fade = 1 - smooth(introOut);
    MARK.forEach((c, n) => { const e = outExpo(seg(t, .04 + n * .025, .55 + n * .025)), q = markCell(c, l.x, l.y - introOut * 26, l.s), dx = (rand(n + 70) - .5) * 420 * (1 - e), dy = (rand(n + 75) - .5) * 300 * (1 - e); chunk(ctx, q.map(p => [p[0] + dx, p[1] + dy]), markColor(c), e * fade, .2); });
    type(ctx, 'PeerFile', l.wx, l.wy - introOut * 26, l.size, { k: seg(t, .18, .75), leave: introOut, track: -.022, align: 0 });
    type(ctx, 'Share Files. Directly.', W / 2, 368 + (ts - 1) * 60, 84 * Math.min(ts, 1.45), { k: seg(t, .42, 1), leave: introOut, weight: 500, track: -.012, color: ICE });
  }
  const base = 950 + (ts - 1) * 30;
  type(ctx, 'NO MIDDLEMAN.', W / 2, base, 92 * ts, { k: seg(t, 1.84, 2.2), leave: seg(t, 2.66, 2.9), track: -.01 });
  const leave4 = seg(t, 6.5, 6.75);
  type(ctx, 'TRANSFER COMPLETE', W / 2, base - 28 * ts + (ts - 1) * 26, 84 * Math.min(ts, 1.5), { k: seg(t, 5.62, 6.1), leave: leave4, track: -.008 });
  type(ctx, 'FAST • DIRECT • PEER-TO-PEER', W / 2, base + 36 * ts + (ts - 1) * 14, 32 * ts, { k: seg(t, 5.8, 6.25), leave: leave4, weight: 500, track: .12, color: [134, 239, 220] });
  if (t > 6.9) {
    type(ctx, 'PeerFile', end.wx, end.wy, end.size, { k: seg(t, 6.95, 7.35), leave: 1 - seam, track: -.022, align: 0 });
    type(ctx, 'DIRECT. DECENTRALIZED. POWERFUL.', W / 2, 690, 40 * ts, { k: seg(t, 7.02, 7.42), leave: 1 - seam, weight: 500, track: .1, color: ICE });
  }
  // vignette
  const v = ctx.createRadialGradient(W / 2, H / 2, H * .55, W / 2, H / 2, W * .62); v.addColorStop(0, 'rgba(2,3,9,0)'); v.addColorStop(1, 'rgba(2,3,9,.72)'); ctx.fillStyle = v; ctx.fillRect(0, 0, W, H);
}
