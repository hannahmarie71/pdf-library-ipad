"""The front door: one password, and a signed cookie for devices that know it.

The password is read from a file (PASSWORD_FILE). Changing it there and restarting signs every device out.
"""
import hashlib
import hmac
import os
import secrets
import sys
import threading
import time
import urllib.parse
from http.cookies import CookieError, SimpleCookie

FILE = os.environ.get("PASSWORD_FILE", "/run/secrets/password")
SHORTEST = 10
DAYS = 90
NAME = "pdflib"
OPEN = {"/login", "/static/login.js", "/static/icon-180.png", "/static/icon-512.png", "/static/app.webmanifest"}      # what is shown before signing in
HEADERS = (
    ("X-Content-Type-Options", "nosniff"),
    ("X-Frame-Options", "DENY"),
    ("Referrer-Policy", "no-referrer"),
    ("Content-Security-Policy", "default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; worker-src 'self' blob:; style-src 'self' 'unsafe-inline'; "
                                "img-src 'self' data: blob:; font-src 'self' data: blob:; object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'"),
)
_word, _seal = b"", b""
_wrong, _until, _lock = 0, 0.0, threading.Lock()


def open_up(folder):
    """Read the password and the secret the cookies are signed with. Without a good password nothing starts."""
    global _word, _seal
    try:
        with open(FILE, encoding="utf-8-sig") as f:
            word = f.read().strip()
    except OSError:
        sys.exit("There is no password yet. Put one in password.txt, next to compose.yaml, and start again.")
    except UnicodeDecodeError:
        sys.exit("password.txt can't be read. Save it again as plain text (UTF-8).")
    if len(word) < SHORTEST:
        sys.exit("The password in password.txt is too short: it needs at least %d characters." % SHORTEST)
    path = os.path.join(folder, "secret")
    if not os.path.exists(path) or os.path.getsize(path) != 32:
        with os.fdopen(os.open(path, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600), "wb") as f:
            f.write(secrets.token_bytes(32))
    with open(path, "rb") as f:
        key = f.read()
    _word = word.encode("utf-8")
    _seal = hashlib.scrypt(_word, salt=key, n=2 ** 14, r=8, p=1)


def _sign(until):
    return hmac.new(_seal, b"in:%d" % until, hashlib.sha256).hexdigest()


def _left(headers):
    """Seconds this device may still come in without the password; 0 if it may not."""
    try:
        c = SimpleCookie(headers.get("Cookie") or "").get(NAME)
        until, _, mark = c.value.partition(".")
        until = int(until)
    except (AttributeError, ValueError, CookieError):
        return 0
    return max(0, until - time.time()) if hmac.compare_digest(mark.encode("utf-8", "replace"), _sign(until).encode()) else 0


def inside(headers):
    return _left(headers) > 0


def cookie(headers, out=False):
    until = int(time.time()) + DAYS * 86400
    safe = "; Secure" if (headers.get("X-Forwarded-Proto") or "").lower() == "https" else ""
    return "%s=%s; Path=/; Max-Age=%d; HttpOnly; SameSite=Lax%s" % (NAME, "" if out else "%d.%s" % (until, _sign(until)), 0 if out else DAYS * 86400, safe)


def renew(headers):
    """A device that is in use stays signed in."""
    return cookie(headers) if 0 < _left(headers) < DAYS * 86400 / 2 else None


def must_wait():
    with _lock:
        return max(0, int(_until - time.time() + 0.999))


def knock(word):
    """Is this the password? After five wrong ones in a row everyone has to wait, longer each time."""
    global _wrong, _until
    ok = hmac.compare_digest(word.strip().encode("utf-8"), _word)
    with _lock:
        if ok:
            _wrong = 0
        else:
            _wrong += 1
            if _wrong >= 5:
                _until = time.time() + min(900, 15 * 2 ** (_wrong - 5))
    return ok


def same_site(headers):
    """Requests that change something must come from our own page."""
    origin = headers.get("Origin")
    if not origin:
        return (headers.get("Sec-Fetch-Site") or "same-origin") in ("same-origin", "none")
    return urllib.parse.urlparse(origin).netloc.lower() == (headers.get("Host") or "").lower() != ""
