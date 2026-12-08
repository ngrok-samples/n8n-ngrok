#!/usr/bin/env bash
# End-to-end test of `n8n-ngrok compose`: generate files, run them, check the owner gate and self-healing.
set -u
REPO="$(cd "$(dirname "$0")/.." && pwd)"
DIR="$(mktemp -d)"; PROJ="n8nngroktest$$"; FAILED=0
pass() { echo "PASS  $1"; }; failt() { echo "FAIL  $1"; FAILED=1; }
dc() { docker compose -p "$PROJ" --project-directory "$DIR" "$@"; }
cleanup() { dc down -v --rmi local >/dev/null 2>&1; docker rmi $(docker images --format "{{.Repository}}:{{.Tag}}" | grep "^ghcr.io/ngrok-samples/n8n-ngrok:") >/dev/null 2>&1; rm -rf "$DIR"; }
trap cleanup EXIT

node "$REPO/dist/cli.js" compose --dir "$DIR" >"$DIR/gen.log" 2>&1
[ -f "$DIR/docker-compose.yml" ] && [ -f "$DIR/.env" ] && pass "compose files written" || { failt "compose files not written"; cat "$DIR/gen.log"; exit 1; }
[ "$(stat -c %a "$DIR/.env" 2>/dev/null || stat -f %Lp "$DIR/.env")" = 600 ] && pass ".env is private (600)" || failt ".env permissions"
node "$REPO/dist/cli.js" compose --dir "$DIR" >"$DIR/gen2.log" 2>&1; grep -q "already exist" "$DIR/gen2.log" && pass "refuses to overwrite" || failt "overwrote existing files"
DOMAIN=$(grep NGROK_DOMAIN= "$DIR/.env" | cut -d= -f2); PUB="https://$DOMAIN"

# Build the sidecar from this checkout instead of GitHub main.
printf 'services:\n  ngrok:\n    build: %s\n' "$REPO" > "$DIR/docker-compose.override.yml"
dc up -d --build >/dev/null 2>&1 || { failt "docker compose up"; exit 1; }
waitlog() { for i in $(seq 1 "${2:-120}"); do dc logs ngrok 2>/dev/null | grep -q "$1" && return 0; sleep 1; done; return 1; }

waitlog "no owner account yet" && pass "sidecar waits for owner" || { failt "no owner gate"; dc logs ngrok | tail -20; exit 1; }
C=$(curl -s -o /dev/null -w '%header{ngrok-error-code}' "$PUB/rest/settings"); [ "$C" = ERR_NGROK_3200 ] && pass "public URL closed while no owner" || failt "public URL not closed ($C)"
curl -s -o /dev/null -X POST http://localhost:5678/rest/owner/setup -H 'content-type: application/json' \
  -d '{"email":"owner@example.com","firstName":"C","lastName":"T","password":"Compose-Test-Passw0rd"}'
waitlog "Public URL:" 60 && pass "tunnel opens after owner is created" || failt "tunnel did not open"
dc logs ngrok | grep -q "isn't using your ngrok URL" && failt "env hint shown despite --n8n-configured" || pass "no env hint (compose sets the URL)"
dc logs ngrok | grep -q "Create yours at http://localhost:5678" && pass "owner message shows localhost, not the internal address" || failt "owner message address"
H=$(curl -s -o /dev/null -w '%{http_code}' "$PUB/healthz"); [ "$H" = 200 ] && pass "public /healthz -> 200" || failt "public /healthz -> $H"
W=$(curl -s "$PUB/webhook/nope" | head -c 30); [[ "$W" == *404* ]] && pass "webhooks reach n8n" || failt "webhook: $W"

# n8n restarts: the tunnel keeps running and traffic recovers
dc restart n8n >/dev/null 2>&1
for i in $(seq 1 90); do [ "$(curl -s -o /dev/null -w '%{http_code}' "$PUB/healthz")" = 200 ] && break; sleep 1; done
[ "$(curl -s -o /dev/null -w '%{http_code}' "$PUB/healthz")" = 200 ] && pass "recovers after n8n restart" || failt "no recovery after n8n restart"

# Tunnel process crashes: restart policy brings it back on the same URL.
# (Not `docker kill`: Docker treats that as a deliberate stop and correctly leaves it down.)
PID=$(docker inspect -f '{{.State.Pid}}' "$(dc ps -q ngrok)")
docker run --rm --privileged --pid=host alpine kill -9 "$PID" >/dev/null 2>&1
for i in $(seq 1 120); do [ "$(dc logs ngrok 2>/dev/null | grep -c 'Public URL:')" -ge 2 ] && break; sleep 1; done
[ "$(dc logs ngrok | grep -c 'Public URL:')" -ge 2 ] && pass "tunnel container restarted itself" || { failt "tunnel container did not come back"; dc logs ngrok | tail -15; }
H=$(curl -s -o /dev/null -w '%{http_code}' "$PUB/healthz"); [ "$H" = 200 ] && pass "public URL works after tunnel restart" || failt "after tunnel restart /healthz -> $H"
# Traffic policy: uncomment the generated lines and attach policies/webhooks-only.yml
cp "$REPO/policies/webhooks-only.yml" "$DIR/policy.yml"
sed -i.bak -e 's|^    # volumes:|    volumes:|' -e 's|^    #   - ./policy.yml|      - ./policy.yml|' -e 's|^    # command:|    command:|' "$DIR/docker-compose.yml"
dc up -d >/dev/null 2>&1
for i in $(seq 1 120); do dc logs ngrok 2>/dev/null | grep -q "Traffic policy attached" && break; sleep 1; done
dc logs ngrok | grep -q "Traffic policy attached" && pass "policy attached via the generated compose lines" || { failt "policy not attached"; dc logs ngrok | tail -10; }
for i in $(seq 1 30); do [ "$(curl -s -o /dev/null -w '%{http_code}' "$PUB/healthz")" = 200 ] && break; sleep 1; done
B=$(curl -s "$PUB/" | grep -c webhooks-only); [ "$B" -ge 1 ] && pass "policy blocks the editor" || failt "editor not blocked"
H=$(curl -s -o /dev/null -w '%{http_code}' "$PUB/healthz"); [ "$H" = 200 ] && pass "policy lets /healthz through" || failt "policy /healthz -> $H"

# Reboot: restart the Docker daemon (CI only: it would also restart everything else on a dev machine)
if [ "${COMPOSE_TEST_RESTART_DOCKER:-}" = 1 ]; then
  sudo systemctl restart docker
  for i in $(seq 1 180); do [ "$(curl -s -o /dev/null -w '%{http_code}' "$PUB/healthz")" = 200 ] && break; sleep 1; done
  [ "$(curl -s -o /dev/null -w '%{http_code}' "$PUB/healthz")" = 200 ] && pass "everything back after Docker daemon restart (reboot)" || { failt "not back after Docker restart"; dc ps; dc logs ngrok | tail -15; }
else
  echo "SKIP  Docker daemon restart (set COMPOSE_TEST_RESTART_DOCKER=1; CI does)"
fi

echo "--- sidecar log (trimmed)"; dc logs --no-log-prefix ngrok | sed 's/\x1b\[[0-9;]*m//g' | grep -v '^\s*$' | tail -25
exit $FAILED
