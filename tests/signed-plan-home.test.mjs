// Home card of the signed plan and its explainer (components/SignedPlanCard.jsx, SignedPlanHow.jsx, signed-plan-home.css).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { hasCopy } from '../apps/web/src/copy/en.js';
import home from '../apps/web/src/copy/signed/home.js';

const read = (path) => readFileSync(new URL(`../apps/web/src/${path}`, import.meta.url), 'utf8');
const CARD = read('components/SignedPlanCard.jsx');
const HOW = read('components/SignedPlanHow.jsx');
const CSS = read('signed-plan-home.css');

test('no visible text is written in the components: every string goes through t()', () => {
  for (const src of [CARD, HOW]) assert.doesNotMatch(src, />\s*[A-Za-z][\w ,.'-]*\s*</);
});

test('every signed.home key used by the components exists in the copy', () => {
  for (const src of [CARD, HOW]) {
    for (const [, key] of src.matchAll(/'(signed\.home\.[\w.]+)'/g)) assert.ok(hasCopy(key), key);
  }
});

test('SignedPlanCard: Real run depends on the recorded runs, and there is no link to the 3D pool', () => {
  assert.match(CARD, /realRuns\.length > 1/);
  assert.match(CARD, /<details className="signed-home-runs">/);
  assert.doesNotMatch(CARD, /pool-3d/);
  assert.doesNotMatch(HOW, /pool-3d/);
});

test('SignedPlanCard: keeps the card classes, the actions block and exactly one primary link', () => {
  for (const cls of ['home-hero-card', 'is-signed', 'home-hero-card-actions']) assert.match(CARD, new RegExp(cls));
  assert.equal(CARD.match(/is-primary/g).length, 1);
});

test('SignedPlanHow: four steps rendered from a data array, and the twelve step keys exist', () => {
  assert.match(HOW, /STEPS\.map\(/);
  for (let n = 1; n <= 4; n += 1) {
    for (const part of ['title', 'who', 'body']) assert.ok(hasCopy(`signed.home.how.${n}.${part}`), `${n}.${part}`);
  }
  assert.ok(hasCopy('signed.home.how.title'));
  assert.ok(hasCopy('signed.home.how.projects'));
});

test('the only "tested for real" claim of the signed home copy matches the runs recorded in the registry', () => {
  const live = JSON.parse(readFileSync(new URL('../deployments/testnet.json', import.meta.url), 'utf8')).liveScenarios;
  const runs = Object.keys(live).filter((k) => /^SP\d+$/.test(k));
  const stages = runs.flatMap((k) => live[k].stages);
  const paid = stages.filter((x) => x.outcome === 'RELEASED').length;
  const refunded = stages.filter((x) => x.outcome === 'REFUNDED').length;
  for (const [key, text] of Object.entries(home)) {
    if (key !== 'signed.home.card.fact.tested') assert.doesNotMatch(text, /Tested for real/i, key);
  }
  const claim = home['signed.home.card.fact.tested'];
  assert.match(claim, new RegExp(`${runs.length} runs, ${stages.length} escrows, ${paid} paid`));
  assert.match(claim, new RegExp(`${refunded} late parts refunded`));
});
test('CSS: no literal colour, and every selector is scoped to .signed-home-* or .is-signed', () => {
  assert.doesNotMatch(CSS, /#[0-9a-fA-F]{3,8}\b/);
  assert.doesNotMatch(CSS, /rgb\(/);
  assert.doesNotMatch(CSS, /hsl\(/);
  const bare = CSS.replace(/\/\*[\s\S]*?\*\//g, '');
  for (const [, prelude] of bare.matchAll(/([^{}]+)\{/g)) {
    const selector = prelude.trim();
    if (selector.startsWith('@')) continue;
    for (const part of selector.split(',')) {
      assert.ok(/^\.signed-home-/.test(part.trim()) || part.includes('.is-signed'), part.trim());
    }
  }
});
