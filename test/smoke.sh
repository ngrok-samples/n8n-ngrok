#!/usr/bin/env bash
# End-to-end smoke test: fresh instance -> owner gate -> tunnel opens -> Ctrl+C stops everything.
set -u
# Usage: N8N_VERSION=2.50.8 ./test/smoke.sh   (default: latest)
VOL="n8n-ngrok-smoke-$$"
LOG="$(mktemp)"
ENVF="$(mktemp)"; echo "GENERIC_TIMEZONE=Europe/Berlin" > "$ENVF"
# Watchdog every 5s instead of every minute, so the test is quick.
export N8N_NGROK_CHECK_MS=5000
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
# WEBHOOK_URL only for n8n older than 2.30 (newer n8n logs a deprecation notice for it).
ENVJ=$(docker inspect -f '{{json .Config.Env}}' n8n-ngrok); V=$(docker exec n8n-ngrok n8n --version 2>/dev/null | tail -1)
if [ "$(printf '%s\n2.30.0\n' "$V" | sort -V | head -1)" = "$V" ] && [ "$V" != 2.30.0 ]; then
  [[ "$ENVJ" == *'"WEBHOOK_URL='* ]] && pass "n8n $V gets WEBHOOK_URL" || failt "n8n $V is missing WEBHOOK_URL"
else
  [[ "$ENVJ" != *'"WEBHOOK_URL='* ]] && pass "n8n $V gets only N8N_WEBHOOK_URL" || failt "n8n $V got WEBHOOK_URL"
  grep -q "WEBHOOK_URL -> Use N8N_WEBHOOK_URL" "$LOG" && failt "n8n logged the WEBHOOK_URL deprecation" || pass "no WEBHOOK_URL deprecation notice"
fi

# 3. Duplicate run is refused
node dist/cli.js >/dev/null 2>"$LOG.dup"; grep -q "already running" "$LOG.dup" && pass "second run refused" || failt "second run not refused: $(cat $LOG.dup)"; rm -f "$LOG.dup"

# 4. If n8n crashes, it restarts and the public URL stays up
docker kill n8n-ngrok >/dev/null
for i in $(seq 1 90); do grep -q "n8n is back" "$LOG" && break; sleep 1; done
grep -q "Restarting it; the public URL stays up" "$LOG" && grep -q "n8n is back" "$LOG" && pass "n8n restarted after crash" || failt "no restart after crash"
H=$(curl -s -o /dev/null -w '%{http_code}' "$PUB/healthz"); [ "$H" = 200 ] && pass "public URL works after restart" || failt "after restart /healthz -> $H"

# 5. If n8n loses its owner while running, the public URL goes offline until a new owner exists.
# n8n 1.x only notices a reset after a restart (until then it refuses a new owner), so restart it:
# kill it like a crash, and the launcher brings it back without an owner.
docker exec n8n-ngrok n8n user-management:reset >/dev/null 2>&1
docker kill n8n-ngrok >/dev/null
for i in $(seq 1 90); do grep -q "no owner account anymore" "$LOG" && break; sleep 1; done
grep -q "no owner account anymore" "$LOG" && pass "owner reset detected while running" || failt "owner reset not detected"
CODE=$(curl -s -o /dev/null -w '%{http_code} %header{ngrok-error-code}' "$PUB/rest/settings")
[[ "$CODE" == *ERR_NGROK_3200* ]] && pass "public URL offline after owner reset ($CODE)" || failt "public URL should be offline after reset, got $CODE"
# n8n may still be restarting from the kill above (on 2.x the reset shows up before it): wait until it
# asks for an owner, then create one, retrying until the launcher reopens the URL.
for i in $(seq 1 120); do curl -s http://localhost:5678/rest/settings | grep -q '"showSetupOnFirstLoad":true' && break; sleep 1; done
for i in $(seq 1 60); do
  grep -q "public URL is back online" "$LOG" && break
  curl -s -o /dev/null -X POST http://localhost:5678/rest/owner/setup -H 'content-type: application/json' \
    -d '{"email":"owner2@example.com","firstName":"Smoke","lastName":"Test","password":"Smoke-Test-Passw0rd"}'
  sleep 2
done
grep -q "public URL is back online" "$LOG" && pass "public URL back after new owner" || failt "public URL did not come back"
H=$(curl -s -o /dev/null -w '%{http_code}' "$PUB/healthz"); [ "$H" = 200 ] && pass "public /healthz -> 200 after new owner" || failt "after new owner /healthz -> $H"

# 6. Ctrl+C stops tunnel and container
kill -INT $PID; wait $PID; RC=$?
[ "$RC" = 0 ] && pass "exit code 0 on Ctrl+C" || failt "exit code $RC"
docker inspect n8n-ngrok >/dev/null 2>&1 && failt "container still running" || pass "container stopped"
grep -q "Webhooks will fail while" "$LOG" && pass "exit message printed" || failt "no exit message"
# 7. A second Ctrl+C quits right away and still removes the container
node dist/cli.js --volume "$VOL" --n8n-version "${N8N_VERSION:-latest}" >"$LOG.2" 2>&1 &
PID2=$!
for i in $(seq 1 180); do grep -q "Public URL:" "$LOG.2" && break; sleep 1; done
grep -q "Public URL:" "$LOG.2" || { failt "second run never opened the tunnel"; grep -v '\[n8n\]' "$LOG.2" | tail -10; }
# Pause n8n so a clean stop takes Docker's full 10s timeout; otherwise a fast-stopping n8n can be
# gone before the second Ctrl+C, leaving nothing to cut short.
docker pause n8n-ngrok >/dev/null
kill -INT $PID2; sleep 0.5; kill -INT $PID2
T0=$(date +%s); wait $PID2; RC=$?; T=$(( $(date +%s) - T0 ))
[ "$RC" = 130 ] && [ "$T" -le 3 ] && pass "second Ctrl+C quits at once (exit $RC, ${T}s)" \
  || { failt "second Ctrl+C: exit $RC after ${T}s"; sed 's/\x1b\[[0-9;]*m//g' "$LOG.2" | grep -v '\[n8n\]' | tail -10; }
for i in $(seq 1 15); do docker inspect n8n-ngrok >/dev/null 2>&1 || break; sleep 1; done
docker inspect n8n-ngrok >/dev/null 2>&1 && failt "container left running after force quit" || pass "container gone after force quit"

# 8. Ctrl+C while n8n is still starting is a normal stop, not an error
node dist/cli.js --volume "$VOL" --n8n-version "${N8N_VERSION:-latest}" >"$LOG.3" 2>&1 &
PID3=$!
for i in $(seq 1 60); do grep -q "Starting n8n" "$LOG.3" && break; sleep 0.5; done
sleep 1; kill -INT $PID3; wait $PID3; RC=$?
STRIPPED=$(sed 's/\x1b\[[0-9;]*m//g' "$LOG.3")
[ "$RC" = 0 ] && grep -q "Stopped" <<<"$STRIPPED" && ! grep -q "exited before it was ready" <<<"$STRIPPED" \
  && pass "Ctrl+C during startup stops cleanly" || failt "Ctrl+C during startup: exit $RC: $(grep -v '\[n8n\]' <<<"$STRIPPED" | tail -5)"
docker inspect n8n-ngrok >/dev/null 2>&1 && failt "container left running after startup Ctrl+C" || pass "container gone after startup Ctrl+C"
rm -f "$LOG.2" "$LOG.3"

# 9. A broken traffic policy is rejected up front, before n8n starts
printf 'on_http_request:\n  - actions:\n      - type: not-a-real-action\n' > "$LOG.bad.yml"
node dist/cli.js --volume "$VOL" --n8n-version "${N8N_VERSION:-latest}" --traffic-policy "$LOG.bad.yml" >"$LOG.4" 2>&1; RC=$?
STRIPPED=$(sed 's/\x1b\[[0-9;]*m//g' "$LOG.4")
[ "$RC" != 0 ] && grep -q "ngrok rejected your traffic policy" <<<"$STRIPPED" && ! grep -q "Starting n8n" <<<"$STRIPPED" \
  && pass "broken traffic policy rejected before n8n starts" || failt "broken policy: exit $RC: $(tail -3 <<<"$STRIPPED")"
rm -f "$LOG.bad.yml" "$LOG.4"

echo "--- launcher output (n8n lines trimmed) ---"; grep -v '^\S*\[n8n\]' "$LOG" | sed 's/\x1b\[[0-9;]*m//g'
exit $FAILED
