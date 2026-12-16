// In the published image (N8N_NGROK_CONTAINER=1), the launcher defaults to tunnel-only against the "n8n"
// service, so a Compose file needs no command. Flags passed explicitly still win.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const CLI = fileURLToPath(new URL('../dist/cli.js', import.meta.url));

function run(args, env) {
  return new Promise((resolve) => {
    execFile(process.execPath, [CLI, ...args], {
      env: { ...process.env, NGROK_AUTHTOKEN: 'test-token-not-used', NGROK_DOMAIN: 'example.ngrok-free.dev', ...env },
      timeout: 30_000,
    }, (err, stdout, stderr) => resolve({ code: err?.code ?? 0, out: stdout + stderr }));
  });
}

test('in the image, it waits for n8n at n8n:5678 without any flags', async () => {
  // --wait 1 so the test doesn't sit through the image's 600 s default.
  const r = await run(['--wait', '1'], { N8N_NGROK_CONTAINER: '1' });
  assert.notEqual(r.code, 0);
  assert.match(r.out, /No n8n found at http:\/\/n8n:5678/);
});

test('in the image, waits 600 s by default', async () => {
  const child = spawn(process.execPath, [CLI], {
    env: { ...process.env, NGROK_AUTHTOKEN: 'test-token-not-used', NGROK_DOMAIN: 'example.ngrok-free.dev', N8N_NGROK_CONTAINER: '1' },
  });
  let out = '';
  const seen = await new Promise((resolve) => {
    const timer = setTimeout(() => resolve(false), 15_000);
    const onData = (d) => { out += d; if (/Waiting up to 600s for n8n at http:\/\/n8n:5678/.test(out)) { clearTimeout(timer); resolve(true); } };
    child.stdout.on('data', onData);
    child.stderr.on('data', onData);
  });
  child.kill('SIGKILL');
  assert.ok(seen, out);
});

test('in the image, explicit flags override the defaults', async () => {
  const r = await run(['--host', '127.0.0.1', '--port', '1', '--wait', '1'], { N8N_NGROK_CONTAINER: '1' });
  assert.match(r.out, /No n8n found at http:\/\/127\.0\.0\.1:1/);
});

test('outside the image, nothing changes: no tunnel-only, localhost default', async () => {
  const r = await run(['--tunnel-only', '--port', '1', '--wait', '1'], { N8N_NGROK_CONTAINER: '' });
  assert.match(r.out, /No n8n found at http:\/\/localhost:1/);
});
