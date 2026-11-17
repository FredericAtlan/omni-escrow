// Publication airlock, final pass — built pages: index.html and pool-3d.html, no remote resource loaded.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join, relative } from 'node:path';
import { ROOT } from '../scripts/check-repo.mjs';
import { checkBuildPages, cssLoads, htmlLoads, isRemote, jsLoads } from '../scripts/opsec/build-pages-check.mjs';
import { put, rm, runNode, tmp } from './opsec-helpers.mjs';

const CLI = join(ROOT, 'scripts', 'opsec', 'build-pages-check.mjs');
const VITE = join(ROOT, 'node_modules', '.bin', 'vite');
const CLEAN_HTML = '<!doctype html><html><head><link rel="stylesheet" href="./assets/a.css"><script type="module" src="./assets/a.js"></script></head><body><a href="https://sepolia.etherscan.io/tx/0x1">tx</a></body></html>';

function cleanDist() {
  const dist = tmp('opsec-dist-');
  put(dist, 'index.html', CLEAN_HTML);
  put(dist, 'pool-3d.html', CLEAN_HTML.replace('a.js', 'b.js'));
  put(dist, 'assets/a.css', "@font-face{font-family:Inter;src:url(./inter.woff2) format('woff2')}body{background:url(data:image/png;base64,AA==)}");
  put(dist, 'assets/a.js', 'import{x}from"./chunk.js";const rpc="https://rpc.example.org";console.log(x,rpc);');
  put(dist, 'assets/b.js', 'import("./three.js").then(()=>{});');
  return dist;
}

test('built pages — clean fixture dist: both pages, explorer hyperlinks and RPC strings are not loads', () => {
  const dist = cleanDist();
  try {
    const r = checkBuildPages({ dist });
    assert.deepEqual(r.pages, ['index.html', 'pool-3d.html']);
    assert.deepEqual(r.externalLoads, []);
    assert.equal(r.ok, true);
    const cli = runNode(CLI, ['--dist', dist]);
    assert.equal(cli.status, 0, cli.stderr);
    assert.deepEqual(JSON.parse(cli.stdout).externalLoads, []);
  } finally {
    rm(dist);
  }
});

test('built pages — faulty fixtures: remote <script src>, CSS url(https://…), remote font, module import, missing page → rejected', () => {
  const cases = [
    ['pool-3d.html', '<script src="https://cdn.example.org/three.module.js"></script>', 'script src'],
    ['assets/a.css', "@font-face{font-family:X;src:url('https://fonts.example.org/x.woff2')}", 'css url()'],
    ['assets/c.css', '@import "https://fonts.example.org/css";', 'css @import'],
    ['index.html', '<link rel="preconnect" href="//fonts.example.org">', 'link href'],
    ['assets/a.js', 'import*as T from"https://esm.example.org/three";', 'js import'],
    ['assets/b.js', 'await import("https://esm.example.org/addons.js")', 'js dynamic import'],
    ['index.html', '<img src="http://img.example.org/x.png">', 'img src'],
  ];
  for (const [file, content, kind] of cases) {
    const dist = cleanDist();
    try {
      put(dist, file, content);
      const r = checkBuildPages({ dist });
      assert.equal(r.ok, false, file);
      assert.ok(r.externalLoads.some((l) => l.file === file && l.kind === kind && isRemote(l.url)), `${kind}: ${JSON.stringify(r.externalLoads)}`);
      assert.equal(runNode(CLI, ['--dist', dist]).status, 1, kind);
    } finally {
      rm(dist);
    }
  }
  const dist = cleanDist();
  try {
    rm(join(dist, 'pool-3d.html'));
    const r = checkBuildPages({ dist });
    assert.deepEqual(r.missingPages, ['pool-3d.html']);
    assert.equal(runNode(CLI, ['--dist', dist]).status, 1);
  } finally {
    rm(dist);
  }
  assert.equal(checkBuildPages({ dist: join(ROOT, 'no-such-dist') }).ok, false);
  assert.deepEqual(htmlLoads('<!-- <script src="https://x.example.org/a.js"></script> -->'), []);
  assert.deepEqual(cssLoads('a{color:red}'), []);
  assert.deepEqual(jsLoads('const s = "see https://docs.example.org";'), []);
});

test('built pages — real cockpit build: index.html and pool-3d.html, three from vendor, local fonts, no external load', { timeout: 300_000 }, (t) => {
  assert.ok(existsSync(VITE), `vite binary missing (${relative(ROOT, VITE)}): run the project setup`);
  const out = tmp('opsec-build-');
  t.after(() => rm(out));
  const run = spawnSync(VITE, ['build', '--configLoader', 'runner', '--outDir', out, '--emptyOutDir', '--logLevel', 'warn'], {
    cwd: join(ROOT, 'apps', 'web'), encoding: 'utf8', env: { ...process.env, NO_COLOR: '1' },
  });
  assert.equal(run.status, 0, `vite build failed:\n${run.stdout}\n${run.stderr}`);
  const r = checkBuildPages({ dist: out });
  assert.deepEqual(r.pages, ['index.html', 'pool-3d.html']);
  assert.deepEqual(r.externalLoads, []);
  assert.equal(r.ok, true);
  const cli = runNode(CLI, ['--dist', out]);
  assert.equal(cli.status, 0, cli.stdout + cli.stderr);
});
