#!/bin/bash
# On the old computer: gets everything ready to move to another one. The library stops; nothing here is deleted.
#   tools/pack.sh
set -Eeuo pipefail
cd "$(dirname "$0")/.."
val() { sed -n "s/^$1=//p" .env | tail -1 | tr -d '\r' | sed -e 's/^\("[^"]*"\)[[:space:]]*\(#.*\)\{0,1\}$/\1/' -e 's/^"\(.*\)"$/\1/' -e "s/^'\(.*\)'$/\1/"; }      # as Docker Compose reads it, with or without quotes
LIBRARY="$(val LIBRARY)"; RUN_AS="$(val RUN_AS)"; RUN_AS="${RUN_AS:-1000:1000}"
if command -v sha256sum > /dev/null; then SUM="sha256sum"; else SUM="shasum -a 256"; fi
mkdir -p moving
trap 'echo; echo "Packing did not finish. Nothing was changed. To use the library here again: tools/start.sh"' ERR
touch moving/packed                                       # so that the Mac app doesn't start it again; tools/start.sh takes this away
echo "Stopping the library…"
docker compose stop
echo "Packing the search index, highlights, notes and handwriting…"
docker run --rm --network none --user 0:0 -v pdf-library-data:/data:ro -v "$PWD/moving:/out" pdf-library:local tar -C /data -cf /out/data.tar.part .
mv moving/data.tar.part moving/data.tar
(cd moving && $SUM data.tar > data.tar.sha256)
echo "Listing every PDF, so the copies can be checked on the other side…"
(cd "$LIBRARY" && find . -type f ! -name '.*' -print0 | sort -z | xargs -0 $SUM) > moving/pdfs.sha256.part
mv moving/pdfs.sha256.part moving/pdfs.sha256
echo
echo "Ready: $(wc -l < moving/pdfs.sha256 | tr -d ' ') files listed."
echo "Copy to the server: this whole folder, and the folder $LIBRARY"
echo "To go on using the library here instead: tools/start.sh"
