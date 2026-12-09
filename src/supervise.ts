// Keeping things online: tunnel watchdog and macOS keep-awake.
import { spawn, type ChildProcess } from 'node:child_process';
import { warn, log } from './log.js';

/**
 * Detects a tunnel that died without telling us (ngrok-javascript #210): the SDK still thinks the
 * listener is up, but ngrok answers requests with ERR_NGROK_3200 (endpoint offline).
 * We look for ngrok's own error code rather than a 200, so a user's traffic policy that blocks the
 * probed path can't cause false alarms.
 */
export function startWatchdog(
  url: string, reconnect: () => Promise<void>, intervalMs = 60_000, paused: () => boolean = () => false,
): () => void {
  let misses = 0;
  let busy = false;
  const timer = setInterval(async () => {
    if (busy) return;
    if (paused()) { misses = 0; return; } // we closed the tunnel on purpose
    busy = true;
    try {
      const r = await fetch(`${url}/healthz`, { signal: AbortSignal.timeout(15_000), headers: { 'user-agent': 'n8n-ngrok-watchdog' } });
      const offline = r.headers.get('ngrok-error-code') === 'ERR_NGROK_3200';
      misses = offline ? misses + 1 : 0;
    } catch {
      misses = 0; // our own network is down; the SDK reconnects by itself, nothing to fix here
    }
    if (misses >= 2) {
      warn('The public URL is offline although the tunnel looks connected. Reconnecting...');
      misses = 0;
      try { await reconnect(); log('Tunnel reconnected.'); } catch (e) { warn(`Reconnect failed: ${(e as Error).message}`); }
    }
    busy = false;
  }, intervalMs);
  timer.unref();
  return () => clearInterval(timer);
}

/** macOS only: prevent idle sleep while we run. Closing the lid still sleeps the machine. */
export function keepAwake(): ChildProcess | undefined {
  if (process.platform !== 'darwin') {
    warn('--keep-awake is only supported on macOS; ignoring it.');
    return undefined;
  }
  const child = spawn('caffeinate', ['-i', '-w', String(process.pid)], { stdio: 'ignore' });
  child.on('error', () => warn("Couldn't start caffeinate; --keep-awake has no effect."));
  log('Keeping this Mac awake while n8n-ngrok runs (closing the lid still sleeps it).');
  return child;
}
