// Runs n8n in Docker, the only supported way to run n8n 3.x.
import { execFileSync, spawn, type ChildProcess } from 'node:child_process';

export interface DockerOptions {
  image: string;
  container: string;
  volume: string;
  port: number;
  env: Record<string, string>;
}

export function dockerAvailable(): boolean {
  try { execFileSync('docker', ['info'], { stdio: 'ignore' }); return true; } catch { return false; }
}

export function containerRunning(name: string): boolean {
  try {
    return execFileSync('docker', ['inspect', '-f', '{{.State.Running}}', name], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim() === 'true';
  } catch { return false; }
}

/** Version from the image label, if the image is already on disk. No pull: we never upgrade behind the user's back. */
export function imageVersion(image: string): string | undefined {
  try {
    const v = execFileSync('docker', ['image', 'inspect', image, '--format', '{{index .Config.Labels "org.opencontainers.image.version"}}'],
      { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
    return v && v !== '<no value>' ? v : undefined;
  } catch { return undefined; }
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
    ...envArgs,
    opts.image,
  ], { stdio: ['ignore', 'pipe', 'pipe'], detached: true });
}

export function stopContainer(name: string): void {
  try { execFileSync('docker', ['stop', '-t', '10', name], { stdio: 'ignore' }); } catch { /* already gone */ }
}
