#!/bin/bash
# Starts the library. If its storage in Docker is gone, a new one is made, and the notes come back from the backups folder.
#   tools/start.sh
set -euo pipefail
cd "$(dirname "$0")/.."
val() { sed -n "s/^$1=//p" .env | tail -1 | tr -d '\r' | sed -e 's/^\("[^"]*"\)[[:space:]]*\(#.*\)\{0,1\}$/\1/' -e 's/^"\(.*\)"$/\1/' -e "s/^'\(.*\)'$/\1/"; }      # as Docker Compose reads it, with or without quotes
LIBRARY="$(val LIBRARY)"; RUN_AS="$(val RUN_AS)"; RUN_AS="${RUN_AS:-1000:1000}"
[ -d "$LIBRARY" ] || { echo "There is no folder $LIBRARY. Set LIBRARY in .env to where the PDFs are."; exit 1; }
[ -s password.txt ] || { echo "There is no password yet. Put one in password.txt, at least 10 characters."; exit 1; }
mkdir -p backups
[ "$(id -u)" != 0 ] || chown "$RUN_AS" backups              # with sudo, the folder would be out of the library's reach
rm -f moving/packed
docker image inspect pdf-library:local > /dev/null 2>&1 || docker compose build
if ! docker volume inspect pdf-library-data > /dev/null 2>&1; then
  docker volume create pdf-library-data > /dev/null
  docker run --rm --network none --user 0:0 -v pdf-library-data:/data pdf-library:local sh -c "touch /data/.owner && chown -R $RUN_AS /data"
fi
docker compose up -d
for _ in $(seq 60); do
  if [ "$(docker inspect -f '{{.State.Running}}' pdf-library 2>/dev/null)" = true ] && docker exec pdf-library curl -fsS -o /dev/null http://127.0.0.1:8900/health 2>/dev/null; then echo "The library is running."; exit 0; fi
  sleep 0.5
done
echo "The library didn't start. This is what it says:"; docker compose logs --tail 5; exit 1
