// --traffic-policy accepts a file path or the name of a policy that ships with the package.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadTrafficPolicy, resolveTrafficPolicy } from '../dist/tunnel.js';

test('a built-in name resolves to the copy inside the package', () => {
  for (const arg of ['webhooks-only', 'webhooks-only.yml', 'missing-dir/webhooks-only.yml', '/nowhere/webhooks-only.yaml']) {
    const r = resolveTrafficPolicy(arg);
    assert.equal(r.builtin, 'webhooks-only', arg);
    const policy = JSON.parse(loadTrafficPolicy(r.file));
    assert.ok(policy.on_http_request?.length, `${arg}: policy has rules`);
  }
});

test('an existing file wins over a built-in with the same name', () => {
  const dir = mkdtempSync(join(tmpdir(), 'policy-'));
  const file = join(dir, 'webhooks-only.yml');
  writeFileSync(file, 'on_http_request: []\n');
  assert.deepEqual(resolveTrafficPolicy(file), { file });
});

test('an unknown name fails with the list of built-ins', () => {
  assert.throws(() => resolveTrafficPolicy('nope.yml'), /not found: nope\.yml\. Built-in policies: webhooks-only/);
});
