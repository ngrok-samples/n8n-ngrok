// CENG-71 check 6: how does a local n8n report whether an owner exists?
// Usage: node prototype/owner-check.mjs [image]
import { startN8n, waitForHealthy, removeContainer, docker, LOCAL } from './lib.mjs';

const image = process.argv[2];
const volume = `n8n-ngrok-owner-${Date.now()}`; // always a fresh instance
console.log(`image: ${image ?? 'default'}  volume: ${volume}`);
startN8n({ image, volume });
try {
  console.log(`healthy after ${await waitForHealthy()}ms`);
  const res = await fetch(`${LOCAL}/rest/settings`);
  const json = await res.json();
  const s = json.data ?? json;
  console.log('GET /rest/settings ->', res.status);
  console.log('versionCli:', s.versionCli);
  console.log('userManagement:', JSON.stringify(s.userManagement, null, 2));
  console.log('top-level keys:', Object.keys(s).join(', '));
  console.log('image version label:', docker('image', 'inspect', image ?? (await import('./lib.mjs')).IMAGE,
    '--format', '{{index .Config.Labels "org.opencontainers.image.version"}}') || '(none)');

  // Create the owner locally, then confirm the flag flips.
  const setup = await fetch(`${LOCAL}/rest/owner/setup`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ email: 'owner@example.com', firstName: 'Proto', lastName: 'Type', password: 'Prototype-Passw0rd' }),
  });
  console.log('POST /rest/owner/setup ->', setup.status);
  const after = await (await fetch(`${LOCAL}/rest/settings`)).json();
  console.log('showSetupOnFirstLoad after setup:', (after.data ?? after).userManagement?.showSetupOnFirstLoad);
} finally {
  removeContainer();
  try { docker('volume', 'rm', volume); } catch { /* ignore */ }
}
