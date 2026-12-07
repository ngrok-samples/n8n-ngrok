// Shared helpers for the CENG-71 prototype scripts.
import { execFileSync } from 'node:child_process';
import { readFileSync, existsSync } from 'node:fs';
import { homedir, platform } from 'node:os';
import { join } from 'node:path';
import https from 'node:https';
import { parse as parseYaml } from 'yaml';

export const IMAGE = process.env.N8N_IMAGE ?? 'docker.n8n.io/n8nio/n8n:latest';
export const CONTAINER = process.env.N8N_CONTAINER ?? 'n8n-ngrok-proto';
export const PORT = Number(process.env.N8N_LOCAL_PORT ?? 5678);
export const LOCAL = `http://127.0.0.1:${PORT}`;

// Authtoken lookup order the launcher will use: env, then the ngrok CLI's config file.
export function findAuthtoken() {
  if (process.env.NGROK_AUTHTOKEN) return { token: process.env.NGROK_AUTHTOKEN, source: 'NGROK_AUTHTOKEN' };
  const candidates = platform() === 'darwin'
    ? [join(homedir(), 'Library/Application Support/ngrok/ngrok.yml')]
    : platform() === 'win32'
      ? [join(process.env.LOCALAPPDATA ?? '', 'ngrok/ngrok.yml')]
      : [join(process.env.XDG_CONFIG_HOME ?? join(homedir(), '.config'), 'ngrok/ngrok.yml')];
  candidates.push(join(homedir(), '.ngrok2/ngrok.yml')); // legacy v2 location
  for (const file of candidates) {
    if (!existsSync(file)) continue;
    const cfg = parseYaml(readFileSync(file, 'utf8')) ?? {};
    const token = cfg.agent?.authtoken ?? cfg.authtoken; // v3 nests under agent; v2 is top-level
    if (token) return { token, source: file };
  }
  throw new Error('No ngrok authtoken found (NGROK_AUTHTOKEN or ngrok.yml)');
}

export function docker(...args) {
  return execFileSync('docker', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
}

export function removeContainer(name = CONTAINER) {
  try { docker('rm', '-f', name); } catch { /* not running */ }
}

export function startN8n({ env = {}, volume = `${CONTAINER}-data`, image = IMAGE, name = CONTAINER } = {}) {
  removeContainer(name);
  const envArgs = Object.entries(env).flatMap(([k, v]) => ['-e', `${k}=${v}`]);
  return docker('run', '-d', '--name', name,
    '-p', `127.0.0.1:${PORT}:5678`,
    '-v', `${volume}:/home/node/.n8n`,
    '--add-host=host.docker.internal:host-gateway',
    ...envArgs, image);
}

export async function waitForHealthy(base = LOCAL, timeoutMs = 120_000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      // /healthz goes green before n8n can serve requests ("n8n is starting up"),
      // so wait on readiness, which reports DB + migrations done.
      const r = await fetch(`${base}/healthz/readiness`);
      if (r.ok) return Date.now() - start;
    } catch { /* not up yet */ }
    await new Promise((r) => setTimeout(r, 1000));
  }
  throw new Error(`n8n not healthy after ${timeoutMs}ms`);
}

// Raw HTTPS request so we can send headers fetch() forbids (e.g. Upgrade).
// Takes base and path separately: passing a full URL string lets Node's URL parser
// normalize "../" and "%2e%2e" away before the request is sent.
export function rawRequest(base, path, { method = 'GET', headers = {}, body } = {}) {
  return new Promise((resolve, reject) => {
    const { hostname } = new URL(base);
    const req = https.request({ hostname, path, method, headers: { 'user-agent': 'n8n-ngrok-prototype', ...headers } }, (res) => {
      let data = '';
      res.on('data', (c) => { data += c; });
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: data }));
    });
    req.on('upgrade', (res, socket) => { socket.destroy(); resolve({ status: res.statusCode, headers: res.headers, body: '' }); });
    req.on('error', reject);
    req.setTimeout(15_000, () => req.destroy(new Error('timeout')));
    if (body) req.write(body);
    req.end();
  });
}
