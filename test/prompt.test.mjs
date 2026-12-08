// saveAuthtoken writes into the ngrok CLI's config without clobbering what's already there.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, writeFileSync, mkdirSync, statSync } from 'node:fs';
import { tmpdir, platform } from 'node:os';
import { join, dirname } from 'node:path';

async function withHome(fn) {
  const home = mkdtempSync(join(tmpdir(), 'n8n-ngrok-home-'));
  const saved = { HOME: process.env.HOME, XDG_CONFIG_HOME: process.env.XDG_CONFIG_HOME, LOCALAPPDATA: process.env.LOCALAPPDATA, USERPROFILE: process.env.USERPROFILE };
  Object.assign(process.env, { HOME: home, USERPROFILE: home, XDG_CONFIG_HOME: join(home, '.config'), LOCALAPPDATA: join(home, 'AppData', 'Local') });
  try {
    const { saveAuthtoken } = await import(`../dist/prompt.js?${Math.random()}`);
    const { ngrokConfigPath, resolveAuthtoken } = await import(`../dist/config.js?${Math.random()}`);
    await fn({ saveAuthtoken, ngrokConfigPath, resolveAuthtoken });
  } finally {
    for (const [k, v] of Object.entries(saved)) if (v === undefined) delete process.env[k]; else process.env[k] = v;
  }
}

test('creates a v3 config when none exists, private, and it is found again', async () => {
  delete process.env.NGROK_AUTHTOKEN;
  await withHome(({ saveAuthtoken, resolveAuthtoken }) => {
    const file = saveAuthtoken('abc123def456ghi789jkl0');
    const text = readFileSync(file, 'utf8');
    assert.match(text, /version: "?3"?/);
    assert.match(text, /agent:\n\s+authtoken: abc123def456ghi789jkl0/);
    if (platform() !== 'win32') assert.equal(statSync(file).mode & 0o777, 0o600);
    assert.equal(resolveAuthtoken().token, 'abc123def456ghi789jkl0');
  });
});

test('keeps existing settings and comments', async () => {
  await withHome(({ saveAuthtoken, ngrokConfigPath }) => {
    const file = ngrokConfigPath();
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, 'version: "3"\n# my tunnels\nagent:\n  region: eu\nendpoints:\n  - name: web\n    url: https://x.ngrok.app\n');
    saveAuthtoken('newtoken1234567890abcdef');
    const text = readFileSync(file, 'utf8');
    assert.match(text, /# my tunnels/);
    assert.match(text, /region: eu/);
    assert.match(text, /name: web/);
    assert.match(text, /authtoken: newtoken1234567890abcdef/);
  });
});
