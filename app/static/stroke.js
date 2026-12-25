/* The arithmetic of handwriting: steadying the hand, leaving out points, bending a line smoothly through the rest,
   and turning it into a shape. A point is [x, y, half its width]. Nothing in here touches the page. */
const f = (v) => Math.round(v * 100) / 100;
const disc = ([x, y, r]) => `M${f(x - r)} ${f(y)}a${f(r)} ${f(r)} 0 1 0 ${f(2 * r)} 0a${f(r)} ${f(r)} 0 1 0 ${f(-2 * r)} 0Z`;

/* An SVG path around the line. Every part turns the same way round, so overlaps stay filled. */
export function shape(p, flat = false) {
  const q = p.filter((a, i) => !i || Math.hypot(a[0] - p[i - 1][0], a[1] - p[i - 1][1]) > 1e-6);
  if (q.length < 2) return q.length ? disc(q[0]) : "";
  const left = [], right = [];
  let extra = "";
  const edge = ([x, y, r], ux, uy) => { left.push([x - uy * r, y + ux * r]); right.push([x + uy * r, y - ux * r]); };
  const way = (a, b) => { const l = Math.hypot(b[0] - a[0], b[1] - a[1]); return [(b[0] - a[0]) / l, (b[1] - a[1]) / l]; };
  for (let i = 0; i < q.length; i++) {
    const [ux, uy] = way(q[Math.max(0, i - 1)], q[Math.max(1, i)]), [vx, vy] = way(q[Math.min(q.length - 2, i)], q[Math.min(q.length - 1, i + 1)]);
    if (ux * vx + uy * vy < 0.9) { edge(q[i], ux, uy); edge(q[i], vx, vy); extra += disc(q[i]); }      // a sharp turn: both edges, and a round joint
    else { const l = Math.hypot(ux + vx, uy + vy); edge(q[i], (ux + vx) / l, (uy + vy) / l); }
  }
  const along = (s) => s.slice(1).map((c) => `L${f(c[0])} ${f(c[1])}`).join("");
  const back = right.reverse(), r1 = f(q[q.length - 1][2]), r0 = f(q[0][2]);
  const cap = (r, to) => (flat ? `L${f(to[0])} ${f(to[1])}` : `A${r} ${r} 0 0 0 ${f(to[0])} ${f(to[1])}`);
  return `M${f(left[0][0])} ${f(left[0][1])}${along(left)}${cap(r1, back[0])}${along(back)}${cap(r0, left[0])}Z${extra}`;
}

/* Leave out points that a straight line would pass anyway. */
export function thin(p, near) {
  const keep = new Uint8Array(p.length), todo = [[0, p.length - 1]];
  keep[0] = keep[p.length - 1] = 1;
  while (todo.length) {
    const [a, b] = todo.pop(), [ax, ay, ar] = p[a], dx = p[b][0] - ax, dy = p[b][1] - ay, l2 = dx * dx + dy * dy;
    let far = near, at = -1;
    for (let i = a + 1; i < b; i++) {
      const t = l2 ? Math.max(0, Math.min(1, ((p[i][0] - ax) * dx + (p[i][1] - ay) * dy) / l2)) : 0;
      const d = Math.hypot(p[i][0] - ax - t * dx, p[i][1] - ay - t * dy) + 0.6 * Math.abs(p[i][2] - ar - t * (p[b][2] - ar));
      if (d > far) { far = d; at = i; }
    }
    if (at > 0) { keep[at] = 1; todo.push([a, at], [at, b]); }
  }
  return p.filter((_, i) => keep[i]);
}

/* A smooth curve through the points, with corners left as corners. More points where it bends, none where it is straight. */
export function curve(p) {
  if (p.length < 3) return p;
  const out = [p[0]], n = p.length, gap = (a, b) => Math.sqrt(Math.hypot(b[0] - a[0], b[1] - a[1])) || 1e-3;
  const corner = p.map((c, i) => {
    if (!i || i === n - 1) return true;
    const ax = c[0] - p[i - 1][0], ay = c[1] - p[i - 1][1], bx = p[i + 1][0] - c[0], by = p[i + 1][1] - c[1];
    return ax * bx + ay * by < 0.45 * Math.hypot(ax, ay) * Math.hypot(bx, by);
  });
  for (let i = 0; i < n - 1; i++) {
    const b = p[i], c = p[i + 1], a = corner[i] ? null : p[i - 1], d = corner[i + 1] ? null : p[i + 2], t = gap(b, c), sx = c[0] - b[0], sy = c[1] - b[1], len = Math.hypot(sx, sy);
    const lean = (o, from, s, end) => { const u = gap(o, from), k = (j) => end ? t * ((c[j] - b[j]) / t - (o[j] - b[j]) / (t + u) + (o[j] - c[j]) / u) : t * ((b[j] - o[j]) / u - (c[j] - o[j]) / (u + t) + (c[j] - b[j]) / t); return [k(0), k(1)]; };
    let m = a ? lean(a, b) : [sx, sy], e = d ? lean(d, c, 0, true) : [sx, sy];
    const tame = (v) => { const l = Math.hypot(v[0], v[1]); return l > 2 * len ? [(v[0] / l) * 2 * len, (v[1] / l) * 2 * len] : v; };      // never swings out
    const near = (v, o, q) => { const l = Math.hypot(v[0], v[1]), g = o ? 2 * Math.hypot(o[0] - q[0], o[1] - q[1]) : Infinity; return l > g ? [(v[0] / l) * g, (v[1] / l) * g] : v; };      // a long straight side beside a tiny piece stays straight
    m = near(tame(m), a, b); e = near(tame(e), d, c);
    const bend = (v) => { const l = Math.hypot(v[0], v[1]) * len; return l ? Math.acos(Math.max(-1, Math.min(1, (v[0] * sx + v[1] * sy) / l))) : 0; };
    const steps = len < 0.6 ? 1 : Math.min(14, Math.max(1, Math.ceil((bend(m) + bend(e)) / 0.13)));
    for (let k = 1; k <= steps; k++) {
      const s = k / steps, s2 = s * s, s3 = s2 * s, h1 = 2 * s3 - 3 * s2 + 1, h2 = s3 - 2 * s2 + s, h3 = 3 * s2 - 2 * s3, h4 = s3 - s2;
      out.push(k === steps ? c : [h1 * b[0] + h2 * m[0] + h3 * c[0] + h4 * e[0], h1 * b[1] + h2 * m[1] + h3 * c[1] + h4 * e[1], b[2] + (c[2] - b[2]) * s]);
    }
  }
  return out;
}

/* Steadies the hand: strongly while it moves slowly, where a tremble shows, and hardly at all in a quick stroke, so the line doesn't trail behind. */
export function steady(amount) {
  const least = 0.9 + 16 * (1 - amount) ** 2;
  let at = null, x = 0, y = 0, speed = 0;
  return (nx, ny, time) => {
    if (at === null) { at = time; x = nx; y = ny; return [x, y]; }
    const dt = Math.min(50, Math.max(4, time - at)) / 1000;
    at = time;
    speed += (Math.hypot(nx - x, ny - y) / dt - speed) * 0.3;
    const cut = least + 0.022 * speed, k = 1 / (1 + 1 / (2 * Math.PI * cut * dt));
    x += (nx - x) * k; y += (ny - y) * k;
    return [x, y];
  };
}

/* A flowing line: the sweep of the movement without its wobbles. The points are spread evenly and each is drawn towards its
   neighbours, twice over, so that small shakes vanish while bends and circles keep their size. Both ends stay where they were. */
export function flow(p, reach, most = Infinity) {          // most: how far the line may be moved; a zigzag that is meant stays one
  for (let r = reach; ; r *= 0.55) {
    const q = sweep(p, r);
    if (r < 1 || most === Infinity || q === p) return q;
    let far = 0;
    for (let i = 0; i < p.length && far <= most; i += 1 + (p.length >> 7)) { let d = Infinity; for (let k = 1; k < q.length; k++) d = Math.min(d, off(p[i], q[k - 1], q[k])); far = Math.max(far, d); }
    if (far <= most) return q;
  }
}
function sweep(p, reach) {
  if (p.length < 3) return p;
  let len = 0;
  for (let i = 1; i < p.length; i++) len += Math.hypot(p[i][0] - p[i - 1][0], p[i][1] - p[i - 1][1]);
  const wide = Math.min(reach, len / 6), step = Math.max(0.8, wide / 7, len / 4000), n = Math.max(2, Math.round(len / step));
  if (!(wide > 0.3)) return p;
  const even = [p[0]];
  for (let i = 1, k = 1, done = 0; i < p.length && k < n; i++) {
    const a = p[i - 1], b = p[i], d = Math.hypot(b[0] - a[0], b[1] - a[1]);
    for (; k < n && (k * len) / n <= done + d; k++) { const t = d ? ((k * len) / n - done) / d : 0; even.push([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t]); }
    done += d;
  }
  even.push(p[p.length - 1]);
  const s = wide / (len / n), far = Math.ceil(2.6 * s), w = Array.from({ length: far + 1 }, (_, i) => Math.exp((-i * i) / (2 * s * s))), all = w[0] + 2 * w.slice(1).reduce((a, c) => a + c, 0), m = even.length - 1;
  const soft = (q) => q.map((_, i) => {
    let x = 0, y = 0, r = 0;
    for (let j = -far; j <= far; j++) {
      const k = i + j, g = w[Math.abs(j)], c = q[Math.max(0, Math.min(m, k < 0 ? -k : k > m ? 2 * m - k : k))], e = k < 0 ? q[0] : k > m ? q[m] : null;      // beyond an end the line is thought on, turned about that end
      x += g * (e ? 2 * e[0] - c[0] : c[0]); y += g * (e ? 2 * e[1] - c[1] : c[1]); r += g * c[2];
    }
    return [x / all, y / all, r / all];
  });
  const once = soft(even), twice = soft(once);
  return once.map((c, i) => [2 * c[0] - twice[i][0], 2 * c[1] - twice[i][1], c[2]]);
}
/* Ends that run out like a brush that is set down and lifted. */
export function taper(p, thinnest = 0.45) {
  if (p.length < 3) return p;
  const at = [0];
  for (let i = 1; i < p.length; i++) at.push(at[i - 1] + Math.hypot(p[i][0] - p[i - 1][0], p[i][1] - p[i - 1][1]));
  const len = at[at.length - 1];
  if (!(len > 1e-6)) return [p[0]];
  const r = p[p.length >> 1][2], into = Math.min(len * 0.3, 2.2 * r), outof = Math.min(len * 0.4, 3.4 * r), ease = (t) => (t >= 1 ? 1 : thinnest + (1 - thinnest) * Math.sin((Math.max(0, t) * Math.PI) / 2));
  return p.map((c, i) => [c[0], c[1], c[2] * ease(at[i] / into) * ease((len - at[i]) / outof)]);
}

/* How far a line strays from the straight way between its ends. */
export function strays(p) {
  const a = p[0], b = p[p.length - 1], dx = b[0] - a[0], dy = b[1] - a[1], l = Math.hypot(dx, dy);
  return l < 1e-6 ? Infinity : Math.max(...p.map((c) => Math.abs((c[0] - a[0]) * dy - (c[1] - a[1]) * dx) / l));
}

const off = (p, a, b) => { const dx = b[0] - a[0], dy = b[1] - a[1], l = dx * dx + dy * dy, t = l ? Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / l)) : 0; return Math.hypot(p[0] - a[0] - t * dx, p[1] - a[1] - t * dy); };
/* The distance between two short lines. */
export function apart(a, b, c, d) {
  const side = (p, q, r) => (q[0] - p[0]) * (r[1] - p[1]) - (q[1] - p[1]) * (r[0] - p[0]);
  if (side(a, b, c) * side(a, b, d) < 0 && side(c, d, a) * side(c, d, b) < 0) return 0;
  return Math.min(off(a, c, d), off(b, c, d), off(c, a, b), off(d, a, b));
}

/* A sheet to paint on, over a page. What lies on it is always see-through, so it can never hide the words. */
export function sheet(div, name, W, H, wide = 1) {
  div.querySelectorAll(`.${name}`).forEach((c) => { c.width = c.height = 0; c.remove(); });
  const c = document.createElement("canvas"), k = Math.min((div.offsetWidth * Math.min(devicePixelRatio || 1, 2)) / W, Math.sqrt(4e6 / (W * H))) * wide;
  c.className = `sheet ${name}`; c.width = Math.max(1, Math.round(W * k)); c.height = Math.max(1, Math.round(H * k));
  div.append(c);
  const g = c.getContext("2d");
  g.scale(c.width / W, c.height / H);
  return g;
}

/* ── colors: #rrggbb, or #rrggbbaa for see-through ones ── */
export const hsv = (h, s, v) => { const g = (n) => { const k = (n + h / 60) % 6; return Math.round(255 * (v - v * s * Math.max(0, Math.min(k, 4 - k, 1)))).toString(16).padStart(2, "0"); }; return "#" + g(5) + g(3) + g(1); };
const parts = (hex) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255);
export function toHsv(hex) {
  const [r, g, b] = parts(hex), v = Math.max(r, g, b), d = v - Math.min(r, g, b);
  return [d ? 60 * ((v === r ? (g - b) / d : v === g ? 2 + (b - r) / d : 4 + (r - g) / d) + 6) % 360 : 0, v ? d / v : 0, v];
}
/* The same color for a black page: dark ink becomes light, and keeps its hue. */
export function atNight(hex) {
  const [r, g, b] = parts(hex), hi = Math.max(r, g, b), lo = Math.min(r, g, b), l = (hi + lo) / 2, d = hi - lo, s = d ? d / (1 - Math.abs(2 * l - 1) || 1) : 0;
  if (l > 0.72) return hex;
  const [h] = toHsv(hex), L = 0.95 - 0.32 * Math.min(1, l / 0.72 + s * 0.5), c = (1 - Math.abs(2 * L - 1)) * Math.min(1, s), m = L - c / 2;
  const g2 = (n) => { const k = (n + h / 60) % 6; return Math.round(255 * (m + c * (1 - Math.max(0, Math.min(k, 4 - k, 1))))).toString(16).padStart(2, "0"); };
  return "#" + g2(5) + g2(3) + g2(1);
}
