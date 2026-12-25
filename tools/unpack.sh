#!/bin/bash
# On the server: checks the copies, then starts the library with everything that was packed. Set LIBRARY in .env first.
#   tools/unpack.sh
set -euo pipefail
cd "$(dirname "$0")/.."
val() { sed -n "s/^$1=//p" .env | tail -1 | tr -d '\r' | sed -e 's/^\("[^"]*"\)[[:space:]]*\(#.*\)\{0,1\}$/\1/' -e 's/^"\(.*\)"$/\1/' -e "s/^'\(.*\)'$/\1/"; }      # as Docker Compose reads it, with or without quotes
LIBRARY="$(val LIBRARY)"; RUN_AS="$(val RUN_AS)"; RUN_AS="${RUN_AS:-1000:1000}"
sum() { if command -v sha256sum > /dev/null; then sha256sum "$@"; else shasum -a 256 "$@"; fi; }
[ -d "$LIBRARY" ] || { echo "There is no folder $LIBRARY. Set LIBRARY in .env to where the PDFs are on this computer."; exit 1; }
echo "Checking the packed data…"
(cd moving && sum -c data.tar.sha256)
echo "Checking every PDF against the original…"
list="$PWD/moving/pdfs.sha256"
said="$(cd "$LIBRARY" && { LC_ALL=C sum -c "$list" 2>&1 || true; })"
good="$(printf '%s\n' "$said" | grep -c ': OK$' || true)"
all="$(wc -l < "$list" | tr -d ' ')"
if [ "$good" != "$all" ] || [ "$all" = 0 ]; then
  printf '%s\n' "$said" | grep -v ': OK$' || true
  echo; echo "Only $good of $all PDFs are the same as the originals; the others are above. Copy those again before going on. Nothing was started."; exit 1
fi
echo "All $all PDFs are the same as the originals."
docker compose build
if docker volume inspect pdf-library-data > /dev/null 2>&1; then
  echo "This computer already has data for the library, so nothing was put in its place. If you're sure it can be replaced, ask for help first."; exit 1
fi
docker volume create pdf-library-data > /dev/null
docker run --rm --network none --user 0:0 -v pdf-library-data:/data -v "$PWD/moving:/in:ro" pdf-library:local \
  sh -c "tar -C /data -xf /in/data.tar && chown -R $RUN_AS /data" \
  || { docker volume rm pdf-library-data > /dev/null; echo "Unpacking failed. Nothing was started. Run this again once the problem above is solved."; exit 1; }
exec bash tools/start.sh
