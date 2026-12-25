#!/usr/bin/env python3
"""PDF Library for a server at home: the library in any browser on your own devices, behind a password.

It is set up through the environment (see compose.yaml):
  LIBRARY   folder with the PDFs; it is only ever read
  DATA      folder for the search index, highlights, notes and handwriting
  BACKUPS   folder for dated copies of the highlights, notes and handwriting
  CATALOG   optional: the address of a search in your own library's catalog, with {} for the words, and CATALOG_NAME
  INBOX     optional: new PDFs put here are copied into the library under a readable name
"""
import gzip
import hashlib
import json
import mimetypes
import os
import signal
import sqlite3
import subprocess
import sys
import tempfile
import threading
import time
import urllib.parse
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

import covers
import door
import groups
import indexer
import learn
import names
import notes
import online
import passages
import places
import refs
import roots
import scans
import sorter
import verses

HERE = os.path.dirname(os.path.abspath(__file__))
STATIC = os.path.join(HERE, "static")
DATA = os.environ.get("DATA", "/data")
mimetypes.add_type("text/javascript", ".mjs")
mimetypes.add_type("application/octet-stream", ".bcmap")
mimetypes.add_type("application/manifest+json", ".webmanifest")

LIBRARY = os.environ.get("LIBRARY", "/library")
INBOX = os.environ.get("INBOX", "")          # new PDFs put here are copied into the library under a readable name
PORT = int(os.environ.get("PORT", "8900"))
def version_of(folder):
    """Changes whenever the page or its programs do, so that a page that is still open can tell."""
    h = hashlib.sha1()
    for dp, dn, fn in sorted(os.walk(folder)):
        for f in sorted(fn):
            if "vendor" not in dp:
                with open(os.path.join(dp, f), "rb") as x:
                    h.update(f.encode() + x.read())
    return h.hexdigest()[:12]


VERSION = version_of(STATIC)
LOOK_AGAIN = 30                              # seconds between looks at the library for new PDFs
CHANGES = {}                                 # how many changes to the notes came from which open page: the others are told to look
HELD = {}                                    # PDFs being read stay readable even if the file is renamed or re-saved meanwhile


def finish(*_):
    """Leave with an up-to-date backup of the highlights."""
    notes.latest(data_folder())
    os._exit(0)


def doc_row(doc_id):
    con = indexer.connect()
    try:
        return con.execute("SELECT * FROM docs WHERE id=?", (doc_id,)).fetchone()
    finally:
        con.close()


def data_folder():
    return DATA


def library_docs():
    con = indexer.connect()
    try:
        return [dict(r) for r in con.execute("SELECT id,title,author,year,path,size,pages,mtime FROM docs")]
    finally:
        con.close()


# ---------------------------------------------------------------- searching
def look_up(q, doc=None, exact=False, only=None):
    """A search: for a passage if one was typed, otherwise for words in any spelling. `only`: in these PDFs and no others."""
    asked = None if exact else verses.ask(q)
    con = passages.connect(data_folder())
    reading = indexer.status.get("learning", {}).get("what") == "passages" or con is None and _learning["run"] is not None and _learning["run"].poll() is None
    try:
        word = roots.ask(q) if con and not asked else None        # a Hebrew or Ugaritic word or root
        if word and (not exact or roots.SEMITIC.search(q)):
            return dict(passages.semitic(con, q, word, doc, only, exact), reading=reading)
        if asked and con:
            return dict(passages.passage(con, asked, doc, only), reading=reading)
        match, also, forms = passages.match(con, q, exact)
        found = dict(indexer.search(q, doc, match=match, only=only), also=also, forms=forms, reading=bool(asked) and reading)
        if con and doc is None and not exact:
            found["words"] = roots.titles(roots.hints(q), 3)
        who = names.called(q) if con and doc is None and not exact else None
        if who:                                                   # the word is also the name of someone or something
            n = passages.how_many(con, who, only)
            found["thing"] = {"name": who, "n": n} if n else None
        return found
    finally:
        if con:
            con.close()


def look_up_name(name, doc=None, only=None):
    """Where a god, person, place, text or subject is mentioned, whatever it is called there."""
    if name not in names.INFO:
        return {"docs": [], "pages": [], "total_docs": 0, "total_pages": 0}
    con = passages.connect(data_folder())
    if not con:
        return {"docs": [], "pages": [], "total_docs": 0, "total_pages": 0, "waiting": True}
    try:
        return passages.named_in(passages.pages_of(con, doc), name) if doc else passages.named(con, name, only)
    finally:
        con.close()


# ---------------------------------------------------------------- reading the library in the background
_learning = {"run": None, "again": False}
_learn_lock = threading.Lock()


def start_learning():
    """Go through new PDFs for verses, citations, spellings, subjects and scans, in a separate quiet program."""
    with _learn_lock:
        if _learning["run"] and _learning["run"].poll() is None:
            _learning["again"] = True
            return
        _learning["again"] = False
        _learning["run"] = run = subprocess.Popen([sys.executable, os.path.join(HERE, "learn.py"), data_folder()], stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL)
    threading.Thread(target=follow_learning, args=(run,), daemon=True).start()


def follow_learning(run):
    for line in run.stdout:
        try:
            said = json.loads(line)
        except ValueError:
            continue
        if said.get("what") == "changed":
            indexer.status["learned"] = indexer.status.get("learned", 0) + 1
            indexer.status.pop("learning", None)
        else:
            indexer.status["learning"] = said
    run.wait()
    indexer.status.pop("learning", None)
    if _learning["again"]:
        start_learning()


class Handler(BaseHTTPRequestHandler):
    server_version = "PDFLibrary/1.0"

    def log_message(self, fmt, *args):  # keep the terminal quiet
        pass

    timeout = 120                                         # a connection that says nothing is let go

    # --- helpers
    def end_headers(self):
        for k, v in door.HEADERS:
            self.send_header(k, v)
        super().end_headers()

    def body(self, most):
        """What was sent, never more than it may be."""
        n = int(self.headers.get("Content-Length") or 0)
        if not 0 <= n <= most:
            raise ValueError("that is too long to save in one piece")
        return self.rfile.read(n)

    def send_json(self, obj, code=200, cookie=None):
        body = json.dumps(obj, ensure_ascii=False).encode("utf-8")
        self.send_response(code)
        if cookie:
            self.send_header("Set-Cookie", cookie)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        if len(body) > 2000 and "gzip" in (self.headers.get("Accept-Encoding") or ""):
            body = gzip.compress(body, 4)
            self.send_header("Content-Encoding", "gzip")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(body)

    def send_file(self, path, ctype=None, ranged=False, cache="no-cache", held=None):
        try:
            f = os.fdopen(os.dup(held.fileno()), "rb") if held else open(path, "rb")
            st = os.fstat(f.fileno())
            size = st.st_size
        except OSError:
            self.send_error(404)
            return
        tag = None if held else '"%x-%x"' % (size, st.st_mtime_ns)      # unchanged files needn't travel again
        if tag and self.headers.get("If-None-Match") == tag:
            f.close()
            self.send_response(304)
            self.send_header("ETag", tag)
            self.end_headers()
            return
        ctype = ctype or mimetypes.guess_type(path)[0] or "application/octet-stream"
        start, end, code = 0, size - 1, 200
        rng = self.headers.get("Range") if ranged else None
        if rng and rng.startswith("bytes="):
            a, _, b = rng[6:].partition("-")
            try:
                start = int(a) if a else max(0, size - int(b))
                end = int(b) if (a and b) else size - 1
                end = min(end, size - 1)
                code = 206
            except ValueError:
                start, end, code = 0, size - 1, 200
        length = end - start + 1
        self.send_response(code)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(length))
        self.send_header("Accept-Ranges", "bytes")
        self.send_header("Cache-Control", cache)
        if tag:
            self.send_header("ETag", tag)
        if code == 206:
            self.send_header("Content-Range", "bytes %d-%d/%d" % (start, end, size))
        self.end_headers()
        try:
            left = length
            while left > 0:
                chunk = os.pread(f.fileno(), min(1 << 20, left), start + length - left)
                if not chunk:
                    break
                self.wfile.write(chunk)
                left -= len(chunk)
        except (BrokenPipeError, ConnectionResetError):
            pass
        finally:
            f.close()

    # --- routes
    def do_GET(self):
        u = urllib.parse.urlparse(self.path)
        path = urllib.parse.unquote(u.path)
        q = urllib.parse.parse_qs(u.query, keep_blank_values=True)
        if path == "/health":
            return self.send_json({"ok": True})
        if path == "/login":
            return self.send_file(os.path.join(STATIC, "login.html"))
        if path not in door.OPEN and not door.inside(self.headers):
            if path in ("/", ""):
                self.send_response(303)
                self.send_header("Location", "/login")
                self.send_header("Content-Length", "0")
                self.send_header("Cache-Control", "no-store")
                self.end_headers()
                return
            return self.send_json({"error": "signed out"}, 401)

        if path == "/api/library":
            con = indexer.connect()
            rows = con.execute(
                "SELECT id,title,author,year,extra,pages,size,has_text,name,path,added FROM docs").fetchall()
            con.close()
            con, cited = passages.connect(data_folder()), {}
            if con:
                cited = passages.cited_counts(con)
                con.close()
            return self.send_json({"catalog": os.environ.get("CATALOG", ""), "catalogName": os.environ.get("CATALOG_NAME", ""), "docs": [dict(r, cited=cited.get(r["id"], 0)) for r in rows]}, cookie=door.renew(self.headers))
        if path == "/api/status":
            return self.send_json(dict(indexer.status, backup=notes.trouble, version=VERSION, others=sum(CHANGES.values()) - CHANGES.get((q.get("me") or [""])[0], 0)))
        if path in ("/api/search", "/api/named"):
            term = (q.get("q") or [""])[0]
            doc = (q.get("doc") or [None])[0]
            try:
                doc = int(doc) if doc else None
            except ValueError:
                return self.send_error(400)
            only = None
            if "only" in q and doc is None:                       # in these PDFs: a collection that is still being made
                only = {int(d) for d in q["only"][0].split(",") if d.isdigit()}
            elif q.get("in") and doc is None:                       # only in this collection
                try:
                    only = groups.contents(data_folder(), int(q["in"][0]))
                except ValueError:
                    return self.send_error(400)
                except Exception as e:
                    return self.send_json({"docs": [], "total_pages": 0, "total_docs": 0, "error": str(e)})
                if only is None:
                    return self.send_error(404)
            if path == "/api/named":
                return self.send_json(look_up_name(term, doc, only))
            return self.send_json(look_up(term, doc, (q.get("exact") or [""])[0] == "1", only))
        if path == "/api/collections":
            try:
                return self.send_json(groups.everything(data_folder()))
            except Exception as e:
                return self.send_json({"error": str(e)}, 500)
        if path in ("/api/about", "/api/cited", "/api/passages", "/api/scan"):
            try:
                doc, page = int((q.get("doc") or [""])[0]), int((q.get("page") or ["0"])[0])
            except ValueError:
                return self.send_error(400)
            row = doc_row(doc)
            if not row:
                return self.send_error(404)
            if path == "/api/scan":
                return self.send_json({"lines": scans.lines_on(data_folder(), row["path"], page) if row["has_text"] == 2 else []})
            con = passages.connect(data_folder())
            if not con:
                return self.send_json({"passages": [], "names": [], "by": 0, "to": 0, "docs": [], "total_docs": 0, "waiting": True})
            try:
                if path == "/api/passages":
                    t = passages.pages_of(con, doc, page) if page > 0 else []
                    return self.send_json({"passages": passages.on_page(con, doc, page), "names": names.on_page(t[0][1]) if t else []})
                if path == "/api/about":
                    return self.send_json(passages.about(con, doc))
                return self.send_json((passages.cites if (q.get("way") or [""])[0] == "to" else passages.cited)(con, doc) or {"docs": [], "total_docs": 0})
            finally:
                con.close()
        if path == "/api/places":
            try:
                return self.send_json({"places": places.listed(data_folder(), library_docs())})
            except Exception as e:
                return self.send_json({"error": str(e)}, 500)
        if path == "/api/notes" and q.get("key"):                 # a PDF that isn't in the library, only on the Mac that asks
            try:
                return self.send_json(notes.for_key(data_folder(), q["key"][0]))
            except ValueError as e:
                return self.send_json({"error": str(e)}, 400)
            except Exception as e:
                return self.send_json({"error": str(e)}, 500)
        if path == "/api/notes/copy":                             # the whole notes file, for a safety copy on another computer
            try:
                with tempfile.TemporaryDirectory() as tmp:
                    copy = os.path.join(tmp, "notes.db")
                    notes.copy_out(data_folder(), copy)
                    return self.send_file(copy, "application/octet-stream", cache="no-store")
            except (OSError, sqlite3.Error) as e:
                return self.send_json({"error": str(e)}, 500)
        if path in ("/api/refs", "/api/notes"):
            try:
                doc = int((q.get("doc") or [""])[0])
            except ValueError:
                return self.send_error(400)
            row = doc_row(doc)
            if not row or not os.path.exists(row["path"]):
                return self.send_error(404)
            try:
                if path == "/api/notes":
                    said, notes.notice = notes.notice, ""
                    return self.send_json(dict(notes.for_doc(data_folder(), row["path"]), notice=said))
                return self.send_json(refs.link_library(refs.for_file(row["path"], data_folder()), library_docs(), doc))
            except refs.Superseded:
                return self.send_json({"error": "another PDF was opened"}, 409)
            except Exception as e:
                return self.send_json({"error": str(e)}, 500)
        if path == "/api/notes/history":
            try:
                return self.send_json({"notes": notes.history(data_folder(), int((q.get("id") or ["0"])[0]))})
            except Exception as e:
                return self.send_json({"error": str(e)}, 500)
        if path == "/api/notes/all":
            try:
                return self.send_json(notes.everything(data_folder(), library_docs()))
            except Exception as e:
                return self.send_json({"error": str(e)}, 500)
        if path == "/api/sizes" or path.startswith("/api/cover/"):
            try:
                row = doc_row(int((q.get("doc") or [""])[0] if path == "/api/sizes" else path.rsplit("/", 1)[1]))
                if not row or not os.path.exists(row["path"]):
                    return self.send_error(404)
                if path == "/api/sizes":
                    return self.send_json({"runs": covers.sizes(row["path"])})
                pic = covers.cover(data_folder(), row["path"])
            except (ValueError, OSError, subprocess.SubprocessError):
                return self.send_error(404)
            return self.send_file(pic, "image/jpeg", cache="private, max-age=31536000") if pic else self.send_error(404)
        if path.startswith("/api/pdf/"):
            covers.last_used[0] = time.time()
            try:
                did = int(path.rsplit("/", 1)[1])
                row = doc_row(did)
            except ValueError:
                return self.send_error(404)
            f = HELD.get(did) if self.headers.get("Range") else None      # a new reading starts without a Range
            if f is None:
                if not row or not os.path.exists(row["path"]):
                    return self.send_error(404)
                try:
                    f = open(row["path"], "rb")
                except OSError:
                    return self.send_error(404)
                HELD.pop(did, None)
                HELD[did] = f
                for old in list(HELD)[:-6]:
                    HELD.pop(old, None)
            return self.send_file(row["path"] if row else "", "application/pdf", ranged=True, held=f)

        # static files
        if path in ("/", "", "/index.html"):
            with open(os.path.join(STATIC, "index.html"), encoding="utf-8") as f:
                body = f.read().replace("@VERSION@", VERSION).replace("@MODE@", "").encode("utf-8")
            self.send_response(200)
            self.send_header("Content-Type", "text/html; charset=utf-8")
            self.send_header("Content-Length", str(len(body)))
            self.send_header("Cache-Control", "no-store")
            self.end_headers()
            self.wfile.write(body)
            return
        rel = path.lstrip("/")
        if rel.startswith("static/"):
            rel = rel[len("static/"):]
        full = os.path.normpath(os.path.join(STATIC, rel))
        if not full.startswith(STATIC + os.sep) or not os.path.isfile(full):
            return self.send_error(404)
        self.send_file(full)

    def do_POST(self):
        path = urllib.parse.urlparse(self.path).path
        if not door.same_site(self.headers):
            return self.send_error(403)                        # other websites may not drive this app
        if path == "/api/signin":
            try:
                word = json.loads(self.body(4000))["password"]
            except (KeyError, TypeError, ValueError):
                return self.send_error(400)
            wait = door.must_wait()
            if wait:
                return self.send_json({"error": "wait", "seconds": wait}, 429)
            if not door.knock(str(word)):
                return self.send_json({"error": "wrong"}, 403)
            return self.send_json({"ok": True}, cookie=door.cookie(self.headers))
        if not door.inside(self.headers):
            return self.send_json({"error": "signed out"}, 401)
        if path == "/api/signout":
            return self.send_json({"ok": True}, cookie=door.cookie(self.headers, out=True))
        if path == "/api/doi":                                 # the only thing that ever goes online, and only when asked
            try:
                b = json.loads(self.body(20000))
                return self.send_json({"found": online.find_doi(b.get("title") or "", b.get("author") or "", b.get("year") or "")})
            except Exception as e:
                return self.send_json({"error": str(e)}, 502)
        if path.startswith("/api/notes"):
            who = str(self.headers.get("X-Page") or "")[:40]
            CHANGES[who] = CHANGES.get(who, 0) + 1
            if len(CHANGES) > 500:                                # pages of long ago
                old = [k for k in CHANGES if k][:250]
                CHANGES[""] = CHANGES.get("", 0) + sum(CHANGES.pop(k) for k in old)
        if path == "/api/collections":
            try:
                return self.send_json(groups.change(data_folder(), json.loads(self.body(4_000_000))))
            except (KeyError, TypeError, ValueError, AttributeError) as e:
                return self.send_json({"error": str(e)}, 400)
            except Exception as e:
                return self.send_json({"error": str(e)}, 500)
        if path == "/api/places":
            try:
                b = json.loads(self.body(200_000))
                return self.send_json(places.keep(data_folder(), b["items"], b.get("device"), lambda i: (doc_row(i) or {"path": ""})["path"]))
            except (KeyError, TypeError, ValueError, AttributeError) as e:
                return self.send_json({"error": str(e)}, 400)
            except Exception as e:
                return self.send_json({"error": str(e)}, 500)
        if path.startswith("/api/notes"):
            try:
                body = json.loads(self.body(8_000_000))
                if path == "/api/notes":
                    row = doc_row(int(body["doc"]))
                    if not row and not body.get("key"):
                        return self.send_error(404)
                    return self.send_json(notes.add(data_folder(), row["path"] if row else "", dict(row) if row else {}, body))
                if path == "/api/notes/ink":
                    row = doc_row(int(body["doc"]))
                    if not row and not body.get("key"):
                        return self.send_error(404)
                    return self.send_json(notes.draw(data_folder(), row["path"] if row else "", dict(row) if row else {}, body))
                if path == "/api/notes/carry":                   # a PDF outside the library was saved again by another program
                    notes.carry(data_folder(), str(body["old"]), str(body["new"]), int(body.get("size") or 0))
                    return self.send_json({"ok": True})
                if path == "/api/notes/update":
                    notes.update(data_folder(), body)
                    return self.send_json({"ok": True})
            except (KeyError, TypeError, ValueError) as e:
                return self.send_json({"error": str(e)}, 400)
            except Exception as e:
                return self.send_json({"error": str(e)}, 500)
            return self.send_error(404)
        if path == "/api/reindex":
            threading.Thread(target=read_library, daemon=True).start()
            return self.send_json({"ok": True})
        self.send_error(404)


def bring_in():
    """Copy PDFs that are new in the inbox into the library. Says how many there were."""
    try:
        new = [x for x in sorter.sort_new(INBOX, LIBRARY, data_folder()) if x["how"] != "already there"] if INBOX else []
    except Exception as e:
        print("sorting:", e)
        return 0
    if new:
        indexer.status["sorted"] = {"at": time.time(), "count": sum(1 for x in new if x["name"]), "unnamed": [x["original"] for x in new if x["how"] == "needs a name"],
                                    "problems": [x["original"] for x in new if x["how"].startswith("problem")]}
    return len(new)


def follow():
    try:
        notes.follow(data_folder(), library_docs())
        indexer.status["learned"] = indexer.status.get("learned", 0) + 1      # the page asks for the collections again
    except (OSError, sqlite3.Error, subprocess.SubprocessError) as e:
        print("following:", e)


def ripe(seen, before, now):
    """Is there something to read? A PDF that is new, changed or gone counts once it looked the same twice in a row: then it isn't
    being copied just now. Each PDF is judged by itself, so a long row of arrivals and renamings doesn't hold up the others."""
    return any(now[p] == before.get(p) and seen.get(p) != now[p] for p in now) or bool(now) and any(p not in now and p not in before for p in seen)


def watch():
    """New PDFs, whether they come through the inbox or straight into the library."""
    seen = before = indexer.scan(LIBRARY)
    while True:
        time.sleep(20 if INBOX else LOOK_AGAIN)
        try:
            new, now = bring_in(), indexer.scan(LIBRARY)
            if (new or ripe(seen, before, now)) and not indexer.status["running"]:
                seen = now
                read_library()
            before = now
        except Exception as e:
            print("watching:", e)


def read_library():
    """Bring in new PDFs, index them, then prepare covers in the background."""
    bring_in()
    indexer.refresh(LIBRARY)
    follow()
    start_learning()
    covers.warm(data_folder(), [d["path"] for d in library_docs()])


class Server(ThreadingHTTPServer):
    request_queue_size = 64
    daemon_threads = True


def main():
    signal.signal(signal.SIGTERM, finish)
    os.makedirs(DATA, exist_ok=True)
    indexer.DB_PATH = os.path.join(DATA, "library.db")
    door.open_up(DATA)
    try:
        indexer.init_db()
    except sqlite3.OperationalError:
        raise
    except sqlite3.DatabaseError:                     # damaged search index: set it aside and read the PDFs again
        for end in ("", "-wal", "-shm"):
            if os.path.exists(indexer.DB_PATH + end):
                os.replace(indexer.DB_PATH + end, indexer.DB_PATH + ".damaged" + end)
        indexer.init_db()
    notes.start(DATA)
    notes.connect(DATA).close()
    threading.Thread(target=read_library, daemon=True).start()
    threading.Thread(target=watch, daemon=True).start()
    print("PDF Library is running on port %d" % PORT, flush=True)
    Server(("0.0.0.0", PORT), Handler).serve_forever()


if __name__ == "__main__":
    main()
