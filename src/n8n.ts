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

/** Lowest patched release per major line for known unauthenticated critical bugs (Ni8mare, CVE-2026-21858). */
const MIN_SAFE: Record<number, string> = { 1: '1.123.102', 2: '2.50.2', 3: '3.4.1' };

function cmp(a: string, b: string): number {
  const pa = a.split('.').map(Number);
  const pb = b.split('.').map(Number);
  for (let i = 0; i < 3; i++) if ((pa[i] ?? 0) !== (pb[i] ?? 0)) return (pa[i] ?? 0) - (pb[i] ?? 0);
  return 0;
}

/** Returns a warning message, or undefined if the version is fine or unknown. Never blocks. */
export function versionWarning(version: string | undefined): string | undefined {
  if (!version || !/^\d+\.\d+\.\d+/.test(version)) return undefined;
  const major = Number(version.split('.')[0]);
  const min = MIN_SAFE[major];
  if (major < 1 || (min && cmp(version, min) < 0)) {
    return `n8n ${version} has known security issues that need no login. Update to ${min ?? 'a current release'} or later.`;
  }
  return undefined;
}
