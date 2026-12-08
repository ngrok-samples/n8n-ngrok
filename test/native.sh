#!/usr/bin/env bash
# End-to-end test of --runtime native (n8n installed with npm). Runs wherever `n8n` is on PATH;
# CI and local runs use test/Dockerfile.native so nothing is installed on the host.
set -u
cd "$(dirname "$0")/.."
LOG="$(mktemp)"; FAILED=0
pass() { echo "PASS  $1"; }; failt() { echo "FAIL  $1"; FAILED=1; }
ENVF="$(mktemp)"; echo "GENERIC_TIMEZONE=Europe/Berlin" > "$ENVF"
export N8N_USER_FOLDER="$(mktemp -d)"   # fresh n8n data for this run
node dist/cli.js --runtime native --env-file "$ENVF" >"$LOG" 2>&1 &
PID=$!
cleanup() { kill -INT $PID 2>/dev/null; wait $PID 2>/dev/null; rm -rf "$LOG" "$ENVF" "$N8N_USER_FOLDER"; }
trap cleanup EXIT

for i in $(seq 1 180); do grep -q "no owner account yet" "$LOG" && break; sleep 1; done
grep -q "no owner account yet" "$LOG" && pass "native: waits for owner" || { failt "native: owner gate"; sed 's/\x1b\[[0-9;]*m//g' "$LOG" | tail -30; exit 1; }
grep -q "Starting n8n 2\." "$LOG" && pass "native: runs the installed n8n 2.x" || failt "native: version line"
IP=$(hostname -i 2>/dev/null | awk '{print $1}')
[ -n "$IP" ] && { curl -s -m 3 -o /dev/null "http://$IP:5678/healthz" && failt "n8n reachable on $IP (should be localhost only)" || pass "n8n bound to localhost only"; }
STATEURL=$(node -e "console.log(JSON.parse(require('fs').readFileSync(require('os').homedir()+'/.config/n8n-ngrok/state.json')).lastUrl)")
C=$(curl -s -o /dev/null -w '%header{ngrok-error-code}' "$STATEURL/rest/settings"); [ "$C" = ERR_NGROK_3200 ] && pass "public URL closed while no owner" || failt "public URL not closed ($C)"

curl -s -o /dev/null -X POST http://localhost:5678/rest/owner/setup -H 'content-type: application/json' \
  -d '{"email":"owner@example.com","firstName":"N","lastName":"T","password":"Native-Test-Passw0rd"}'
for i in $(seq 1 30); do grep -q "Public URL:" "$LOG" && break; sleep 1; done
grep -q "Public URL:" "$LOG" && pass "tunnel opens after owner is created" || failt "tunnel did not open"
PUB=$(grep -o 'Public URL:  https://[^ ]*' "$LOG" | awk '{print $3}')
H=$(curl -s -o /dev/null -w '%{http_code}' "$PUB/healthz"); [ "$H" = 200 ] && pass "public /healthz -> 200" || failt "public /healthz -> $H"
W=$(curl -s "$PUB/webhook/nope" | head -c 30); [[ "$W" == *404* ]] && pass "webhooks reach n8n" || failt "webhook: $W"
tr '\0' '\n' < /proc/$(pgrep -f "n8n start" | head -1)/environ 2>/dev/null | grep -q '^GENERIC_TIMEZONE=Europe/Berlin' && pass "--env-file passed to n8n" || failt "--env-file not applied"

node dist/cli.js --runtime native >"$LOG.dup" 2>&1; grep -q "already in use" "$LOG.dup" && pass "second run refused (port in use)" || failt "second run: $(tail -2 $LOG.dup)"; rm -f "$LOG.dup"

pkill -9 -f "n8n start"
for i in $(seq 1 120); do grep -q "n8n is back" "$LOG" && break; sleep 1; done
grep -q "n8n is back" "$LOG" && pass "n8n restarted after crash" || failt "no restart after crash"
H=$(curl -s -o /dev/null -w '%{http_code}' "$PUB/healthz"); [ "$H" = 200 ] && pass "public URL works after restart" || failt "after restart /healthz -> $H"

kill -INT $PID; wait $PID; RC=$?
[ "$RC" = 0 ] && pass "exit code 0 on Ctrl+C" || failt "exit code $RC"
pgrep -f "n8n start" >/dev/null && failt "n8n still running after stop" || pass "n8n stopped with the launcher"
grep -q "Webhooks will fail while" "$LOG" && pass "exit message printed" || failt "no exit message"
exit $FAILED
