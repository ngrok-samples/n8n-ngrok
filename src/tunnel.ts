// The ngrok side: open the endpoint and turn SDK errors into messages a user can act on.
import { existsSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { basename } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse as parseYaml } from 'yaml';
import type * as NgrokModule from '@ngrok/ngrok';

type Ngrok = typeof NgrokModule;
export type Listener = Awaited<ReturnType<Ngrok['forward']>>;

let ngrok: Ngrok | undefined;

/** Load the native SDK lazily so a missing platform binary gives a clear message instead of a stack trace. */
export function loadSdk(): Ngrok {
  if (ngrok) return ngrok;
  try {
    ngrok = createRequire(import.meta.url)('@ngrok/ngrok') as Ngrok;
    return ngrok;
  } catch (e) {
    throw new Error(
      `Couldn't load ngrok's native module for ${process.platform}-${process.arch}.\n` +
      `  This usually means optional dependencies were skipped (npm --omit=optional or omit=optional in .npmrc).\n` +
      `  Reinstall without that setting.${process.platform === 'win32' ? ' On Windows, also install the Microsoft Visual C++ Redistributable.' : ''}\n` +
      `  (${(e as Error).message.split('\n')[0]})`);
  }
}

/** The example policies that ship with the package (policies/ next to dist/). */
const BUILTIN_POLICIES = ['webhooks-only'];

/**
 * A policy file path, or the name of a built-in policy (`webhooks-only`). npx users don't have the
 * repo's policies/ folder, so `--traffic-policy webhooks-only` uses the copy inside the package.
 * A path ending in a built-in's file name (e.g. `policies/webhooks-only.yml`) falls back to it too.
 */
export function resolveTrafficPolicy(arg: string): { file: string; builtin?: string } {
  if (existsSync(arg)) return { file: arg };
  const name = basename(arg).replace(/\.ya?ml$/, '');
  if (BUILTIN_POLICIES.includes(name)) {
    return { file: fileURLToPath(new URL(`../policies/${name}.yml`, import.meta.url)), builtin: name };
  }
  throw new Error(`Traffic policy file not found: ${arg}. Built-in policies: ${BUILTIN_POLICIES.join(', ')}.`);
}

/** The SDK takes the policy as a JSON string; accept YAML or JSON files. */
export function loadTrafficPolicy(file: string): string {
  return JSON.stringify(parseYaml(readFileSync(file, 'utf8')));
}

export interface ForwardOptions {
  addr: string | number;
  authtoken: string;
  domain?: string;
  trafficPolicy?: string;
  version: string;
  onStatus?: (status: string) => void;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * After a previous run exits, ngrok can keep its endpoint online for a few seconds, so an immediate
 * rerun gets ERR_NGROK_334. Retry briefly before treating it as a real conflict.
 */
export async function openTunnel(o: ForwardOptions, log?: (msg: string) => void): Promise<Listener> {
  const deadline = Date.now() + 20_000;
  let told = false;
  for (;;) {
    try {
      return await forwardOnce(o);
    } catch (e) {
      const code = (e as { errorCode?: string }).errorCode ?? /ERR_NGROK_\d+/.exec((e as Error).message)?.[0];
      if (code !== 'ERR_NGROK_334' || Date.now() > deadline) throw new Error(explain(e as Error & { errorCode?: string }, o.domain));
      if (!told) { log?.('Waiting for your previous session to release the domain...'); told = true; }
      await sleep(2000);
    }
  }
}

/** Every ngrok session this process opened, so exit can close them all. */
const sessions = new Set<{ close(): Promise<void> }>();

/** End every ngrok session on exit so the domain is released right away for the next run. */
export async function closeAll(): Promise<void> {
  await Promise.all([...sessions].map((sess) => sess.close().catch(() => {})));
  sessions.clear();
  if (ngrok) await ngrok.kill().catch(() => {});
}

async function forwardOnce(o: ForwardOptions): Promise<Listener> {
  const sdk = loadSdk();
  // The session builder, unlike forward(), can set clientInfo. It puts "n8n-ngrok/<version>" first in the
  // session's user agent, which is how ngrok's usage data attributes SDK sessions to a product.
  const session = await new sdk.SessionBuilder()
    .authtoken(o.authtoken)
    .clientInfo('n8n-ngrok', o.version)
    .handleDisconnection(() => { o.onStatus?.('closed'); return true; }) // true: keep reconnecting
    .connect();
  sessions.add(session);
  try {
    const endpoint = session.httpEndpoint().metadata(`n8n-ngrok/${o.version}`);
    if (o.domain) endpoint.domain(o.domain);
    if (o.trafficPolicy) endpoint.trafficPolicy(o.trafficPolicy);
    // Pooling stays off: a second agent on the same domain must fail loudly, not split webhook traffic.
    const addr = typeof o.addr === 'number' ? `localhost:${o.addr}` : o.addr;
    const listener = await endpoint.listenAndForward(`http://${addr}`);
    // One session per tunnel: closing the tunnel (watchdog reconnect, owner gate) closes its session too.
    const closeListener = listener.close.bind(listener);
    listener.close = async () => {
      await closeListener().catch(() => {});
      await session.close().catch(() => {});
      sessions.delete(session);
    };
    return listener;
  } catch (e) {
    await session.close().catch(() => {});
    sessions.delete(session);
    throw e;
  }
}

function explain(e: Error & { errorCode?: string }, domain?: string): string {
  const code = e.errorCode ?? /ERR_NGROK_\d+/.exec(e.message)?.[0];
  // ngrok validates the traffic policy when the tunnel opens: 22xx for actions and expressions, 9026 for its structure.
  if (code && (/^ERR_NGROK_22\d\d$/.test(code) || code === 'ERR_NGROK_9026')) {
    const detail = e.message.split('\n')[0]!.replace(/^failed to start listener:\s*/, '').replace(/\s*error_code: \S+$/, '');
    return `ngrok rejected your traffic policy: ${detail} (${code}). Check the file passed to --traffic-policy.`;
  }
  switch (code) {
    case 'ERR_NGROK_4018':
    case 'ERR_NGROK_105':
    case 'ERR_NGROK_107':
      return 'Your ngrok authtoken is missing or invalid. Get one at https://dashboard.ngrok.com/get-started/your-authtoken';
    case 'ERR_NGROK_300':
      return 'Your ngrok authtoken was revoked. Create a new one at https://dashboard.ngrok.com/get-started/your-authtoken';
    case 'ERR_NGROK_334':
      return `Another ngrok agent is already serving ${domain ?? 'your dev domain'}. This is usually an \`ngrok http\` or another n8n-ngrok you started earlier (maybe on another machine with the same ngrok account). Stop it and rerun.`;
    case 'ERR_NGROK_108':
      return 'Your ngrok account has reached its limit of simultaneous agents. Stop another agent and rerun.';
    case 'ERR_NGROK_319':
      return `The domain ${domain} isn't on your ngrok account. Add it at https://dashboard.ngrok.com/domains, or switch to your free dev domain with --domain <your dev domain> (listed at https://dashboard.ngrok.com/domains).`;
    case 'ERR_NGROK_320':
      return `The domain ${domain} belongs to another ngrok account.`;
    case 'ERR_NGROK_313':
      return `Choosing your own domain (${domain}) needs a paid ngrok plan. Upgrade at https://dashboard.ngrok.com/billing, or switch to your free dev domain with --domain <your dev domain> (listed at https://dashboard.ngrok.com/domains).`;
    default:
      return `ngrok couldn't start the tunnel: ${e.message}`;
  }
}
