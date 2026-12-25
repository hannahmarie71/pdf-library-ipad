"""Highlights and notes, and which PDFs were put into a collection by hand.

They live in notes.db, apart from the search index, and never inside the PDFs.
Each PDF is recognised by its contents, so renaming or moving it keeps its
highlights. Nothing is ever really erased: deleting only hides a highlight,
replaced note texts are kept, and there are dated backups that are checked
before they are trusted.
"""
import glob
import hashlib
import json
import os
import re
import shutil
import sqlite3
import subprocess
import threading
import time
import unicodedata

from indexer import page_count

COLORS = ("yellow", "green", "blue", "pink", "purple", "orange", "teal")
KEEP_BACKUPS = 30
LOCK = threading.RLock()
BACKUPS = os.environ.get("BACKUPS", "")       # a folder outside Docker, so the copies survive even if Docker is reset
trouble = ""                                 # why the last backup didn't work, if it didn't
notice = ""                                  # something the reader should be told once
_prints = {}
_timer = None
_waiting = 0.0                               # since when a change waits to be copied
PDFTOTEXT = shutil.which("pdftotext", path=os.pathsep.join(["/opt/homebrew/bin", "/usr/local/bin", os.environ.get("PATH", "")]))


FILE = ""                                    # the Mac app: its copy of the shared library's notes, instead of the file in the data folder


def db_path(folder):
    return FILE or os.path.join(folder, "notes.db")


def connect(folder):
    con = sqlite3.connect(db_path(folder), timeout=30)
    con.row_factory = sqlite3.Row
    con.execute("PRAGMA synchronous=FULL")
    con.executescript("""
        CREATE TABLE IF NOT EXISTS files(key TEXT PRIMARY KEY, path TEXT, title TEXT, author TEXT, year TEXT, pages INTEGER, size INTEGER);
        CREATE TABLE IF NOT EXISTS marks(id INTEGER PRIMARY KEY AUTOINCREMENT, key TEXT NOT NULL, page INTEGER NOT NULL, color TEXT NOT NULL,
            kind TEXT NOT NULL, spots TEXT NOT NULL, quote TEXT NOT NULL DEFAULT '', note TEXT NOT NULL DEFAULT '', thumb TEXT NOT NULL DEFAULT '',
            created REAL NOT NULL, updated REAL NOT NULL, deleted REAL);
        CREATE INDEX IF NOT EXISTS marks_key ON marks(key);
        CREATE TABLE IF NOT EXISTS ink(id TEXT PRIMARY KEY, key TEXT NOT NULL, page INTEGER NOT NULL, tool TEXT NOT NULL, color TEXT NOT NULL,
            width REAL NOT NULL, pts TEXT NOT NULL, created REAL NOT NULL, updated REAL NOT NULL, deleted REAL);
        CREATE INDEX IF NOT EXISTS ink_key ON ink(key);
        CREATE TABLE IF NOT EXISTS seen(path TEXT PRIMARY KEY, key TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS note_history(id INTEGER NOT NULL, note TEXT NOT NULL, replaced REAL NOT NULL);
        CREATE TABLE IF NOT EXISTS moved(old TEXT NOT NULL, new TEXT NOT NULL, copied INTEGER NOT NULL, PRIMARY KEY(old, new));
        CREATE INDEX IF NOT EXISTS history_id ON note_history(id);
        CREATE TABLE IF NOT EXISTS collections(id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, rule TEXT NOT NULL, created REAL NOT NULL, changed REAL NOT NULL, deleted REAL);
        CREATE TABLE IF NOT EXISTS members(coll INTEGER NOT NULL, key TEXT NOT NULL, state INTEGER NOT NULL, changed REAL NOT NULL, PRIMARY KEY(coll, key));
    """)
    if "uid" not in [r["name"] for r in con.execute("PRAGMA table_info(marks)")]:
        try:
            con.execute("ALTER TABLE marks ADD COLUMN uid TEXT")
        except sqlite3.OperationalError:     # another thread was faster
            pass
    con.execute("CREATE UNIQUE INDEX IF NOT EXISTS marks_uid ON marks(uid)")
    return con


# ------------------------------------------------------------------ backups
def healthy(path):
    """How many highlights and collections a notes file holds, or -1 if it is damaged."""
    if not os.path.exists(path) or not os.path.getsize(path):
        return -1
    con = None
    try:
        con = sqlite3.connect(path, timeout=10)
        if con.execute("PRAGMA quick_check").fetchone()[0] != "ok":
            return -1
        n = con.execute("SELECT count(*) FROM marks").fetchone()[0]
        for t in ("collections", "members", "ink"):                      # not in backups from before there were any
            if con.execute("SELECT 1 FROM sqlite_master WHERE name=?", (t,)).fetchone():
                n += con.execute("SELECT count(*) FROM %s" % t).fetchone()[0]
        return n
    except sqlite3.Error:
        return -1
    finally:
        if con:
            con.close()


def shelf(folder):
    return BACKUPS or os.path.join(folder, "backups")


def newest(path):
    """When something in this notes file was last changed, by what is in it: the dates of copied files can't be trusted."""
    last, con = 0.0, None
    try:
        con = sqlite3.connect(path, timeout=10)
        there = {r[0] for r in con.execute("SELECT name FROM sqlite_master")}
        for t, c in (("marks", "updated"), ("ink", "updated"), ("collections", "changed"), ("collections", "deleted"), ("members", "changed")):
            if t in there:
                last = max(last, con.execute("SELECT max(%s) FROM %s" % (c, t)).fetchone()[0] or 0)
    except sqlite3.Error:
        pass
    finally:
        if con:
            con.close()
    return last


def backups(folder):
    """Newest first."""
    return sorted(glob.glob(os.path.join(glob.escape(shelf(folder)), "notes-*.db")), key=lambda p: (newest(p), os.path.getmtime(p)), reverse=True)


def copy_to(folder, name):
    where = shelf(folder)
    os.makedirs(where, exist_ok=True)
    dest, part = os.path.join(where, name), os.path.join(where, "%s.%d.part" % (name, os.getpid()))
    near = os.path.join(folder, "copying.db")          # made here first: a shared folder is no place for a database at work
    if os.path.exists(near):
        os.remove(near)
    a, b = sqlite3.connect(db_path(folder), timeout=30), sqlite3.connect(near)
    try:
        a.backup(b)
    finally:
        a.close()
        b.close()
    shutil.copyfile(near, part)
    os.remove(near)
    if healthy(part) < 0:                    # never let a damaged copy replace a good one
        os.remove(part)
        raise OSError("the copy could not be read back")
    os.replace(part, dest)
    return True


def copy_out(folder, dest):
    """A complete copy in one file, made while the notes may be in use."""
    a, b = sqlite3.connect(db_path(folder), timeout=30), sqlite3.connect(dest)
    try:
        a.backup(b)
    finally:
        a.close()
        b.close()


def backup(folder):
    """One dated copy per day, made before that day's first change. Trouble here never blocks saving."""
    global trouble
    try:
        name = time.strftime("notes-%Y-%m-%d.db")
        if not os.path.exists(db_path(folder)) or os.path.exists(os.path.join(shelf(folder), name)):
            return
        if copy_to(folder, name):
            dated = sorted(glob.glob(os.path.join(glob.escape(shelf(folder)), "notes-????-??-??.db")))
            for old in dated[:-KEEP_BACKUPS]:
                os.remove(old)
        trouble = ""
    except (OSError, sqlite3.Error) as e:
        trouble = str(e)


def latest(folder):
    """An up-to-date copy, refreshed shortly after changes and when the app quits."""
    global trouble, _waiting
    _waiting = 0.0
    try:
        with LOCK:
            src, dest = db_path(folder), os.path.join(shelf(folder), "notes-latest.db")
            if os.path.exists(src) and (not os.path.exists(dest) or os.path.getmtime(src) > os.path.getmtime(dest)):
                if os.path.exists(dest) and (newest(dest) > newest(src) + 1 or healthy(src) < 0.5 * healthy(dest)):      # it knows more than we do: never write over it
                    os.replace(dest, os.path.join(shelf(folder), time.strftime("notes-kept-%Y%m%d-%H%M%S.db")))
                copy_to(folder, "notes-latest.db")
        trouble = ""
    except (OSError, sqlite3.Error) as e:
        trouble = str(e)


def changed(folder):
    global _timer, _waiting
    if _waiting and time.time() - _waiting > 120:        # writing without a pause must not put the copy off for ever
        return
    _waiting = _waiting or time.time()
    if _timer:
        _timer.cancel()
    _timer = threading.Timer(30, latest, (folder,))
    _timer.daemon = True
    _timer.start()


def start(folder):
    """Check the notes file; if it is damaged or missing, bring back the newest good copy."""
    global notice
    with LOCK:
        src = db_path(folder)
        state = healthy(src)
        good = next((b for b in backups(folder) if healthy(b) > 0), None) if state <= 0 else None
        if state < 0 or good:                # damaged, missing, or as empty as on the first day while there are copies with something in them
            if state < 0 and os.path.exists(src) and os.path.getsize(src):
                os.replace(src, os.path.join(folder, time.strftime("notes-damaged-%Y%m%d-%H%M%S.db")))      # kept, never deleted
                notice = "Your highlights file was damaged, and no good backup was found. The damaged file was kept."
            if good:
                part = src + ".part"
                shutil.copyfile(good, part)
                os.replace(part, src)
                notice = "Your highlights file was missing or damaged. It was restored from the backup of %s." % time.strftime("%B %-d, %-I:%M %p", time.localtime(newest(good) or os.path.getmtime(good)))
        else:
            latest(folder)


# ------------------------------------------------------------------ which PDF is this?
def fingerprint(path):
    st = os.stat(path)
    stamp = (path, st.st_size, st.st_mtime)
    if stamp not in _prints:
        h = hashlib.sha1(str(st.st_size).encode())
        with open(path, "rb") as f:
            h.update(f.read(65536))
            f.seek(max(0, st.st_size - 65536))
            h.update(f.read(65536))
        _prints[stamp] = h.hexdigest()
    return _prints[stamp]


def print_of(path):
    try:
        return fingerprint(path)
    except OSError:
        return ""


def letters(s):
    return "".join(c for c in unicodedata.normalize("NFKD", s.lower()) if c.isalnum())


def text_of(path, a, b):
    out = subprocess.run([PDFTOTEXT, "-f", str(a), "-l", str(b), "-enc", "UTF-8", path, "-"], capture_output=True, timeout=30).stdout
    return out.decode("utf-8", "replace")


def same_document(con, key, path, elsewhere=False):
    """Do the passages highlighted under `key` still stand in this file, near where they were?
    If it is only in a collection, the same name and about as many pages will do, unless the earlier file is still around."""
    if con.execute("SELECT 1 FROM ink WHERE key=? AND deleted IS NULL LIMIT 1", (key,)).fetchone():      # handwriting belongs on exactly its page
        f = con.execute("SELECT pages FROM files WHERE key=?", (key,)).fetchone()
        if not f or not f["pages"] or page_count(path) != f["pages"]:
            return False
    if not elsewhere and not con.execute("SELECT 1 FROM marks WHERE key=? AND deleted IS NULL LIMIT 1", (key,)).fetchone() and as_long(con, key, path):
        return True
    rows = [r for r in con.execute("SELECT page, quote FROM marks WHERE key=? AND length(quote)>24 ORDER BY length(quote) DESC LIMIT 4", (key,))]
    if not rows:                             # only words, short phrases or boxes: be strict instead
        f = con.execute("SELECT pages, size FROM files WHERE key=?", (key,)).fetchone()
        if not f or not f["pages"] or page_count(path) != f["pages"]:
            return False
        short = [r for r in con.execute("SELECT page, quote FROM marks WHERE key=? AND quote<>'' LIMIT 8", (key,)) if len(letters(r["quote"])) > 2]
        if not short:                        # boxes only: same name, same number of pages, similar size
            return bool(f["size"]) and 0.6 < os.path.getsize(path) / f["size"] < 1.7
        return all(letters(r["quote"]) in letters(text_of(path, r["page"], r["page"])) for r in short)
    found = 0
    for r in rows:
        found += letters(r["quote"])[:50] in letters(text_of(path, max(1, r["page"] - 3), r["page"] + 3))
    return bool(rows) and found * 2 >= len(rows)


def as_long(con, key, path):
    """Has this file about as many pages as the earlier one?"""
    f = con.execute("SELECT pages FROM files WHERE key=?", (key,)).fetchone()
    n = page_count(path) if f and f["pages"] else 0
    return bool(n) and abs(n - f["pages"]) <= max(1 if n < 10 else 2, 0.03 * f["pages"])


def bring_members(con, old, key):
    """What was decided about collections goes along; the newest decision counts."""
    con.execute("INSERT INTO members SELECT coll,?,state,changed FROM members WHERE key=? "
                "ON CONFLICT(coll,key) DO UPDATE SET state=excluded.state, changed=excluded.changed WHERE excluded.changed > members.changed", (key, old))


def key_for(con, path):
    """The PDF's fingerprint, and how many highlights belong to an earlier file of this name.

    If another program re-saved the PDF, its highlights follow it, but only after
    checking that the highlighted words are really there. A different PDF that was
    given an old name never inherits anything.
    """
    key, left = fingerprint(path), 0
    has = lambda k: con.execute("SELECT (SELECT count(*) FROM marks WHERE key=?1 AND deleted IS NULL) + (SELECT count(*) FROM ink WHERE key=?1 AND deleted IS NULL)", (k,)).fetchone()[0]
    known = [r[0] for r in con.execute("SELECT key FROM seen WHERE path=? UNION SELECT key FROM files WHERE path=?", (path, path)) if r[0] != key]
    for old in known:
        n, held = has(old), con.execute("SELECT 1 FROM members WHERE key=? LIMIT 1", (old,)).fetchone()
        went = con.execute("SELECT copied FROM moved WHERE old=? AND new=?", (old, key)).fetchone()
        if not (n or held) or went and (went["copied"] or not n):
            continue
        elsewhere = any(print_of(r[0]) == old for r in con.execute("SELECT path FROM seen WHERE key=? AND path<>?", (old, path)).fetchall())
        if not same_document(con, old, path, elsewhere):
            left += n
            if held and not elsewhere and as_long(con, old, path):      # its highlights don't fit any more, but it is the same PDF in its collections
                con.execute("INSERT OR IGNORE INTO files SELECT ?,?,title,author,year,pages,? FROM files WHERE key=?", (key, path, os.path.getsize(path), old))
                bring_members(con, old, key)
            continue
        con.execute("INSERT OR IGNORE INTO files SELECT ?,?,title,author,year,pages,? FROM files WHERE key=?", (key, path, os.path.getsize(path), old))      # as it is now, to find it again if it is renamed
        bring_members(con, old, key)
        if elsewhere:                        # the old version still exists too: give each its own copy
            for (mid,) in con.execute("SELECT id FROM marks WHERE key=? ORDER BY id", (old,)).fetchall():
                con.execute("INSERT INTO marks(key,page,color,kind,spots,quote,note,thumb,created,updated,deleted) "
                                  "SELECT ?,page,color,kind,spots,quote,note,thumb,created,updated,deleted FROM marks WHERE id=?", (key, mid))
            con.execute("INSERT INTO ink SELECT lower(hex(randomblob(16))),?,page,tool,color,width,pts,created,updated,deleted FROM ink WHERE key=?", (key, old))
        else:
            con.execute("UPDATE marks SET key=? WHERE key=?", (key, old))
            con.execute("UPDATE ink SET key=? WHERE key=?", (key, old))
            con.execute("DELETE FROM moved WHERE old=?", (key,))
        con.execute("INSERT OR REPLACE INTO moved VALUES(?,?,?)", (old, key, int(elsewhere)))
    con.execute("INSERT OR REPLACE INTO seen VALUES(?,?)", (path, key))
    return key, left


def public(r):
    return {"id": r["id"], "page": r["page"], "color": r["color"], "kind": r["kind"], "spots": json.loads(r["spots"]), "quote": r["quote"],
            "note": r["note"], "thumb": r["thumb"], "created": r["created"], "updated": r["updated"]}


def for_doc(folder, path):
    with LOCK:
        con = connect(folder)
        try:
            with con:
                key, left = key_for(con, path)
            return {"key": key, "left": left, "marks": [public(r) for r in con.execute("SELECT * FROM marks WHERE key=? AND deleted IS NULL ORDER BY page, id", (key,))],
                    "ink": [stroke(r) for r in con.execute("SELECT * FROM ink WHERE key=? AND deleted IS NULL ORDER BY created, rowid", (key,))]}
        finally:
            con.close()


def for_key(folder, key):
    """The same for a PDF that is only known by its fingerprint, because it is kept outside the library."""
    if not re.fullmatch(r"[0-9a-f]{40}", str(key)):
        raise ValueError("that isn't a PDF's fingerprint")
    con = connect(folder)
    try:
        key = went_to(con, key)
        return {"key": key, "left": 0, "marks": [public(r) for r in con.execute("SELECT * FROM marks WHERE key=? AND deleted IS NULL ORDER BY page, id", (key,))],
                "ink": [stroke(r) for r in con.execute("SELECT * FROM ink WHERE key=? AND deleted IS NULL ORDER BY created, rowid", (key,))]}
    finally:
        con.close()


def carry(folder, old, new, size):
    """What key_for does, for a PDF this computer can't see: whoever asks has made sure that it is still the same document."""
    for k in (old, new):
        if not re.fullmatch(r"[0-9a-f]{40}", k):
            raise ValueError("that isn't a PDF's fingerprint")
    if old == new:
        return
    with LOCK:
        backup(folder)
        con = connect(folder)
        try:
            with con:
                con.execute("INSERT OR IGNORE INTO files SELECT ?,'',title,author,year,pages,? FROM files WHERE key=?", (new, size, old))
                bring_members(con, old, new)
                con.execute("UPDATE marks SET key=? WHERE key=?", (new, old))
                con.execute("UPDATE ink SET key=? WHERE key=?", (new, old))
                con.execute("DELETE FROM moved WHERE old=?", (new,))
                con.execute("INSERT OR REPLACE INTO moved VALUES(?,?,0)", (old, new))
            changed(folder)
        finally:
            con.close()


def went_to(con, key):
    """A file that was saved again: where its highlights went."""
    for _ in range(20):
        on = con.execute("SELECT new FROM moved WHERE old=? AND copied=0", (key,)).fetchone()
        if not on:
            break
        key = on["new"]
    return key


# ------------------------------------------------------------------ changes
def clean_spots(spots):
    if len(spots) > 400 or sum(len(s["r"]) for s in spots) > 20000:
        raise ValueError("that passage is too long to save in one piece")
    out = []
    for s in spots:
        rects = [[round(min(1.0, max(0.0, float(v))), 5) for v in r[:4]] for r in s["r"] if len(r) >= 4]
        if rects:
            out.append({"p": max(1, int(s["p"])), "r": rects})
    if not out:
        raise ValueError("nothing was selected")
    return out


def clean_color(c):
    if c not in COLORS:
        raise ValueError("unknown color")
    return c


def clean_text(s, limit):
    s = str(s or "")
    if len(s) > limit:
        raise ValueError("that text is too long to save in one piece")
    return s


def add(folder, path, info, m):
    spots, color = clean_spots(m["spots"]), clean_color(m.get("color"))
    quote, note = clean_text(m.get("quote"), 600000), clean_text(m.get("note"), 600000)
    thumb = str(m.get("thumb") or "")
    if not re.fullmatch(r"data:image/jpeg;base64,[A-Za-z0-9+/=]{1,160000}", thumb):
        thumb = ""
    now = time.time()
    with LOCK:
        backup(folder)
        con = connect(folder)
        try:
            with con:
                # the page says which PDF it is showing, so a file renamed meanwhile still gets its highlight
                key = known(con, path, info, m)
                uid = m.get("uid") if NAME.fullmatch(str(m.get("uid") or "")) else None      # given by the page: sent twice, it is still one highlight
                mid = con.execute("SELECT id FROM marks WHERE uid=?", (uid,)).fetchone() if uid else None
                mid = mid[0] if mid else con.execute("INSERT INTO marks(key,page,color,kind,spots,quote,note,thumb,created,updated,uid) VALUES(?,?,?,?,?,?,?,?,?,?,?)",
                                                     (key, spots[0]["p"], color, "area" if m.get("kind") == "area" else "text", json.dumps(spots), quote, note, thumb, now, now, uid)).lastrowid
            changed(folder)
            return public(con.execute("SELECT * FROM marks WHERE id=?", (mid,)).fetchone())
        finally:
            con.close()


def known(con, path, info, m):
    """The PDF a change is meant for, noted down so it can be found again."""
    key = m.get("key") if re.fullmatch(r"[0-9a-f]{40}", str(m.get("key") or "")) else key_for(con, path)[0]
    key = went_to(con, key)                  # the file may have been re-saved while it stayed open
    if path and print_of(path) == key:
        was = con.execute("SELECT pages FROM files WHERE key=?", (key,)).fetchone()
        con.execute("INSERT OR REPLACE INTO files VALUES(?,?,?,?,?,?,?)", (key, path, info.get("title") or "", info.get("author") or "",
                    str(info.get("year") or ""), int(m.get("pages") or 0) or (was["pages"] if was else 0) or 0, os.path.getsize(path)))
    else:
        con.execute("INSERT OR IGNORE INTO files VALUES(?,?,?,?,?,?,?)", (key, "", str(m.get("title") or "Moved PDF"), str(m.get("author") or ""), str(m.get("year") or ""), int(m.get("pages") or 0), max(0, int(m.get("size") or 0))))
    return key


# ------------------------------------------------------------------ handwriting
TOOLS = ("pen", "brush", "pencil", "marker", "flat", "under")
INK = re.compile(r"#[0-9a-f]{6}([0-9a-f]{2})?|black|blue|red|green|yellow|pink")      # the names are from the first version
NAME = re.compile(r"[A-Za-z0-9-]{8,64}")


def stroke(r):
    return {"id": r["id"], "page": r["page"], "tool": r["tool"], "color": r["color"], "width": r["width"], "pts": json.loads(r["pts"])}


def clean_stroke(s):
    """One line drawn by hand: x, y, pressure, x, y, pressure, … x and y in hundred-thousandths of the page, pressure from 0 to 100."""
    pts, tool, width = s["pts"], s["tool"], float(s["width"])
    if tool not in TOOLS or not INK.fullmatch(str(s["color"])) or not 0 < width < 200:
        raise ValueError("unknown pen")
    if not isinstance(pts, list) or not pts or len(pts) % 3 or len(pts) > 90000 or not all(type(v) is int and -1000 <= v <= 101000 for v in pts):
        raise ValueError("that line can't be read")
    if not NAME.fullmatch(str(s["id"])):
        raise ValueError("that line has no name")
    return str(s["id"]), max(1, int(s["page"])), tool, s["color"], width, json.dumps(pts, separators=(",", ":"))


def draw(folder, path, info, m):
    """What was written or rubbed out, in order. Sending the same twice changes nothing: every line has its own name,
    given by the page. Nothing is erased: rubbing out only hides a line."""
    now, ops = time.time(), []
    for op in m["ops"]:
        ops.append((op["do"], clean_stroke(op["s"]) if op["do"] == "add" else str(op["id"])))
        if op["do"] not in ("add", "del", "back"):
            raise ValueError("unknown step")
    with LOCK:
        backup(folder)
        con = connect(folder)
        try:
            with con:
                key = known(con, path, info, m)
                for k, (do, v) in enumerate(ops):
                    if do == "add":
                        con.execute("INSERT OR IGNORE INTO ink VALUES(?,?,?,?,?,?,?,?,?,NULL)", (v[0], key) + v[1:] + (now + k * 1e-5, now))
                    else:
                        con.execute("UPDATE ink SET deleted=?, updated=? WHERE id=?", (now if do == "del" else None, now, v))
            changed(folder)
            return {"ok": True, "key": key}
        finally:
            con.close()


def update(folder, m):
    mid, now = int(m["id"]), time.time()
    sets, vals = ["updated=?"], [now]
    if "color" in m:
        sets.append("color=?")
        vals.append(clean_color(m["color"]))
    if "deleted" in m:
        sets.append("deleted=?")
        vals.append(now if m["deleted"] else None)
    with LOCK:
        backup(folder)
        con = connect(folder)
        try:
            with con:
                old = con.execute("SELECT note FROM marks WHERE id=?", (mid,)).fetchone()
                if not old:
                    raise ValueError("that highlight no longer exists")
                if "note" in m:
                    note = clean_text(m["note"], 600000)
                    sets.append("note=?")
                    vals.append(note)
                    last = con.execute("SELECT max(replaced) FROM note_history WHERE id=?", (mid,)).fetchone()[0] or 0
                    stale = "was" in m and m["was"] != old["note"]          # edited somewhere else meanwhile
                    lost = len(old["note"]) - len(os.path.commonprefix([old["note"], note]))         # typing on at the end loses nothing
                    if old["note"].strip() and old["note"] != note and (stale or (lost and (m.get("keep") or lost > 0.2 * len(old["note"]) or now - last > 600))):
                        con.execute("INSERT INTO note_history VALUES(?,?,?)", (mid, old["note"], now))
                con.execute("UPDATE marks SET %s WHERE id=?" % ",".join(sets), vals + [mid])
            changed(folder)
        finally:
            con.close()


def history(folder, mid):
    con = connect(folder)
    try:
        return [{"note": r["note"], "when": r["replaced"]} for r in con.execute("SELECT note, replaced FROM note_history WHERE id=? ORDER BY replaced DESC LIMIT 30", (mid,))]
    finally:
        con.close()


# ------------------------------------------------------------------ all highlights
def everything(folder, docs):
    """All highlights, grouped by PDF. `docs` is the library: id, path, size, title, author, year."""
    if not os.path.exists(db_path(folder)):
        return {"files": [], "deleted": []}
    by_path = {d["path"]: d for d in docs}
    with LOCK:
        con = connect(folder)
        try:
            home = {}                                          # key -> library entry, path, or None
            for key in [r[0] for r in con.execute("SELECT key FROM marks UNION SELECT key FROM ink")]:
                f = con.execute("SELECT * FROM files WHERE key=?", (key,)).fetchone()
                paths = ([f["path"]] if f and f["path"] else []) + [r[0] for r in con.execute("SELECT path FROM seen WHERE key=?", (key,))]
                here = next((p for p in paths if print_of(p) == key), None)
                if not here:                                   # renamed or moved: look for the same contents
                    here = next((d["path"] for d in docs if f and d["size"] == f["size"] and print_of(d["path"]) == key), None)
                    if here:
                        with con:
                            con.execute("INSERT OR REPLACE INTO seen VALUES(?,?)", (here, key))
                            con.execute("UPDATE files SET path=? WHERE key=?", (here, key))
                if not here:                                   # re-saved by another program since?
                    for p in paths:
                        if print_of(p):
                            with con:
                                new, _ = key_for(con, p)
                            full = lambda k: con.execute("SELECT 1 FROM marks WHERE key=?1 UNION SELECT 1 FROM ink WHERE key=?1 LIMIT 1", (k,)).fetchone()
                            if full(new) and not full(key):
                                key, here = new, p
                            break
                home[key] = here
            files, bin_ = {}, []
            def file_of(key):
                if key not in files:
                    f, d = con.execute("SELECT * FROM files WHERE key=?", (key,)).fetchone(), by_path.get(home.get(key))
                    src = d or (dict(f) if f else {"title": "Unknown PDF", "author": "", "year": ""})
                    files[key] = {"key": key, "doc": d["id"] if d else None, "title": src["title"], "author": src["author"], "year": src["year"], "missing": not home.get(key), "marks": [], "ink": [], "inkAt": 0}
                return files[key]
            for r in con.execute("SELECT * FROM marks ORDER BY page, id"):
                key = r["key"]
                file_of(key)
                if r["deleted"] is None:
                    files[key]["marks"].append(public(r))
                else:
                    bin_.append(dict(public(r), deleted=r["deleted"], title=files[key]["title"]))
            for r in con.execute("SELECT key, page, max(created) AS at FROM ink WHERE deleted IS NULL GROUP BY key, page ORDER BY key, page"):
                f = file_of(r["key"])
                f["ink"].append(r["page"])
                f["inkAt"] = max(f["inkAt"], r["at"])
            return {"files": [f for f in files.values() if f["marks"] or f["ink"]], "deleted": sorted(bin_, key=lambda m: -m["deleted"])[:60]}
        finally:
            con.close()


def follow(folder, docs):
    """After the library was read: highlights and places in collections go along with PDFs that were renamed or saved again meanwhile."""
    if not os.path.exists(db_path(folder)):
        return
    sizes = {}
    for d in docs:
        sizes.setdefault(d["size"], []).append(d["path"])
    with LOCK:
        con = connect(folder)
        try:
            with con:
                changed_ones = set()
                for key, size in con.execute("SELECT key, size FROM files WHERE key IN (SELECT key FROM marks UNION SELECT key FROM members UNION SELECT key FROM ink)").fetchall():
                    paths = {r[0] for r in con.execute("SELECT path FROM files WHERE key=? UNION SELECT path FROM seen WHERE key=?", (key, key)) if r[0]}
                    changed_ones |= {p for p in paths if print_of(p) not in ("", key)}
                    if not any(print_of(p) == key for p in paths):          # renamed: note its present name first
                        for p in sizes.get(size, ()):
                            if print_of(p) == key:
                                con.execute("INSERT OR REPLACE INTO seen VALUES(?,?)", (p, key))
                for p in sorted(changed_ones):
                    key_for(con, p)
        finally:
            con.close()


def path_of(folder, key):
    con = connect(folder)
    try:
        paths = [r[0] for r in con.execute("SELECT path FROM files WHERE key=? UNION SELECT path FROM seen WHERE key=?", (key, key))]
        return next((p for p in paths if print_of(p) == key), None)
    finally:
        con.close()
