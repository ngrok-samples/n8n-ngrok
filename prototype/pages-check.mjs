// CENG-71 check 4: do real Form Trigger and hosted Chat Trigger pages work behind the built-in policy?
// Creates an owner + two active workflows on a fresh local n8n, then loads each page through the
// tunnel and fetches every same-origin asset the page references.
// Usage: node prototype/pages-check.mjs
import ngrok from '@ngrok/ngrok';
import { randomUUID } from 'node:crypto';
import { findAuthtoken, startN8n, waitForHealthy, removeContainer, rawRequest, docker, LOCAL, PORT, CONTAINER } from './lib.mjs';
import { builtInPolicy } from './policy.mjs';

const BROWSER_ID = randomUUID();
let cookie = '';
async function api(method, path, body) {
  const r = await fetch(`${LOCAL}/rest${path}`, {
    method,
    headers: { 'content-type': 'application/json', 'browser-id': BROWSER_ID, cookie },
    body: body ? JSON.stringify(body) : undefined,
  });
  const set = r.headers.get('set-cookie');
  if (set) cookie = set.split(';')[0];
  const text = await r.text();
  if (!r.ok) throw new Error(`${method} ${path} -> ${r.status} ${text.slice(0, 300)}`);
  return JSON.parse(text).data;
}

const { token } = findAuthtoken();
const listener = await ngrok.forward({ addr: PORT, authtoken: token, traffic_policy: JSON.stringify(builtInPolicy()) });
const url = listener.url();
const volume = `n8n-ngrok-pages-${Date.now()}`;
startN8n({ volume, env: { N8N_WEBHOOK_URL: `${url}/`, WEBHOOK_URL: `${url}/`, N8N_PROXY_HOPS: '1', N8N_EDITOR_BASE_URL: LOCAL } });
try {
  await waitForHealthy();
  for (;;) { const r = await fetch(`${LOCAL}/rest/settings`).catch(() => null); if (r?.headers.get('content-type')?.includes('json')) break; await new Promise((r) => setTimeout(r, 500)); }

  const creds = { email: 'owner@example.com', password: 'Prototype-Passw0rd' };
  await api('POST', '/owner/setup', { ...creds, firstName: 'Proto', lastName: 'Type' });
  await api('POST', '/login', { emailOrLdapLoginId: creds.email, password: creds.password }).catch(() => api('POST', '/login', creds));

  const formId = randomUUID();
  const chatId = randomUUID();
  const wf = await api('POST', '/workflows', {
    name: 'pages-check', active: false, settings: {}, connections: {},
    nodes: [
      { id: randomUUID(), name: 'Form', type: 'n8n-nodes-base.formTrigger', typeVersion: 2.2, position: [0, 0], webhookId: formId,
        parameters: { formTitle: 'Prototype form', formFields: { values: [{ fieldLabel: 'Name' }] }, options: {} } },
      { id: randomUUID(), name: 'Chat', type: '@n8n/n8n-nodes-langchain.chatTrigger', typeVersion: 1.1, position: [0, 200], webhookId: chatId,
        parameters: { public: true, mode: 'hostedChat', options: {} } },
    ],
  });
  // Activation endpoint changed across versions; try the newer one first.
  await api('POST', `/workflows/${wf.id}/activate`, { versionId: wf.versionId })
    .catch(() => api('PATCH', `/workflows/${wf.id}`, { ...wf, active: true }));
  console.log(`workflow ${wf.id} active, tunnel ${url}`);

  const browserUA = { 'user-agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 14_0) AppleWebKit/605.1.15 Safari/605.1.15', 'ngrok-skip-browser-warning': '1' };
  for (const [label, path] of [['form page', `/form/${formId}`], ['hosted chat page', `/webhook/${chatId}/chat`]]) {
    const page = await rawRequest(url, path, { headers: browserUA });
    console.log(`\n${label}: GET ${path} -> ${page.status} (${page.headers['content-type']})`);
    const refs = [...page.body.matchAll(/(?:src|href)=["']([^"']+)["']/g)].map((m) => m[1]);
    const external = refs.filter((r) => /^https?:\/\//.test(r) && !r.startsWith(url));
    const local = refs.filter((r) => r.startsWith('/') || r.startsWith(url)).map((r) => r.replace(url, ''));
    if (external.length) console.log(`  external assets (not affected by policy): ${[...new Set(external)].join(', ')}`);
    for (const asset of [...new Set(local)]) {
      const r = await rawRequest(url, asset, { headers: browserUA });
      const blocked = r.body.includes("isn't public") || r.status === 400;
      console.log(`  ${blocked ? 'BLOCKED' : 'ok     '} ${r.status} ${asset}`);
    }
    if (!local.length) console.log('  no same-origin assets referenced');
  }

  // Submit the form the way a browser would (POST to the same path).
  const submit = await rawRequest(url, `/form/${formId}`, { method: 'POST', headers: { ...browserUA, 'content-type': 'application/x-www-form-urlencoded' }, body: 'field-0=Proto' });
  console.log(`\nform submit POST -> ${submit.status} ${submit.body.slice(0, 120).replace(/\s+/g, ' ')}`);

  // Chat message the way the hosted chat widget sends it.
  const chat = await rawRequest(url, `/webhook/${chatId}/chat`, { method: 'POST', headers: { ...browserUA, 'content-type': 'application/json' },
    body: JSON.stringify({ action: 'sendMessage', sessionId: randomUUID(), chatInput: 'hello' }) });
  console.log(`chat message POST -> ${chat.status} ${chat.body.slice(0, 120).replace(/\s+/g, ' ')}`);
} finally {
  await listener.close();
  removeContainer();
  try { docker('volume', 'rm', volume); } catch { /* ignore */ }
}
process.exit(0);
