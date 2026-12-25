/* Highlights and notes. They are saved in the app's own notes file; PDFs are never changed.

   Every highlight remembers what it should be and what the file confirmed (`on`).
   sync() sends the difference, one request at a time per highlight, and keeps
   trying until both agree, so nothing typed is ever dropped quietly. */
import { keeper, newName } from "/static/keep.js";
import { sheet } from "/static/stroke.js";
const PAINT = { yellow: "#ffd60a", green: "#58d64a", blue: "#3da9ff", pink: "#ff5fa2", purple: "#a98bff", orange: "#ff9a2e", teal: "#25c7b5" };
export const COLORS = ["yellow", "green", "blue", "pink", "purple", "orange", "teal"];
const Name = (c) => c[0].toUpperCase() + c.slice(1);
const KEYS = ["color", "note", "deleted"];

export function initMarks(ctx) {
  const { V, $, esc, fmt, store, scroller, pagesEl, byId, goTo, openDoc, copyText, toast, post } = ctx;
  const bar = $("#selbar"), pop = $("#markpop"), penBtn = $("#penBtn");
  let list = [], color = store.get("ink", "yellow"), pen = false, open = null, filter = "", fresh = null, area = null, temp = -1, key = null, pressed = false;
  let steps = [], undone = [];
  const known = new Map();                                // every highlight of the open PDF by number, deleted ones too
  const unsent = new Set();                               // highlights with something not yet in the file, in any PDF
  if (!COLORS.includes(color)) color = "yellow";

  /* ── load and draw ── */
  function reset() { closePop(); hideBar(); list = []; known.clear(); steps = steps.filter((s) => s.lasting); undone = undone.filter((s) => s.lasting); key = null; area = null; }
  const adopt = (x, doc) => { const m = Object.assign(known.get(x.id) || {}, x, { doc, deleted: false, on: { color: x.color, note: x.note, deleted: false } }); known.set(m.id, m); return m; };
  async function load(id, fresh = false) {                 // fresh: back from elsewhere, where something may have been changed
    const token = V.token, before = saves;
    try {
      const r = await fetch(`/api/notes?doc=${id}`);
      const d = await r.json();
      if (token !== V.token) return;
      if (!r.ok) throw new Error(d.error);
      if (fresh && ctx.inkWriting?.()) return setTimeout(() => token === V.token && load(id, true), 1500);      // never in the middle of a line
      if (fresh && before !== saves) return load(id, true);      // something was saved in between: this answer may be older
      key = d.key;
      const mine = new Map([...unsent].filter((m) => m.doc === id || m.key === key).concat(fresh ? [] : list).map((m) => [m.id, m]));
      list = [...d.marks.filter((x) => !mine.has(x.id)).map((x) => adopt(x, id)), ...mine.values()].filter((m) => !m.deleted);
      for (const m of list) m.key = key;
      redraw();
      ctx.inkLoaded(d.key, d.ink);
      if (d.notice) toast(d.notice, "OK", () => {}, 60000);
      else if (d.left && !fresh) toast("Highlights or handwriting from an earlier file with this name are in the Highlights tab.");
    } catch (err) { if (token === V.token) fresh ? 0 : toast("Your highlights couldn’t be read just now. They haven’t been changed.", "Try again", () => load(id), 30000); console.warn(err); }
  }
  const redraw = () => { for (const n of V.rendered.keys()) draw(n); };
  function draw(n) {
    const div = V.divs[n - 1];
    if (!div || !V.rendered.has(n)) return;
    div.querySelector(".ink")?.remove();
    div.querySelectorAll(".tints").forEach((c) => c.remove());
    div.querySelector(".pins")?.remove();
    const here = list.filter((m) => m.spots.some((s) => s.p === n));
    if (!here.length) return;
    const ink = document.createElement("div");
    ink.className = "ink";
    ink.innerHTML = here.map((m) => m.spots.filter((s) => s.p === n).map((s) => s.r.map((r, k) =>
      `<i class="${m.color} ${m.kind}${m === fresh ? " fresh" : ""}${open === m ? " open" : ""}${m.failed ? " unsaved" : ""}" style="left:${r[0] * 100}%;top:${r[1] * 100}%;width:${r[2] * 100}%;height:${r[3] * 100}%;--k:${k}"></i>`).join("")).join("")).join("");
    div.append(ink);
    const W = div.offsetWidth, H = div.offsetHeight, g = sheet(div, "tints", W, H), rows = here.flatMap((m) => m.spots.filter((s) => s.p === n).flatMap((s) => s.r.map((r, k) => ({ m, r, k, last: s.r.length }))));
    const paint = (t) => {                                 // a new one sweeps over the words, row by row
      g.clearRect(0, 0, W, H);
      for (const { m, r, k } of rows) {
        const part = m === first ? Math.max(0, Math.min(1, (t - Math.min(k, 12) * 45) / 220)) : 1, x = r[0] * W - 1, y = r[1] * H - 1, w = (r[2] * W + 2) * (1 - (1 - part) ** 2), h = r[3] * H + 2;
        if (!part) continue;
        g.beginPath(); g.roundRect ? g.roundRect(x, y, w, h, m.kind === "area" ? 4 : h * 0.36) : g.rect(x, y, w, h);
        g.fillStyle = PAINT[m.color] || PAINT.yellow; g.globalAlpha = m.kind === "area" ? 0.24 : 0.42; g.fill();
        if (m.kind === "area") { g.globalAlpha = 0.9; g.lineWidth = 2; g.strokeStyle = PAINT[m.color] || PAINT.yellow; g.stroke(); }
      }
    };
    const first = fresh && here.includes(fresh) && !matchMedia("(prefers-reduced-motion: reduce)").matches ? fresh : null;
    if (first) { const t0 = performance.now(), go = () => { const t = performance.now() - t0; if (!g.canvas.isConnected) return; paint(t); if (t < 900) requestAnimationFrame(go); }; go(); } else paint(0);
    const noted = here.filter((m) => m.note.trim() && m.page === n);
    if (!noted.length) return;
    const pins = document.createElement("div");
    pins.className = "pins";
    for (const m of noted) {
      const b = document.createElement("b");
      b.className = m.color; b.style.top = m.spots[0].r[0][1] * 100 + "%"; b.title = m.note.slice(0, 400); b.mark = m;
      pins.append(b);
    }
    div.append(pins);
  }
  const drawMark = (m) => { for (const s of m.spots) draw(s.p); };

  /* ── saving ── */
  const dirty = (m) => (m.on ? KEYS.some((k) => m[k] !== m.on[k]) : !m.deleted || !!m.tried);      // tried: it may have arrived although no answer came
  const FIELDS = ["id", "uid", "doc", "key", "pages", "title", "author", "year", "page", "color", "kind", "spots", "quote", "note", "thumb", "deleted", "created", "on", "keep", "tried"];
  const stored = keeper("marksWaiting", () => toast("This device has no room to keep unsaved highlights. Stay on this page until they are saved.", "", null, 12000));
  const remember = () => stored.save([...unsent].filter(dirty).map((m) => Object.fromEntries(FIELDS.map((k) => [k, m[k]]))));
  let saves = 0, toldOut = false;
  function sync(m) {
    unsent.add(m);
    remember();
    if (m.busy) return m.busy;
    m.busy = (async () => {
      try {
        while (dirty(m)) {
          if (!m.on) {
            const sent = { color: m.color, note: m.note };
            m.tried = true;
            const saved = await post("/api/notes", { uid: m.uid, doc: m.doc, key: m.key, pages: m.pages, title: m.title, author: m.author, year: m.year, kind: m.kind, spots: m.spots, quote: m.quote, thumb: m.thumb, ...sent });
            m.id = saved.id; if (m.doc === V.id) known.set(m.id, m); m.on = { color: saved.color, note: saved.note, deleted: false };
          } else {
            const diff = {};
            for (const k of KEYS) if (m[k] !== m.on[k]) diff[k] = m[k];
            await post("/api/notes/update", { id: m.id, was: m.on.note, keep: !!m.keep, ...diff });
            if (m.keep && "note" in diff && !diff.note.startsWith(m.on.note)) m.keep = false;      // the text from before this edit is now kept
            Object.assign(m.on, diff);
          }
        }
        unsent.delete(m); saves++;
        remember();
        if (m.failed) { m.failed = false; drawIfHere(m); }
        ctx.marksChanged();
        return true;
      } catch (err) {
        remember();
        const out = /signed out/.test(err.message);
        if (!m.failed || (out && !toldOut)) {
          m.failed = true; drawIfHere(m);
          if (out) { toldOut = true; toast("You’re signed out. What you marked is kept on this device and is sent once you’re back in.", "Sign in", ctx.signIn, 60000); }
          else toast(`Not saved yet: ${plain(err)} It is kept on this device and sent later.`, "Try now", () => sync(m), 12000);
        }
        setTimeout(() => { if (unsent.has(m) && !m.busy) sync(m); }, 6000);
        return false;
      } finally { m.busy = null; }
    })();
    return m.busy;
  }
  const plain = (err) => (/fetch|network|load failed/i.test(err.message) ? "your library isn’t answering." : `${err.message || err}.`);
  const drawIfHere = (m) => { if (list.includes(m)) drawMark(m); };
  /* before signing out; returns how many are still unsaved */
  window.saveNow = async () => {
    pop.flush?.();
    await ctx.collections.settle();
    await Promise.allSettled([...unsent].map(sync));
    return [...unsent].filter(dirty).length;
  };
  const leave = () => { pop.flush?.(); remember(); };
  window.addEventListener("pagehide", leave);
  document.addEventListener("visibilitychange", () => { if (document.hidden) leave(); else for (const m of unsent) if (dirty(m) && !m.busy) sync(m); });
  window.addEventListener("online", () => { for (const m of unsent) if (dirty(m) && !m.busy) sync(m); });
  /* what an earlier page couldn't send any more */
  for (const m of new Map(stored.left.map((x) => [x.uid || x.id, x])).values()) { if (!m.on) m.id = temp--; unsent.add(m); }
  if (unsent.size) { remember(); setTimeout(() => { for (const m of unsent) sync(m); }, 0); }

  /* ── undo and redo ── */
  function did(back, again) { const s = { back, again }; steps.push(s); if (steps.length > 300) steps.shift(); undone = []; return s; }
  /* the same for things done elsewhere; gives back a function that undoes just this, whatever was done since */
  const record = (back, again) => { const s = did(back, again); s.lasting = true; return () => { if (steps.includes(s)) steps.splice(steps.indexOf(s), 1); return back(); }; };
  function step(from, to, way) {
    const s = from.pop();
    if (!s) return false;
    closePop(true);
    $("#toast").hidden = true;                             // what it said is no longer so
    s[way]();
    to.push(s);
    return true;
  }
  const undo = () => step(steps, undone, "back"), redo = () => step(undone, steps, "again");
  const typingIn = () => /INPUT|TEXTAREA|SELECT/.test(document.activeElement?.tagName);
  const canStep = () => !!V.pdf || steps.length + undone.length > 0;
  window.editCommand = (what) => { if (typingIn()) return false; if (ctx.collections.drafting()) return true; if (!canStep()) return false; (what === "redo" ? redo : undo)(); return true; };   // Edit menu
  function set(m, what) { Object.assign(m, what); drawIfHere(m); sync(m); }
  function put(m, there) {                                 // show or hide a whole highlight
    m.deleted = !there;
    if (m.doc === V.id) {
      list = list.filter((x) => x !== m);
      if (there) list.push(m);
      drawMark(m);
    }
    sync(m);
  }

  /* ── turning a text selection into a highlight ── */
  function grab(given = null) {                             // what is selected, or a given stretch of text
    const sel = getSelection();
    if (!given && (!sel.rangeCount || sel.isCollapsed)) return null;
    const range = given || sel.getRangeAt(0);
    if (!range.intersectsNode(pagesEl)) return null;
    const spots = [], parts = [];
    let missing = 0;
    for (const pg of V.divs) {
      if (!range.intersectsNode(pg)) continue;
      const tl = pg.querySelector(".textLayer"), n = +pg.dataset.n;
      if (!tl) { missing++; parts.push({ n, text: null }); continue; }
      const box = pg.getBoundingClientRect(), rows = [];
      let row = null, last = null, br = false, text = "";
      const walk = document.createTreeWalker(tl, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT);
      for (let node = walk.nextNode(); node; node = walk.nextNode()) {
        if (!range.intersectsNode(node)) continue;
        if (node.nodeType !== 3) { if (node.tagName === "BR") br = true; continue; }
        const a = node === range.startContainer ? range.startOffset : 0, b = node === range.endContainer ? range.endOffset : node.length;
        if (a >= b) continue;
        const s = node.data.slice(a, b).replace(/\u00ad/g, "-").replace(/\u0000/g, "");
        if (!s.trim()) { if (text && !/\s$/.test(text)) text += " "; continue; }
        const part = document.createRange();
        part.setStart(node, a); part.setEnd(node, b);
        let line = false;
        for (const r of part.getClientRects()) {
          if (r.width < 0.5 || r.height < 1) continue;
          const over = last ? Math.min(last.bottom, r.bottom) - Math.max(last.top, r.top) : 0, low = last ? Math.min(last.height, r.height) : 1;
          const next = !last || over <= 0.3 * low || (br && Math.abs(r.top - last.top) > 0.3 * low && r.height < 1.8 * last.height && last.height < 1.8 * r.height) || (br && r.width < r.height && last.width < last.height);
          if (last && next) line = true;
          const h = row && row.y1 - row.y0, gap = row && Math.max(r.left - row.x1, row.x0 - r.right);
          if (row && !next && gap < 2.5 * Math.max(r.height, h) && Math.max(h, r.height) < 1.8 * Math.min(h, r.height)) {
            row.x0 = Math.min(row.x0, r.left); row.x1 = Math.max(row.x1, r.right);
            if (r.height > 1.15 * h) { row.y0 = r.top; row.y1 = r.bottom; }
          } else rows.push((row = { x0: r.left, x1: r.right, y0: r.top, y1: r.bottom }));
          last = r; br = false;
        }
        text = line ? joinLines(text, s) : text + s;
      }
      parts.push({ n, text });
      if (rows.length) spots.push({ p: n, r: rows.map((q) => [(q.x0 - box.left) / box.width, (q.y0 - box.top) / box.height, (q.x1 - q.x0) / box.width, (q.y1 - q.y0) / box.height]) });
    }
    const quote = parts.reduce((t, p) => (p.text ? joinLines(t, p.text) : t), "").replace(/\s+/g, " ").trim();
    return spots.length || missing ? { spots, quote, parts, missing } : null;
  }
  function joinLines(a, b) {
    if (!a) return b;
    if (/\p{L}-\s*$/u.test(a) && /^\s*\p{Ll}/u.test(b)) return a.replace(/-\s*$/, "") + b.trimStart();
    return /\s$/.test(a) ? a + b : a + " " + b;
  }
  /* boxes of a selection that can be seen right now */
  function visible(g) {
    const view = scroller.getBoundingClientRect(), out = [];
    for (const s of g.spots) {
      const p = V.divs[s.p - 1].getBoundingClientRect();
      if (p.bottom < view.top || p.top > view.bottom) continue;
      for (const r of s.r) {
        const q = { left: p.left + r[0] * p.width, top: p.top + r[1] * p.height, width: r[2] * p.width, height: r[3] * p.height };
        if (q.top + q.height > view.top && q.top < view.bottom) out.push(q);
      }
    }
    return out;
  }

  function create({ spots, quote = "", kind = "text", thumb = "", missing = 0 }, c = color, withNote = false) {
    if (V.id == null || !spots.length || only()) return;
    if (missing) return toast("That selection is too long to highlight in one go. Try a shorter part.");
    setColor(c);
    const s0 = spots[0].r[0];
    const twin = list.find((m) => m.kind === kind && m.quote === quote && m.page === spots[0].p && m.spots[0].r[0].every((v, i) => Math.abs(v - s0[i]) < 0.003));
    if (twin) { if (twin.color !== c) recolor(twin, c); if (withNote) openMark(twin); return; }
    const d = byId(V.id) || {};
    const m = { id: temp--, uid: newName(), doc: V.id, key, pages: V.pdf.numPages, title: d.title, author: d.author, year: d.year, page: spots[0].p, color: c, kind, spots, quote, note: "", thumb, deleted: false, on: null, created: Date.now() / 1000 };
    list.push(m);
    fresh = m; drawMark(m); fresh = null;
    sync(m);
    did(() => { put(m, false); toast("Highlight removed", "Redo", redo); }, () => put(m, true));
    if (withNote) openMark(m);
  }
  function recolor(m, c) {
    const old = m.color;
    if (old === c || only()) return;
    set(m, { color: c });
    did(() => set(m, { color: old }), () => set(m, { color: c }));
  }
  const only = () => ctx.READING && (toast("Reading only just now: your library can’t be reached."), true);
  function remove(m) {
    if (only()) return;
    if (open === m) closePop();
    put(m, false);
    const s = did(() => put(m, true), () => put(m, false));
    toast("Highlight deleted", "Undo", () => { if (steps.includes(s)) steps.splice(steps.indexOf(s), 1); put(m, true); });      // this one, whatever was done since
  }

  /* ── the little bar over selected text ── */
  const dots = (on) => COLORS.map((c, i) => `<button class="dot ${c}${c === on ? " on" : ""}" data-color="${c}" title="${Name(c)} (${i + 1})" aria-label="${Name(c)} highlight"></button>`).join("");
  let chosen = null;                                       // on an iPad the selection can be gone by the time a button is tapped
  function showBar(touch = false) {
    const g = grab();
    chosen = g;
    if (!g || !g.spots.length) return hideBar();
    if (pen && !touch) { create(g); getSelection().removeAllRanges(); return; }      // a finger may still be stretching it: a tap on a color confirms
    const seen = visible(g);
    if (!seen.length) return hideBar();
    ctx.hideCards();
    closePop();
    bar.innerHTML = `${dots(color)}<span class="vr"></span><button data-act="note" title="Highlight and write a note (N)">Note</button><button data-act="copy" title="Copy (⌘C)">Copy</button>`;
    bar.hidden = false;
    const view = scroller.getBoundingClientRect(), first = seen[0], last = seen[seen.length - 1], w = bar.offsetWidth, h = bar.offsetHeight;
    const above = !touch && first.top - h - 10 > view.top, at = above ? first : last;      // on an iPad the system's own menu is above
    bar.style.left = Math.max(view.left + 8, Math.min(view.right - w - 16, at.left + at.width / 2 - w / 2)) + "px";
    bar.style.top = (above ? first.top - h - 10 : Math.min(view.bottom - h - 8, last.top + last.height + (touch ? 26 : 10))) + "px";
  }
  function hideBar() { bar.hidden = true; }
  function useSelection(c, withNote = false) {
    const g = grab() || (!bar.hidden && chosen);
    if (!g) return false;
    const seen = visible(g).length;
    hideBar();
    getSelection().removeAllRanges();
    if (!seen) return false;                               // an old selection somewhere else: just forget it
    create(g, c, withNote);
    return true;
  }
  bar.addEventListener("mousedown", (e) => e.preventDefault());       // keep the text selected
  bar.addEventListener("click", (e) => {
    const b = e.target.closest("button");
    if (!b) return;
    if (b.dataset.color) useSelection(b.dataset.color);
    else if (b.dataset.act === "note") useSelection(color, true);
    else if (b.dataset.act === "copy") { const g = grab() || chosen; if (g) { g.missing ? copyLong(g) : copyText(g.quote); b.textContent = "Copied"; setTimeout(hideBar, 500); } }
  });
  document.addEventListener("pointerdown", (e) => {
    pressed = e.button === 0 && pagesEl.contains(e.target);
    if (open && !pop.contains(e.target)) closePop();
    if (!bar.hidden && !bar.contains(e.target)) hideBar();
  }, true);
  document.addEventListener("mouseup", (e) => { if (e.button === 0 && pressed) setTimeout(() => { if (!area) showBar(); }, 0); });
  let calm = 0, finger = false;
  document.addEventListener("pointerdown", (e) => { finger = e.pointerType !== "mouse"; }, true);
  bar.addEventListener("pointerdown", (e) => { if (e.pointerType !== "mouse") barTouched = performance.now(); });
  let barTouched = -1e9;
  document.addEventListener("selectionchange", () => {
    clearTimeout(calm);
    if (getSelection().isCollapsed) { if (!bar.hidden) calm = setTimeout(() => { if (performance.now() - barTouched > 600 && getSelection().isCollapsed) hideBar(); }, finger ? 250 : 0); return; }
    if (finger) calm = setTimeout(() => { if (!area && !ctx.quietInk() && !getSelection().isCollapsed) showBar(true); }, 380);      // no mouse button to wait for: once the handles rest
  });
  scroller.addEventListener("scroll", () => { if (!bar.hidden) hideBar(); if (open && Math.abs(scroller.scrollTop - pop.shownAt) > 90) closePop(); });
  document.addEventListener("copy", (e) => {
    if (typingIn()) return;
    const g = grab();
    if (!g) return;
    e.preventDefault();
    if (g.missing) copyLong(g); else e.clipboardData.setData("text/plain", g.quote);
  });
  /* a selection that runs over pages not drawn yet: read those from the PDF itself */
  async function copyLong(g) {
    const pdf = V.pdf, token = V.token;
    toast(`Copying ${g.parts.length} pages…`);
    for (const p of g.parts) {
      if (p.text != null) continue;
      if (token !== V.token) return;
      const c = await (await pdf.getPage(p.n)).getTextContent();
      let t = "", line = "";
      for (const i of c.items) { line += i.str; if (i.hasEOL) { t = joinLines(t, line); line = ""; } }
      p.text = joinLines(t, line);
    }
    copyText(g.parts.map((p) => p.text.replace(/\s+/g, " ").trim()).filter(Boolean).join("\n\n"));
    toast(`Copied the text of ${g.parts.length} pages.`);
  }

  /* ── highlighter pen: every selection is marked straight away ── */
  function setColor(c) { color = c; store.set("ink", c); penBtn.dataset.color = c; }
  function setPen(on) {
    if (on && only()) return;
    pen = on;
    if (on) ctx.inkOff();
    penBtn.classList.toggle("on", on);
    penBtn.setAttribute("aria-pressed", on);
    pagesEl.classList.toggle("pen", on);
    if (on) { hideBar(); toast(matchMedia("(pointer: coarse)").matches ? "Highlighter on: hold a finger on a word, stretch the selection, then tap a color. On a scan, draw a box." : `Highlighter on: drag over text to mark it ${color}. Press H or Esc to stop.`); }
  }
  penBtn.onmousedown = (e) => e.preventDefault();
  penBtn.onclick = () => { if (pen || !useSelection(color)) setPen(!pen); };
  setColor(color);

  /* ── opening one highlight ── */
  const inside = (r, s, px = 1) => s.x >= r[0] - px / s.w && s.x <= r[0] + r[2] + px / s.w && s.y >= r[1] - px / s.h && s.y <= r[1] + r[3] + px / s.h;
  function find(s) {
    for (let i = list.length - 1; i >= 0; i--) for (const q of list[i].spots) if (q.p === s.n && q.r.some((r) => inside(r, s))) return list[i];
    return null;
  }
  const size = (m) => m.spots.reduce((a, q) => a + q.r.reduce((b, r) => b + r[2] * r[3], 0), 0);
  function openMark(m) {
    closePop(); hideBar(); ctx.hideCards();
    open = m;
    let before = m.note;
    m.keep = true;
    pop.innerHTML = `<div class="row">${dots(m.color)}<span class="grow"></span>
        ${m.quote ? `<button data-act="copy">Copy</button><button data-act="cite" title="Copy with author, title and page">+ source</button>` : ""}
        <button data-act="delete" class="danger">Delete</button></div>
      <textarea rows="2" placeholder="Write a note…" spellcheck="true" aria-label="Note"></textarea>
      <div class="foot"><span class="state" aria-live="polite"></span><button data-act="history" hidden>Earlier versions</button></div><div class="history" hidden></div>`;
    const t = pop.querySelector("textarea"), state = pop.querySelector(".state");
    t.value = m.note; t.readOnly = !!ctx.READING;
    pop.hidden = false;
    grow(t);
    const s = m.spots[0], p = V.divs[s.p - 1].getBoundingClientRect(), first = s.r[0], end = s.r[s.r.length - 1];
    ctx.beside(pop, { left: p.left + Math.min(first[0], end[0]) * p.width, top: p.top + first[1] * p.height, width: first[2] * p.width, height: (end[1] + end[3] - first[1]) * p.height });
    pop.shownAt = scroller.scrollTop;
    let timer = null, since = 0;
    const tell = () => { if (open === m) state.textContent = dirty(m) ? (m.failed ? "Not saved yet. Trying again…" : "Saving…") : m.note ? "Saved" : ""; };
    const save = () => { clearTimeout(timer); timer = null; since = 0; if (dirty(m)) sync(m).then(tell); tell(); };
    pop.flush = save;
    pop.step = () => {                                     // the note as it is now becomes one step that can be undone
      if (m.note === before) return;
      const was = before, now = (before = m.note);
      did(() => { set(m, { note: was }); toast(was ? "Note changed back" : "Note removed", "Redo", redo); }, () => set(m, { note: now }));
    };
    pop.finish = () => { save(); pop.step(); };
    t.addEventListener("input", () => {
      if (open !== m || !t.isConnected) return;
      m.note = t.value;                                    // remembered at once, written a moment later
      unsent.add(m); remember();
      grow(t);
      since = since || Date.now();
      clearTimeout(timer);
      timer = setTimeout(save, Date.now() - since > 1500 ? 0 : 350);
      state.textContent = "Saving…";
    });
    t.addEventListener("keydown", (e) => {
      e.stopPropagation();
      if (e.key === "Escape" || (e.key === "Enter" && (e.metaKey || e.ctrlKey))) { e.preventDefault(); closePop(); }
    });
    tell();
    m.busy?.then(tell);
    drawMark(m);
    t.focus({ preventScroll: true });
    t.setSelectionRange(t.value.length, t.value.length);
    if (m.on) fetch(`/api/notes/history?id=${m.id}`).then((r) => r.json()).then((d) => {
      if (open !== m || !d.notes?.length) return;
      const b = pop.querySelector('[data-act="history"]'), h = pop.querySelector(".history");
      b.hidden = false;
      b.onclick = () => { h.hidden = !h.hidden; };
      h.innerHTML = d.notes.map((n, i) => `<button data-old="${i}"><small>${new Date(n.when * 1000).toLocaleString([], { dateStyle: "medium", timeStyle: "short" })}</small>${esc(n.note.slice(0, 240))}</button>`).join("");
      h.onclick = (e) => { const o = e.target.closest("[data-old]"); if (o) { m.keep = true; t.value = d.notes[o.dataset.old].note; t.dispatchEvent(new Event("input")); h.hidden = true; t.focus(); } };
    }).catch(() => {});
  }
  const grow = (t) => { t.style.height = "auto"; t.style.height = Math.min(260, t.scrollHeight + 2) + "px"; };
  function closePop() {
    if (!open) return;
    const m = open;
    pop.finish?.();
    open = null; pop.flush = pop.finish = pop.step = null;
    if (pop.contains(document.activeElement)) { document.activeElement.blur(); if (V.pdf) scroller.focus({ preventScroll: true }); }
    pop.hidden = true;
    pop.innerHTML = "";                                    // so a stray system Undo can't reach the old text
    drawIfHere(m);
  }
  pop.addEventListener("mousedown", (e) => { if (!e.target.closest("textarea")) e.preventDefault(); });     // keep typing in the note
  pop.addEventListener("click", (e) => {
    const b = e.target.closest("button"), m = open;
    if (!b || !m) return;
    if (b.dataset.color) { setColor(b.dataset.color); recolor(m, b.dataset.color); pop.querySelectorAll(".dot").forEach((d) => d.classList.toggle("on", d === b)); }
    else if (b.dataset.act === "copy") { copyText(m.quote); b.textContent = "Copied"; }
    else if (b.dataset.act === "cite") {
      const d = byId(V.id) || {};
      copyText(`“${m.quote}” (${[d.author, d.title, d.year].filter(Boolean).join(", ")}, PDF p. ${m.page})`); b.textContent = "Copied";
    } else if (b.dataset.act === "delete") remove(m);
  });
  function click(s, e) {
    const m = e.target.closest?.(".pins b")?.mark || find(s);
    if (!m) return false;
    openMark(m);
    return true;
  }

  /* ── ⌥-drag draws a box: for scans, plates and figures ── */
  pagesEl.addEventListener("pointerdown", (e) => {
    if (!e.isPrimary) { area?.el?.remove(); area = null; return; }      // a second finger: that is a pinch, not a box
    const s = ctx.spot(e);
    if (e.button || !s || e.target.closest(".pins") || (e.pointerType === "touch" && !pen) || !(e.altKey || s.pg.dataset.scan && (pen || !find(s)))) return;
    area = { id: e.pointerId, s, pg: s.pg, el: null };
    getSelection().removeAllRanges();
    if (typingIn()) document.activeElement.blur();
    try { pagesEl.setPointerCapture(e.pointerId); } catch {}
  });
  pagesEl.addEventListener("mousedown", (e) => { if (area) e.preventDefault(); });
  const boxOf = (e) => {
    const r = area.pg.getBoundingClientRect(), f = (v) => Math.max(0, Math.min(1, v));
    const x = f((e.clientX - r.left) / r.width), y = f((e.clientY - r.top) / r.height), a = area.s;
    return { b: [Math.min(a.x, x), Math.min(a.y, y), Math.abs(x - a.x), Math.abs(y - a.y)], big: Math.abs(x - a.x) * r.width > 8 && Math.abs(y - a.y) * r.height > 8 };
  };
  pagesEl.addEventListener("pointermove", (e) => {
    if (!area || e.pointerId !== area.id) return;
    const { b, big } = boxOf(e);
    if (!area.el && big) { area.el = document.createElement("div"); area.el.className = `rubber ${color}`; area.pg.append(area.el); }
    if (area.el) area.el.style.cssText = `left:${b[0] * 100}%;top:${b[1] * 100}%;width:${b[2] * 100}%;height:${b[3] * 100}%`;
  });
  const endArea = (e) => {
    if (!area || e.pointerId !== area.id) return;
    const { b, big } = boxOf(e), { pg, el } = area;
    el?.remove();
    setTimeout(() => (area = null), 0);
    if (e.type === "pointerup" && el && big) create({ spots: [{ p: +pg.dataset.n, r: [b] }], kind: "area", thumb: picture(pg, b) });
    if (el) ctx.skipClick();
  };
  pagesEl.addEventListener("pointerup", endArea);
  pagesEl.addEventListener("pointercancel", endArea);
  function picture(pg, [x, y, w, h]) {
    try {
      const c = pg.querySelector("canvas"), k = Math.min(1, 420 / (w * c.width), 420 / (h * c.height)), out = document.createElement("canvas");
      out.width = Math.max(1, Math.round(w * c.width * k)); out.height = Math.max(1, Math.round(h * c.height * k));
      out.getContext("2d").drawImage(c, x * c.width, y * c.height, w * c.width, h * c.height, 0, 0, out.width, out.height);
      return out.toDataURL("image/jpeg", 0.72);
    } catch { return ""; }
  }
  const alt = (on) => pagesEl.classList.toggle("boxing", on);
  window.addEventListener("blur", () => alt(false));
  document.addEventListener("keyup", (e) => { if (e.key === "Alt") alt(false); });

  /* ── keyboard ── */
  function onKey(e, typing) {
    if (e.key === "Alt") alt(true);
    if (typing) return false;
    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "z") { if (ctx.collections.drafting()) return true; if (!canStep()) return false; e.shiftKey ? redo() : undo(); return true; }
    if (e.metaKey || e.ctrlKey || e.altKey) return false;
    if (e.key === "Escape") {
      if (open) closePop(); else if (!bar.hidden) { hideBar(); getSelection().removeAllRanges(); } else if (pen) setPen(false); else return false;
      return true;
    }
    const c = COLORS[+e.key - 1];
    if (c) {
      if (useSelection(c)) return true;
      if (pen) { setColor(c); toast(`Highlighter: ${c}`); return true; }
      return false;
    }
    if (e.key === "h" || e.key === "H") { if (!V.pdf) return false; if (pen || !useSelection(color)) setPen(!pen); return true; }
    if (e.key === "n" && !getSelection().isCollapsed && useSelection(color, true)) return true;
    return false;
  }

  /* ── the Highlights tab ── */
  let files = [], bin = [], seq = 0, binOpen = false;
  async function renderList(q) {
    const mine = ++seq;
    let d;
    try {
      const r = await fetch("/api/notes/all");
      d = await r.json();
      if (!r.ok) throw new Error(d.error);
    } catch (err) {
      if (mine === seq) $("#list").innerHTML = `<div class="empty"><b>Highlights couldn’t be read just now</b>They haven’t been changed. ${esc(err.message || err)}</div>`;
      return;
    }
    if (mine !== seq || !ctx.marksTabOpen()) return;
    files = d.files; bin = d.deleted;
    const words = q.toLowerCase().split(/\s+/).filter(Boolean);
    const total = files.reduce((a, f) => a + f.marks.length, 0);
    const hereKey = V.id != null ? key : null, byHand = (f) => !words.length && !filter && f.ink?.length;
    const scope = ctx.collections.scope();
    const groups = files.filter((f) => !scope || scope.has(f.doc)).map((f) => ({
      ...f, marks: f.marks.filter((m) => (!filter || m.color === filter) && words.every((w) => `${m.quote} ${m.note} ${f.title} ${f.author}`.toLowerCase().includes(w))),
    })).filter((f) => f.marks.length || byHand(f)).sort((a, b) => (b.key === hereKey) - (a.key === hereKey) || Math.max(b.inkAt || 0, ...b.marks.map((m) => m.created)) - Math.max(a.inkAt || 0, ...a.marks.map((m) => m.created)));
    const shown = groups.reduce((a, f) => a + f.marks.length, 0);
    $("#listInfo").textContent = total ? (shown === total ? `${fmt(total)} highlight${total === 1 ? "" : "s"} in ${fmt(files.filter((f) => f.marks.length).length)} PDF${files.filter((f) => f.marks.length).length === 1 ? "" : "s"}` : `${fmt(shown)} of ${fmt(total)} highlights`) : "";
    const chips = total ? `<div class="chips"><button data-filter="" class="${filter ? "" : "on"}">All colors</button>${COLORS.map((c) => `<button class="dot ${c}${filter === c ? " on" : ""}" data-filter="${c}" title="${Name(c)} only" aria-label="${Name(c)} only"></button>`).join("")}</div>` : "";
    const body = (m) => `${m.thumb ? `<img src="${esc(m.thumb)}" alt="">` : ""}${m.quote ? `<p class="q">${esc(m.quote.length > 420 ? m.quote.slice(0, 420) + "…" : m.quote)}</p>` : m.thumb ? "" : `<p class="q">Marked area</p>`}${m.note ? `<p class="n">${esc(m.note)}</p>` : ""}`;
    const keep = $("#list").scrollTop;
    $("#list").innerHTML = chips + (groups.map((f) => `<section class="mg"><header><div><b>${esc(f.title)}</b><span>${esc([f.author, f.key === hereKey ? "open now" : ""].filter(Boolean).join(" · "))}${f.missing ? " · file moved or changed" : ""}</span></div>
        ${f.marks.length ? `<button data-copyall="${f.key}" title="Copy these highlights and notes as text">Copy all</button>` : ""}</header>
        ${byHand(f) ? `<div class="hw"><span>Handwriting on p.</span>${f.ink.map((n) => `<button class="tag" data-page="${n}" data-key="${f.key}">${n}</button>`).join("")}</div>` : ""}
        ${f.marks.map((m) => `<div class="mk ${m.color}" data-mark="${m.id}" data-key="${f.key}" role="button" tabindex="0">${body(m)}<span class="pn">p. ${m.page}</span><button class="bin" data-del="${m.id}" title="Delete" aria-label="Delete this highlight">×</button></div>`).join("")}</section>`).join("") ||
      (total || files.length ? `<div class="empty"><b>No highlights ${scope && !words.length && !filter ? `in “${esc(ctx.collections.name())}”` : "match"}</b>${scope && !words.length && !filter ? "None of its PDFs has any yet." : `Try fewer words, or another color${scope ? " or collection" : ""}.`}</div>`
        : `<div class="empty"><b>No highlights yet</b>Open a PDF, select some text and pick a color. Everything you mark is collected here.</div>`)) +
      (bin.length && !words.length ? `<details class="trash"${binOpen ? " open" : ""}><summary>Recently deleted (${bin.length})</summary>${bin.map((m) => `<div class="mk ${m.color}">${body(m)}<span class="pn">${esc(m.title)}, p. ${m.page}</span><button class="back" data-restore="${m.id}">Restore</button></div>`).join("")}</details>` : "");
    $("#list").querySelector(".trash")?.addEventListener("toggle", (e) => (binOpen = e.target.open));
    $("#list").scrollTop = keep;
  }
  const again = () => renderList($("#q").value.trim());
  $("#list").addEventListener("click", async (e) => {
    const chip = e.target.closest("[data-filter]");
    if (chip) { filter = chip.dataset.filter; return again(); }
    const all = e.target.closest("[data-copyall]");
    if (all) {
      const f = files.find((x) => x.key === all.dataset.copyall);
      copyText([f.title, [f.author, f.year].filter(Boolean).join(", ")].filter(Boolean).join("\n") + "\n\n" +
        f.marks.map((m) => `${m.quote ? `“${m.quote}”` : "[marked area]"} (PDF p. ${m.page})${m.note ? `\n    Note: ${m.note}` : ""}`).join("\n\n") + "\n");
      all.textContent = "Copied";
      return;
    }
    const del = e.target.closest("[data-del]"), res = e.target.closest("[data-restore]");
    if (del || res) {
      const id = +(del || res).dataset[del ? "del" : "restore"], here = list.find((x) => x.id === id);
      if (del && here) return remove(here);
      if (res && known.has(id)) { const m = known.get(id); put(m, true); did(() => put(m, false), () => put(m, true)); await m.busy; return again(); }
      try {
        await post("/api/notes/update", { id, deleted: !!del });
        if (del) toast("Highlight deleted. It is under Recently deleted.");
        if (res && V.id != null) load(V.id);
      } catch (err) { toast(`That didn’t work: ${plain(err)}`); }
      return again();
    }
    const el = e.target.closest(".mk[data-mark]"), hand = e.target.closest(".hw [data-page]");
    if (!el && !hand) return;
    const f = files.find((x) => x.key === (el || hand).dataset.key), m = el && f?.marks.find((x) => x.id === +el.dataset.mark);
    if (!f || (el && !m)) return;
    let id = f.key === key && V.id != null ? V.id : f.doc;
    if (id == null && ctx.MAC && !hand) try { const d = await post("/api/notes/open", { key: f.key }); if (d.external) ctx.register(d); id = d.id; } catch {}      // a PDF outside the library, opened from Finder earlier
    if (id == null) return toast("That PDF isn’t in your library. It may have been moved, changed or deleted. Your highlights are still saved.");
    if (hand) return id !== V.id ? openDoc(id, +hand.dataset.page) : (ctx.makeRoom(), goTo(+hand.dataset.page));
    const r = m.spots[0].r[0];
    if (id !== V.id) await openDoc(id, m.page, "", { y: r[1], x: r[0] }); else ctx.makeRoom(), goTo(m.page, { y: r[1], x: r[0] });
    ctx.flash(m.page, r);
  });
  $("#list").addEventListener("keydown", (e) => { if (e.key === "Enter" && e.target.classList.contains("mk")) e.target.click(); });

  /* for the tools that snap to the words */
  const markRange = (range) => { const g = grab(range); if (g) create(g, color); };
  const rowsOf = (range) => (grab(range)?.spots || []).flatMap((s) => { const p = V.divs[s.p - 1].getBoundingClientRect(); return s.r.map((r) => ({ left: p.left + r[0] * p.width, top: p.top + r[1] * p.height, width: r[2] * p.width, height: r[3] * p.height, right: p.left + (r[0] + r[2]) * p.width, bottom: p.top + (r[1] + r[3]) * p.height })); });
  return { markRange, rowsOf, color: () => color, setColor, record, did, unsaved: () => [...unsent].filter(dirty).length, safe: () => ![...unsent].some(dirty) || stored.safe(), leave, penOff: () => pen && setPen(false), step: (what) => (what === "redo" ? redo : undo)(), load, reset, draw, click, open: openMark, key: onKey, renderList, hideBar, closePop, find, size, busy: () => !bar.hidden || !!open || !!area };
}
