// Unit test for the tunnel watchdog against a fake public URL.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { startWatchdog } from '../dist/supervise.js';

function fakeServer(handler) {
  return new Promise((resolve) => { const s = http.createServer(handler).listen(0, () => resolve(s)); });
}
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

test('reconnects after two consecutive ERR_NGROK_3200 responses', async () => {
  const srv = await fakeServer((req, res) => { res.setHeader('ngrok-error-code', 'ERR_NGROK_3200'); res.statusCode = 404; res.end(); });
  let reconnects = 0;
  const stop = startWatchdog(`http://localhost:${srv.address().port}`, async () => { reconnects++; }, 50);
  await wait(400);
  stop(); srv.close();
  assert.ok(reconnects >= 1, `expected a reconnect, got ${reconnects}`);
});

test('does not reconnect when the endpoint answers, even with a policy block page', async () => {
  const srv = await fakeServer((req, res) => { res.statusCode = 403; res.end('blocked by webhooks-only'); });
  let reconnects = 0;
  const stop = startWatchdog(`http://localhost:${srv.address().port}`, async () => { reconnects++; }, 50);
  await wait(400);
  stop(); srv.close();
  assert.equal(reconnects, 0);
});
