#!/usr/bin/env bash
# --tunnel-only against an n8n the user runs themselves (here: a plain docker container).
set -u
NAME="user-n8n-$$"; VOL="user-n8n-data-$$"; LOG="$(mktemp)"; FAILED=0
pass() { echo "PASS  $1"; }; failt() { echo "FAIL  $1"; FAILED=1; }
cleanup() { [ -n "${PID:-}" ] && kill -INT $PID 2>/dev/null; docker rm -f "$NAME" >/dev/null 2>&1; docker volume rm "$VOL" >/dev/null 2>&1; rm -f "$LOG"; }
trap cleanup EXIT
start_user_n8n() { docker rm -f "$NAME" >/dev/null 2>&1; docker run -d --name "$NAME" -p 127.0.0.1:5678:5678 -v "$VOL:/home/node/.n8n" "$@" docker.n8n.io/n8nio/n8n:latest >/dev/null
  for i in $(seq 1 90); do curl -s http://localhost:5678/rest/settings | grep -q '"data"' && break; sleep 1; done; }

# 0. No n8n running -> clear error
node dist/cli.js --tunnel-only >"$LOG" 2>&1; grep -q "No n8n found at http://localhost:5678" "$LOG" && pass "clear error when no n8n is running" || failt "no-n8n error: $(cat $LOG)"

# 1. Existing n8n WITHOUT the ngrok URL configured -> prints the lines to add
start_user_n8n
curl -s -o /dev/null -X POST http://localhost:5678/rest/owner/setup -H 'content-type: application/json' \
  -d '{"email":"owner@example.com","firstName":"T","lastName":"O","password":"Tunnel-Only-Passw0rd"}'
node dist/cli.js --tunnel-only >"$LOG" 2>&1 & PID=$!
for i in $(seq 1 30); do grep -q "Public URL:" "$LOG" && break; sleep 1; done
grep -q "isn't using your ngrok URL yet" "$LOG" && pass "detects n8n isn't using the ngrok URL" || failt "no detection"
grep -q "N8N_WEBHOOK_URL=https://" "$LOG" && pass "prints the env lines to add" || failt "no env lines"
PUB=$(grep -o 'Public URL:  https://[^ ]*' "$LOG" | awk '{print $3}')
H=$(curl -s -o /dev/null -w '%{http_code}' "$PUB/healthz"); [ "$H" = 200 ] && pass "public URL reaches the user's n8n" || failt "public /healthz -> $H"
sleep 5; kill -0 $PID 2>/dev/null && pass "launcher stays running" || failt "launcher exited on its own"
H=$(curl -s -o /dev/null -w '%{http_code}' "$PUB/healthz"); [ "$H" = 200 ] && pass "public URL still up after 5s" || failt "after 5s /healthz -> $H"
kill -INT $PID; wait $PID; RC=$?; PID=
[ "$RC" = 0 ] && pass "Ctrl+C exits 0" || failt "exit code $RC"
docker inspect -f '{{.State.Running}}' "$NAME" | grep -q true && pass "user's n8n left running" || failt "user's n8n was stopped"

# 2. Restart user's n8n WITH the lines -> launcher recognizes it
start_user_n8n -e "N8N_WEBHOOK_URL=$PUB/" -e "WEBHOOK_URL=$PUB/" -e N8N_PROXY_HOPS=1
node dist/cli.js --tunnel-only >"$LOG" 2>&1 & PID=$!
for i in $(seq 1 30); do grep -q "Public URL:" "$LOG" && break; sleep 1; done
grep -q "is already using $PUB" "$LOG" && pass "recognizes n8n is configured" || failt "configured n8n not recognized: $(grep -v '\[n8n\]' $LOG)"
kill -INT $PID; wait $PID; PID=

# 3. Fresh user n8n with no owner -> tunnel held closed
docker rm -f "$NAME" >/dev/null; docker volume rm "$VOL" >/dev/null; start_user_n8n
node dist/cli.js --tunnel-only >"$LOG" 2>&1 & PID=$!
for i in $(seq 1 30); do grep -q "no owner account yet" "$LOG" && break; sleep 1; done
grep -q "no owner account yet" "$LOG" && pass "owner gate in tunnel-only mode" || failt "no owner gate"
C=$(curl -s -o /dev/null -w '%header{ngrok-error-code}' "$PUB/rest/settings"); [ "$C" = ERR_NGROK_3200 ] && pass "public URL closed while no owner" || failt "public URL not closed ($C)"
kill -INT $PID; wait $PID; PID=
echo "--- last launcher output ---"; sed 's/\x1b\[[0-9;]*m//g' "$LOG"
exit $FAILED
