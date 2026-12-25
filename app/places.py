"""Which PDFs were read last, and where the reader was in each, on whatever device. Kept in places.db, by the PDF's contents."""
import os
import re
import sqlite3
import threading
import time

import notes

LOCK = threading.Lock()
MOST = 400


def connect(folder):
    con = sqlite3.connect(os.path.join(folder, "places.db"), timeout=30)
    con.row_factory = sqlite3.Row
    con.execute("CREATE TABLE IF NOT EXISTS places(key TEXT PRIMARY KEY, path TEXT NOT NULL, page INTEGER NOT NULL, y REAL, at REAL NOT NULL, device TEXT NOT NULL)")
    return con


def open_(folder):
    """If the file is damaged it is set aside: it only holds bookmarks."""
    try:
        return connect(folder)
    except sqlite3.OperationalError:
        raise
    except sqlite3.DatabaseError:
        path = os.path.join(folder, "places.db")
        os.replace(path, path + ".damaged")
        return connect(folder)


def listed(folder, docs, most=MOST):
    """The last ones first. `docs`: the library, as a list of {id, path, size}."""
    by_path = {d["path"]: d["id"] for d in docs}
    with LOCK:
        con = open_(folder)
        try:
            rows = con.execute("SELECT * FROM places ORDER BY at DESC LIMIT ?", (most,)).fetchall()
        finally:
            con.close()
    out, now, lost = [], time.time(), [r["key"] for r in rows if r["path"] not in by_path]
    moved = {}
    if lost:                                              # renamed since: found again by its contents
        moved = {k: d["id"] for d in docs for k in [notes.print_of(d["path"])] if k in lost}
    for r in rows:
        doc = by_path.get(r["path"]) or moved.get(r["key"])
        if doc:
            out.append({"doc": doc, "page": r["page"], "y": r["y"], "ago": max(0, round(now - r["at"], 1)), "device": r["device"]})
    return out


def keep(folder, items, device, path_of):
    """`ago`: how many seconds ago the reader was there, so that the clocks of the devices don't matter. The later one counts."""
    device = device if re.fullmatch(r"[A-Za-z0-9-]{4,64}", str(device or "")) else ""
    now, rows = time.time(), []
    for i in items[:200]:
        path = path_of(int(i["doc"]))
        key = notes.print_of(path) if path else ""
        y = i.get("y")
        if key:
            rows.append((key, path, max(1, int(i["page"])), None if y is None else min(1.0, max(0.0, float(y))), now - min(4e8, max(0.0, float(i.get("ago") or 0))), device))
    with LOCK:
        con = open_(folder)
        try:
            with con:
                con.executemany("INSERT INTO places VALUES(?,?,?,?,?,?) ON CONFLICT(key) DO UPDATE SET path=excluded.path, page=excluded.page, y=excluded.y, at=excluded.at, device=excluded.device WHERE excluded.at > places.at", rows)
                con.execute("DELETE FROM places WHERE key NOT IN (SELECT key FROM places ORDER BY at DESC LIMIT ?)", (MOST,))
        finally:
            con.close()
    return {"ok": True}
