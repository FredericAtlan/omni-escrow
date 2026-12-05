// 'How to use' of the signed plan (components/SignedPlanHowTo.jsx): copy, wiring, side panel rules and the numbers of
// its worked example, checked against the ladder logic.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { COPY, hasCopy } from '../apps/web/src/copy/en.js';
import { stepLadder } from '../apps/web/src/logic/signed-plan-ladder.js';

const read = (p) => readFileSync(new URL(p, import.meta.url), 'utf8');
const SRC = read('../apps/web/src/components/SignedPlanHowTo.jsx');
const CSS = read('../apps/web/src/signed-plan-howto.css');

test('every copy key of the panel exists', () => {
  const used = [...SRC.matchAll(/signed\.howto\.[A-Za-z.]+/g)].map((m) => m[0]).filter((k) => !k.endsWith('.'));
  assert.ok(used.length > 5);
  for (const k of used) assert.ok(hasCopy(k), k);
  for (const sec of ['clock', 'dates', 'penalty']) assert.ok(hasCopy(`signed.howto.${sec}.title`), sec);
  for (const r of ['onTime', 'first', 'second', 'never']) {
    for (const part of ['when', 'trade', 'back']) assert.ok(hasCopy(`signed.howto.example.${r}.${part}`), `${r}.${part}`);
  }
  for (const k of ['cap', 'approval', 'minimum', 'wallets']) assert.ok(hasCopy(`signed.howto.know.${k}`), k);
});

test('the worked example matches the ladder: 0.30, 2 tranches of 5 %', () => {
  const l = stepLadder(300_000n, { tranches: 2, percent: 5, everyMinutes: 10 });
  const units = (n) => Number(n) / 1e6;
  const num = (k) => Number(COPY[k]);
  assert.equal(units(l.main), 0.27);
  assert.equal(units(l.tranches[0]), 0.015);
  assert.equal(num('signed.howto.example.second.trade'), units(l.main));
  assert.equal(num('signed.howto.example.first.trade'), units(l.main + l.tranches[1]));
  assert.equal(num('signed.howto.example.first.back'), units(l.tranches[0]));
  assert.equal(num('signed.howto.example.second.back'), units(l.tranches[0] + l.tranches[1]));
  assert.equal(num('signed.howto.example.onTime.trade'), units(l.main + l.tranches[0] + l.tranches[1]));
  assert.match(COPY['signed.howto.example.setup'], /minutes 30 and 40/);
});

test('the panel slides in from the right, is not modal, closes on Escape and is wired in the signing screen', () => {
  assert.match(CSS, /\.signed-howto \{[^}]*position: fixed[^}]*right: 0/);
  assert.match(CSS, /transform: translateX\(100%\)/);
  assert.match(CSS, /prefers-reduced-motion/);
  assert.match(SRC, /e\.key === 'Escape'/);
  assert.match(SRC, /inert=\{!open\}/);
  assert.match(SRC, /aria-expanded=\{open\}/);
  assert.doesNotMatch(SRC, /showModal/);
  assert.match(read('../apps/web/src/components/SignedPlanScreen.jsx'), /<SignedPlanHowTo \/>/);
});

test('no literal colour in the panel CSS and no forbidden word in its copy', () => {
  assert.doesNotMatch(CSS, /#[0-9a-fA-F]{3,8}\b|rgb\(|hsl\(/);
  const bad = new RegExp(`\\b(${['wa' + 've', 'ses' + 'sion', 'sign' + 'er', 'D' + 'AO'].join('|')})\\b`, 'i');
  for (const [k, v] of Object.entries(COPY)) if (k.startsWith('signed.howto.')) assert.doesNotMatch(v, bad, k);
});

test('the double-asterisk marks of the copy are rendered as bold, never shown', () => {
  assert.match(SRC, /split\('\*\*'\)/);
  assert.match(SRC, /emphasized\(t\(`signed\.howto\.\$\{s\.key\}\.\$\{p\}`\)\)/);
});
