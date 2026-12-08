// First-run authtoken setup: ask for the token and save it where the ngrok CLI keeps it,
// so the ngrok CLI and n8n-ngrok share one config.
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { createInterface } from 'node:readline';
import { Writable } from 'node:stream';
import { parseDocument } from 'yaml';
import { ngrokConfigPath } from './config.js';

/** Read a line without echoing it (the token is a secret). */
export function askHidden(question: string): Promise<string> {
  let muted = true;
  const output = new Writable({ write(chunk, _enc, cb) { if (!muted) process.stderr.write(chunk); cb(); } });
  // Create the interface (which switches the terminal to raw mode, so nothing echoes) before showing
  // the question; otherwise a fast paste can arrive while the terminal still echoes.
  const rl = createInterface({ input: process.stdin, output, terminal: true });
  process.stderr.write(question);
  return new Promise((resolve) => {
    rl.question('', (answer) => {
      muted = false;
      rl.close();
      process.stderr.write('\n');
      resolve(answer.trim());
    });
  });
}

/** Save the token into the ngrok CLI's config file, keeping anything else (and comments) already there. */
export function saveAuthtoken(token: string): string {
  const file = ngrokConfigPath();
  const doc = existsSync(file) ? parseDocument(readFileSync(file, 'utf8')) : parseDocument('version: "3"\n');
  if (!doc.has('version')) doc.set('version', '3');
  if (doc.has('authtoken')) doc.delete('authtoken'); // v2-style top-level key; v3 keeps it under agent
  doc.setIn(['agent', 'authtoken'], token);
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
  writeFileSync(file, doc.toString(), { mode: 0o600 });
  try { chmodSync(file, 0o600); } catch { /* best effort on Windows */ }
  return file;
}
