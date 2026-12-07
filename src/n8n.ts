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

/** A fresh n8n with no owner lets whoever reaches it first become the owner. */
export async function hasOwner(base: string): Promise<boolean> {
  const s = await getSettings(base);
  return s?.userManagement?.showSetupOnFirstLoad === false;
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
