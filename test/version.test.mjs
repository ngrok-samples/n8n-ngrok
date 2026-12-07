import { test } from 'node:test';
import assert from 'node:assert/strict';
import { versionWarning } from '../dist/n8n.js';

test('warns below the patched release of each major line', () => {
  assert.match(versionWarning('1.123.21'), /Update to 1\.123\.102/);
  assert.match(versionWarning('2.10.0'), /Update to 2\.50\.2/);
  assert.match(versionWarning('3.4.0'), /Update to 3\.4\.1/);
  assert.match(versionWarning('0.236.0'), /known security issues/);
});

test('quiet on patched or unknown versions', () => {
  for (const v of ['1.123.102', '2.50.8', '3.4.5', '4.0.0', undefined, 'latest', '']) assert.equal(versionWarning(v), undefined, String(v));
});
