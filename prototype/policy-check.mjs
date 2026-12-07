// CENG-71 checks 1, 5 and 7: built-in policy, SDK start time + dev domain, offline status.
// Usage: node prototype/policy-check.mjs
import ngrok from '@ngrok/ngrok';
import { findAuthtoken, startN8n, waitForHealthy, removeContainer, rawRequest, LOCAL, PORT } from './lib.mjs';
import { builtInPolicy } from './policy.mjs';

const { token, source } = findAuthtoken();
console.log(`authtoken from: ${source}`);

// 1. Open the tunnel with no domain: does the SDK land on the account's dev domain?
let t0 = Date.now();
const listener = await ngrok.forward({
  addr: PORT,
  authtoken: token,
  traffic_policy: JSON.stringify(builtInPolicy()),
  metadata: 'n8n-ngrok-prototype',
  onStatusChange: (s) => console.log(`[ngrok] status: ${s}`),
});
const url = listener.url();
console.log(`tunnel up in ${Date.now() - t0}ms -> ${url}`);

// 2. Start n8n with the public URL, wait until REST answers with JSON.
startN8n({ env: { N8N_WEBHOOK_URL: `${url}/`, WEBHOOK_URL: `${url}/`, N8N_PROXY_HOPS: '1', N8N_EDITOR_BASE_URL: LOCAL } });
console.log(`n8n ready after ${await waitForHealthy()}ms`);
for (;;) {
  const r = await fetch(`${LOCAL}/rest/settings`).catch(() => null);
  if (r?.headers.get('content-type')?.includes('json')) break;
  await new Promise((r) => setTimeout(r, 500));
}

// 3. Probe the public URL.
const cases = [
  ['GET /healthz (public)', '/healthz', {}, 200],
  ['GET /webhook/nope (reaches n8n)', '/webhook/nope', {}, 404],
  ['POST /webhook/nope (reaches n8n)', '/webhook/nope', { method: 'POST', body: '{}', headers: { 'content-type': 'application/json' } }, 404],
  ['GET /form/nope (reaches n8n)', '/form/nope', {}, 404],
  ['GET / (editor blocked)', '/', {}, 403],
  ['GET /rest/settings (blocked)', '/rest/settings', {}, 403],
  ['POST /rest/owner/setup (blocked)', '/rest/owner/setup', { method: 'POST', body: '{}', headers: { 'content-type': 'application/json' } }, 403],
  ['GET /webhook-test/x (opt-in, blocked)', '/webhook-test/x', {}, 403],
  ['GET /webhookX (prefix trick, blocked)', '/webhookX', {}, 403],
  ['GET /webhook/../rest/settings (n8n: webhook not found)', '/webhook/../rest/settings', {}, 404],
  ['GET /webhook/%2e%2e/rest/settings (n8n: webhook not found)', '/webhook/%2e%2e/rest/settings', {}, 404],
  ['GET /rest/../webhook/x (reverse traversal)', '/rest/../webhook/x', {}, 403],
  ['GET /x/..%2fwebhook/y (encoded slash)', '/x/..%2fwebhook/y', {}, 403],
  ['GET /webhook/abc-123/chat (chat trigger path)', '/webhook/abc-123/chat', {}, 404],
  ['GET /webhook%2fx (encoded slash at prefix)', '/webhook%2fx', {}, 403],
  ['GET /rest/.%2e/webhook/x (mixed encoding)', '/rest/.%2e/webhook/x', {}, 403],
  ['legit: /webhook/my.hook', '/webhook/my.hook', {}, 404],
  ['legit: /webhook/.well-known/x', '/webhook/.well-known/x', {}, 404],
  ['legit: /webhook/... (dots in name)', '/webhook/...', {}, 404],
  ['legit: /webhook/file..txt', '/webhook/file..txt', {}, 404],
  ['legit: /webhook/a%2Fb (encoded slash in value)', '/webhook/a%2Fb', {}, 404],
  ['legit: /webhook/user%40example.com', '/webhook/user%40example.com', {}, 404],
  ['legit: query with encoded URL', '/webhook/x?redirect=https%3A%2F%2Fa.com%2F..%2F', {}, 404],
  ['legit: waiting webhook with signature', '/webhook-waiting/123?signature=ab%2Fcd', {}, 404],
  ['WS upgrade on /webhook/x (n8n answers, not policy)', '/webhook/x', { headers: { connection: 'Upgrade', upgrade: 'websocket', 'sec-websocket-version': '13', 'sec-websocket-key': 'dGhlIHNhbXBsZSBub25jZQ==' } }, 404],
  ['GET /rest/push (blocked)', '/rest/push', {}, 403],
];
let failures = 0;
for (const [name, path, opts, want] of cases) {
  const r = await rawRequest(url, path, opts);
  const from = r.body.includes("isn't public") ? 'policy page'
    : r.body.startsWith('{') ? 'n8n json' : r.body.slice(0, 60).replace(/\s+/g, ' ');
  const ok = r.status === want;
  if (!ok) failures++;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}: ${r.status} (want ${want}) [${from}]`);
}

// 4. Offline behavior: what do webhook senders get when the launcher is gone?
await listener.close();
await new Promise((r) => setTimeout(r, 3000));
const off = await rawRequest(url, '/webhook/nope', { method: 'POST', body: '{}', headers: { 'content-type': 'application/json' } });
console.log(`offline POST /webhook/nope -> ${off.status}, ngrok-error-code=${off.headers['ngrok-error-code'] ?? '-'}`);

// 5. Restart: same URL on the second run?
t0 = Date.now();
const again = await ngrok.forward({ addr: PORT, authtoken: token });
console.log(`second tunnel in ${Date.now() - t0}ms -> ${again.url()} (same URL: ${again.url() === url})`);
await again.close();

removeContainer();
console.log(failures ? `${failures} check(s) failed` : 'all policy checks passed');
process.exit(failures ? 1 : 0);
