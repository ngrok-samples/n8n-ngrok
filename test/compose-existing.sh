#!/usr/bin/env bash
# Tests the README's "Already have n8n in Compose?" snippet, read straight from README.md, merged into a
# typical existing n8n compose file (own service name, own volume).
set -u
REPO="$(cd "$(dirname "$0")/.." && pwd)"
DIR="$(mktemp -d)"; PROJ="n8nexisting$$"; FAILED=0
pass() { echo "PASS  $1"; }; failt() { echo "FAIL  $1"; FAILED=1; }
dc() { docker compose -p "$PROJ" --project-directory "$DIR" "$@"; }
cleanup() { dc down -v --rmi local >/dev/null 2>&1; docker rmi $(docker images --format "{{.Repository}}:{{.Tag}}" | grep "^ghcr.io/ngrok-samples/n8n-ngrok:") >/dev/null 2>&1; rm -rf "$DIR"; }
trap cleanup EXIT

# Learn this account's domain the way a user would (generate into a scratch folder, read .env).
node "$REPO/dist/cli.js" compose --dir "$DIR/learn" >/dev/null 2>&1 || mkdir -p "$DIR/learn"
[ -f "$DIR/learn/.env" ] || { mkdir -p "$DIR/learn"; node "$REPO/dist/cli.js" compose --dir "$DIR/learn" >/dev/null 2>&1; }
cp "$DIR/learn/.env" "$DIR/.env"; DOMAIN=$(grep NGROK_DOMAIN= "$DIR/.env" | cut -d= -f2); PUB="https://$DOMAIN"

# The user's existing setup, then the README snippet merged in.
cat > "$DIR/existing.yml" <<'YML'
services:
  n8n:
    image: docker.n8n.io/n8nio/n8n:latest
    restart: unless-stopped
    ports:
      - "127.0.0.1:5678:5678"
    environment:
      GENERIC_TIMEZONE: Europe/Berlin
    volumes:
      - my_n8n_data:/home/node/.n8n
volumes:
  my_n8n_data:
YML
awk '/\*\*Already have n8n in Compose\?\*\*/{f=1} f&&/^```yaml/{g=1;next} g&&/^```/{exit} g' "$REPO/README.md" > "$DIR/snippet.yml"
[ -s "$DIR/snippet.yml" ] && pass "snippet extracted from README" || { failt "couldn't find the README snippet"; exit 1; }
node -e '
const { parse, stringify } = require(process.argv[1] + "/node_modules/yaml");
const fs = require("fs");
const base = parse(fs.readFileSync(process.argv[2], "utf8"));
const snip = parse(fs.readFileSync(process.argv[3], "utf8"));
base.services.n8n.environment = { ...base.services.n8n.environment, ...snip.services.n8n.environment };
base.services.ngrok = { ...snip.services.ngrok, build: process.argv[1] };  // build from this checkout
fs.writeFileSync(process.argv[4], stringify(base));
' "$REPO" "$DIR/existing.yml" "$DIR/snippet.yml" "$DIR/docker-compose.yml"
dc up -d --build >/dev/null 2>&1 || { failt "docker compose up"; exit 1; }
waitlog() { for i in $(seq 1 "${2:-120}"); do dc logs ngrok 2>/dev/null | grep -q "$1" && return 0; sleep 1; done; return 1; }

waitlog "no owner account yet" && pass "sidecar finds the user's n8n service" || { failt "sidecar did not reach n8n"; dc logs ngrok | tail -15; exit 1; }
curl -s -o /dev/null -X POST http://localhost:5678/rest/owner/setup -H 'content-type: application/json' \
  -d '{"email":"owner@example.com","firstName":"E","lastName":"X","password":"Existing-Test-Passw0rd"}'
waitlog "Public URL:" 60 && pass "tunnel opens" || failt "tunnel did not open"
H=$(curl -s -o /dev/null -w '%{http_code}' "$PUB/healthz"); [ "$H" = 200 ] && pass "public /healthz -> 200" || failt "public /healthz -> $H"
E=$(docker inspect -f '{{json .Config.Env}}' "$(dc ps -q n8n)"); [[ "$E" == *"N8N_WEBHOOK_URL=https://$DOMAIN/"* ]] && pass "n8n got the webhook URL from the snippet" || failt "n8n missing N8N_WEBHOOK_URL"
[[ "$E" == *"GENERIC_TIMEZONE=Europe/Berlin"* ]] && pass "user's own n8n settings kept" || failt "user settings lost"
exit $FAILED
