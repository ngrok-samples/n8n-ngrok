// n8n's own logs are hidden by default and shown when n8n fails; --verbose prints everything.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PassThrough } from 'node:stream';
import { N8nOutput } from '../dist/log.js';

const capture = () => { const out = { text: '', write(s) { out.text += s; return true; } }; return out; };
const feed = async (n8n, lines) => {
  const stream = new PassThrough();
  n8n.pipe(stream);
  stream.end(lines.join('\n') + '\n');
  await new Promise((r) => stream.on('end', r));
};

test('hidden by default, then the last lines are shown on failure, once', async () => {
  const out = capture();
  const n8n = new N8nOutput(false, 3, out);
  await feed(n8n, ['one', 'two', 'three', 'four', 'five']);
  assert.equal(out.text, '');
  const orig = console.error; console.error = () => {};
  try { n8n.showRecent('n8n exited.'); } finally { console.error = orig; }
  assert.match(out.text, /three\n.*four\n.*five\n$/s);
  assert.doesNotMatch(out.text, /two/);
  const before = out.text;
  n8n.showRecent('again');
  assert.equal(out.text, before);
});

test('verbose prints every line as it arrives', async () => {
  const out = capture();
  const n8n = new N8nOutput(true, 3, out);
  await feed(n8n, ['one', 'two']);
  assert.match(out.text, /one\n.*two\n$/s);
});
