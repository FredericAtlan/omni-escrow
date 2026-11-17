// Vocabulary of the pool story. Every displayed text (copy/en.js, graph node
// labels and roles, node facts) says You / Homeowner, Trade and Who approves; never 'DAO', 'beneficiary' or 'signer'.
// Code identifiers, contract, event and ABI names are unchanged (DAOEscrow stays a technical name).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { COPY } from '../apps/web/src/copy/en.js';
import { BOARDS } from '../apps/web/src/logic/boards.js';
import { parseMarkdown } from '../apps/web/src/logic/markdown.js';
import { EDGES, NODES } from '../apps/web/src/logic/graph-model.js';
import { HERO_NODES, HERO_ROUTES, heroPlan } from '../apps/web/src/logic/hero-routes.js';
import { edgeValue, mergeFacts, nodeRows } from '../apps/web/src/logic/node-facts.js';

const DAO = /\bDAO\b/;
const BENEFICIARY = /\bbeneficiar(y|ies)\b/i;
const SIGNER = /\bsigners?\b/i;
// French words and accented letters that must never reach the screen (all displayed text is English).
const FRENCH = /\b(étape|étapes|propriétaire|artisan|artisans|piscine|chantier|échéance|remboursé|payé|verrouillé|preuve|bénéficiaire|signataire|avec|sans|pour|les|des|une|est|sont|vous|nous|fonds)\b|[éèêàçùûôî]/i;

/** Every displayed copy value (developer messages 'dev.*' are thrown, never displayed). */
function displayedCopy() {
  return Object.entries(COPY).filter(([k]) => !k.startsWith('dev.'));
}

/** Every string reachable in a value (recursive). */
function strings(value, path = '') {
  if (typeof value === 'string') return [[path, value]];
  if (Array.isArray(value)) return value.flatMap((v, i) => strings(v, `${path}[${i}]`));
  if (value && typeof value === 'object') return Object.entries(value).flatMap(([k, v]) => strings(v, `${path}.${k}`));
  return [];
}

function graphTexts() {
  const texts = [];
  for (const n of NODES) texts.push(...strings({ label: n.label, role: n.role }, `node.${n.id}`));
  for (const e of EDGES) texts.push(...strings({ label: e.label }, `edge.${e.id}`));
  const events = ['FundsLocked', 'MilestoneVerified', 'EscrowVerified', 'FundsReleased', 'FundsRefunded'];
  let facts = null;
  for (const name of events) facts = mergeFacts(facts, { name, txHash: null, args: { amount: '1000000' } });
  for (const n of NODES) {
    for (const r of nodeRows(n.id, null)) texts.push([`facts.${n.id}.idle.${r.key}`, String(r.value)]);
    for (const r of nodeRows(n.id, facts)) texts.push([`facts.${n.id}.${r.key}`, String(r.value)]);
  }
  for (const e of EDGES) {
    const v = edgeValue(e.id, facts);
    if (v) texts.push([`edgeValue.${e.id}`, v]);
  }
  return texts;
}

test('no visible "DAO", "beneficiary" or "signer" in copy/en.js (recursive over every text value)', () => {
  const all = displayedCopy().flatMap(([k, v]) => strings(v, k));
  assert.ok(all.length > 400, 'the whole copy is scanned');
  for (const [k, v] of all) {
    assert.doesNotMatch(v, DAO, `${k}: "${v}"`);
    assert.doesNotMatch(v, BENEFICIARY, `${k}: "${v}"`);
    assert.doesNotMatch(v, SIGNER, `${k}: "${v}"`);
  }
});

test('graph node labels, roles, edges and node facts use the new vocabulary', () => {
  for (const [k, v] of graphTexts()) {
    assert.doesNotMatch(v, DAO, `${k}: "${v}"`);
    assert.doesNotMatch(v, BENEFICIARY, `${k}: "${v}"`);
    assert.doesNotMatch(v, SIGNER, `${k}: "${v}"`);
  }
  const byId = Object.fromEntries(NODES.map((n) => [n.id, n]));
  assert.equal(byId.dao.label, 'You');
  assert.equal(byId.beneficiary.label, 'Trade');
  assert.match(byId.dao.role, /Homeowner/);
  assert.match(byId.dao.role, /who approves/);
});

test('"You", "Homeowner" and "Who approves" are present', () => {
  const values = displayedCopy().map(([, v]) => v);
  assert.ok(values.includes('You'));
  assert.ok(values.includes('Homeowner'));
  assert.ok(values.includes('Who approves'));
  assert.equal(COPY['field.dao'], 'Homeowner');
  assert.equal(COPY['field.beneficiary'], 'Trade');
  assert.equal(COPY['field.signer'], 'Who approves');
});

test('imposed labels present verbatim; no French word on screen', () => {
  const values = new Set(Object.values(COPY));
  for (const label of [
    'Deposit', 'Excavation', 'Pool shell & liner', 'Filtration, pump & heating', 'Handover',
    'Excavation crew', 'Pool builder', 'Heating installer', 'Pool project',
  ]) assert.ok(values.has(label), label);
  for (const [k, v] of [...displayedCopy(), ...graphTexts()]) assert.doesNotMatch(v, FRENCH, `${k}: "${v}"`);
});

/** Visible text written directly in a JSX file: text children and literal display attributes (comments removed). */
function jsxVisibleTexts(src) {
  const code = src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\{\s*\/\*[\s\S]*?\*\/\s*\}/g, '').replace(/(^|[^:'"`])\/\/.*$/gm, '$1');
  const texts = [];
  // Text children: between the end of a tag ('>' not part of '=>' or '->') and the next '<' or '{'.
  for (const m of code.matchAll(/(?<![=\-])>([^<>{}]*[A-Za-z][^<>{}]*)(?=[<{])/g)) {
    const text = m[1].trim();
    if (text && !/[;=()&|]/.test(text)) texts.push(text);
  }
  // Literal display attributes.
  for (const m of code.matchAll(/\b(aria-label|aria-description|title|placeholder|alt|label)="([^"]*)"/g)) texts.push(m[2]);
  return texts;
}

test('no visible "DAO", "beneficiary", "signer" or French word written directly in any JSX component', () => {
  const dir = new URL('../apps/web/src/', import.meta.url);
  const files = [];
  const walk = (sub) => {
    for (const ent of readdirSync(new URL(sub, dir), { withFileTypes: true })) {
      if (ent.isDirectory()) walk(`${sub}${ent.name}/`);
      else if (ent.name.endsWith('.jsx')) files.push(`${sub}${ent.name}`);
    }
  };
  walk('');
  assert.ok(files.length > 30, 'every JSX file is scanned');
  // The scanner itself catches a hard-coded label.
  assert.deepEqual(jsxVisibleTexts('<p className="x">The DAO pays</p><b title="signer key" />'), ['The DAO pays', 'signer key']);
  for (const f of files) {
    for (const text of jsxVisibleTexts(readFileSync(new URL(f, dir), 'utf8'))) {
      assert.doesNotMatch(text, DAO, `${f}: "${text}"`);
      assert.doesNotMatch(text, BENEFICIARY, `${f}: "${text}"`);
      assert.doesNotMatch(text, SIGNER, `${f}: "${text}"`);
      assert.doesNotMatch(text, FRENCH, `${f}: "${text}"`);
    }
  }
});

/** Displayed text of a markdown board (logic/markdown.js): prose, headings, lists, tables; code and mermaid skipped. */
function boardProse(md) {
  const out = [];
  const walk = (v) => {
    if (Array.isArray(v)) { v.forEach(walk); return; }
    if (!v || typeof v !== 'object') return;
    if (v.type === 'code' || v.type === 'mermaid') return;
    for (const [k, x] of Object.entries(v)) {
      if (k === 'text' && typeof x === 'string') out.push(x);
      else if (k !== 'href' && k !== 'lang') walk(x);
    }
  };
  walk(parseMarkdown(md));
  return out;
}

/** Text nodes of a rendered SVG (what the reader displays): tags, attributes, comments and <style> removed. */
function svgTexts(svg) {
  const body = svg.replace(/<!--[\s\S]*?-->/g, '').replace(/<style[\s\S]*?<\/style>/g, '');
  return [...body.matchAll(/>([^<]+)</g)].map((m) => m[1].trim()).filter(Boolean);
}

test('no visible "DAO" in the architecture boards shown by the cockpit, rendered SVG included', () => {
  // The scanners catch a visible DAO, and leave identifiers (DAOEscrow, inline code) alone.
  assert.ok(boardProse('The DAO pays `DAO` in code.').some((x) => DAO.test(x)));
  assert.ok(!boardProse('Only `DAOEscrow` and DAOEscrow.\n\n```mermaid\nflowchart LR\n  DAO --> X\n```\n').some((x) => DAO.test(x)));
  assert.deepEqual(svgTexts('<!-- source-sha256: x --><g name="DAO"><text><tspan>DAO</tspan></text></g>'), ['DAO']);
  const dir = new URL('../docs/architecture/', import.meta.url);
  for (const b of BOARDS) {
    for (const text of boardProse(readFileSync(new URL(`${b.id}.md`, dir), 'utf8'))) assert.doesNotMatch(text, DAO, `${b.id}.md: "${text}"`);
    for (const text of svgTexts(readFileSync(new URL(`rendered/${b.id}.svg`, dir), 'utf8'))) assert.doesNotMatch(text, DAO, `${b.id}.svg: "${text}"`);
  }
  assert.match(readFileSync(new URL('05-resilience.md', dir), 'utf8'), /after the deadline the homeowner can call `refund` itself/);
});

/**
 * Displayed texts of the SVG diagrams drawn by the JSX components: in every <svg>…</svg> block, the copy keys read by
 * t('key') or t(`prefix.${…}`) (expanded to every copy key of that prefix), the literal text children and the
 * display attributes (aria-label, title); plus the aria-label of the figure that wraps the animated loop.
 */
function svgDisplayedTexts(src) {
  const code = src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:'"`])\/\/.*$/gm, '$1');
  const keys = [];
  const literals = [];
  const blocks = [...code.matchAll(/<svg\b[\s\S]*?<\/svg>/g)].map((m) => m[0]);
  for (const block of blocks) {
    for (const m of block.matchAll(/\bt\('([\w.-]+)'/g)) keys.push(m[1]);
    for (const m of block.matchAll(/\bt\(`([\w.-]+)\$\{/g)) keys.push(...Object.keys(COPY).filter((k) => k.startsWith(m[1])));
    for (const m of block.matchAll(/<(?:text|title|tspan)\b[^>]*>([^<{]*[A-Za-z][^<{]*)</g)) literals.push(m[1].trim());
    for (const m of block.matchAll(/\b(aria-label|title)="([^"]*)"/g)) literals.push(m[2]);
  }
  for (const m of code.matchAll(/<figure\b[^>]*aria-label=\{t\('([\w.-]+)'/g)) keys.push(m[1]);
  return { blocks: blocks.length, texts: [...keys.map((k) => [k, COPY[k]]), ...literals.map((l) => ['literal', l])] };
}

test('no "DAO" rendered in any SVG diagram of the cockpit (text, title, aria-label), "What if…?" loop included', () => {
  // The scanner sees a DAO in a node label, in a templated key and in a literal title.
  const probe = svgDisplayedTexts("<svg><text>{t('hero.node.dao')}</text><title>DAO vault</title><text>{t(`hero.node.${id}`)}</text></svg>");
  assert.ok(probe.texts.some(([, v]) => /DAO/.test(v)));
  assert.ok(probe.texts.some(([k]) => k === 'hero.node.escrow'), 'templated keys are expanded');
  const dir = new URL('../apps/web/src/components/', import.meta.url);
  let blocks = 0;
  const all = [];
  for (const f of readdirSync(dir).filter((n) => n.endsWith('.jsx'))) {
    const found = svgDisplayedTexts(readFileSync(new URL(f, dir), 'utf8'));
    blocks += found.blocks;
    for (const [k, v] of found.texts) all.push([`${f} ${k}`, v]);
  }
  assert.ok(blocks >= 3, 'the SVG diagrams are scanned (loop, vault lock, radar)');
  // Acts written under the nodes of the loop, for every scenario.
  for (const id of Object.keys(HERO_ROUTES)) {
    for (const n of Object.values(heroPlan(id).nodes)) for (const a of n.acts) all.push([`hero ${id}`, a.text]);
  }
  assert.ok(all.some(([k]) => k.includes('hero.node.escrow')), 'the escrow node of the loop is checked');
  for (const [k, v] of all) {
    assert.equal(typeof v, 'string', `${k}: copy key exists`);
    assert.doesNotMatch(v, /DAO/, `${k}: "${v}"`);
  }
});

test('the escrow node of the "What if…?" loop reads "Escrow"', () => {
  assert.equal(COPY['hero.node.escrow'], 'Escrow');
  const loop = readFileSync(new URL('../apps/web/src/components/HeroLoop.jsx', import.meta.url), 'utf8');
  assert.match(loop, /<text x=\{NODE_W \/ 2\} y="19" className="lp-node-label">\{t\(`hero\.node\.\$\{id\}`\)\}<\/text>/);
  assert.ok(Object.keys(HERO_NODES).includes('escrow'));
  assert.match(readFileSync(new URL('../apps/web/src/components/WhatIfSection.jsx', import.meta.url), 'utf8'), /<HeroLoop scenarioId=\{panel\.loop\}/);
});

test('code identifiers, contract and event names unchanged (DAOEscrow, dao, beneficiary, signer)', () => {
  assert.ok(NODES.some((n) => n.id === 'dao') && NODES.some((n) => n.id === 'beneficiary'), 'node ids unchanged');
  assert.equal(COPY['node.escrow.label'], 'DAOEscrow', 'contract name kept as a technical name');
  const abi = JSON.parse(readFileSync(new URL('../packages/contracts/abi/DAOEscrow.json', import.meta.url), 'utf8'));
  const raw = Array.isArray(abi) ? abi : abi.abi;
  const lock = raw.find((x) => x.type === 'event' && x.name === 'FundsLocked');
  assert.deepEqual(lock.inputs.map((i) => i.name), ['escrowId', 'dao', 'beneficiary', 'amount']);
  const queries = readFileSync(new URL('../apps/web/src/logic/queries.js', import.meta.url), 'utf8');
  assert.match(queries, /'dao'/);
  assert.match(queries, /'beneficiary'/);
});
