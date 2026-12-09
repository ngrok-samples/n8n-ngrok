// stopNative must stop the real process, not just the shell around it. On Windows, native n8n runs
// under a shell (n8n is a .cmd file), and killing only the shell would leave n8n holding the port.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { stopNative, killNative } from '../dist/native.js';

const win = process.platform === 'win32';

/** Starts a long-running node process the way runNative starts n8n, and returns it with the real process's pid. */
async function startLikeNative() {
  const child = spawn('node -e "console.log(process.pid); setInterval(() => {}, 1000)"', {
    shell: true, // like runNative on Windows; on macOS/Linux the shell may exec node directly, which is fine
    detached: !win,
    stdio: ['ignore', 'pipe', 'ignore'],
  });
  const pid = await new Promise((resolve) => child.stdout.once('data', (d) => resolve(Number(String(d).trim()))));
  return { child, pid };
}

const alive = (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } };
const waitGone = async (pid) => { for (let i = 0; i < 50 && alive(pid); i++) await new Promise((r) => setTimeout(r, 100)); };

test('stopNative stops the real process, not just its shell', async () => {
  const { child, pid } = await startLikeNative();
  assert.ok(alive(pid));
  await stopNative(child);
  await waitGone(pid);
  assert.equal(alive(pid), false, `process ${pid} still running after stopNative`);
});

test('killNative (second Ctrl+C) stops the real process too', async () => {
  const { child, pid } = await startLikeNative();
  const exited = new Promise((r) => child.once('exit', r));
  killNative(child);
  await exited;
  await waitGone(pid);
  assert.equal(alive(pid), false, `process ${pid} still running after killNative`);
});
