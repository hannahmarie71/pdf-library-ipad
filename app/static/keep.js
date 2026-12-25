/* What isn't on the server yet, kept in this browser's own storage until it is. An iPad throws pages away when it needs
   the room, and connections drop. Every page that is opened writes under a name of its own, so two can't erase each other's;
   what an earlier page left behind is picked up by the next one. */
export const newName = () => crypto.randomUUID?.() || Date.now().toString(36) + "-" + Math.random().toString(36).slice(2, 12) + Math.random().toString(36).slice(2, 8);

export function keeper(kind, full) {
  const mine = `${kind}.${newName()}`, found = [];
  for (const k of Object.keys(localStorage)) if (k.startsWith(kind + ".")) {
    const raw = localStorage.getItem(k);
    try { const list = JSON.parse(raw); if (Array.isArray(list)) found.push({ k, raw, list }); } catch {}
  }
  let told = false, safe = true;
  return {
    left: found.flatMap((x) => x.list),
    safe: () => safe,
    save(list) {
      try {
        if (list.length) return localStorage.setItem(mine, JSON.stringify(list)), (safe = true);
        localStorage.removeItem(mine); safe = true;
        for (const x of found.splice(0)) if (localStorage.getItem(x.k) === x.raw) localStorage.removeItem(x.k);      // all of it has arrived; if its page is still open and wrote more, it stays
      } catch { safe = false; if (!told) { told = true; full(); } }
      return safe;
    },
  };
}
