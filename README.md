# PDF Library for iPad and Apple Pencil

**Read and write on your own PDFs from any device, without giving them to a cloud.** One computer you own holds the PDFs. Your iPad opens the library full screen, like an app, and remembers everything in one place: highlights, notes, handwriting, and the page you were on.

This is the server version of [PDF Library](https://github.com/hannahmarie71/pdf-library). It runs in Docker on a Mac, a PC, or a small computer at home.

- **Write with Apple Pencil:** pens, brush, pencil, markers, underliner, any color. Rest your hand on the page while you write; two fingers move and zoom.
- **Highlight text** in seven colors and add notes.
- **Search inside every PDF at once,** scans too.
- **See citations** without losing your page, and which of your PDFs cite each other.
- **Nothing gets lost when the connection drops:** what you write waits on the iPad and is sent later.
- **Your PDFs are never changed.** The library can only read them. What you write is kept separately, with a safety copy every day.

It was made for one scholar's library of about 1,800 PDFs, and written by Claude (Anthropic) at their direction. It has been used on one iPad with a Mac as the server. Other tablets, Linux and Windows servers should work, but haven't been tried yet.

## What you need

- A computer that stays on while you read, with [Docker](https://www.docker.com/products/docker-desktop/) installed
- A folder with your PDFs
- To use it away from that computer: [Tailscale](https://tailscale.com) on both devices. It connects only your own devices to each other.

## Setting it up

1. [Download the ZIP](https://github.com/hannahmarie71/pdf-library-ipad/archive/refs/heads/main.zip), open it, and open a terminal in the folder.
2. Make the settings file with `cp .env.example .env`. Open it with `open -e .env` on a Mac or `nano .env` on Linux, and write in it where your PDFs are.
3. Make a password of at least 10 characters: `nano password.txt`, type it, and save. It has to be plain text.
4. Run `bash tools/start.sh`. The first time takes a few minutes.
5. Open http://localhost:8900 and sign in.

**On Windows,** do this in a WSL (Ubuntu) terminal, with WSL integration turned on in Docker Desktop. Your PDFs are then at a path like `/mnt/c/Users/you/PDFs`.

## On the iPad

1. Install Tailscale on the iPad and on the computer, and sign in to the same account on both.
2. On the computer, once: `tailscale serve --bg --http=80 http://127.0.0.1:8900`. If a Mac doesn't know the command, write `/Applications/Tailscale.app/Contents/MacOS/Tailscale` instead of `tailscale`. On Linux, put `sudo` in front.
3. On the iPad, open `http://` followed by the computer's name in Tailscale, and sign in.
4. Tap **Share › Add to Home Screen**. From now on it opens from its own icon, full screen.

**Don't open port 8900 to the internet.** The library is made for your own devices, behind Tailscale or inside your home network.

## Good to know

| What | Where |
|---|---|
| Your PDFs | your folder; the library can only read it |
| Highlights, notes, handwriting, search index | in Docker, in a volume called `pdf-library-data`. **Never delete it** |
| Safety copies of highlights, notes and handwriting | the `backups` folder: one a day for 30 days, plus the newest |

- **New PDFs** put into your folder show up within a minute or two.
- **If the volume is lost,** run `bash tools/start.sh` again: your notes come back from `backups`, and the PDFs are read anew.
- **Moving to another computer:** `bash tools/pack.sh` on the old one, copy this folder and the PDFs, set `LIBRARY` in `.env`, then `bash tools/unpack.sh` on the new one. It compares every PDF with the original before it starts anything.
- **Updating:** download the newer version, copy your `.env`, `password.txt` and `backups` into it, then run `docker compose build` and `bash tools/start.sh`.
- **Your library's catalog:** the “Library” button searches WorldCat. To use your own library, add `CATALOG` and `CATALOG_NAME` to `.env`, as the example shows.
- **What goes online:** nothing, except when you press a button. The DOI button sends that one work's title, author and year to Crossref. The Library and Scholar buttons open WorldCat (or your own catalog) and Google Scholar with the title and author.

There are extras for biblical studies and the ancient Near East: it recognises verses, tablets and Hebrew roots. They stay out of the way if you don't need them.

## Credits and license

MIT, see `LICENSE`. Two parts belong to others and keep their own licenses:

- `app/words/hebrew.tsv`: original work of the Open Scriptures Hebrew Bible, available at https://github.com/openscriptures/morphhb and https://github.com/openscriptures/HebrewLexicon (CC BY 4.0), rearranged.
- `app/static/vendor/`: [pdf.js](https://github.com/mozilla/pdf.js) by Mozilla (Apache License 2.0), which contains OpenJPEG (BSD 2-Clause), with the character maps and fonts that come with it; their licenses are in the same folders.

When the Docker image is built, it downloads Python, [Poppler](https://poppler.freedesktop.org) and [Tesseract](https://github.com/tesseract-ocr/tesseract), which have their own licenses.
