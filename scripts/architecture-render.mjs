#!/usr/bin/env node
// Architecture boards (docs/architecture/*.md, one mermaid diagram each) → SVG images for the cockpit
// (docs/architecture/rendered/<board>.svg, next to its board; the cockpit bundles it, fingerprinted), shown by the board reader next to the help '?'.
//
//   node scripts/architecture-render.mjs [port]     then open http://127.0.0.1:<port>/ in a browser
//
// Mermaid needs a browser to lay out text, and the cockpit adds no runtime dependency: this dev tool serves a page that
// loads mermaid (pinned version, CDN) in the browser, renders each board and posts the SVG back; the script writes it
// with the SHA-256 of its mermaid source, so tests/architecture-boards.test.mjs catches a board edited without a
// new rendering. The page only reads the boards; the script only writes under docs/architecture/rendered/.
import { createHash } from 'node:crypto';
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
export const BOARDS_DIR = join(ROOT, 'docs', 'architecture');
export const SVG_DIR = join(BOARDS_DIR, 'rendered');
export const MERMAID_VERSION = '11.4.1';

/** Mermaid sources of a markdown text, in order. */
export function mermaidBlocks(md) {
  return [...md.matchAll(/```mermaid\n([\s\S]*?)```/g)].map((m) => m[1]);
}

/** SHA-256 (base64url: no 64-hex string for the secret scanner) of a mermaid source, written in the SVG as <!-- source-sha256: … -->. */
export function sourceHash(src) {
  return createHash('sha256').update(src).digest('base64url');
}

/** Hash recorded in a rendered SVG, or null. */
export function recordedHash(svg) {
  return /<!-- source-sha256: ([A-Za-z0-9_-]{43}) -->/.exec(svg)?.[1] ?? null;
}

/** Boards: [{ name, source }] (one diagram per board, the first one). */
export function boards() {
  return readdirSync(BOARDS_DIR).filter((f) => f.endsWith('.md')).sort().map((f) => ({
    name: basename(f, '.md'), source: mermaidBlocks(readFileSync(join(BOARDS_DIR, f), 'utf8'))[0] ?? null,
  })).filter((b) => b.source);
}

// Cockpit palette (apps/web/src/styles.css :root), so the images sit in the dark reader without a frame.
const THEME = {
  darkMode: true, background: '#131a2e', fontFamily: 'Inter, system-ui, sans-serif', fontSize: '15px',
  primaryColor: '#1c2541', primaryTextColor: '#e8edf7', primaryBorderColor: '#b197fc', lineColor: '#9aa6c2',
  secondaryColor: '#1c2541', tertiaryColor: '#0b1020', clusterBkg: '#0b1020', clusterBorder: '#2c3a5e',
  edgeLabelBackground: '#131a2e', titleColor: '#e8edf7', textColor: '#e8edf7', noteBkgColor: '#2c3a5e',
  noteTextColor: '#e8edf7', noteBorderColor: '#b197fc', actorBkg: '#1c2541', actorBorder: '#b197fc',
  actorTextColor: '#e8edf7', signalColor: '#9aa6c2', signalTextColor: '#e8edf7', labelBoxBkgColor: '#1c2541',
  labelTextColor: '#e8edf7', sequenceNumberColor: '#0b1020',
};

const PAGE = `<!doctype html><meta charset="utf-8"><title>Architecture boards</title><pre id="log">rendering…</pre>
<script type="module">
import mermaid from 'https://cdn.jsdelivr.net/npm/mermaid@${MERMAID_VERSION}/dist/mermaid.esm.min.mjs';
mermaid.initialize({ startOnLoad: false, securityLevel: 'strict', theme: 'base', themeVariables: ${JSON.stringify(THEME)},
  htmlLabels: false, flowchart: { htmlLabels: false, curve: 'basis' }, sequence: { useMaxWidth: false }, state: { useMaxWidth: false } });
const log = document.getElementById('log');
const list = await (await fetch('/boards')).json();
const out = [];
for (const b of list) {
  const { svg } = await mermaid.render('board-' + b.name, b.source);
  const res = await fetch('/save', { method: 'POST', body: JSON.stringify({ name: b.name, svg }) });
  out.push(b.name + ' ' + res.status);
}
await fetch('/done', { method: 'POST' });
log.textContent = out.join('\\n') + '\\ndone';
</script>`;

function serve(port) {
  const list = boards();
  const server = createServer((req, res) => {
    if (req.method === 'GET' && req.url === '/') { res.writeHead(200, { 'content-type': 'text/html' }); res.end(PAGE); return; }
    if (req.method === 'GET' && req.url === '/boards') { res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify(list)); return; }
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => {
      if (req.method === 'POST' && req.url === '/save') {
        const { name, svg } = JSON.parse(body);
        const board = list.find((b) => b.name === name);
        if (!board || !/^<svg[\s>]/.test(svg)) { res.writeHead(400); res.end(); return; }
        mkdirSync(SVG_DIR, { recursive: true });
        writeFileSync(join(SVG_DIR, `${name}.svg`), `<!-- source-sha256: ${sourceHash(board.source)} -->\n${svg}\n`);
        console.log(`wrote docs/architecture/rendered/${name}.svg`);
        res.writeHead(204); res.end(); return;
      }
      if (req.method === 'POST' && req.url === '/done') { res.writeHead(204); res.end(); console.log('done'); server.close(); return; }
      res.writeHead(404); res.end();
    });
  });
  server.listen(port, '127.0.0.1', () => console.log(`open http://127.0.0.1:${port}/ (${list.length} boards)`));
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) serve(Number(process.argv[2] ?? 4391));
