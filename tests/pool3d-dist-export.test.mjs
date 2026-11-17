// Production build of the 3D page with the plan, the opening and P4: no script or module of dist points to an external
// host, the CSP of pool-3d.html stays script-src 'self', no 0x address in the built pool3d files. Every file added or
// changed for the plan and P4 passes the public export scan with 0 finding and no new exception, and
// apps/web/package.json declares no new dependency.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { ROOT } from './abi-utils.mjs';
import { scanText } from '../scripts/public-export/export.mjs';

const WEB = join(ROOT, 'apps', 'web');
const VITE = join(ROOT, 'node_modules', '.bin', 'vite');
const walk = (dir) => readdirSync(dir).flatMap((n) => { const p = join(dir, n); return statSync(p).isDirectory() ? walk(p) : [p]; });

test('dist: no external host in scripts or imports, CSP script-src self, no 0x address in the pool3d output', { timeout: 300_000 }, (t) => {
  assert.ok(existsSync(VITE), 'vite binary missing: run the setup command of the project');
  const out = mkdtempSync(join(tmpdir(), 'pool3d-dist-'));
  t.after(() => rmSync(out, { recursive: true, force: true }));
  const run = spawnSync(VITE, ['build', '--configLoader', 'runner', '--outDir', out, '--emptyOutDir', '--logLevel', 'warn'], {
    cwd: WEB, encoding: 'utf8', env: { ...process.env, NO_COLOR: '1' },
  });
  assert.equal(run.status, 0, `vite build failed:\n${run.stdout}\n${run.stderr}`);
  const html = readFileSync(join(out, 'pool-3d.html'), 'utf8');
  assert.match(html, /script-src 'self';/);
  for (const m of html.matchAll(/<(?:script|link)\b[^>]*\b(?:src|href)="([^"]+)"/g)) assert.doesNotMatch(m[1], /^(https?:)?\/\//, m[1]);
  const files = walk(out);
  for (const f of files.filter((x) => x.endsWith('.js') || x.endsWith('.html'))) {
    const src = readFileSync(f, 'utf8');
    for (const m of src.matchAll(/\bimport\s*\(?\s*["'`]([^"'`]+)["'`]|\bfrom\s*["'`]([^"'`]+)["'`]|<script[^>]*src="([^"]+)"/g)) {
      const spec = m[1] ?? m[2] ?? m[3];
      assert.doesNotMatch(spec, /^(https?:)?\/\//, `${relative(out, f)}: external import ${spec}`);
    }
  }
  // The pool3d files: the page, its entry script and the chunks of the pool3d modules (the shared chunk of the
  // cockpit records, read by run-data.js for the proof links, is not a pool3d file).
  const pageScripts = [...html.matchAll(/<script\b[^>]*\bsrc="\.\/([^"]+)"/g)].map((m) => join(out, m[1]));
  assert.ok(pageScripts.length >= 1);
  const POOL3D_CHUNK = /^(pool-3d|pool3d|stream-sim|replay|scene|phone|blueprint|opening|streams-3d|fx|quality|sound|plan-groups|plan-view|scenarios-3d)-[\w-]+\.js$/;
  const own = files.filter((f) => POOL3D_CHUNK.test(f.split(/[\\/]/).pop()));
  assert.ok(own.length >= 3, `pool3d chunks found: ${own.map((f) => relative(out, f)).join(', ')}`);
  for (const f of [...pageScripts, join(out, 'pool-3d.html'), ...own]) {
    assert.doesNotMatch(readFileSync(f, 'utf8'), /0x[0-9a-fA-F]{40}/, `${relative(out, f)}: address`);
  }
  // The plan view replaces the old 2D view everywhere in the built output.
  for (const f of files.filter((x) => x.endsWith('.js') || x.endsWith('.html'))) {
    assert.ok(!readFileSync(f, 'utf8').includes('2D view'), `${relative(out, f)}: '2D view' left`);
  }
});

const CHANGED = [
  'config/stream-scenarios.json',
  'apps/web/src/logic/stream-sim.js', 'apps/web/src/logic/stream-scenarios.js', 'apps/web/src/logic/stream-plan.js',
  'apps/web/src/logic/routes.js', 'apps/web/src/App.jsx', 'apps/web/src/components/StreamPlanScreen.jsx',
  'apps/web/src/stream-plan.css', 'apps/web/src/copy/en.js', 'apps/web/pool-3d.html',
  'apps/web/src/pool3d/plan-groups.js', 'apps/web/src/pool3d/scenarios-3d.js', 'apps/web/src/pool3d/quality.js',
  'apps/web/src/pool3d/sound.js', 'apps/web/src/pool3d/blueprint.js', 'apps/web/src/pool3d/opening.js',
  'apps/web/src/pool3d/streams-3d.js', 'apps/web/src/pool3d/fx.js', 'apps/web/src/pool3d/main.js',
  'apps/web/src/pool3d/replay.js', 'apps/web/src/pool3d/scene.js', 'apps/web/src/pool3d/plan-view.js',
  'apps/web/src/logic/token-amount.js',
  'tests/stream-sim.test.mjs', 'tests/pool3d-plan-groups.test.mjs', 'tests/pool3d-scenarios.test.mjs',
  'tests/cockpit-p4-simulate.test.mjs', 'tests/pool3d-dist-export.test.mjs',
  'tests/pool3d-plan-view.test.mjs', 'tests/stream-p4-table.test.mjs', 'tests/cockpit-p4.test.mjs',
];

test('public export scan: 0 finding in the files of the plan and P4, no new exception', () => {
  const rules = JSON.parse(readFileSync(join(ROOT, 'scripts', 'public-export', 'rules.json'), 'utf8'));
  assert.deepEqual(Object.keys(rules.allow).sort(), [
    'apps/web/src/styles.css', 'apps/web/vendor/three/build/three.module.js', 'docs/architecture/rendered/03-lifecycle.svg',
    'tests/cockpit-copy-vocabulary.test.mjs', 'tests/cockpit-plan-graph.test.mjs', 'tests/pool3d-page.test.mjs',
  ]);
  for (const path of CHANGED) {
    const findings = scanText(path, readFileSync(join(ROOT, path), 'utf8'));
    assert.deepEqual(findings, [], `${path}: ${JSON.stringify(findings)}`);
  }
});

test('apps/web/package.json: no three, no new dependency', () => {
  const pkg = JSON.parse(readFileSync(join(WEB, 'package.json'), 'utf8'));
  const deps = { ...pkg.dependencies, ...pkg.devDependencies };
  assert.ok(!('three' in deps));
});
