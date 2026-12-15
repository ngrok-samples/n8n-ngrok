// Installs the package the way a user gets it from npm (from the `npm pack` tarball,
// into an empty project) and checks the CLI and the native ngrok module work there.
// Run after `npm run build`: node test/pack-check.mjs
import { execSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const root = resolve(import.meta.dirname, '..');
const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
const work = mkdtempSync(join(tmpdir(), 'n8n-ngrok-pack-'));
const run = (cmd, cwd) => execSync(cmd, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });

let failed = 0;
const check = (name, fn) => {
  try {
    fn();
    console.log(`ok   ${name}`);
  } catch (e) {
    failed++;
    console.log(`FAIL ${name}\n     ${String(e.stderr || e.message).trim().split('\n').join('\n     ')}`);
  }
};

try {
  const [{ filename, files }] = JSON.parse(run(`npm pack --json --pack-destination "${work}"`, root));
  const paths = files.map((f) => f.path);

  check('tarball ships the CLI, policies, README and license', () => {
    for (const p of ['dist/cli.js', 'policies/webhooks-only.yml', 'README.md', 'LICENSE']) {
      if (!paths.includes(p)) throw new Error(`missing ${p}`);
    }
  });
  check('tarball leaves out sources, tests, prototype and source maps', () => {
    const extra = paths.filter((p) => /^(src|test|prototype)\//.test(p) || p.endsWith('.map'));
    if (extra.length) throw new Error(`unexpected: ${extra.join(', ')}`);
  });

  const app = join(work, 'app');
  mkdirSync(app);
  run(`npm init -y`, app);
  run(`npm install --no-audit --no-fund "${join(work, filename)}"`, app);

  check(`n8n-ngrok --version prints ${pkg.version}`, () => {
    const out = run(`npx --no-install n8n-ngrok --version`, app).trim();
    if (!out.includes(pkg.version)) throw new Error(`got: ${out}`);
  });
  check('n8n-ngrok --help prints usage', () => {
    const out = run(`npx --no-install n8n-ngrok --help`, app);
    if (!out.includes('--tunnel-only')) throw new Error(`got: ${out}`);
  });
  check('built-in webhooks-only policy resolves inside the installed package', () => {
    writeFileSync(join(app, 'policy.mjs'),
      "const { resolveTrafficPolicy, loadTrafficPolicy } = await import('@ngrok/n8n/dist/tunnel.js');\n" +
      "const r = resolveTrafficPolicy('webhooks-only');\n" +
      "if (!r.file.includes('node_modules')) throw new Error('not the packaged copy: ' + r.file);\n" +
      "if (!JSON.parse(loadTrafficPolicy(r.file)).on_http_request?.length) throw new Error('empty policy');\n");
    run(`node policy.mjs`, app);
  });
  check(`native ngrok module loads on ${process.platform}-${process.arch}`, () => {
    writeFileSync(join(app, 'load.mjs'), "const m = await import('@ngrok/ngrok'); if (typeof (m.forward ?? m.default?.forward) !== 'function') throw new Error('no forward()');\n");
    run(`node load.mjs`, app);
  });
} finally {
  rmSync(work, { recursive: true, force: true });
}

if (failed) {
  console.log(`\n${failed} check(s) failed`);
  process.exit(1);
}
console.log('\nPacked package OK');
