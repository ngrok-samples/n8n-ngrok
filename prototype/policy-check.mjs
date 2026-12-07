// CENG-71 checks 1, 5 and 7: the example webhooks-only policy, SDK start time + dev domain, offline status.
// Usage: node prototype/policy-check.mjs [policy-file]
import ngrok from '@ngrok/ngrok';
import { findAuthtoken, startN8n, waitForHealthy, removeContainer, rawRequest, LOCAL, PORT } from './lib.mjs';
import { loadPolicy, WEBHOOKS_ONLY } from './policy.mjs';

const policyFile = process.argv[2] ?? WEBHOOKS_ONLY;
const { token, source } = findAuthtoken();
console.log(`authtoken from: ${source}\npolicy: ${policyFile}`);

// 1. Open the tunnel with no domain: does the SDK land on the account's dev domain?
let t0 = Date.now();
const listener = await ngrok.forward({
  addr: PORT,
  authtoken: token,
  traffic_policy: loadPolicy(policyFile),
  metadata: 'n8n-ngrok-prototype',
  onStatusChange: (s) => console.log(`[ngrok] status: ${s}`),
});
const url = listener.url();
console.log(`tunnel up in ${Date.now() - t0}ms -> ${url}`);

// 2. Start n8n with the public URL, wait until REST answers with JSON.
startN8n({ env: { N8N_WEBHOOK_URL: `${url}/`, WEBHOOK_URL: `${url}/`, N8N_PROXY_HOPS: '1' } });
console.log(`n8n ready after ${await waitForHealthy()}ms`);
for (;;) {
  const r = await fetch(`${LOCAL}/rest/settings`).catch(() => null);
  if (r?.headers.get('content-type')?.includes('json')) break;
  await new Promise((r) => setTimeout(r, 500));
}

// 3. Probe the public URL. 'n8n' = request reached n8n (any response that isn't the policy page);
// 'blocked' = the policy answered.
const json = { method: 'POST', body: '{}', headers: { 'content-type': 'application/json' } };
const cases = [
  // must reach n8n
  ['/healthz', '/healthz', {}, 'n8n'],
  ['GET /webhook/x', '/webhook/nope', {}, 'n8n'],
  ['POST /webhook/x', '/webhook/nope', json, 'n8n'],
  ['POST /webhook-test/x (Listen for test event)', '/webhook-test/nope', json, 'n8n'],
  ['/webhook-waiting/ with signature', '/webhook-waiting/123?signature=ab%2Fcd', {}, 'n8n'],
  ['/form/x', '/form/nope', {}, 'n8n'],
  ['/form-test/x', '/form-test/nope', {}, 'n8n'],
  ['/form-waiting/x', '/form-waiting/123', {}, 'n8n'],
  ['/mcp/x', '/mcp/nope', json, 'n8n'],
  ['/mcp-test/x', '/mcp-test/nope', json, 'n8n'],
  ['POST /agent-webhook/x/responses', '/agent-webhook/nope/responses', json, 'n8n'],
  ['chat trigger path', '/webhook/abc-123/chat', json, 'n8n'],
  ['dots in name: my.hook', '/webhook/my.hook', {}, 'n8n'],
  ['dots in name: .well-known', '/webhook/.well-known/x', {}, 'n8n'],
  ['dots in name: ...', '/webhook/...', {}, 'n8n'],
  ['encoded slash in value', '/webhook/a%2Fb', {}, 'n8n'],
  ['encoded @', '/webhook/user%40example.com', {}, 'n8n'],
  ['query with encoded URL', '/webhook/x?redirect=https%3A%2F%2Fa.com%2F..%2F', {}, 'n8n'],
  // must be blocked
  ['GET / (editor)', '/', {}, 'blocked'],
  ['/rest/settings', '/rest/settings', {}, 'blocked'],
  ['POST /rest/owner/setup', '/rest/owner/setup', json, 'blocked'],
  ['POST /rest/login', '/rest/login', json, 'blocked'],
  ['/rest/push', '/rest/push', {}, 'blocked'],
  ['/api/v1/workflows (public API)', '/api/v1/workflows', {}, 'blocked'],
  ['/mcp-server/http (instance MCP)', '/mcp-server/http', json, 'blocked'],
  ['/metrics', '/metrics', {}, 'blocked'],
  ['/webhookX (prefix trick)', '/webhookX', {}, 'blocked'],
  ['/rest/../webhook/x (traversal)', '/rest/../webhook/x', {}, 'blocked'],
  ['/rest/.%2e/webhook/x (encoded traversal)', '/rest/.%2e/webhook/x', {}, 'blocked'],
  ['/webhook%2fx (encoded slash at prefix)', '/webhook%2fx', {}, 'blocked'],
  // reaches n8n, which must not serve /rest from it
  ['/webhook/../rest/settings (n8n treats as webhook)', '/webhook/../rest/settings', {}, 'n8n-not-settings'],
];
let failures = 0;
for (const [name, path, opts, want] of cases) {
  const r = await rawRequest(url, path, opts);
  const blocked = r.body.includes('webhooks-only');
  const got = blocked ? 'blocked' : 'n8n';
  const ok = want === 'n8n-not-settings' ? !blocked && !r.body.includes('userManagement') : got === want;
  if (!ok) failures++;
  const detail = blocked ? 'policy page' : r.body.slice(0, 50).replace(/\s+/g, ' ');
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name.padEnd(48)} want ${want.padEnd(8)} got ${r.status} ${detail}`);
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
console.log(failures ? `${failures} check(s) failed` : `all ${cases.length} policy checks passed`);
process.exit(failures ? 1 : 0);
