"""Brings highlights, notes, handwriting and collections from another notes file into this one, for instance from the Mac app.

    python3 merge.py <the other notes.db> [--go]

Without --go it only says what it would do. The other file is only read. Nothing here is lost: if a note was changed
in both places, the later one counts and the other is kept under its earlier versions. Doing it twice changes nothing more.
"""
import os
import shutil
import sqlite3
import sys
import tempfile
import time

import notes

DATA = os.environ.get("DATA", "/data")


def has(con, table):
    return bool(con.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?", (table,)).fetchone())


def here(path):
    """Where a file of the other library is in this one: under the same name."""
    p = os.path.join(os.environ.get("LIBRARY", "/library"), os.path.basename(path or ""))
    return p if path and os.path.exists(p) else ""


def merge(a, b):
    """From `a` into `b`. Returns what was done, in words."""
    n = dict.fromkeys(("new highlights", "changed highlights", "earlier notes kept", "new handwriting", "new collections", "changed collections", "decisions about collections"), 0)
    twin = {}
    goes, same = {}, {}                                   # a PDF saved again since has another key here; and which highlight is which

    def now_at(k):
        for _ in range(20):
            on = b.execute("SELECT new FROM moved WHERE old=? AND copied=0", (k,)).fetchone()
            if not on:
                break
            k = on["new"]
        return k
    sign = lambda r: (r["created"], r["page"], r["quote"])
    exact, loose, taken = {}, {}, set()
    for r in b.execute("SELECT * FROM marks ORDER BY id"):
        exact.setdefault((r["key"],) + sign(r), []).append(r)
        loose.setdefault(sign(r), []).append(r)
    theirs = a.execute("SELECT * FROM marks ORDER BY id").fetchall()
    for r in theirs:                                      # in the same PDF first; a PDF can have a twin with the same highlights
        t = next((t for t in exact.get((now_at(r["key"]),) + sign(r), ()) if t["id"] not in taken), None)
        if t:
            same[r["id"]] = t
            taken.add(t["id"])
    for r in theirs:
        left = [t for t in loose.get(sign(r), ()) if t["id"] not in taken]
        if r["id"] not in same and len(left) == 1:
            same[r["id"]] = left[0]
            taken.add(left[0]["id"])
            goes[r["key"]] = left[0]["key"]
    every = " UNION ".join("SELECT key FROM %s" % t for t in ("marks", "members", "ink") if has(a, t))
    for r in a.execute(every).fetchall():
        k = r["key"]
        goes[k] = now_at(goes.get(k, k))
        f = a.execute("SELECT * FROM files WHERE key=?", (k,)).fetchone()
        if f:
            b.execute("INSERT OR IGNORE INTO files VALUES(?,?,?,?,?,?,?)", (goes.get(k, k), here(f["path"]), f["title"], f["author"], f["year"], f["pages"], f["size"]))
    for r in theirs:
        t = same.get(r["id"])
        if not t:
            cur = b.execute("INSERT INTO marks(key,page,color,kind,spots,quote,note,thumb,created,updated,deleted) VALUES(?,?,?,?,?,?,?,?,?,?,?)",
                            (goes.get(r["key"], r["key"]),) + tuple(r[k] for k in ("page", "color", "kind", "spots", "quote", "note", "thumb", "created", "updated", "deleted")))
            twin[r["id"]] = cur.lastrowid
            n["new highlights"] += 1
            continue
        twin[r["id"]] = t["id"]
        if all(r[k] == t[k] for k in ("note", "color")) and (r["deleted"] is None) == (t["deleted"] is None):
            continue
        later = r["updated"] > t["updated"]
        lost = (t if later else r)["note"]
        if lost.strip() and r["note"] != t["note"] and not b.execute("SELECT 1 FROM note_history WHERE id=? AND note=?", (t["id"], lost)).fetchone():
            b.execute("INSERT INTO note_history VALUES(?,?,?)", (t["id"], lost, time.time()))
            n["earlier notes kept"] += 1
        if later:
            b.execute("UPDATE marks SET note=?, color=?, deleted=?, updated=? WHERE id=?", (r["note"], r["color"], r["deleted"], r["updated"], t["id"]))
            n["changed highlights"] += 1
    if has(a, "note_history"):
        for r in a.execute("SELECT * FROM note_history").fetchall():
            i = twin.get(r["id"])
            if i and not b.execute("SELECT 1 FROM note_history WHERE id=? AND note=?", (i, r["note"])).fetchone():
                b.execute("INSERT INTO note_history VALUES(?,?,?)", (i, r["note"], r["replaced"]))
                n["earlier notes kept"] += 1
    if has(a, "ink"):
        for r in a.execute("SELECT * FROM ink").fetchall():
            t = b.execute("SELECT updated FROM ink WHERE id=?", (r["id"],)).fetchone()
            if not t:
                b.execute("INSERT INTO ink VALUES(?,?,?,?,?,?,?,?,?,?)", (r["id"], goes.get(r["key"], r["key"])) + tuple(r)[2:])
                n["new handwriting"] += 1
            elif r["updated"] > t["updated"]:
                b.execute("UPDATE ink SET deleted=?, updated=? WHERE id=?", (r["deleted"], r["updated"], r["id"]))
    if has(a, "collections"):
        mine = {r["created"]: r for r in b.execute("SELECT * FROM collections")}
        for r in a.execute("SELECT * FROM collections").fetchall():
            t = mine.get(r["created"])
            if not t:
                cid = b.execute("INSERT INTO collections(name,rule,created,changed,deleted) VALUES(?,?,?,?,?)", (r["name"], r["rule"], r["created"], r["changed"], r["deleted"])).lastrowid
                n["new collections"] += 1
            else:
                cid = t["id"]
                if r["changed"] > t["changed"]:
                    b.execute("UPDATE collections SET name=?, rule=?, changed=?, deleted=? WHERE id=?", (r["name"], r["rule"], r["changed"], r["deleted"], cid))
                    n["changed collections"] += 1
            for m in a.execute("SELECT * FROM members WHERE coll=?", (r["id"],)).fetchall():
                n["decisions about collections"] += b.execute("INSERT INTO members VALUES(?,?,?,?) ON CONFLICT(coll,key) DO UPDATE SET state=excluded.state, changed=excluded.changed WHERE excluded.changed > members.changed",
                                                              (cid, goes.get(m["key"], m["key"]), m["state"], m["changed"])).rowcount
    return n


def main(other, go):
    if notes.healthy(other) < 0:
        sys.exit("That isn't a notes file that can be read.")
    with tempfile.TemporaryDirectory() as tmp:            # a copy of the other file, so that nothing is ever written next to it
        near = os.path.join(tmp, "other.db")
        shutil.copyfile(other, near)
        a = sqlite3.connect(near)
        a.row_factory = sqlite3.Row
        if go:
            if not notes.copy_to(DATA, time.strftime("notes-before-merging-%Y%m%d-%H%M%S.db")):
                sys.exit("No safety copy could be made, so nothing was done.")
        b = notes.connect(DATA)
        b.execute("BEGIN IMMEDIATE")
        n = merge(a, b)
        if go:
            b.commit()
        else:
            b.rollback()
        b.close()
        a.close()
    if go:
        notes.latest(DATA)
    print(("Done: " if go else "This would bring in: ") + (", ".join("%d %s" % (v, k) for k, v in n.items() if v) or "nothing new") + ".")


if __name__ == "__main__":
    main(sys.argv[1], "--go" in sys.argv)
