// Talking to the local n8n: readiness, owner check, version warning.

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

interface PublicSettings { userManagement?: { showSetupOnFirstLoad?: boolean } }

async function getSettings(base: string): Promise<PublicSettings | undefined> {
  try {
    const r = await fetch(`${base}/rest/settings`);
    if (!r.headers.get('content-type')?.includes('json')) return undefined; // still booting: SPA or "starting up" text
    const body = (await r.json()) as { data?: PublicSettings };
    return body.data;
  } catch {
    return undefined;
  }
}

/**
 * Ready means /rest/settings answers with JSON. /healthz (and briefly /healthz/readiness on 1.x)
 * report OK before the REST routes exist, so they are not enough.
 */
export async function waitUntilReady(base: string, isAlive: () => boolean, timeoutMs = 180_000): Promise<void> {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    if (!isAlive()) throw new Error('n8n exited before it was ready');
    if (await getSettings(base)) return;
    await sleep(1000);
  }
  throw new Error(`n8n was not ready after ${timeoutMs / 1000}s`);
}

/**
 * true: n8n has an owner. false: it doesn't, so whoever reaches it first becomes the owner.
 * undefined: we can't tell right now (n8n is down or restarting).
 */
export async function ownerState(base: string): Promise<boolean | undefined> {
  const show = (await getSettings(base))?.userManagement?.showSetupOnFirstLoad;
  return show === undefined ? undefined : !show;
}

export async function hasOwner(base: string): Promise<boolean> {
  return (await ownerState(base)) === true;
}

/**
 * Keeps checking for an owner after the tunnel is open, in case n8n is reset while we run
 * (`n8n user-management:reset`, or its data folder wiped). Calls onLost when n8n says it has none;
 * a down or restarting n8n doesn't count. n8n 1.x only notices a reset when it restarts (until then it
 * still refuses a new owner), so checking often matters most right after a restart.
 */
export function startOwnerWatch(base: string, onLost: () => Promise<void>, intervalMs = 5_000): () => void {
  let busy = false;
  const timer = setInterval(async () => {
    if (busy) return;
    busy = true;
    try {
      if ((await ownerState(base)) === false) await onLost();
    } catch { /* onLost reports its own problems */ }
    busy = false;
  }, intervalMs);
  timer.unref();
  return () => clearInterval(timer);
}

export async function waitForOwner(base: string, isAlive: () => boolean): Promise<void> {
  while (!(await hasOwner(base))) {
    if (!isAlive()) throw new Error('n8n exited while waiting for owner setup');
    await sleep(2000);
  }
}

/**
 * The first release on each release line that fixes every known n8n security issue an attacker can
 * use without logging in. Update this when n8n publishes a new one:
 * https://github.com/n8n-io/n8n/security/advisories
 *
 * Last reviewed 2026-12-15. Current floor: the OAuth callback padding oracle (advisory published
 * 2026-12-10), fixed in 2.50.9, 3.5.6 and 3.6.1, with no fix on 1.x. Earlier ones (Ni8mare,
 * CVE-2026-21858; WebSocket descriptor exhaustion) are fixed at or below these.
 */
const FIXED = ['2.50.9', '3.5.6', '3.6.1'];

const parse = (v: string) => v.split('.').slice(0, 3).map((n) => parseInt(n, 10) || 0) as [number, number, number];

function cmp(a: string, b: string): number {
  const pa = parse(a);
  const pb = parse(b);
  for (let i = 0; i < 3; i++) if (pa[i] !== pb[i]) return pa[i]! - pb[i]!;
  return 0;
}

/** The release to update to, or undefined if this version has every fix in FIXED. */
export function fixedVersionFor(version: string): string | undefined {
  const [major, minor] = parse(version);
  const lines = FIXED.filter((f) => parse(f)[0] === major).sort(cmp);
  if (!lines.length) {
    // An older major line with no fix gets the oldest fixed release; a newer major line is assumed fixed.
    return major < parse(FIXED[0]!)[0] ? FIXED[0] : undefined;
  }
  const sameMinor = lines.find((f) => parse(f)[1] === minor);
  if (sameMinor) return cmp(version, sameMinor) < 0 ? sameMinor : undefined;
  // A minor line newer than every fix was released after the fix.
  if (minor > parse(lines[lines.length - 1]!)[1]) return undefined;
  // An older minor line: point to the first fixed release after it.
  return lines.find((f) => parse(f)[1] > minor);
}

/** n8n before 2.30 only reads WEBHOOK_URL; later versions read N8N_WEBHOOK_URL and warn that WEBHOOK_URL is deprecated. */
export function needsLegacyWebhookUrl(version: string | undefined): boolean {
  return !version || !/^\d+\.\d+\.\d+/.test(version) || cmp(version, '2.30.0') < 0;
}

/**
 * Returns a warning message, or undefined if the version is fine or unknown. Never blocks.
 * howToUpdate, when given, is appended: the exact command for how this n8n was installed.
 */
export function versionWarning(version: string | undefined, howToUpdate?: string): string | undefined {
  if (!version || !/^\d+\.\d+\.\d+/.test(version)) return undefined;
  const fix = fixedVersionFor(version);
  if (!fix) return undefined;
  const sameMajor = parse(fix)[0] === parse(version)[0];
  const msg = sameMajor
    ? `n8n ${version} has known security issues that need no login. Update to ${fix} or later.`
    : `n8n ${version} has known security issues that need no login, with no fix on n8n ${parse(version)[0]}.x. Move to n8n ${fix} or later.`;
  return howToUpdate ? `${msg} ${howToUpdate}` : msg;
}
