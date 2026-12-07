#!/usr/bin/env node
// n8n-ngrok: one command to run n8n with a public ngrok URL for webhooks.
import { readFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { resolveAuthtoken, readState, writeState } from './config.js';
import { containerRunning, dockerAvailable, imageVersion, runN8n, stopContainer } from './docker.js';
import { fail, log, pipeWithPrefix, warn } from './log.js';
import { hasOwner, versionWarning, waitForOwner, waitUntilReady } from './n8n.js';
import { loadTrafficPolicy, openTunnel, type Listener } from './tunnel.js';

const VERSION = (JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as { version: string }).version;

const HELP = `n8n-ngrok ${VERSION}: run n8n with a public ngrok URL for webhooks

Usage: n8n-ngrok [options]

  --domain <domain>          Custom ngrok domain (default: your account's free dev domain)
  --traffic-policy <file>    Attach an ngrok traffic policy (YAML or JSON), e.g. policies/webhooks-only.yml
  --authtoken <token>        ngrok authtoken (default: NGROK_AUTHTOKEN, then the ngrok CLI's config)
  --port <port>              Local port for n8n (default: 5678)
  --volume <name>            Docker volume for n8n data (default: n8n-ngrok-data)
  --n8n-version <tag>        n8n image tag (default: latest; uses the image on disk if present)
  -h, --help                 Show this help
  -v, --version              Show version
`;

const { values: args } = parseArgs({
  options: {
    domain: { type: 'string' },
    'traffic-policy': { type: 'string' },
    authtoken: { type: 'string' },
    port: { type: 'string', default: '5678' },
    volume: { type: 'string', default: 'n8n-ngrok-data' },
    'n8n-version': { type: 'string', default: 'latest' },
    help: { type: 'boolean', short: 'h' },
    version: { type: 'boolean', short: 'v' },
  },
});

const CONTAINER = 'n8n-ngrok';

async function main(): Promise<number> {
  if (args.help) { process.stdout.write(HELP); return 0; }
  if (args.version) { process.stdout.write(`${VERSION}\n`); return 0; }

  // --- Preflight: nothing is public yet ---
  const port = Number(args.port);
  const local = `http://localhost:${port}`;
  const image = `docker.n8n.io/n8nio/n8n:${args['n8n-version']}`;

  const auth = resolveAuthtoken(args.authtoken);
  if (!auth) {
    fail('No ngrok authtoken found. Get one at https://dashboard.ngrok.com/get-started/your-authtoken');
    fail('Then run with NGROK_AUTHTOKEN=<token>, or `ngrok config add-authtoken <token>` once.');
    return 1;
  }
  if (!dockerAvailable()) { fail('Docker is not running. Start Docker and rerun.'); return 1; }
  if (containerRunning(CONTAINER)) {
    fail('n8n-ngrok is already running. New webhooks are new workflows on the same URL; no need to run it twice.');
    return 1;
  }
  const trafficPolicy = args['traffic-policy'] ? loadTrafficPolicy(args['traffic-policy']) : undefined;

  const vWarn = versionWarning(imageVersion(image));
  if (vWarn) warn(vWarn);

  // --- 1. Learn the public URL. n8n needs it at startup, but the tunnel must stay closed until an owner exists. ---
  log(`Using authtoken from ${auth.source}`);
  const probe = await openTunnel({ port, authtoken: auth.token, domain: args.domain, version: VERSION });
  const url = probe.url()!;
  await probe.close();

  const { lastUrl } = readState();
  if (lastUrl && lastUrl !== url) {
    warn(`Your public URL changed from ${lastUrl} to ${url}.`);
    warn('Webhooks registered with the old URL (e.g. GitHub, Stripe) may need updating.');
  }
  writeState({ lastUrl: url });

  // --- 2. Start n8n bound to localhost only, with the public URL baked in ---
  log(`Starting n8n (${image})`);
  const n8n = runN8n({
    image, container: CONTAINER, volume: args.volume!, port,
    env: { N8N_WEBHOOK_URL: `${url}/`, WEBHOOK_URL: `${url}/`, N8N_PROXY_HOPS: '1' },
  });
  let alive = true;
  pipeWithPrefix(n8n.stdout!);
  pipeWithPrefix(n8n.stderr!);
  const exited = new Promise<number>((resolve) => n8n.on('exit', (code) => { alive = false; resolve(code ?? 1); }));

  let listener: Listener | undefined;
  let stopping = false;
  const shutdown = async () => {
    if (stopping) return;
    stopping = true;
    log('Stopping...');
    await listener?.close().catch(() => {});
    stopContainer(CONTAINER);
  };
  process.on('SIGINT', () => void shutdown());
  process.on('SIGTERM', () => void shutdown());

  try {
    await waitUntilReady(local, () => alive);

    // --- 3. Owner check: never put an unclaimed instance on the internet ---
    if (!(await hasOwner(local))) {
      warn('n8n has no owner account yet. Whoever reaches a new instance first becomes its owner.');
      warn(`Create yours at ${local}, then the public URL opens automatically. (Ctrl+C to quit)`);
      await waitForOwner(local, () => alive);
      log('Owner account found.');
    }

    // --- 4. Go public ---
    listener = await openTunnel({
      port, authtoken: auth.token, domain: args.domain, trafficPolicy, version: VERSION,
      onStatus: (s) => { if (!stopping) (s === 'connected' ? log : warn)(`ngrok ${s}`); },
    });
  } catch (e) {
    fail((e as Error).message);
    await shutdown();
    await exited;
    return 1;
  }

  banner(url, local, Boolean(trafficPolicy));
  const code = await exited;
  await shutdown();
  log('Stopped. Webhooks will fail while n8n-ngrok is not running.');
  log('For an always-on setup, see the Docker Compose guide in the README.');
  return stopping ? 0 : code;
}

function banner(url: string, local: string, hasPolicy: boolean) {
  const lines = [
    '',
    `  Public URL:  ${url}`,
    `  Webhooks:    ${url}/webhook/...`,
    `  Editor:      ${local}  (also reachable at the public URL, behind n8n's login)`,
    '',
    '  Secure your instance (recommended):',
    '    1. Turn on two-factor login in n8n (Settings > Personal)',
    '    2. Add authentication to your Webhook and MCP trigger nodes',
    hasPolicy
      ? '    3. Traffic policy attached ✓'
      : '    3. Attach a traffic policy: --traffic-policy policies/webhooks-only.yml',
    '    4. Keep n8n updated',
    '',
    '  Ctrl+C to stop',
    '',
  ];
  console.error(lines.join('\n'));
}

main().then((code) => process.exit(code), (e) => { fail((e as Error).message); process.exit(1); });
