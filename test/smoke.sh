#!/usr/bin/env bash
# End-to-end smoke test: fresh instance -> owner gate -> tunnel opens -> Ctrl+C stops everything.
set -u
# Usage: N8N_VERSION=2.50.8 ./test/smoke.sh   (default: latest)
VOL="n8n-ngrok-smoke-$$"
LOG="$(mktemp)"
ENVF="$(mktemp)"; echo "GENERIC_TIMEZONE=Europe/Berlin" > "$ENVF"
node dist/cli.js --volume "$VOL" --n8n-version "${N8N_VERSION:-latest}" --env-file "$ENVF" >"$LOG" 2>&1 &
PID=$!
cleanup() { kill -INT $PID 2>/dev/null; wait $PID 2>/dev/null; docker volume rm "$VOL" >/dev/null 2>&1; rm -f "$LOG" "$ENVF"; }
trap cleanup EXIT

pass() { echo "PASS  $1"; }; failt() { echo "FAIL  $1"; FAILED=1; }; FAILED=0

# 1. Launcher should stop at the owner gate
for i in $(seq 1 90); do grep -q "no owner account yet" "$LOG" && break; sleep 1; done
grep -q "no owner account yet" "$LOG" && pass "waits for owner on a fresh instance" || { failt "owner gate"; cat "$LOG"; exit 1; }
# Tunnel must be closed while unclaimed: ngrok answers "endpoint offline" instead of n8n
CODE=$(curl -s -o /dev/null -w '%{http_code} %header{ngrok-error-code}' "$(node -e "console.log(JSON.parse(require('fs').readFileSync(process.env.HOME+'/.config/n8n-ngrok/state.json')).lastUrl)")/rest/settings")
[[ "$CODE" == *ERR_NGROK_3200* ]] && pass "public URL closed while no owner ($CODE)" || failt "public URL should be closed, got $CODE"

# 2. Create the owner locally; tunnel should open
curl -s -o /dev/null -X POST http://localhost:5678/rest/owner/setup -H 'content-type: application/json' \
  -d '{"email":"owner@example.com","firstName":"Smoke","lastName":"Test","password":"Smoke-Test-Passw0rd"}'
for i in $(seq 1 30); do grep -q "Public URL:" "$LOG" && break; sleep 1; done
grep -q "Public URL:" "$LOG" && pass "tunnel opens after owner is created" || failt "tunnel did not open"
PUB=$(grep -o 'Public URL:  https://[^ ]*' "$LOG" | awk '{print $3}')
H=$(curl -s -o /dev/null -w '%{http_code}' "$PUB/healthz"); [ "$H" = 200 ] && pass "public /healthz -> 200" || failt "public /healthz -> $H"
W=$(curl -s "$PUB/webhook/nope" | head -c 40); [[ "$W" == *404* ]] && pass "public /webhook reaches n8n" || failt "webhook: $W"
grep -q "Secure your instance" "$LOG" && pass "security checklist printed" || failt "no checklist"

docker inspect -f '{{json .Config.Env}}' n8n-ngrok | grep -q 'GENERIC_TIMEZONE=Europe/Berlin' && pass "--env-file passed to n8n" || failt "--env-file not applied"

# 3. Duplicate run is refused
node dist/cli.js >/dev/null 2>"$LOG.dup"; grep -q "already running" "$LOG.dup" && pass "second run refused" || failt "second run not refused: $(cat $LOG.dup)"; rm -f "$LOG.dup"

# 4. If n8n crashes, it restarts and the public URL stays up
docker kill n8n-ngrok >/dev/null
for i in $(seq 1 90); do grep -q "n8n is back" "$LOG" && break; sleep 1; done
grep -q "Restarting it; the public URL stays up" "$LOG" && grep -q "n8n is back" "$LOG" && pass "n8n restarted after crash" || failt "no restart after crash"
H=$(curl -s -o /dev/null -w '%{http_code}' "$PUB/healthz"); [ "$H" = 200 ] && pass "public URL works after restart" || failt "after restart /healthz -> $H"

# 5. Ctrl+C stops tunnel and container
kill -INT $PID; wait $PID; RC=$?
[ "$RC" = 0 ] && pass "exit code 0 on Ctrl+C" || failt "exit code $RC"
docker inspect n8n-ngrok >/dev/null 2>&1 && failt "container still running" || pass "container stopped"
grep -q "Webhooks will fail while" "$LOG" && pass "exit message printed" || failt "no exit message"
echo "--- launcher output (n8n lines trimmed) ---"; grep -v '^\S*\[n8n\]' "$LOG" | sed 's/\x1b\[[0-9;]*m//g'
exit $FAILED
