// Production build of the cockpit with the 3D page: dist/pool-3d.html exists, uses relative paths, three is bundled in
// a local chunk from the vendored copy, no CDN URL anywhere, and both pages carry the same CSP meta. The build runs in
// a temporary folder, so this test does not depend on the order of the project's test command.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { ROOT } from './abi-utils.mjs';

const WEB = join(ROOT, 'apps', 'web');
const VITE = join(ROOT, 'node_modules', '.bin', 'vite');
const CDN = /unpkg|jsdelivr|cdnjs|esm\.sh|skypack|threejs\.org/i;

function walk(dir) {
  return readdirSync(dir).flatMap((name) => {
    const p = join(dir, name);
    return statSync(p).isDirectory() ? walk(p) : [p];
  });
}

const cspOf = (html) => /<meta http-equiv="Content-Security-Policy" content="([^"]*)"/.exec(html)?.[1];

test('vite build: pool-3d.html beside index.html, relative assets, three bundled locally, no CDN', { timeout: 300_000 }, (t) => {
  assert.ok(existsSync(VITE), `vite binary missing (${relative(ROOT, VITE)}): run the setup command of the project`);
  const out = mkdtempSync(join(tmpdir(), 'pool3d-build-'));
  t.after(() => rmSync(out, { recursive: true, force: true }));
  const run = spawnSync(VITE, ['build', '--configLoader', 'runner', '--outDir', out, '--emptyOutDir', '--logLevel', 'warn'], {
    cwd: WEB, encoding: 'utf8', env: { ...process.env, NO_COLOR: '1' },
  });
  assert.equal(run.status, 0, `vite build failed:\n${run.stdout}\n${run.stderr}`);

  const page = join(out, 'pool-3d.html');
  const index = join(out, 'index.html');
  assert.ok(existsSync(page), 'dist/pool-3d.html');
  assert.ok(existsSync(index), 'dist/index.html');
  const html = readFileSync(page, 'utf8');

  // Relative script and link paths (base './'), never absolute or remote.
  const refs = [...html.matchAll(/<(?:script|link)\b[^>]*\b(?:src|href)="([^"]+)"/g)].map((m) => m[1]);
  assert.ok(refs.some((r) => /\.js$/.test(r)), 'the page loads its module');
  for (const r of refs) assert.match(r, /^\.\//, `relative path expected: ${r}`);
  assert.doesNotMatch(html, /<script(?![^>]*\bsrc=)[^>]*>[^<]+<\/script>/, 'no inline script after the build');
  assert.doesNotMatch(html, /importmap/i);

  // three (REVISION 170, marker __THREE__) in a local JS file of assets/.
  const files = walk(out);
  const js = files.filter((f) => f.endsWith('.js'));
  const three = js.filter((f) => { const s = readFileSync(f, 'utf8'); return s.includes('__THREE__') && /["'`]170["'`]/.test(s); });
  assert.ok(three.length >= 1, 'three r170 bundled');
  for (const f of three) assert.match(relative(out, f), /^assets\//);
  // The cockpit entry does not carry three.
  const indexScripts = [...readFileSync(index, 'utf8').matchAll(/<script\b[^>]*\bsrc="\.\/([^"]+)"/g)].map((m) => join(out, m[1]));
  for (const f of indexScripts) assert.ok(!readFileSync(f, 'utf8').includes('__THREE__'), 'three stays out of the cockpit entry');

  // No CDN URL in any file of the build.
  for (const f of files) {
    if (!/\.(html|js|css|json|svg|txt|map)$/.test(f)) continue;
    assert.doesNotMatch(readFileSync(f, 'utf8'), CDN, `${relative(out, f)}: CDN URL`);
  }

  // Same CSP meta (connect-src included) on both built pages.
  const csp = cspOf(html);
  assert.ok(csp);
  assert.equal(csp, cspOf(readFileSync(index, 'utf8')));
  assert.match(csp, /connect-src 'self'/);
});
