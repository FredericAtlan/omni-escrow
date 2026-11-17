#!/usr/bin/env node
// OpSec airlock — built pages check. Reads apps/web/dist after the cockpit build (read only, offline):
// 1) both pages are there: index.html (cockpit) and pool-3d.html (3D replay of the pool project);
// 2) no remote resource is LOADED by the built files: <script src>, <link href>, <img|source|iframe|video|audio|embed
//    src>, <object data>, srcset, CSS url() and @import (fonts included), JS static/dynamic import or importScripts of a
//    remote module.
// Plain hyperlinks (<a href> to block explorers) and the RPC origins of the CSP connect-src (fetched only in Real run,
// see apps/web/csp-origins.mjs) are not loads at render time: they are not reported.
//
// CLI: node scripts/opsec/build-pages-check.mjs [--dist apps/web/dist]
// Output: JSON { dist, pages, missingPages, externalLoads: [{ file, url, kind }] }.
// Exit codes: 0 = both pages and no external load; 1 = a page is missing or an external load is found; 2 = error.
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, resolve, sep } from 'node:path';
import { ROOT, isMainModule } from './secret-scan.mjs';

export const REQUIRED_PAGES = ['index.html', 'pool-3d.html'];
export const DEFAULT_DIST = 'apps/web/dist';

/** Remote URL: absolute http(s) or protocol-relative. */
export const isRemote = (url) => /^\s*(?:https?:)?\/\//i.test(url);

const unquote = (s) => s.trim().replace(/^['"]|['"]$/g, '').trim();

/** Loads declared by an HTML document. */
export function htmlLoads(html) {
  const out = [];
  const body = html.replace(/<!--[\s\S]*?-->/g, '');
  for (const m of body.matchAll(/<(script|img|source|iframe|video|audio|embed|track|input)\b[^>]*?\bsrc\s*=\s*("[^"]*"|'[^']*'|[^\s>]+)/gi)) {
    out.push({ url: unquote(m[2]), kind: `${m[1].toLowerCase()} src` });
  }
  for (const m of body.matchAll(/<link\b[^>]*?\bhref\s*=\s*("[^"]*"|'[^']*'|[^\s>]+)/gi)) out.push({ url: unquote(m[1]), kind: 'link href' });
  for (const m of body.matchAll(/<object\b[^>]*?\bdata\s*=\s*("[^"]*"|'[^']*'|[^\s>]+)/gi)) out.push({ url: unquote(m[1]), kind: 'object data' });
  for (const m of body.matchAll(/\bsrcset\s*=\s*("[^"]*"|'[^']*')/gi)) {
    for (const part of unquote(m[1]).split(',')) out.push({ url: part.trim().split(/\s+/)[0], kind: 'srcset' });
  }
  for (const m of body.matchAll(/<style\b[^>]*>([\s\S]*?)<\/style>/gi)) out.push(...cssLoads(m[1]));
  for (const m of body.matchAll(/\bstyle\s*=\s*"([^"]*)"/gi)) out.push(...cssLoads(m[1]));
  for (const m of body.matchAll(/<script\b(?![^>]*\bsrc=)[^>]*>([\s\S]*?)<\/script>/gi)) out.push(...jsLoads(m[1]));
  return out;
}

/** Loads declared by a stylesheet: url(...) (fonts, images) and @import. */
export function cssLoads(css) {
  const out = [];
  for (const m of css.matchAll(/url\(\s*("[^"]*"|'[^']*'|[^)]*)\s*\)/gi)) out.push({ url: unquote(m[1]), kind: 'css url()' });
  for (const m of css.matchAll(/@import\s+(?:url\()?\s*("[^"]*"|'[^']*')/gi)) out.push({ url: unquote(m[1]), kind: 'css @import' });
  return out;
}

/** Remote module loads in a script: static import/export from, dynamic import(), importScripts(). */
export function jsLoads(js) {
  const out = [];
  for (const m of js.matchAll(/\b(?:import|export)\b[^'"`;()]*?\bfrom\s*(["'`])([^"'`]+)\1/g)) out.push({ url: m[2], kind: 'js import' });
  for (const m of js.matchAll(/\bimport\s*(["'])([^"']+)\1/g)) out.push({ url: m[2], kind: 'js import' });
  for (const m of js.matchAll(/\bimport\s*\(\s*(["'`])([^"'`]+)\1\s*\)/g)) out.push({ url: m[2], kind: 'js dynamic import' });
  for (const m of js.matchAll(/\bimportScripts\s*\(\s*(["'`])([^"'`]+)\1/g)) out.push({ url: m[2], kind: 'js importScripts' });
  // CSS injected by the bundle (strings carrying @font-face or url()).
  for (const m of js.matchAll(/url\(\s*(\\?["']?)(https?:\/\/[^)"'\\\s]+|\/\/[^)"'\\\s]+)/gi)) out.push({ url: m[2], kind: 'css url() in js' });
  return out;
}

function walk(dir) {
  return readdirSync(dir).flatMap((name) => {
    const p = join(dir, name);
    return statSync(p).isDirectory() ? walk(p) : [p];
  });
}

/** Check of a dist folder. Returns { dist, pages, missingPages, externalLoads, ok }. */
export function checkBuildPages({ dist = join(ROOT, DEFAULT_DIST) } = {}) {
  const root = resolve(dist);
  if (!existsSync(root) || !statSync(root).isDirectory()) {
    return { dist: root, pages: [], missingPages: [...REQUIRED_PAGES], externalLoads: [], ok: false, error: `${root}: dist folder missing (run the cockpit build first)` };
  }
  const files = walk(root);
  const rel = (f) => relative(root, f).split(sep).join('/');
  const pages = REQUIRED_PAGES.filter((p) => existsSync(join(root, p)));
  const missingPages = REQUIRED_PAGES.filter((p) => !pages.includes(p));
  const externalLoads = [];
  for (const f of files) {
    let loads;
    if (/\.html?$/i.test(f)) loads = htmlLoads(readFileSync(f, 'utf8'));
    else if (/\.css$/i.test(f)) loads = cssLoads(readFileSync(f, 'utf8'));
    else if (/\.m?js$/i.test(f)) loads = jsLoads(readFileSync(f, 'utf8'));
    else continue;
    for (const l of loads) if (isRemote(l.url)) externalLoads.push({ file: rel(f), url: l.url, kind: l.kind });
  }
  return { dist: root, pages, missingPages, externalLoads, ok: missingPages.length === 0 && externalLoads.length === 0 };
}

export function main(argv) {
  try {
    let dist = join(ROOT, DEFAULT_DIST);
    for (let i = 0; i < argv.length; i++) {
      if (argv[i] === '--dist') {
        const v = argv[++i];
        if (!v || v.startsWith('--')) throw new Error('--dist requires a value');
        dist = resolve(v);
      } else throw new Error(`unknown argument: ${argv[i]}`);
    }
    const r = checkBuildPages({ dist });
    process.stdout.write(`${JSON.stringify({ dist: r.dist, pages: r.pages, missingPages: r.missingPages, externalLoads: r.externalLoads, error: r.error ?? null }, null, 2)}\n`);
    return r.ok ? 0 : 1;
  } catch (err) {
    process.stderr.write(`Error: ${err.message}\n`);
    return 2;
  }
}

if (isMainModule(import.meta.url)) process.exitCode = main(process.argv.slice(2));
