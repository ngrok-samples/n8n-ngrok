// Unit test for the owner recheck against a fake n8n.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { ownerState, startOwnerWatch } from '../dist/n8n.js';

const wait = (ms) => new Promise((r) => setTimeout(r, ms));

/** Fake n8n whose /rest/settings answer we can change: 'owner', 'none' or 'down'. */
async function fakeN8n() {
  let mode = 'owner';
  const srv = http.createServer((req, res) => {
    if (mode === 'down') { res.statusCode = 503; res.setHeader('content-type', 'text/html'); res.end('n8n is starting up'); return; }
    res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify({ data: { userManagement: { showSetupOnFirstLoad: mode === 'none' } } }));
  });
  await new Promise((r) => srv.listen(0, r));
  return { base: `http://localhost:${srv.address().port}`, set: (m) => { mode = m; }, close: () => srv.close() };
}

test('ownerState tells owner, no owner and unknown apart', async () => {
  const n = await fakeN8n();
  assert.equal(await ownerState(n.base), true);
  n.set('none'); assert.equal(await ownerState(n.base), false);
  n.set('down'); assert.equal(await ownerState(n.base), undefined);
  n.close();
  assert.equal(await ownerState(n.base), undefined); // not running at all
});

test('owner watch fires when n8n loses its owner', async () => {
  const n = await fakeN8n();
  let lost = 0;
  const stop = startOwnerWatch(n.base, async () => { lost++; }, 50);
  await wait(200);
  assert.equal(lost, 0, 'no alarm while there is an owner');
  n.set('none');
  await wait(200);
  stop(); n.close();
  assert.ok(lost >= 1, `expected onLost, got ${lost}`);
});

test('owner watch ignores a down or restarting n8n', async () => {
  const n = await fakeN8n();
  n.set('down');
  let lost = 0;
  const stop = startOwnerWatch(n.base, async () => { lost++; }, 50);
  await wait(300);
  stop(); n.close();
  assert.equal(lost, 0);
});
