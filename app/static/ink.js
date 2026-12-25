/* Handwriting on the pages, with Apple Pencil (or a mouse). A line is kept as a list of points and drawn
   as a shape, so it stays sharp at every size. The PDFs are never changed.

   Every line gets its name here. What isn't on the server yet waits in this browser's own storage, so
   nothing is lost when the connection drops or the iPad puts the page away; sending twice does no harm. */
import { keeper, newName } from "/static/keep.js";
import { sheet, shape, thin, curve, flow, taper, steady, strays, apart, hsv, toHsv, atNight } from "/static/stroke.js";
const FULL = 100000;                                      // positions are hundred-thousandths of the page
const NS = "http://www.w3.org/2000/svg";

/* Sizes are in points, on a page 612 points wide. `wide` says how pressure (0 to 1) changes the width. */
const TOOLS = {
  pen: { name: "Pen", layer: "top", size: [0.5, 8], at: 1.9, color: "#15151a", wide: (p) => 0.5 + p },
  brush: { name: "Brush pen", layer: "top", size: [1, 18], at: 3.6, color: "#15151a", wide: (p) => 0.18 + 1.75 * p ** 1.5 },
  pencil: { name: "Pencil", layer: "grain", size: [0.7, 12], at: 2.4, color: "#3a3a42", wide: (p) => 0.65 + 0.7 * p },
  marker: { name: "Marker, round", layer: "under", size: [4, 42], at: 15, color: "#ffd60a", alpha: 0.45, wide: (p) => 0.66 + 0.68 * p, flows: 26 },
  flat: { name: "Highlighter, straight edge", layer: "under", size: [4, 42], at: 14, color: "#ffd60a", alpha: 0.45, wide: () => 1, flat: true, flows: 22 },
  text: { name: "Text highlighter: snaps to the words", marks: true },
  under: { name: "Underliner: snaps to the words", layer: "top", size: [0.5, 5], at: 1.4, color: "#c4262e", wide: () => 1 },
  eraser: { name: "Eraser", size: [4, 40], at: 9 },
};
const OLD = { pen: { black: "#15151a", blue: "#1f4fc4", red: "#c4262e", green: "#1c7a3e" }, marker: { yellow: "#ffd60a", green: "#58d64a", blue: "#3da9ff", pink: "#ff5fa2" } };      // how colors were called at first
const INKS = ["#15151a", "#4a4a52", "#8e8e95", "#6b3f1d", "#a8642a", "#7a1420", "#c4262e", "#ff453a", "#e8590c", "#ff9f0a", "#b58900", "#5c7a1c", "#1c7a3e", "#2fb35a", "#0b7285", "#17a2b8", "#1f4fc4", "#3b82f6", "#3730a3", "#6d28d9", "#a855f7", "#be185d", "#ec4899", "#ffffff"];
const LIGHTS = ["#ffd60a", "#ffb340", "#ff8a3d", "#ff6b6b", "#ff5fa2", "#e07bff", "#a98bff", "#7c9bff", "#3da9ff", "#4fd6e8", "#3fd9b0", "#58d64a", "#b5e02d", "#c9b28f", "#b8b8c0"];

export function initInk(ctx) {
  const { V, $, store, scroller, pagesEl, toast, byId, esc } = ctx;
  const btn = $("#writeBtn"), bar = $("#inkbar"), side = $("#inkside"), panel = $("#inkpanel"), live = $("#live"), pen2d = live.getContext("2d", { desynchronized: true });
  const saved = store.get("inkTools", {});
  let on = false, tool = TOOLS[store.get("inkTool", "pen")] ? store.get("inkTool", "pen") : "pen", recent = store.get("inkRecent", []), smooth = store.get("inkSmooth", 0.45);
  let left = store.get("inkLeft", false), oneFinger = store.get("inkOneFinger", false), penKnown = store.get("inkPencil", false);
  const set_ = Object.fromEntries(Object.entries(TOOLS).map(([k, t]) => [k, { size: t.at, color: t.color, alpha: t.alpha ?? 1, ...saved[k] }]));
  const grain = Object.assign(new Image(), { onload: () => document.documentElement.classList.add("grained"), src: "/static/grain.png" });      // without it a pencil line is drawn plain; a mask that is missing would hide it
  let key = null, lines = new Map(), byPage = new Map();
  let now = null, frame = 0, penAt = -1e9, hinted = false;

  /* ── what is on the pages ── */
  const add = (s) => { lines.set(s.id, s); if (!byPage.has(s.page)) byPage.set(s.page, new Set()); byPage.get(s.page).add(s); };
  const drop = (s) => { const own = lines.get(s.id); lines.delete(s.id); byPage.get(s.page)?.delete(own); };      // it may have been read again since
  function reset() { cancel(); key = null; lines = new Map(); byPage = new Map(); }
  function loaded(k, list) {                                // everything the server has, then what is still on its way
    if (now) finish();
    key = k; lines = new Map(); byPage = new Map();
    for (const s of list || []) add(s);
    const fresh = arrived.filter((o) => Date.now() - o.at < 20000);      // the list may have been made just before these arrived
    for (const o of [...fresh, ...waiting]) if (o.key === key) { if (o.do === "add") { if (!lines.has(o.s.id)) add(o.s); } else if (o.do === "del") { const s = lines.get(o.id); if (s) drop(s); } else if (o.s && !lines.has(o.id)) add(o.s); }
    for (const n of V.rendered.keys()) draw(n);
  }
  const box = (n) => { const st = V.divs[n - 1].style; return [+st.getPropertyValue("--w"), +st.getPropertyValue("--h")]; };
  const kind = (s) => TOOLS[s.tool]?.layer ? TOOLS[s.tool] : TOOLS.pen;      // a tool from a later version is drawn as a pen
  const radius = (s, w, p) => (s.width / 2) * (w / 612) * kind(s).wide(p / 100);
  function points(s, w, h) {
    const out = [], a = s.pts;
    for (let i = 0; i < a.length; i += 3) out.push([(a[i] / FULL) * w, (a[i + 1] / FULL) * h, radius(s, w, a[i + 2])]);
    return out;
  }
  /* what a color looks like by day and by night, and how much shows through: a highlighter never hides the words */
  function looks(s) {
    const under = kind(s).layer === "under", c = OLD[s.tool]?.[s.color] || (/^#[0-9a-f]{6}/.test(s.color) ? s.color : "#15151a"), day = c.slice(0, 7);
    const a = c.length > 7 ? parseInt(c.slice(7, 9), 16) / 255 : under ? 0.45 : 1;
    return { day, night: under ? day : atNight(day), a: under ? Math.min(0.62, a) : a };
  }
  function draw(n) {
    const div = V.divs[n - 1];
    if (!div || !V.rendered.has(n)) return;
    div.querySelectorAll(".hand").forEach((el) => el.remove());
    if (!byPage.get(n)?.size) return;
    const [w, h] = box(n);
    for (const s of byPage.get(n)) if (kind(s).layer !== "under") put(div, s, w, h);
    lights(n);
  }
  /* the highlighters of a page, painted: what shows through is part of the paint */
  function lights(n) {
    const div = V.divs[n - 1], list = [...(byPage.get(n) || [])].filter((s) => kind(s).layer === "under");
    if (!div || !V.rendered.has(n)) return;
    if (!list.length) return div.querySelectorAll(".lights").forEach((c) => c.remove());
    const [w, h] = box(n), g = sheet(div, "lights", w, h);
    for (const s of list) {
      const c = looks(s);
      if (s.wash?.w !== w || s.wash?.h !== h) s.wash = { w, h, paths: wash(points(s, w, h), kind(s), w).map((d) => new Path2D(d)) };
      brush(g, s.wash.paths, c.day, c.a);
    }
  }
  /* a highlighter's line: flowing, and soft at the edges. It is laid down in thin coats, each a little narrower. */
  function wash(p, T, w) {
    const z = w / 612, line = flow(p, T.flows * z, 0.72 * (p[p.length >> 1]?.[2] || 1)), a = T.flat ? line : taper(line);
    return (T.flat ? [1] : [1.07, 1, 0.93, 0.85]).map((k) => shape(k === 1 ? a : a.map((c) => [c[0], c[1], c[2] * k]), T.flat));
  }
  function brush(g, paths, color, a) { g.fillStyle = color; g.globalAlpha = 1 - (1 - a) ** (1 / paths.length); for (const p of paths) g.fill(p); g.globalAlpha = 1; }
  const outline = (s, w, h) => { if (s.shape?.w !== w || s.shape?.h !== h) s.shape = { w, h, d: shape(curve(points(s, w, h)), kind(s).flat) }; return s.shape.d; };
  function put(div, s, w, h) {
    const layer = kind(s).layer;
    let svg = div.querySelector(`.hand.${layer}`);
    if (!svg) {
      svg = document.createElementNS(NS, "svg");
      for (const [k, v] of Object.entries({ class: `hand ${layer}`, viewBox: `0 0 ${w} ${h}`, preserveAspectRatio: "none", "aria-hidden": "true" })) svg.setAttribute(k, v);
      div.append(svg);
    }
    const p = document.createElementNS(NS, "path"), c = looks(s);
    p.setAttribute("d", outline(s, w, h)); p.setAttribute("fill-opacity", c.a.toFixed(2)); p.dataset.line = s.id;
    p.style.setProperty("--day", c.day); p.style.setProperty("--dark", c.night);
    svg.append(p);
  }
  function show(s) { if (lines.has(s.id)) return; add(s); const div = V.divs[s.page - 1]; if (div && V.rendered.has(s.page)) kind(s).layer === "under" ? lights(s.page) : put(div, s, ...box(s.page)); }
  function hide(s) { drop(s); if (kind(s).layer === "under") return lights(s.page); V.divs[s.page - 1]?.querySelector(`[data-line="${s.id}"]`)?.remove(); }

  /* ── saving ── */
  const stored = keeper("inkWaiting", () => toast("This device has no room to keep unsaved handwriting. Stay on this page until it is saved.", "", null, 12000));
  let waiting = stored.left, arrived = [], sending = null, wait = 0, tries = 0;
  const keep = () => stored.save(waiting);
  function queue(ops) {
    const d = byId(V.id) || {}, about = { key, doc: V.id, pages: V.pdf?.numPages, title: d.title, author: d.author, year: d.year };
    waiting.push(...ops.map((o) => ({ ...about, ...(o.s ? { ...o, s: plain(o.s) } : o) })));
    keep(); tell(); send();
  }
  const plain = (s) => ({ id: s.id, page: s.page, tool: s.tool, color: s.color, width: s.width, pts: s.pts });
  function batch() {
    const first = waiting[0], out = [];
    let weight = 0;
    for (const o of waiting) { if (o.key !== first.key || (out.length && (weight += o.s?.pts.length || 1) > 60000) || out.length >= 300) break; out.push(o); }
    return out;
  }
  async function send(last = false) {
    clearTimeout(wait);
    if (sending || !waiting.length) return sending;
    let some = tries > 1000 ? [waiting[0]] : batch();
    sending = (async () => {
      try {
        const { key, doc, pages, title, author, year } = some[0];
        const r = await fetch("/api/notes/ink", { method: "POST", headers: { "Content-Type": "application/json" }, keepalive: last,
          body: JSON.stringify({ key, doc, pages, title, author, year, ops: some.map((o) => (o.do === "add" ? { do: "add", s: o.s } : { do: o.do, id: o.id })) }) });
        if (r.status === 400 && some.length > 1) { tries = 1001; return; }      // one of them is odd: find it, one at a time
        if (r.status === 400) toast("One line couldn’t be saved in your library. It is kept on this device; please mention it.", "OK", () => {}, 20000);
        if (r.status === 400) store.set("inkRefused", [...store.get("inkRefused", []), ...some].slice(-50));      // set aside, not thrown away
        else if (!r.ok) throw Object.assign(new Error(), { status: r.status });
        waiting = waiting.slice(some.length);
        if (r.ok) arrived = [...arrived.filter((o) => Date.now() - o.at < 20000), ...some.map((o) => ({ ...o, at: Date.now() }))];
        if (r.ok && !waiting.length) tries = 0;
        keep();
      } catch (err) {
        tries = Math.min(tries + 1, 1000);
        if (tries === 2 || err.status === 401) toast(err.status === 401 ? "You’re signed out. What you wrote is kept on this device and is sent once you’re back in." : "Your library can’t be reached. What you write is kept on this device and sent later.", err.status === 401 ? "Sign in" : "", ctx.signIn, err.status === 401 ? 60000 : 9000);
      }
    })();
    await sending;
    sending = null;
    tell();
    if (waiting.length) wait = setTimeout(send, !tries || tries > 1000 ? 0 : Math.min(15000, 1500 * tries));
  }
  function tell() { const el = bar.querySelector(".state"); if (el) el.textContent = waiting.length ? (tries && tries <= 1000 ? "Kept here, not sent yet" : "Saving…") : ""; }
  if (waiting.length) { keep(); send(); }
  window.addEventListener("online", () => send());
  const leave = () => { if (now) finish(); if (waiting.length) send(JSON.stringify(waiting).length < 50000); };
  window.addEventListener("pagehide", leave);
  document.addEventListener("visibilitychange", () => (document.hidden ? leave() : send()));

  /* ── doing and undoing ── */
  function did(back, again) { const at = key; ctx.did(() => at === key && back(), () => at === key && again()); }
  const wrote = (list) => did(() => { list.forEach(hide); queue(list.map((s) => ({ do: "del", id: s.id }))); }, () => { list.forEach(show); queue(list.map((s) => ({ do: "back", id: s.id, s }))); });
  const rubbed = (list) => did(() => { list.forEach(show); queue(list.map((s) => ({ do: "back", id: s.id, s }))); }, () => { list.forEach(hide); queue(list.map((s) => ({ do: "del", id: s.id }))); });

  /* ── writing ── */
  function room() {                                         // the sheet for the line being written lies over what can be seen
    const v = scroller.getBoundingClientRect(), m = $("#main").getBoundingClientRect(), k = Math.min(devicePixelRatio || 1, 2), w = scroller.clientWidth, h = scroller.clientHeight;
    if (live.width !== Math.round(w * k) || live.height !== Math.round(h * k)) { live.width = Math.round(w * k); live.height = Math.round(h * k); }
    Object.assign(live.style, { left: v.left - m.left + "px", top: v.top - m.top + "px", width: w + "px", height: h + "px" });
    return { v, k };
  }
  function down(e) {
    if (!on || !V.pdf || e.pointerType === "touch") return;
    const eraser = e.button === 5 || e.buttons & 32;
    if (e.button && !eraser) return;
    if (e.pointerType === "pen") { penAt = performance.now(); if (!penKnown) store.set("inkPencil", (penKnown = true)); lift(); }
    const s = ctx.spot({ target: document.elementFromPoint(e.clientX, e.clientY) || e.target, clientX: e.clientX, clientY: e.clientY });      // the page may just have gone back to its place
    if (!s) return;
    e.preventDefault(); e.stopPropagation();
    if (now) finish();
    if (!key) return toast("One moment, your notes for this PDF are still loading.");
    ctx.stopAiming(); closePanel();
    document.activeElement?.blur?.();
    getSelection().removeAllRanges();
    const t = eraser ? "eraser" : tool, [w, h] = box(s.n), my = set_[t], T = TOOLS[t];
    now = { id: e.pointerId, tool: t, T, n: s.n, pg: s.pg, w, h, p: [], gone: [], pen: e.pointerType === "pen", hand: steady(T.layer === "under" ? Math.max(smooth, 0.5) : smooth), still: null, straight: false,
      s: T.layer && t !== "under" ? { id: newName(), page: s.n, tool: t, color: my.color + (T.alpha ? Math.round(my.alpha * 255).toString(16).padStart(2, "0") : ""), width: Math.round(my.size * 100) / 100 } : null };
    now.view = room();
    try { pagesEl.setPointerCapture(e.pointerId); } catch {}
    live.className = T.layer || "under";
    if (now.s) { const c = looks(now.s), dark = scroller.classList.contains("night"); now.fill = dark ? c.night : c.day; now.a = c.a; }
    if (T.marks || t === "under") {
      now.words = wordsOn(s.pg);
      if (!now.words.length) { now = null; return toast(V.divs[s.n - 1].querySelector(".textLayer") ? "This page is a picture, so there are no words to snap to. Use the straight-edge highlighter here." : "One moment, the words on this page are still loading."); }
    }
    take(e);
  }
  function take(e) {
    const r = now.pg.getBoundingClientRect();
    now.r = r;
    let list = e.getCoalescedEvents?.() || [];
    if (!list.length) list = [e];
    const place = (q) => [Math.max(0, Math.min(now.w, ((q.clientX - r.left) / r.width) * now.w)), Math.max(0, Math.min(now.h, ((q.clientY - r.top) / r.height) * now.h))];
    for (const q of list) {
      const [x, y] = place(q);
      if (now.tool === "eraser") { rub(x, y); continue; }
      if (now.words) { now.from ||= [x, y]; now.end = [x, y]; continue; }
      const last = now.p[now.p.length - 1], force = now.pen && q.pressure > 0 ? q.pressure : now.pen && last ? last[2] : now.T.flows || now.tool === "brush" ? pace(q) : 0.5, pr = last ? last[2] + (force - last[2]) * (now.T.flows ? 0.12 : 0.28) : now.T.flows ? force : force * 0.8;
      hold(q);
      if (now.straight) { now.end = [x, y, now.p[0][2]]; continue; }
      const [cx, cy] = now.hand(q.clientX, q.clientY, q.timeStamp || e.timeStamp), [nx, ny] = place({ clientX: cx, clientY: cy });
      if (!last || Math.hypot(nx - last[0], ny - last[1]) * (r.width / now.w) > 0.7) now.p.push([nx, ny, pr]);
      now.end = [x, y, pr];
    }
    const guess = now.pen && now.s && !now.straight && e.getPredictedEvents?.()[0];
    now.guess = guess ? [...place(guess), now.end[2]] : null;      // where the Pencil will be when this is on the screen; only drawn, never kept
    if (!frame) frame = requestAnimationFrame(paint);
  }
  /* holding still at the end of a line makes it straight */
  function hold(q) {
    if (now.straight || now.tool === "brush") return;
    if (now.still && Math.hypot(q.clientX - now.still.x, q.clientY - now.still.y) < 4) return;
    clearTimeout(now.still?.timer);
    const mine = now;
    now.still = { x: q.clientX, y: q.clientY, timer: setTimeout(() => {
      if (now !== mine || now.p.length < 4) return;
      const p = whole(), len = Math.hypot(now.end[0] - p[0][0], now.end[1] - p[0][1]);
      if (len < 28 || strays(p) > 0.14 * len) return;
      const mean = p.reduce((a, c) => a + c[2], 0) / p.length;
      now.p = [[p[0][0], p[0][1], mean]]; now.straight = true; now.end = [now.end[0], now.end[1], mean]; now.guess = null;
      paint();
    }, 460) };
  }
  function pace(q) {
    const t = q.timeStamp, was = now.pace;
    now.pace = { x: q.clientX, y: q.clientY, t, v: was ? was.v + (Math.hypot(q.clientX - was.x, q.clientY - was.y) / Math.max(4, t - was.t) - was.v) * 0.2 : 0.6 };
    return Math.max(0.28, Math.min(0.72, 0.72 - 0.17 * now.pace.v));
  }
  const press = (p) => Math.round(Math.max(0, Math.min(1, p)) * 100);
  const wide = (p) => [p[0], p[1], radius(now.s, now.w, press(p[2]))];
  function whole(guess = false) {                           // up to where the pencil is
    const p = now.p.slice();
    for (const e of [now.end, guess && now.guess]) { const a = p[p.length - 1]; if (a && e && Math.hypot(a[0] - e[0], a[1] - e[1]) > 0.05) p.push(e); }
    return p;
  }
  function paint() {
    frame = 0;
    pen2d.setTransform(1, 0, 0, 1, 0, 0);
    pen2d.clearRect(0, 0, live.width, live.height);
    if (!now || !(now.p.length || now.words)) return;
    const { k } = now.view, v = scroller.getBoundingClientRect(), r = now.pg.getBoundingClientRect(), z = r.width / now.w;
    if (now.words) {
      pen2d.setTransform(k, 0, 0, k, -k * v.left, -k * v.top);
      const under = now.tool === "under", c = under ? looks({ tool: "under", color: set_.under.color }) : null, dark = scroller.classList.contains("night");
      pen2d.globalAlpha = under ? 1 : 0.5;
      pen2d.fillStyle = under ? (dark ? c.night : c.day) : getComputedStyle($(`.dot.${ctx.markColor()}`) || bar).getPropertyValue("--dot") || "#f4cd2a";
      for (const q of rows(chosen())) { const t = set_.under.size * (now.w / 612) * z; under ? pen2d.fillRect(q.left, q.bottom - t * 0.2, q.width, t) : pen2d.fillRect(q.left, q.top, q.width, q.height); }
      pen2d.globalAlpha = 1;
      return;
    }
    pen2d.setTransform(k * z, 0, 0, k * z, k * (r.left - v.left), k * (r.top - v.top));
    pen2d.fillStyle = now.fill; pen2d.globalAlpha = now.a;
    if (now.T.layer === "grain") live.style.webkitMaskPosition = live.style.maskPosition = `${r.left - v.left}px ${r.top - v.top}px`;      // the same grain as the page will have
    if (now.T.flows) brush(pen2d, wash(whole(true).map(wide), now.T, now.w).map((d) => new Path2D(d)), now.fill, now.a);
    else pen2d.fill(new Path2D(shape(curve(whole(true).map(wide)), now.T.flat)));
    pen2d.globalAlpha = 1;
  }
  function finish() {
    const was = now;
    clearTimeout(was.still?.timer);
    if (was.words) { const r = chosen(); was.tool === "under" ? underline(rows(r), was) : r && ctx.markRange(r); }
    let p = was.s && whole();
    if (was.s && p.length) {
      const s = was.s, far = Math.hypot(p[p.length - 1][0] - p[0][0], p[p.length - 1][1] - p[0][1]);
      if (was.T.flat && far > 12 && strays(p) < Math.max(3, 0.035 * far)) {      // the straight-edge highlighter evens out what was meant to be straight
        const a = p[0].slice(), b = p[p.length - 1].slice();
        if (Math.abs(b[1] - a[1]) < 0.07 * Math.abs(b[0] - a[0])) a[1] = b[1] = p.reduce((t, c) => t + c[1], 0) / p.length;
        p = [a, b];
      }
      const slim = thin(p.map((a) => [a[0], a[1], radius(s, was.w, press(a[2])), press(a[2])]), 0.06 * (was.w / 612));
      s.pts = slim.slice(0, 29000).flatMap((a) => [Math.round((a[0] / was.w) * FULL), Math.round((a[1] / was.h) * FULL), a[3]]);
      show(s); queue([{ do: "add", s }]); wrote([s]);
      if (was.T.layer === "under" || was.tool !== "pencil") used(set_[was.tool].color);
    }
    if (was.gone.length) { queue(was.gone.map((s) => ({ do: "del", id: s.id }))); rubbed(was.gone); }
    now = null;
    if (was.pen) penAt = performance.now();
    cancelAnimationFrame(frame); paint();
  }
  function cancel() { if (now) finish(); }                   // even a line that was cut short is kept; it can be undone
  /* the eraser takes away whole lines that it touches */
  function rub(x, y) {
    const reach = (set_.eraser.size * now.w) / now.r.width, from = now.end || [x, y];
    now.end = [x, y];
    for (const s of [...(byPage.get(now.n) || [])]) {
      const p = points(s, now.w, now.h);
      let hit = false;
      for (let i = 0; i < p.length && !hit; i++) hit = apart(p[Math.max(0, i - 1)], p[i], from, [x, y]) < reach + p[i][2];
      if (hit) { hide(s); now.gone.push(s); }
    }
  }

  /* ── the tools that snap to the words ── */
  function wordsOn(pg) {                                     // every piece of text on the page, and where it stands
    const out = [], walk = document.createTreeWalker(pg.querySelector(".textLayer") || document.createElement("i"), NodeFilter.SHOW_TEXT);
    for (let t = walk.nextNode(); t; t = walk.nextNode()) if (t.data.trim() && !t.parentElement.classList.contains("read")) { const r = document.createRange(); r.selectNodeContents(t); const q = r.getBoundingClientRect(); if (q.width > 0.5) out.push({ t, q }); }
    return out;
  }
  function spotIn([x, y]) {                                  // the letter nearest to a point
    const r = now.r, px = r.left + (x / now.w) * r.width, py = r.top + (y / now.h) * r.height;
    let best = null, least = Infinity;
    for (const o of now.words) {
      const dy = Math.max(0, o.q.top - py, py - o.q.bottom), dx = Math.max(0, o.q.left - px, px - o.q.right), d = dy * 6 + dx;
      if (d < least) { least = d; best = o; }
    }
    const n = best.t.length, g = document.createRange();
    let at = 0, near = Infinity;
    for (let i = 0; i < n; i++) {
      g.setStart(best.t, i); g.setEnd(best.t, i + 1);
      const q = g.getBoundingClientRect(), d = q.width ? Math.hypot(Math.max(0, q.left - px, px - q.right), Math.max(0, q.top - py, py - q.bottom)) + 0.01 * Math.hypot((q.left + q.right) / 2 - px, (q.top + q.bottom) / 2 - py) : Infinity;
      if (d < near) { near = d; at = i; }
    }
    return { t: best.t, at };
  }
  function chosen() {
    if (!now.end) return null;
    const LETTER = /[\p{L}\p{N}\p{M}\p{Cs}'’ʾʿ-]/u, g = document.createRange();      // Cs: half of an Ugaritic or cuneiform letter
    const beside = (t, way) => { const box = t.parentElement.closest("[data-t]"), all = [], w = box && document.createTreeWalker(box, NodeFilter.SHOW_TEXT); while (w?.nextNode()) if (w.currentNode.length) all.push(w.currentNode); return all[all.indexOf(t) + way]; };      // a word can be in pieces where a search has marked it
    let a = spotIn(now.from), b = spotIn(now.end);
    if (a.t === b.t ? a.at > b.at : a.t.compareDocumentPosition(b.t) & Node.DOCUMENT_POSITION_PRECEDING) [a, b] = [b, a];
    let i = a.at, j = b.at + 1;
    for (;;) {
      while (i > 0 && LETTER.test(a.t.data[i]) && LETTER.test(a.t.data[i - 1])) i--;
      const t = i === 0 && LETTER.test(a.t.data[0]) && beside(a.t, -1);
      if (!t || !LETTER.test(t.data[t.length - 1])) break;
      a = { t }; i = t.length - 1;
    }
    for (;;) {
      while (j < b.t.length && LETTER.test(b.t.data[j - 1]) && LETTER.test(b.t.data[j])) j++;
      const t = j === b.t.length && LETTER.test(b.t.data[j - 1]) && beside(b.t, 1);
      if (!t || !LETTER.test(t.data[0])) break;
      b = { t }; j = 1;
    }
    g.setStart(a.t, i); g.setEnd(b.t, j);
    return g;
  }
  const rows = (range) => (range ? ctx.rowsOf(range) : []);
  function underline(list, was) {
    const r = was.r, made = list.filter((q) => q.width > 1).map((q) => {
      const gap = (set_.under.size / 2) * (r.width / 612), X = (x) => Math.round(((x - r.left) / r.width) * FULL), Y = (y) => Math.round(((y - r.top) / r.height) * FULL), aside = q.height > 1.8 * q.width;      // words printed sideways get their line beside them
      return { id: newName(), page: was.n, tool: "under", color: set_.under.color, width: set_.under.size, pts: aside ? [X(q.right + gap), Y(q.top), 50, X(q.right + gap), Y(q.bottom), 50] : [X(q.left), Y(q.bottom + gap), 50, X(q.right), Y(q.bottom + gap), 50] };
    });
    if (!made.length) return;
    made.forEach(show); queue(made.map((s) => ({ do: "add", s }))); wrote(made); used(set_.under.color);
  }

  pagesEl.addEventListener("pointerdown", down, true);
  window.addEventListener("pointermove", (e) => { if (now && e.pointerId === now.id) { e.stopPropagation(); take(e); } }, true);
  for (const t of ["pointerup", "pointercancel"]) window.addEventListener(t, (e) => { if (now && e.pointerId === now.id) { e.stopPropagation(); if (t === "pointerup") take(e); if (now) finish(); } }, true);
  pagesEl.addEventListener("click", (e) => { if (on) { e.stopPropagation(); e.preventDefault(); } }, true);
  scroller.addEventListener("scroll", () => { if (now && !frame) frame = requestAnimationFrame(paint); }, { passive: true });

  /* ── the resting hand ──
     While writing, the Pencil writes and nothing else touches the page by accident. The page moves only with two fingertips
     that come down together. Whatever lands during or just after a line, is as broad as a palm, or lies there next to one
     of those is a resting hand, and stays one until it is lifted. */
  const PALM = 36, hand = new Set(), came = new Map();      // came: when each finger arrived
  let two = null;
  const broad = (t) => Math.max(t.radiusX || 0, t.radiusY || 0) > PALM, stylus = (t) => t.touchType === "stylus";
  const recently = (ms) => !!now?.pen || performance.now() - penAt < ms;
  function lift() { two = null; ctx.gesture.cancel(); }      // the Pencil has come down: the fingers were the hand arriving, and a page that still glides stands still
  const allHands = (e) => { for (const t of e.touches) if (!stylus(t)) hand.add(t.identifier); lift(); };
  function touchStart(e) {
    if (!on) return;
    const inside = scroller.contains(e.target), touches = [...e.touches], t0 = performance.now();
    for (const id of [...hand, ...came.keys()]) if (!touches.some((t) => t.identifier === id)) { hand.delete(id); came.delete(id); }      // whose end was never reported
    for (const t of touches) if (!came.has(t.identifier)) came.set(t.identifier, t0);
    if (!inside) { if ([...e.changedTouches].some((t) => !stylus(t) && (broad(t) || recently(450)))) { for (const t of e.changedTouches) hand.add(t.identifier); stop(e); } return; }      // a palm on the tools presses nothing
    if ([...e.changedTouches].some(stylus)) { allHands(e); return stop(e); }
    if (!penKnown) return;                                  // no Pencil here so far: fingers scroll as always
    if (recently(500) || hand.size || touches.some(broad) || touches.length > 2) { allHands(e); return stop(e); }
    if (oneFinger && touches.length === 1) return;
    stop(e);
    if (touches.length === 1) return;
    const [a, b] = touches, far = Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY);
    if (Math.abs(came.get(a.identifier) - came.get(b.identifier)) > 280 || far < 48) return allHands(e);      // fingertips that belong together come together
    two = [a.identifier, b.identifier];
    ctx.gesture.start(pair(e));
  }
  const pair = (e) => { const [a, b] = [...e.touches].filter((t) => two.includes(t.identifier)); return { x: (a.clientX + b.clientX) / 2, y: (a.clientY + b.clientY) / 2, far: Math.max(20, Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY)) }; };
  function touchMove(e) {
    if (!on || !scroller.contains(e.target)) return;
    const mine = [...e.changedTouches];
    if (mine.some(stylus) || now || hand.size) return stop(e);
    if (!penKnown) return;
    if ([...e.touches].some(broad)) { allHands(e); return stop(e); }      // it was the edge of a hand rolling down
    if (oneFinger && e.touches.length === 1 && !two) return;
    stop(e);
    if (two && [...e.touches].filter((t) => two.includes(t.identifier)).length === 2) ctx.gesture.move(pair(e));
  }
  function touchEnd(e) {
    for (const t of e.changedTouches) { hand.delete(t.identifier); came.delete(t.identifier); }
    if (!e.touches.length) hand.clear();
    if (two && [...e.changedTouches].some((t) => two.includes(t.identifier))) { two = null; ctx.gesture.end(); for (const t of e.touches) hand.add(t.identifier); }      // the finger that stays a moment longer moves nothing
  }
  const stop = (e) => { if (e.cancelable) e.preventDefault(); e.stopPropagation(); };
  for (const [t, go] of [["touchstart", touchStart], ["touchmove", touchMove]]) document.addEventListener(t, go, { capture: true, passive: false });
  for (const t of ["touchend", "touchcancel"]) document.addEventListener(t, touchEnd, true);
  document.addEventListener("pointerdown", (e) => {
    if (e.pointerType !== "pen" || on || hinted || !pagesEl.contains(e.target)) return;
    hinted = true;
    toast("To write with your Pencil, turn on Write.", "Write", () => set(true), 8000);
  });

  /* ── the tools ── */
  const icon = { pen: '<path d="M4 20l1-4L16.500 4.500a2.100 2.100 0 0 1 3 3L8 19z"/><path d="M14.500 6.500l3 3"/>',
    brush: '<path d="M19.500 4.500c-4 1.500-8.500 6-10 9.500l1.500 1.500c3.500-1.500 7-6.500 8.500-11z"/><path d="M9 14.500c-2 0-3 1.200-3.200 3-.1 1-.8 1.800-1.800 2 2.500.8 6 .3 6.800-3.300"/>',
    pencil: '<path d="M5 19l1.200-4.500L15.700 5l3.300 3.300-9.500 9.500z"/><path d="M6.200 14.500l3.300 3.300M13.500 7.200l3.300 3.300"/>',
    marker: '<path d="M9 14.500 6.500 12 15 3.500 20.500 9 12 17.500z"/><path d="M6.500 12 5 15.500 8.500 19 12 17.500"/>',
    flat: '<path d="M8 11l6.500-7 5.500 5.500-7 6.500z"/><path d="M8 11l-2.500 2.500 5 5L13 16"/><path d="M4 21h9" stroke-width="2.600"/>',
    text: '<path d="M7 16 12 4.500 17 16M8.700 12h6.600"/><path d="M4 20.500h16" stroke-width="3.200" opacity=".45"/>',
    under: '<path d="M7 4v6.500a5 5 0 0 0 10 0V4"/><path d="M5.500 20h13" stroke-width="2.200"/>',
    eraser: '<path d="M8.500 19 3.500 14a1.500 1.500 0 0 1 0-2.100l8-8a1.500 1.500 0 0 1 2.100 0l6 6a1.500 1.500 0 0 1 0 2.100L12.500 19z"/><path d="M8 8l7.500 7.500M8.500 19H20"/>',
    undo: '<path d="M8 5 4 9l4 4"/><path d="M4 9h10a5.500 5.500 0 0 1 0 11h-3"/>', redo: '<path d="M16 5l4 4-4 4"/><path d="M20 9H10a5.500 5.500 0 0 0 0 11h3"/>',
    more: '<path d="M4 7h9M17 7h3M4 17h3M11 17h9"/><circle cx="15" cy="7" r="2"/><circle cx="9" cy="17" r="2"/>' };
  const svg = (k) => `<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${icon[k]}</svg>`;
  const button = (k) => `<button class="icon${tool === k ? " on" : ""}" data-tool="${k}" title="${TOOLS[k].name}" aria-label="${TOOLS[k].name}" aria-pressed="${tool === k}">${svg(k)}</button>`;
  const swatch = (c, now_) => `<button class="sw${c === now_ ? " on" : ""}" data-ink="${c}" style="--c:${c}" title="${c}" aria-label="Color ${c}" aria-pressed="${c === now_}"></button>`;
  const inked = () => !!TOOLS[tool].color;
  function drawBar() {
    const c = set_[tool].color;
    bar.innerHTML = `<span class="set">${["pen", "brush", "pencil"].map(button).join("")}</span><span class="vr"></span><span class="set">${["marker", "flat", "text", "under"].map(button).join("")}</span><span class="vr"></span>${button("eraser")}<span class="vr"></span>` +
      (TOOLS[tool].marks ? `<span class="quick">${ctx.markColors.map((m) => `<button class="dot ${m}${m === ctx.markColor() ? " on" : ""}" data-mark-color="${m}" title="${m}" aria-label="${m}"></button>`).join("")}</span>`
        : inked() ? `<button class="well" data-panel="color" style="--c:${c}" title="Colors" aria-label="Colors"></button><span class="quick">${[...new Set([...recent, ...(TOOLS[tool].alpha ? LIGHTS : INKS)])].filter((x) => x !== c && (TOOLS[tool].alpha ? LIGHTS.includes(x) || toHsv(x)[2] > 0.75 : true)).slice(0, 5).map((x) => swatch(x)).join("")}</span>` : `<span class="tip">Touch a line to remove it</span>`) +
      `<button class="icon" data-panel="more" title="Writing settings" aria-label="Writing settings">${svg("more")}</button><span class="grow"></span><span class="state" aria-live="polite"></span>
      <button class="icon" data-step="undo" title="Undo (⌘Z)" aria-label="Undo">${svg("undo")}</button><button class="icon" data-step="redo" title="Redo (⇧⌘Z)" aria-label="Redo">${svg("redo")}</button><button class="chipbtn" data-done>Done</button>`;
    drawSide();
    tell();
  }
  const keepTools = () => store.set("inkTools", Object.fromEntries(Object.entries(set_).map(([k, v]) => [k, v])));
  function used(c) { if (recent[0] === c) return; recent = [c, ...recent.filter((x) => x !== c)].slice(0, 8); store.set("inkRecent", recent); if (on) drawBar(); }
  function pick(c) { set_[tool].color = c; keepTools(); drawBar(); if (open_ === "color") mark(); }

  /* the two sliders at the side: size, and for highlighters how strong */
  const curveOf = (t) => { const [a, b] = TOOLS[t].size; return { to: (v) => a + (b - a) * v * v, from: (s) => Math.sqrt(Math.max(0, (s - a) / (b - a))) }; };
  function drawSide() {
    const t = TOOLS[tool];
    side.hidden = !on || !t.size;
    side.classList.toggle("right", left);
    if (side.hidden) return;
    side.innerHTML = `<div class="slide" data-slide="size" role="slider" tabindex="0" aria-label="Size" aria-valuemin="0" aria-valuemax="100"><i></i></div>${t.alpha ? `<div class="slide" data-slide="alpha" role="slider" tabindex="0" aria-label="Strength" aria-valuemin="0" aria-valuemax="100"><i></i></div>` : ""}<div class="tryout" hidden><b></b></div>`;
    placeKnobs();
  }
  const amount = (k) => (k === "size" ? curveOf(tool).from(set_[tool].size) : (set_[tool].alpha - 0.12) / 0.5);
  function placeKnobs() { for (const el of side.querySelectorAll(".slide")) { const v = Math.max(0, Math.min(1, amount(el.dataset.slide))); el.style.setProperty("--v", v); el.setAttribute("aria-valuenow", Math.round(v * 100)); } }
  function slideTo(k, v, el) {
    v = Math.max(0, Math.min(1, v));
    if (k === "size") set_[tool].size = Math.round(curveOf(tool).to(v) * 100) / 100; else set_[tool].alpha = 0.12 + 0.5 * v;
    placeKnobs(); keepTools();
    const t = side.querySelector(".tryout"), b = t.firstElementChild, n = +V.divs[V.cur - 1]?.offsetWidth || 612, d = tool === "eraser" ? 2 * set_.eraser.size : Math.max(1.5, (set_[tool].size * n) / 612);
    t.hidden = !el; b.style.cssText = `width:${d}px;height:${d}px;--c:${set_[tool].color || "transparent"};opacity:${TOOLS[tool].alpha ? set_[tool].alpha : 1}`;
    b.classList.toggle("ring", tool === "eraser");
  }
  let sliding = null;
  side.addEventListener("pointerdown", (e) => { const el = e.target.closest(".slide"); if (!el || (e.pointerType === "touch" && (recently(450) || Math.max(e.width || 0, e.height || 0) > 2 * PALM))) return; e.preventDefault(); sliding = { el, id: e.pointerId }; try { side.setPointerCapture(e.pointerId); } catch {} move(e); });
  const move = (e) => { const r = sliding.el.getBoundingClientRect(); slideTo(sliding.el.dataset.slide, 1 - (e.clientY - r.top - 12) / (r.height - 24), sliding.el); };
  side.addEventListener("pointermove", (e) => { if (sliding?.id === e.pointerId) move(e); });
  for (const t of ["pointerup", "pointercancel"]) side.addEventListener(t, (e) => { if (sliding?.id === e.pointerId) { sliding = null; const x = side.querySelector(".tryout"); if (x) x.hidden = true; } });
  side.addEventListener("keydown", (e) => { const k = e.target.dataset?.slide, d = { ArrowUp: 0.05, ArrowRight: 0.05, ArrowDown: -0.05, ArrowLeft: -0.05 }[e.key]; if (k && d) { e.preventDefault(); e.stopPropagation(); slideTo(k, amount(k) + d); } });

  /* the panel under the bar: a color wheel with swatches, or the settings */
  let open_ = "", hue = 0;
  function closePanel() { if (open_) { open_ = ""; panel.hidden = true; panel.innerHTML = ""; } }
  function openPanel(what, from) {
    if (open_ === what) return closePanel();
    open_ = what;
    const list = TOOLS[tool].alpha ? LIGHTS : INKS;
    panel.innerHTML = what === "color"
      ? `<div class="wheel" data-wheel><div class="hole"><div class="field" data-field><i></i></div></div><i class="hue"></i></div>
         <div class="card-h"><span>Colors</span></div><div class="sws">${list.map((c) => swatch(c)).join("")}</div>${recent.length ? `<div class="card-h"><span>Recently used</span></div><div class="sws">${recent.map((c) => swatch(c)).join("")}</div>` : ""}`
      : `<div class="card-h"><span>Writing</span></div>
         <label class="line">Steady the line<input type="range" min="0" max="100" value="${Math.round(smooth * 100)}" data-smooth aria-label="Steady the line"></label>
         <label class="line"><input type="checkbox" data-opt="left"${left ? " checked" : ""}> I write with my left hand <small>puts the sliders on the right</small></label>
         <label class="line"><input type="checkbox" data-opt="one"${oneFinger ? " checked" : ""}> Scroll with one finger while writing <small>easier, but a resting palm can move the page</small></label>
         <p class="small">Two fingers move and zoom the page. Hold still at the end of a line to make it straight.</p>`;
    panel.hidden = false;
    const b = from.getBoundingClientRect(), m = $("#main").getBoundingClientRect();
    panel.style.left = Math.max(8, Math.min(m.width - panel.offsetWidth - 8, b.left - m.left + b.width / 2 - panel.offsetWidth / 2)) + "px";
    panel.style.top = bar.getBoundingClientRect().bottom - m.top + 8 + "px";
    if (what === "color") { hue = toHsv(set_[tool].color)[0]; mark(); }
  }
  function mark() {                                          // where the wheel stands
    const [h, s, v] = toHsv(set_[tool].color), el = panel.querySelector(".wheel");
    if (!el) return;
    if (!turning && s > 0.02 && v > 0.02) hue = h;
    el.style.setProperty("--h", hue); el.style.setProperty("--s", s); el.style.setProperty("--v", v); el.style.setProperty("--c", set_[tool].color);
    panel.querySelectorAll(".sw").forEach((b) => b.classList.toggle("on", b.dataset.ink === set_[tool].color));
  }
  let turning = null;
  function turn(e) {
    if (!panel.querySelector(".wheel")) return;
    const w = panel.querySelector(".wheel").getBoundingClientRect(), q = panel.querySelector(".field").getBoundingClientRect(), [, s, v] = toHsv(set_[tool].color), in01 = (x) => Math.max(0, Math.min(1, x));
    if (turning.ring) { hue = (Math.atan2(e.clientY - w.top - w.height / 2, e.clientX - w.left - w.width / 2) * 57.29578 + 450) % 360; set_[tool].color = hsv(hue, s < 0.05 ? 1 : s, v < 0.12 ? 0.8 : v); }
    else set_[tool].color = hsv(hue, in01((e.clientX - q.left) / q.width), 1 - in01((e.clientY - q.top) / q.height));
    mark(); bar.querySelector(".well")?.style.setProperty("--c", set_[tool].color);
  }
  panel.addEventListener("pointerdown", (e) => { const el = e.target.closest(".wheel"); if (!el) return; e.preventDefault(); turning = { id: e.pointerId, ring: !e.target.closest("[data-field]") }; try { panel.setPointerCapture(e.pointerId); } catch {} turn(e); });
  panel.addEventListener("pointermove", (e) => { if (turning?.id === e.pointerId) turn(e); });
  for (const t of ["pointerup", "pointercancel"]) panel.addEventListener(t, (e) => { if (turning?.id === e.pointerId) { turning = null; keepTools(); drawBar(); } });
  panel.addEventListener("click", (e) => { const b = e.target.closest("[data-ink]"); if (b) pick(b.dataset.ink); });
  panel.addEventListener("input", (e) => {
    const d = e.target.dataset;
    if ("smooth" in d) store.set("inkSmooth", (smooth = e.target.value / 100));
    else if (d.opt === "left") { store.set("inkLeft", (left = e.target.checked)); drawSide(); }
    else if (d.opt === "one") store.set("inkOneFinger", (oneFinger = e.target.checked));
  });
  document.addEventListener("pointerdown", (e) => { if (open_ && !turning && !(e.pointerType === "touch" && penKnown && scroller.contains(e.target)) && !panel.contains(e.target) && !bar.contains(e.target)) closePanel(); }, true);      // a hand that comes down to choose a color doesn't close it

  bar.addEventListener("click", (e) => {
    const b = e.target.closest("button"), d = b?.dataset;
    if (!d) return;
    if (d.panel) return openPanel(d.panel, b);
    if (d.tool) { if (d.tool === tool && inked()) return openPanel("color", b); tool = d.tool; store.set("inkTool", tool); closePanel(); }
    else if (d.ink) return pick(d.ink);
    else if (d.markColor) ctx.setMarkColor(d.markColor);
    else if (d.step) return ctx.step(d.step);
    else return set(false);
    drawBar();
  });
  function set(to) {
    if (to === on || (to && !V.pdf)) return;
    if (to && ctx.READING) return toast("Reading only just now: your library can’t be reached.");
    cancel(); closePanel(); lift(); hand.clear();
    if (to) ctx.writing();
    const tall = bar.offsetHeight;
    on = to;
    btn.setAttribute("aria-pressed", on); btn.classList.toggle("on", on);
    pagesEl.classList.toggle("writing", on);
    bar.hidden = !on;
    if (on) drawBar(); else side.hidden = true;
    scroller.scrollTop += bar.offsetHeight - tall;          // the bar takes its room from the top; the page stays where it was
    if (on && store.get("inkTip2", 0) < 2) { store.set("inkTip2", store.get("inkTip2", 0) + 1); toast(matchMedia("(pointer: coarse)").matches ? "Write with your Pencil and rest your hand on the page. Two fingers move and zoom." : "Write with the mouse. Scroll as usual.", "", null, 6000); }
  }
  btn.onclick = () => set(!on);
  function onKey(e, typing) {
    if (typing || e.metaKey || e.ctrlKey || e.altKey) return false;
    if (e.key === "w" || e.key === "W") { if (!V.pdf) return false; set(!on); return true; }
    if (e.key === "Escape" && open_) { closePanel(); return true; }
    if (e.key === "Escape" && on) { set(false); return true; }
    return false;
  }
  return { reset, loaded, draw, set, key: onKey, on: () => on, writing: () => !!now, flush: async () => { if (now) finish(); for (let i = 0; waiting.length && i < 6; i++) await send(); }, waiting: () => waiting.length, safe: () => !waiting.length || stored.safe(), handles: () => on && penKnown };
}
