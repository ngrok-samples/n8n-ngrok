#!/usr/bin/env node
// n8n-ngrok: one command to run n8n with a public ngrok URL for webhooks.
import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { parseArgs } from 'node:util';
import { resolveAuthtoken, readState, writeState, type Authtoken } from './config.js';
import {
  containerEnv, containerOnPort, containerRunning, containerVersion, dockerAvailable, imageOnDisk, imageVersion, killContainer, runN8n,
  stopContainer,
} from './docker.js';
import { fail, log, N8nOutput, warn } from './log.js';
import { hasOwner, needsLegacyWebhookUrl, startOwnerWatch, versionWarning, waitForOwner, waitUntilReady } from './n8n.js';
import { keepAwake, startWatchdog } from './supervise.js';
import { closeAll, loadTrafficPolicy, openTunnel, resolveTrafficPolicy, type Listener } from './tunnel.js';
import { writeCompose } from './compose.js';
import { askHidden, saveAuthtoken } from './prompt.js';
import { killNative, nativeN8nVersion, portInUse, runNative, stopNative } from './native.js';
import net from 'node:net';
import type { ChildProcess } from 'node:child_process';

const VERSION = (JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as { version: string }).version;
const CONTAINER = 'n8n-ngrok';

const HELP = `n8n-ngrok ${VERSION}: run n8n with a public ngrok URL for webhooks

Usage: n8n-ngrok [options]
       n8n-ngrok compose [--dir <folder>]

Modes:
  (default)                  Start n8n in Docker with the ngrok URL set, then open the tunnel
  --tunnel-only              Don't start n8n: open a tunnel to an n8n that's already running
  compose                    Write an always-on docker-compose.yml + .env (n8n and the tunnel,
                             restarted automatically, survives reboots)

Options:
  --domain <domain>          ngrok domain to use, remembered for next time (or set NGROK_DOMAIN).
                             Default: your account's free dev domain
  --traffic-policy <policy>  Attach an ngrok traffic policy: a YAML or JSON file, or a built-in one:
                             webhooks-only (keeps the editor off the internet)
  --authtoken <token>        ngrok authtoken (default: NGROK_AUTHTOKEN, then the ngrok CLI's config)
  --port <port>              n8n's local port (default: 5678)
  --host <host>              With --tunnel-only: where n8n runs (default: localhost)
  --runtime <docker|native>  How to run n8n (default: docker). native runs the n8n on your PATH
                             (npm install -g n8n), with your usual ~/.n8n data. n8n 3.x is Docker-only.
  --volume <name>            Docker volume for n8n data (default: n8n-ngrok-data)
  --n8n-version <tag>        n8n image tag (default: latest; uses the image on disk if present)
  --env-file <file>          Extra n8n settings to pass to the container (timezone, database, ...)
  --keep-awake               macOS: stop the Mac from idle-sleeping while running
  --verbose                  Show n8n's own logs (hidden by default, and shown if n8n fails)
  --wait <seconds>           With --tunnel-only: how long to wait for n8n to come up (default: 10)
  --n8n-configured           With --tunnel-only: n8n already has the ngrok URL set; skip the hint
  --local-url <url>          With --tunnel-only: the editor address to show users, if different from
                             --host/--port (e.g. http://localhost:5678 when n8n runs in Docker)

In the ghcr.io/ngrok-samples/n8n-ngrok image, the defaults are --tunnel-only --host n8n --wait 600
--n8n-configured --local-url http://localhost:<port>.
  --dir <folder>             With compose: where to write the files (default: current folder)
  -h, --help                 Show this help
  -v, --version              Show version
`;

const { values: args, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    'tunnel-only': { type: 'boolean' },
    domain: { type: 'string' },
    'traffic-policy': { type: 'string' },
    authtoken: { type: 'string' },
    port: { type: 'string', default: '5678' },
    host: { type: 'string' },
    volume: { type: 'string', default: 'n8n-ngrok-data' },
    'n8n-version': { type: 'string', default: 'latest' },
    runtime: { type: 'string', default: 'docker' },
    'env-file': { type: 'string' },
    'keep-awake': { type: 'boolean' },
    verbose: { type: 'boolean' },
    wait: { type: 'string' },
    'n8n-configured': { type: 'boolean' },
    'local-url': { type: 'string' },
    dir: { type: 'string', default: '.' },
    help: { type: 'boolean', short: 'h' },
    version: { type: 'boolean', short: 'v' },
  },
});

// The published image is the tunnel container for Docker Compose. The only mode that works there is tunnel-only,
// next to an n8n service that Compose already gives the ngrok URL. Default to that, so a Compose file needs no
// `command:` at all, and one that adds a flag (such as --traffic-policy) doesn't have to repeat the rest.
// Flags passed explicitly still win.
const IN_IMAGE = process.env.N8N_NGROK_CONTAINER === '1';
if (IN_IMAGE) {
  args['tunnel-only'] ??= true;
  args.host ??= 'n8n';
  args.wait ??= '600';
  args['n8n-configured'] ??= true;
  args['local-url'] ??= `http://localhost:${args.port}`;
}
args.host ??= 'localhost';
args.wait ??= '10';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Shared state for the running session. */
interface Session {
  auth: Authtoken;
  domain?: string;
  addr: string | number;
  trafficPolicy?: string;
  listener?: Listener;
  stopping: boolean;
  /** True while the tunnel is closed because n8n lost its owner (see goPublic). */
  gated?: boolean;
}

/** How often the watchdog checks the public URL. Tests shorten it. */
const CHECK_MS = Number(process.env.N8N_NGROK_CHECK_MS) || 60_000;
/**
 * How often we recheck that n8n still has an owner. It's a request to the local n8n, so it's cheap,
 * and it keeps the window short after an n8n restart that comes back without an owner.
 */
const OWNER_CHECK_MS = 5_000;

/** A local port nothing listens on, for the probe tunnel. */
function unusedPort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = net.createServer().listen(0, '127.0.0.1', () => {
      const { port } = srv.address() as net.AddressInfo;
      srv.close(() => resolve(port));
    });
    srv.on('error', reject);
  });
}

/**
 * Ctrl+C or SIGTERM runs shutdown. A second one quits right away: force() stops n8n without waiting.
 */
function onStopSignal(s: Session, shutdown: () => Promise<void>, force: () => void = () => {}) {
  const handler = () => {
    if (!s.stopping) { void shutdown(); return; }
    warn('Stopping now.');
    force();
    process.exit(130);
  };
  process.on('SIGINT', handler);
  process.on('SIGTERM', handler);
}

/**
 * Open the tunnel just long enough to learn the public URL, then close it.
 * n8n needs the URL at startup, but nothing should be public until an owner exists, so the probe
 * points at a port where nothing listens, never at n8n: n8n may be running already, without an owner.
 * It carries the traffic policy too, so ngrok rejects a broken policy now, before n8n starts.
 */
async function learnPublicUrl(s: Session): Promise<string> {
  const addr = `127.0.0.1:${await unusedPort()}`;
  const probe = await openTunnel({
    addr, authtoken: s.auth.token, domain: s.domain, trafficPolicy: s.trafficPolicy, version: VERSION,
  }, log);
  const url = probe.url()!;
  await probe.close();
  const state = readState();
  if (state.lastUrl && state.lastUrl !== url) {
    warn(`Your public URL changed from ${state.lastUrl} to ${url}.`);
    warn('Webhooks registered with the old URL (e.g. GitHub, Stripe) may need updating.');
  }
  writeState({ ...state, lastUrl: url, lastDomain: s.domain ?? state.lastDomain });
  return url;
}

/** Never put an unclaimed instance on the internet. */
async function ownerGate(local: string, isAlive: () => boolean, shown = local) {
  if (await hasOwner(local)) return;
  warn('n8n has no owner account yet. Whoever reaches a new instance first becomes its owner.');
  warn(`Create yours at ${shown}, then the public URL opens automatically.`);
  await waitForOwner(local, isAlive);
  log('Owner account found.');
}

/**
 * Opens the tunnel, then keeps it healthy: reconnects it if it dies silently, and takes it offline
 * again if n8n loses its owner while running, until a new owner is created at `shown`.
 */
async function goPublic(s: Session, local: string, shown: string): Promise<() => void> {
  const open = () => openTunnel({
    addr: s.addr, authtoken: s.auth.token, domain: s.domain, trafficPolicy: s.trafficPolicy, version: VERSION,
    onStatus: (st) => { if (!s.stopping && !s.gated) (st === 'connected' ? log : warn)(`ngrok ${st}`); },
  }, log);
  s.listener = await open();
  const stopWatchdog = startWatchdog(s.listener.url()!, async () => {
    if (s.gated || s.stopping) return; // the owner check closed it on purpose
    await s.listener?.close().catch(() => {});
    s.listener = await open();
  }, CHECK_MS, () => Boolean(s.gated) || s.stopping);
  const stopOwnerWatch = startOwnerWatch(local, async () => {
    if (s.stopping) return;
    s.gated = true;
    warn('n8n has no owner account anymore (it was reset). Took the public URL offline so nobody else can claim it.');
    warn(`Create a new owner at ${shown}, then the public URL opens again.`);
    await s.listener?.close().catch(() => {});
    s.listener = undefined;
    try {
      await waitForOwner(local, () => !s.stopping);
      s.listener = await open();
      log('Owner account found. The public URL is back online.');
    } catch (e) {
      if (!s.stopping) fail((e as Error).message);
    } finally {
      s.gated = false;
    }
  }, OWNER_CHECK_MS);
  return () => { stopWatchdog(); stopOwnerWatch(); };
}

function envLines(url: string) {
  return [`N8N_WEBHOOK_URL=${url}/`, `WEBHOOK_URL=${url}/`, 'N8N_PROXY_HOPS=1'];
}

// ---------------------------------------------------------------- default mode: we run n8n

async function runManaged(s: Session, port: number): Promise<number> {
  const local = `http://localhost:${port}`;
  const image = `docker.n8n.io/n8nio/n8n:${args['n8n-version']}`;
  const runtime = args.runtime;
  if (runtime !== 'docker' && runtime !== 'native') { fail(`Unknown --runtime ${runtime}. Use docker or native.`); return 1; }
  if (args['env-file'] && !existsSync(args['env-file'])) { fail(`--env-file not found: ${args['env-file']}`); return 1; }

  let version: string | undefined;
  if (runtime === 'docker') {
    if (!dockerAvailable()) {
      const native = nativeN8nVersion();
      fail('Docker is not running. Start Docker and rerun.');
      if (native) fail(`You also have n8n ${native} installed; to use it instead, rerun with --runtime native.`);
      return 1;
    }
    if (containerRunning(CONTAINER)) {
      fail('n8n-ngrok is already running. New webhooks are new workflows on the same URL; no need to run it twice.');
      return 1;
    }
    version = imageVersion(image);
  } else {
    version = nativeN8nVersion();
    if (!version) {
      fail("Couldn't find n8n on your PATH. Install it with `npm install -g n8n@2`, or use Docker (the default).");
      fail('n8n 3.x is only published as a Docker image.');
      return 1;
    }
    if (args.volume !== 'n8n-ngrok-data') warn('--volume only applies to Docker; native n8n uses your ~/.n8n folder.');
    if (args['n8n-version'] !== 'latest') warn('--n8n-version only applies to Docker; using the installed n8n.');
  }
  if (await portInUse(port)) {
    fail(`Port ${port} is already in use. Is n8n already running? Attach to it with --tunnel-only, or pick another --port.`);
    return 1;
  }
  const howToUpdate = runtime === 'native' ? 'Run: npm install -g n8n@latest'
    : args['n8n-version'] === 'latest' ? `Run: docker pull ${image}`
    : 'Pass a newer --n8n-version.';
  const vWarn = versionWarning(version, howToUpdate);
  if (vWarn) warn(vWarn);

  const url = await learnPublicUrl(s);
  const env: Record<string, string> = { N8N_WEBHOOK_URL: `${url}/`, N8N_PROXY_HOPS: '1' };
  // Older n8n only reads WEBHOOK_URL; newer n8n logs a deprecation notice for it, so only set it when needed.
  if (needsLegacyWebhookUrl(version)) env.WEBHOOK_URL = `${url}/`;
  let child: ChildProcess | undefined;
  const n8nOut = new N8nOutput(Boolean(args.verbose));
  const start = () => {
    child = runtime === 'docker'
      ? runN8n({ image, container: CONTAINER, volume: args.volume!, port, envFile: args['env-file'], env })
      : runNative({ port, envFile: args['env-file'], env });
    n8nOut.pipe(child.stdout!);
    n8nOut.pipe(child.stderr!);
    const c = child;
    const state = { alive: true, exited: new Promise<number>((r) => c.on('exit', (code) => { state.alive = false; r(code ?? 1); })) };
    return state;
  };
  const stopN8n = async () => {
    if (runtime === 'docker') await stopContainer(CONTAINER);
    else if (child) await stopNative(child);
  };
  const killN8n = () => {
    if (runtime === 'docker') killContainer(CONTAINER);
    else if (child) killNative(child);
  };

  if (runtime === 'docker' && !imageOnDisk(image)) log(`Downloading ${image} (first run only, this can take a few minutes)...`);
  log(runtime === 'docker' ? `Starting n8n (${image})...` : `Starting n8n ${version} (native, data in your ~/.n8n)...`);
  let n8n = start();
  let stopWatchdog = () => {};
  const shutdown = async () => {
    if (s.stopping) return;
    s.stopping = true;
    log('Stopping...');
    stopWatchdog();
    await s.listener?.close().catch(() => {});
    await closeAll();
    await stopN8n();
  };
  onStopSignal(s, shutdown, killN8n);

  try {
    await waitUntilReady(local, () => n8n.alive);
    log(`n8n is running at ${local}.`);
    await ownerGate(local, () => n8n.alive);
    stopWatchdog = await goPublic(s, local, local);
  } catch (e) {
    // Ctrl+C during startup stops n8n, which ends up here: that's a normal stop, not an error.
    const stoppedByUser = s.stopping;
    if (!stoppedByUser) { n8nOut.showRecent('n8n did not start.'); fail((e as Error).message); }
    await shutdown();
    await n8n.exited;
    if (stoppedByUser) { log('Stopped.'); return 0; }
    return 1;
  }
  banner(url, local, Boolean(s.trafficPolicy));

  // If n8n crashes, restart it and keep the tunnel up. Give up after 5 crashes in 10 minutes.
  const crashes: number[] = [];
  for (;;) {
    const code = await n8n.exited;
    if (s.stopping) break;
    const now = Date.now();
    crashes.push(now);
    while (crashes.length && now - crashes[0]! > 10 * 60_000) crashes.shift();
    n8nOut.showRecent(`n8n exited (code ${code}).`);
    if (crashes.length > 5) {
      fail(`n8n keeps exiting (code ${code}); giving up. Rerun with --verbose to see all of n8n's logs.`);
      await shutdown();
      return code || 1;
    }
    warn(`n8n exited unexpectedly (code ${code}). Restarting it; the public URL stays up.`);
    await sleep(2000 * crashes.length);
    if (s.stopping) break;
    n8n = start();
    try { await waitUntilReady(local, () => n8n.alive); log('n8n is back.'); } catch { /* loop handles the next exit */ }
  }
  exitMessage();
  return 0;
}

// ---------------------------------------------------------------- --tunnel-only: user runs n8n

async function runTunnelOnly(s: Session, host: string, port: number): Promise<number> {
  const local = `http://${host}:${port}`;
  const waitMs = Number(args.wait) * 1000;
  if (waitMs > 10_000) log(`Waiting up to ${args.wait}s for n8n at ${local}...`);
  try {
    await waitUntilReady(local, () => true, waitMs);
  } catch {
    fail(`No n8n found at ${local}. Start n8n first, or point to it with --host / --port.`);
    return 1;
  }

  const url = await learnPublicUrl(s);

  // If n8n runs in Docker on this machine, we can check its settings and version.
  const container = host === 'localhost' || host === '127.0.0.1' ? containerOnPort(port) : undefined;
  if (container) {
    const vWarn = versionWarning(containerVersion(container));
    if (vWarn) warn(vWarn);
  }
  const env = container ? containerEnv(container) : undefined;
  const configured = env && (env.N8N_WEBHOOK_URL ?? env.WEBHOOK_URL)?.replace(/\/$/, '');
  if (args['n8n-configured']) {
    // e.g. the Compose setup, which sets the URL itself. n8n doesn't expose its webhook URL without a login, and
    // we can't inspect its container from inside ours, so just say what it needs.
    log(`n8n needs N8N_WEBHOOK_URL=${url}/ in its environment. The Compose setup sets it.`);
  } else if (configured === url) {
    log(`n8n (container ${container}) is already using ${url}.`);
  } else {
    const lines = envLines(url).map((l) => `    ${l}`).join('\n');
    const why = configured ? `n8n is set to ${configured}, not your ngrok URL.`
      : env ? `n8n (container ${container}) isn't using your ngrok URL yet.`
      : "n8n needs your ngrok URL in its settings, or it keeps showing and registering localhost webhook URLs.";
    warn(why);
    console.error(`\n  Add these to n8n's environment (docker-compose.yml, .env, ...) and restart n8n once:\n\n${lines}\n\n  Your URL is permanent, so this is a one-time change.\n`);
  }

  const shown = args['local-url'] ?? local;
  await ownerGate(local, () => true, shown);

  let stopWatchdog = () => {};
  // Nothing else holds the event loop open in this mode: the SDK's listener doesn't (ngrok-javascript #159),
  // and there's no child process. Without this, Node exits right after the banner and takes the tunnel with it.
  const keepAlive = setInterval(() => {}, 1 << 30);
  const done = new Promise<void>((resolve) => {
    const shutdown = async () => {
      if (s.stopping) return;
      s.stopping = true;
      log('Stopping...');
      clearInterval(keepAlive);
      stopWatchdog();
      await s.listener?.close().catch(() => {});
      await closeAll();
      resolve();
    };
    onStopSignal(s, shutdown);
  });
  try {
    stopWatchdog = await goPublic(s, local, shown);
  } catch (e) {
    fail((e as Error).message);
    return 1;
  }
  banner(url, shown, Boolean(s.trafficPolicy));
  await done;
  exitMessage();
  return 0;
}

// ---------------------------------------------------------------- shared output

function banner(url: string, local: string, hasPolicy: boolean) {
  console.error([
    '',
    `  Public URL:  ${url}`,
    `  Webhooks:    ${url}/webhook/...`,
    `  Editor:      ${url}`,
    `               Use this URL to connect accounts (Google, Slack, Microsoft, ...).`,
    `               ${local} also works, but account sign-ins fail from there.`,
    // n8n only accepts an OAuth callback from a browser logged in on the callback's address,
    // and the callback always goes to the public URL.
    ...(hasPolicy
      ? ['               If your traffic policy blocks the public editor, connect accounts before attaching it.']
      : []),
    '',
    '  Secure your instance (recommended):',
    '    1. Turn on two-factor login in n8n (Settings > Personal)',
    '    2. Add authentication to your Webhook and MCP trigger nodes',
    hasPolicy ? '    3. Traffic policy attached ✓' : '    3. Attach a traffic policy: --traffic-policy webhooks-only',
    '    4. Keep n8n updated',
    '',
    ...(process.stdin.isTTY ? ['  Ctrl+C to stop', ''] : []),
  ].join('\n'));
}

function exitMessage() {
  log('Stopped. Webhooks will fail while n8n-ngrok is not running.');
  log('For an always-on setup that survives reboots, run: n8n-ngrok compose');
}

// ---------------------------------------------------------------- compose: always-on setup

async function writeComposeSetup(auth: Authtoken, domain: string | undefined): Promise<number> {
  // The compose file needs the domain spelled out; learn the dev domain by opening the tunnel briefly.
  const s: Session = { auth, domain, stopping: false, addr: Number(args.port) };
  const url = await learnPublicUrl(s);
  await closeAll();
  const host = new URL(url).host;
  const image = `docker.n8n.io/n8nio/n8n:${args['n8n-version']}`;
  try {
    const files = writeCompose(args.dir!, auth.token, host, image, VERSION);
    log(`Wrote ${files.join(' and ')}`);
  } catch (e) {
    fail((e as Error).message);
    return 1;
  }
  console.error([
    '',
    `  Public URL: ${url}`,
    '',
    '  Next:',
    `    cd ${args.dir}`,
    '    docker compose up -d',
    '    docker compose logs -f ngrok      # first run: create your n8n owner at http://localhost:5678',
    '',
    '  n8n and the tunnel now restart automatically, including after a reboot.',
    "  Don't run plain n8n-ngrok with the same domain at the same time; they'd compete for it.",
    '',
  ].join('\n'));
  return 0;
}

// ---------------------------------------------------------------- entry

/** Interactive first run: ask for the token once and save it to the ngrok CLI's config. */
async function firstRunAuthtoken(): Promise<Authtoken | undefined> {
  log('No ngrok authtoken found. This is a one-time setup.');
  log('Get yours (free) at https://dashboard.ngrok.com/get-started/your-authtoken');
  const token = await askHidden('  Paste your authtoken (input hidden): ');
  if (!token) return undefined;
  if (!/^[A-Za-z0-9_]{20,}$/.test(token)) { fail("That doesn't look like an ngrok authtoken."); return undefined; }
  const file = saveAuthtoken(token);
  log(`Saved to ${file} (the ngrok CLI uses this file too).`);
  return { token, source: file };
}

/** --domain, then NGROK_DOMAIN, then the domain chosen last time. Always says which, so nothing changes silently. */
function resolveDomain(): string | undefined {
  const clean = (d: string) => d.replace(/^https?:\/\//, '').replace(/\/.*$/, '');
  if (args.domain) { log(`Using domain ${clean(args.domain)} (--domain; remembered for next time)`); return clean(args.domain); }
  if (process.env.NGROK_DOMAIN) { log(`Using domain ${clean(process.env.NGROK_DOMAIN)} (NGROK_DOMAIN)`); return clean(process.env.NGROK_DOMAIN); }
  const last = readState().lastDomain;
  if (last) { log(`Using domain ${last} from your last run (pass --domain to change it)`); return last; }
  return undefined; // the account's dev domain
}

async function main(): Promise<number> {
  if (args.help) { process.stdout.write(HELP); return 0; }
  if (args.version) { process.stdout.write(`${VERSION}\n`); return 0; }

  const port = Number(args.port);
  if (!Number.isInteger(port) || port < 1 || port > 65535) { fail(`Invalid --port: ${args.port}`); return 1; }

  let auth = resolveAuthtoken(args.authtoken);
  if (!auth && process.stdin.isTTY) auth = await firstRunAuthtoken();
  if (!auth) {
    fail('No ngrok authtoken found. Get one at https://dashboard.ngrok.com/get-started/your-authtoken');
    fail('Then run with NGROK_AUTHTOKEN=<token>, or `ngrok config add-authtoken <token>` once.');
    return 1;
  }
  log(`Using authtoken from ${auth.source.replace(homedir(), '~')}`);
  let trafficPolicy: string | undefined;
  if (args['traffic-policy']) {
    const policy = resolveTrafficPolicy(args['traffic-policy']);
    trafficPolicy = loadTrafficPolicy(policy.file);
    log(`Using traffic policy ${policy.builtin ? `${policy.builtin} (built in)` : policy.file}`);
  }
  if (args['keep-awake']) keepAwake();

  const domain = resolveDomain();

  if (positionals[0] === 'compose') return writeComposeSetup(auth, domain);
  if (positionals.length) { fail(`Unknown command: ${positionals.join(' ')}. Run n8n-ngrok --help.`); return 1; }

  const tunnelOnly = Boolean(args['tunnel-only']);
  const session: Session = { auth, domain, trafficPolicy, stopping: false, addr: tunnelOnly ? `${args.host}:${port}` : port };
  return tunnelOnly ? runTunnelOnly(session, args.host!, port) : runManaged(session, port);
}

main().then((code) => process.exit(code), (e) => { fail((e as Error).message); process.exit(1); });
