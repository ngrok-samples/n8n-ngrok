import { test } from 'node:test';
import assert from 'node:assert/strict';
import { versionWarning } from '../dist/n8n.js';

test('warns below the fixed release on each line', () => {
  assert.match(versionWarning('2.10.0'), /Update to 2\.50\.9/);
  assert.match(versionWarning('2.50.8'), /Update to 2\.50\.9/);
  assert.match(versionWarning('2.49.9'), /Update to 2\.50\.9/); // n8n's "stable" tag today
  assert.match(versionWarning('3.4.1'), /Update to 3\.5\.6/);
  assert.match(versionWarning('3.5.5'), /Update to 3\.5\.6/);
  assert.match(versionWarning('3.6.0'), /Update to 3\.6\.1/); // 3.6.0 came out before the fix
});

test('1.x has no fix, so it points to 2.x', () => {
  for (const v of ['1.123.21', '1.123.109', '0.236.0']) assert.match(versionWarning(v), /no fix on n8n [01]\.x\. Move to n8n 2\.50\.9/, v);
});

test('quiet on fixed or unknown versions', () => {
  for (const v of ['2.50.9', '2.50.12', '3.5.6', '3.6.1', '3.7.0', '4.0.0', undefined, 'latest', '']) {
    assert.equal(versionWarning(v), undefined, String(v));
  }
});
