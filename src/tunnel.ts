// The ngrok side: open the endpoint and turn SDK errors into messages a user can act on.
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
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

export async function openTunnel(o: ForwardOptions): Promise<Listener> {
  const sdk = loadSdk();
  try {
    return await sdk.forward({
      addr: o.addr,
      authtoken: o.authtoken,
      domain: o.domain,
      traffic_policy: o.trafficPolicy,
      metadata: `n8n-ngrok/${o.version}`, // lets ngrok count adoption
      onStatusChange: o.onStatus,
      // Pooling stays off: a second agent on the same domain must fail loudly, not split webhook traffic.
    });
  } catch (e) {
    throw new Error(explain(e as Error & { errorCode?: string }, o.domain));
  }
}

function explain(e: Error & { errorCode?: string }, domain?: string): string {
  const code = e.errorCode ?? /ERR_NGROK_\d+/.exec(e.message)?.[0];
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
      return `The domain ${domain} isn't on your ngrok account. Add it at https://dashboard.ngrok.com/domains or omit --domain to use your free dev domain.`;
    case 'ERR_NGROK_320':
      return `The domain ${domain} belongs to another ngrok account.`;
    case 'ERR_NGROK_313':
      return `Choosing your own domain (${domain}) needs a paid ngrok plan. Upgrade at https://dashboard.ngrok.com/billing, or omit --domain to use your free dev domain.`;
    default:
      return `ngrok couldn't start the tunnel: ${e.message}`;
  }
}
