"""Reads the words on scanned pages with Tesseract. Works offline; the PDF is only read.

    readscan.py <pdf> <page> [page …]

Prints one line of JSON per page: {"n": page, "lines": [["text", left, top, width, height], …]} (positions as fractions of the page)
"""
import csv
import io
import json
import os
import subprocess
import sys
import tempfile

LANGS = os.environ.get("SCAN_LANGUAGES", "eng+deu+fra")


def lines_of(tsv):
    """Tesseract's table of words, put together to lines."""
    rows = csv.DictReader(io.StringIO(tsv), delimiter="\t", quoting=csv.QUOTE_NONE)
    lines, w, h = {}, 0, 0
    for r in rows:
        if r["level"] == "1":
            w, h = int(r["width"]), int(r["height"])
        elif r["level"] == "5" and float(r["conf"]) >= 30 and (r["text"] or "").strip():
            x, y = int(r["left"]), int(r["top"])
            lines.setdefault((r["block_num"], r["par_num"], r["line_num"]), []).append((r["text"].strip(), x, y, x + int(r["width"]), y + int(r["height"])))
    out = []
    for ws in lines.values() if w and h else ():
        a, b, c, d = min(v[1] for v in ws), min(v[2] for v in ws), max(v[3] for v in ws), max(v[4] for v in ws)
        out.append([" ".join(v[0] for v in ws), round(a / w, 4), round(b / h, 4), round((c - a) / w, 4), round((d - b) / h, 4)])
    return out


def main(path, pages):
    env = dict(os.environ, OMP_THREAD_LIMIT="1")
    with tempfile.TemporaryDirectory() as tmp:
        for n in pages:
            pic = os.path.join(tmp, "page")
            try:
                subprocess.run(["pdftoppm", "-f", n, "-l", n, "-singlefile", "-cropbox", "-gray", "-scale-to", "2800", path, pic], stdin=subprocess.DEVNULL, capture_output=True, timeout=60)
                tsv = subprocess.run(["tesseract", pic + ".pgm", "-", "-l", LANGS, "--psm", "3", "tsv"], stdin=subprocess.DEVNULL, capture_output=True, timeout=90, env=env)
                os.remove(pic + ".pgm")
            except (OSError, subprocess.SubprocessError):
                continue
            if tsv.returncode == 0:
                print(json.dumps({"n": int(n), "lines": lines_of(tsv.stdout.decode("utf-8", "replace"))}, ensure_ascii=False), flush=True)


if __name__ == "__main__":
    main(sys.argv[1], sys.argv[2:])
