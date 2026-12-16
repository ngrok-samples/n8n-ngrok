// Runs n8n in Docker, the only supported way to run n8n 3.x. Also inspects a user's existing container
// in --tunnel-only mode.
import { execFileSync, spawn, type ChildProcess } from 'node:child_process';

export interface DockerOptions {
  image: string;
  container: string;
  volume: string;
  port: number;
  env: Record<string, string>;
  envFile?: string;
}

function docker(args: string[]): string | undefined {
  try {
    return execFileSync('docker', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  } catch { return undefined; }
}

export function dockerAvailable(): boolean {
  return docker(['info', '--format', '{{.ServerVersion}}']) !== undefined;
}

export function containerRunning(name: string): boolean {
  return docker(['inspect', '-f', '{{.State.Running}}', name]) === 'true';
}

const label = (v: string | undefined) => (v && v !== '<no value>' ? v : undefined);

/** Version from the image label, if the image is already on disk. No pull: we never upgrade behind the user's back. */
export function imageVersion(image: string): string | undefined {
  return label(docker(['image', 'inspect', image, '--format', '{{index .Config.Labels "org.opencontainers.image.version"}}']));
}

export function imageOnDisk(image: string): boolean {
  return Boolean(docker(['image', 'inspect', image, '--format', '{{.Id}}']));
}

/** The running container publishing a host port, if any (for --tunnel-only against a Docker n8n). */
export function containerOnPort(port: number): string | undefined {
  return docker(['ps', '--filter', `publish=${port}`, '--format', '{{.Names}}'])?.split('\n')[0] || undefined;
}

export function containerVersion(name: string): string | undefined {
  return label(docker(['inspect', '-f', '{{index .Config.Labels "org.opencontainers.image.version"}}', name]));
}

export function containerEnv(name: string): Record<string, string> {
  const raw = docker(['inspect', '-f', '{{json .Config.Env}}', name]);
  const env: Record<string, string> = {};
  for (const kv of (raw ? JSON.parse(raw) : []) as string[]) {
    const i = kv.indexOf('=');
    if (i > 0) env[kv.slice(0, i)] = kv.slice(i + 1);
  }
  return env;
}

/**
 * Starts n8n attached (so we get its logs and exit code) in its own process group, so a Ctrl+C in
 * the terminal reaches only the launcher, which then stops the container cleanly.
 */
export function runN8n(opts: DockerOptions): ChildProcess {
  const envArgs = Object.entries(opts.env).flatMap(([k, v]) => ['-e', `${k}=${v}`]);
  return spawn('docker', [
    'run', '--rm', '--name', opts.container,
    '-p', `127.0.0.1:${opts.port}:5678`, // never on the LAN; only the tunnel and this machine reach it
    '-v', `${opts.volume}:/home/node/.n8n`,
    '--add-host=host.docker.internal:host-gateway', // lets workflows reach host services (e.g. Ollama)
    ...(opts.envFile ? ['--env-file', opts.envFile] : []), // user's own settings first...
    ...envArgs, // ...then ours, which win on conflict
    opts.image,
  ], {
    stdio: ['ignore', 'pipe', 'pipe'],
    // Own process group on macOS/Linux so Ctrl+C reaches only us. On Windows, detached would open a new console window.
    detached: process.platform !== 'win32',
  });
}

/**
 * Async, so a second Ctrl+C can still be handled while Docker gives n8n up to 10s to shut down.
 * Runs in its own process group: a second Ctrl+C in the terminal must not cancel the stop itself.
 */
export function stopContainer(name: string, timeoutSec = 10): Promise<void> {
  return new Promise((resolve) => {
    const p = spawn('docker', ['stop', '-t', String(timeoutSec), name], {
      stdio: 'ignore', detached: process.platform !== 'win32',
    });
    p.on('exit', () => resolve());
    p.on('error', () => resolve());
  });
}

/** Second Ctrl+C: stop the container right away. */
export function killContainer(name: string): void {
  spawn('docker', ['kill', name], { stdio: 'ignore', detached: process.platform !== 'win32' }).unref();
}
