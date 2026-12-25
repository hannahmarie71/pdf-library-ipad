/* The PDFs read last and the place in each, the same on every device. This device keeps a copy, for when the library can't be reached. */
import { newName } from "/static/keep.js";
export function initPlaces({ store, changed }) {
  const me = store.get("device", "") || newName();
  store.set("device", me);
  let all = new Map(Object.entries(store.get("places", {})).map(([id, p]) => [+id, p])), unsent = new Set(store.get("placesUnsent", [])), timer = 0, sending = false;
  if (!store.get("placesBegun", false)) {                  // what this device remembered by itself until now
    const pos = store.get("pos", {});
    store.get("recent", []).forEach((id, i) => { const p = pos[id], at = Date.now() - (i + 1) * 60000; if (!all.has(id)) { all.set(id, Array.isArray(p) ? { page: p[0], y: p[1], at } : { page: p || 1, y: null, at }); unsent.add(id); } });
    store.set("placesBegun", true);
  }
  const keep = () => {
    const top = [...all].sort((a, b) => b[1].at - a[1].at).slice(0, 400);
    try { store.set("places", Object.fromEntries(top)); store.set("placesUnsent", [...unsent]); } catch {}
  };
  /* the reader is here now */
  function here(id, page, y, open = false) {
    const was = all.get(id), at = Date.now();
    if (was && was.page === page && was.y === y && !open) return;      // nothing moved
    all.set(id, { page, y, at, device: me }); unsent.add(id); keep();
    if (!timer) timer = setTimeout(send, open ? 200 : 2500);
  }
  async function send(last = false) {
    clearTimeout(timer); timer = 0;
    if (sending || !unsent.size) return;
    const ids = [...unsent], now = Date.now(), body = JSON.stringify({ device: me, items: ids.filter((id) => all.has(id)).map((id) => { const p = all.get(id); return { doc: id, page: p.page, y: p.y, ago: (now - p.at) / 1000 }; }) }), was = new Map(ids.map((id) => [id, all.get(id)]));
    sending = true;
    try {
      const r = await fetch("/api/places", { method: "POST", headers: { "Content-Type": "application/json" }, body, keepalive: last === true });
      if (r.ok || r.status === 400) for (const id of ids) if (all.get(id) === was.get(id)) unsent.delete(id);
    } catch {}
    sending = false;
    keep();
    if (unsent.size && !timer) timer = setTimeout(send, 15000);
  }
  /* what happened on the other devices; says which places are newer than what was known here */
  async function look() {
    let d;
    try { const r = await fetch("/api/places"); if (!r.ok) return []; d = await r.json(); } catch { return []; }
    const news = [], now = Date.now();
    for (const p of d.places) {
      const at = now - p.ago * 1000, was = all.get(p.doc);
      if (was && was.at >= at - 1500) continue;            // the same, as far as clocks can tell
      all.set(p.doc, { page: p.page, y: p.y, at, device: p.device });
      if (p.device !== me) news.push(p.doc);
    }
    if (news.length) { keep(); changed(); }
    return news;
  }
  return { at: (id) => all.get(id)?.at || 0, here, send, look, of: (id) => all.get(id), last: (n) => [...all].sort((a, b) => b[1].at - a[1].at).slice(0, n).map(([id]) => id), mine: (id) => all.get(id)?.device === me };
}
