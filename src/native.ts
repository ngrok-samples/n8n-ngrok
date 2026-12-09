// Runs an n8n installed with npm (`n8n start`), for n8n 2.x users who don't use Docker.
// n8n 3.x is only published as a Docker image.
import { execFile, execFileSync, spawn, type ChildProcess } from 'node:child_process';
import { readFileSync } from 'node:fs';
import net from 'node:net';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Version of the `n8n` on PATH, or undefined if there is none. */
export function nativeN8nVersion(): string | undefined {
  try {
    const out = execFileSync('n8n', ['--version'], {
      encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 60_000, shell: process.platform === 'win32',
    });
    return /\d+\.\d+\.\d+/.exec(out.trim().split('\n').pop() ?? '')?.[0];
  } catch { return undefined; }
}

/** Minimal .env parser: KEY=VALUE lines, # comments, optional surrounding quotes. */
export function parseEnvFile(file: string): Record<string, string> {
  const env: Record<string, string> = {};
  for (const raw of readFileSync(file, 'utf8').split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const i = line.indexOf('=');
    if (i <= 0) continue;
    const key = line.slice(0, i).replace(/^export\s+/, '').trim();
    let value = line.slice(i + 1).trim();
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) value = value.slice(1, -1);
    env[key] = value;
  }
  return env;
}

export interface NativeOptions {
  port: number;
  env: Record<string, string>;
  envFile?: string;
}

/**
 * `n8n start` in its own process group, so Ctrl+C reaches only the launcher, which then stops n8n cleanly.
 * Bound to 127.0.0.1 like the Docker runtime: only this machine and the tunnel reach it.
 * Uses the user's normal data folder (~/.n8n unless N8N_USER_FOLDER is set).
 */
export function runNative(o: NativeOptions): ChildProcess {
  return spawn('n8n', ['start'], {
    env: {
      ...process.env,
      ...(o.envFile ? parseEnvFile(o.envFile) : {}), // user's settings first...
      N8N_PORT: String(o.port),
      N8N_LISTEN_ADDRESS: '127.0.0.1',
      ...o.env, // ...then ours, which win on conflict
    },
    stdio: ['ignore', 'pipe', 'pipe'],
    detached: process.platform !== 'win32',
    shell: process.platform === 'win32',
  });
}

/**
 * On Windows, n8n runs under a shell (n8n is a .cmd there), so killing the child would stop only the
 * shell and leave n8n holding the port. taskkill /T stops the whole tree.
 */
function killTreeWindows(pid: number): Promise<void> {
  return new Promise((resolve) => {
    execFile('taskkill', ['/pid', String(pid), '/T', '/F'], () => resolve());
  });
}

/** SIGTERM the process group, give n8n time to shut down, then SIGKILL. On Windows, end the process tree. */
export async function stopNative(child: ChildProcess): Promise<void> {
  if (child.exitCode !== null || child.signalCode !== null) return;
  const exited = new Promise<void>((r) => child.once('exit', () => r()));
  if (process.platform === 'win32') {
    if (child.pid) await killTreeWindows(child.pid);
    else child.kill();
    await exited;
    return;
  }
  const signal = (sig: NodeJS.Signals) => {
    try {
      if (child.pid) process.kill(-child.pid, sig);
      else child.kill(sig);
    } catch { /* already gone */ }
  };
  signal('SIGTERM');
  const done = await Promise.race([exited.then(() => true), sleep(20_000).then(() => false)]);
  if (!done) { signal('SIGKILL'); await exited; }
}

/** Second Ctrl+C: stop n8n right away, without waiting for a clean shutdown. */
export function killNative(child: ChildProcess): void {
  if (child.exitCode !== null || child.signalCode !== null || !child.pid) return;
  if (process.platform === 'win32') { void killTreeWindows(child.pid); return; }
  try { process.kill(-child.pid, 'SIGKILL'); } catch { /* already gone */ }
}

/** True if something already listens on 127.0.0.1:port. */
export function portInUse(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const sock = net.connect({ host: '127.0.0.1', port });
    sock.once('connect', () => { sock.destroy(); resolve(true); });
    sock.once('error', () => resolve(false));
    sock.setTimeout(2000, () => { sock.destroy(); resolve(false); });
  });
}
