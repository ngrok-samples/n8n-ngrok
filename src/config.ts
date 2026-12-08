import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir, platform } from 'node:os';
import { dirname, join } from 'node:path';
import { parse as parseYaml } from 'yaml';

export interface Authtoken { token: string; source: string }

/** The ngrok CLI's config file locations, newest format first. */
function ngrokConfigPaths(): string[] {
  const home = homedir();
  const paths =
    platform() === 'darwin' ? [join(home, 'Library/Application Support/ngrok/ngrok.yml')]
    : platform() === 'win32' ? [join(process.env.LOCALAPPDATA ?? join(home, 'AppData/Local'), 'ngrok/ngrok.yml')]
    : [join(process.env.XDG_CONFIG_HOME ?? join(home, '.config'), 'ngrok/ngrok.yml')];
  paths.push(join(home, '.ngrok2/ngrok.yml')); // legacy v2 location
  return paths;
}

/** Where the ngrok CLI keeps its config on this OS (where we save a token the user pastes). */
export function ngrokConfigPath(): string {
  return ngrokConfigPaths()[0]!;
}

/** Flag, then NGROK_AUTHTOKEN, then the ngrok CLI's own config, so existing ngrok users need no setup. */
export function resolveAuthtoken(flag?: string): Authtoken | undefined {
  if (flag) return { token: flag, source: '--authtoken' };
  if (process.env.NGROK_AUTHTOKEN) return { token: process.env.NGROK_AUTHTOKEN, source: 'NGROK_AUTHTOKEN' };
  for (const file of ngrokConfigPaths()) {
    if (!existsSync(file)) continue;
    try {
      const cfg = (parseYaml(readFileSync(file, 'utf8')) ?? {}) as { agent?: { authtoken?: string }; authtoken?: string };
      const token = cfg.agent?.authtoken ?? cfg.authtoken; // v3 nests under agent; v2 is top-level
      if (token) return { token, source: file };
    } catch { /* unreadable config: keep looking */ }
  }
  return undefined;
}

/** Small state file: remembers the last public URL so we can warn when it changes (CENG-66). */
const STATE_FILE = join(
  process.env.XDG_CONFIG_HOME ?? join(homedir(), '.config'), 'n8n-ngrok', 'state.json');

interface State {
  lastUrl?: string;
  /** Domain the user explicitly chose (--domain or NGROK_DOMAIN), reused when they don't pass one. */
  lastDomain?: string;
}

export function readState(): State {
  try { return JSON.parse(readFileSync(STATE_FILE, 'utf8')) as State; } catch { return {}; }
}

export function writeState(state: State) {
  mkdirSync(dirname(STATE_FILE), { recursive: true, mode: 0o700 });
  writeFileSync(STATE_FILE, JSON.stringify(state, null, 2), { mode: 0o600 });
}
