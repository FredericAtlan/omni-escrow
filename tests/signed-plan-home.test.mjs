// Home card of the signed plan and its 'Why a signed plan' rectangle (components/SignedPlanCard.jsx,
// SignedPlanWhy.jsx, signed-plan-home.css, the menu entries of logic/project-table.js).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { COPY, hasCopy, t } from '../apps/web/src/copy/en.js';
import { PLAN_NEW, routeHash } from '../apps/web/src/logic/routes.js';
import home from '../apps/web/src/copy/signed/home.js';
import { formatBaseUnits, recordedSignedRuns, signedRunMenuEntry, signedRunMenuHead } from '../apps/web/src/logic/project-table.js';

const read = (path) => readFileSync(new URL(`../apps/web/src/${path}`, import.meta.url), 'utf8');
const CARD = read('components/SignedPlanCard.jsx');
const WHY = read('components/SignedPlanWhy.jsx');
const CSS = read('signed-plan-home.css');
const LIVE = JSON.parse(readFileSync(new URL('../deployments/testnet.json', import.meta.url), 'utf8'));

test('no visible text is written in the components: every string goes through t()', () => {
  for (const src of [CARD, WHY]) assert.doesNotMatch(src, />\s*[A-Za-z][\w ,.'-]*\s*</);
});

test('every signed.home key used by the components exists in the copy', () => {
  for (const src of [CARD, WHY]) {
    for (const [, key] of src.matchAll(/'(signed\.home\.[\w.]+)'/g)) assert.ok(hasCopy(key), key);
  }
  // Keys built from a side or a count: all of them exist.
  for (const side of ['homeowner', 'trade']) for (const part of ['', '.gives', '.gets']) assert.ok(hasCopy(`signed.home.why.${side}${part}`), `${side}${part}`);
  for (const key of ['signed.home.run.steps.one', 'signed.home.run.steps.many', 'signed.home.run.escrows.one', 'signed.home.run.escrows.many',
    'signed.home.run.refunded.none', 'signed.home.run.refunded.one', 'signed.home.run.refunded.many', 'signed.home.menu.head.one', 'signed.home.menu.head.many']) assert.ok(hasCopy(key), key);
});

test('SignedPlanCard: three buttons, the proofs menu laid over the page, and there is no link to the 3D pool', () => {
  assert.match(CARD, /runs\.length > 0 && <ProofsMenu runs=\{runs\} \/>/);
  assert.match(CARD, /<button type="button" className="home-hero-card-link" onClick=\{scrollToWhy\}>\{t\('signed\.home\.card\.how'\)\}<\/button>/);
  assert.match(CARD, /aria-expanded=\{open\}/);
  assert.match(CARD, /\{open \? '▴' : '▾'\}/);
  assert.match(CARD, /<a className="home-hero-card-link is-primary signed-home-own" href=\{ownHref\}>\{t\('signed\.home\.card\.own'\)\}<\/a>/);
  assert.match(CARD, /Escape/);
  assert.doesNotMatch(CARD, /pool-3d/);
  assert.doesNotMatch(WHY, /pool-3d/);
  // 'How it works' scrolls without touching the routing hash.
  assert.match(CARD, /scrollIntoView\(/);
  assert.doesNotMatch(CARD, /location\.hash|history\.|href="#/);
  // The menu does not push the card: absolute, over the content.
  assert.match(CSS, /\.signed-home-menu-panel \{[^}]*position: absolute;/);
  assert.match(CSS, /\.signed-home-menu-panel\[hidden\] \{ display: none; \}/);
  assert.match(CSS, /\.signed-home-menu \{ position: relative;/);
});

test('SignedPlanCard: keeps the card classes, the actions block and exactly one primary link', () => {
  for (const cls of ['home-hero-card', 'is-signed', 'home-hero-card-actions']) assert.match(CARD, new RegExp(cls));
  assert.equal(CARD.match(/is-primary/g).length, 1);
});

test('SignedPlanCard: text of the card, label with icon and capitals like the other cards', () => {
  assert.equal(t('signed.home.card.pay'), 'SIGNED PLAN');
  assert.equal(t('signed.home.card.icon'), '✍');
  assert.match(CARD, /<span className="signed-home-card-icon" aria-hidden="true">\{t\('signed\.home\.card\.icon'\)\}<\/span>/);
  assert.match(CSS, /\.signed-home-card-icon \{[^}]*font-size: 1\.9em/);
  assert.equal(t('signed.home.card.title'), 'I lock my money, we agree on penalties, then each step is paid on time');
  assert.equal(t('signed.home.card.how'), 'How it works');
  assert.equal(t('signed.home.card.proofs'), 'Check the proofs');
  assert.equal(t('signed.home.card.own'), 'Plan your own');
  assert.equal(t('signed.home.card.note'), 'Plan your own needs a wallet and three accounts. Test money only.');
  assert.equal(t('signed.home.card.fact.penalty'), 'Late after the planned date: a capped part goes back to you. Past the final date: everything left comes back.');
});

test('menu of the proofs: one entry per recorded run, the figures come from the registry', () => {
  const runs = recordedSignedRuns(LIVE);
  assert.deepEqual(runs.map((r) => r.key), ['SP1', 'SP2']);
  assert.equal(signedRunMenuHead(runs.length), 'Two cases recorded on Ethereum Sepolia');
  assert.equal(signedRunMenuHead(1), 'One case recorded on Ethereum Sepolia');
  assert.equal(signedRunMenuHead(7), '7 cases recorded on Ethereum Sepolia');
  const [a, b] = runs.map(signedRunMenuEntry);
  assert.equal(a.label, 'A · Slight delay');
  assert.equal(a.where, 'Bathroom, 2 steps · escrows #91 to #96');
  assert.equal(a.refunded, '1 part refunded (0.015)');
  assert.equal(b.label, 'B · Very late');
  assert.equal(b.where, 'Kitchen, 1 step · escrows #97 to #99');
  assert.equal(b.refunded, '2 parts refunded (0.03)');
  assert.equal(a.href, LIVE.liveScenarios.SP1.trackingHash);
  assert.equal(b.href, LIVE.liveScenarios.SP2.trackingHash);
  // A run without a label of its own is named after its plan; a single escrow reads 'escrow #n'.
  const other = signedRunMenuEntry({ key: 'SP9', name: 'Garden', range: '#5', steps: 1, refunded: 0, refundedAmount: '0', href: '#/plan/yours?x' });
  assert.equal(other.label, 'Run Garden');
  assert.equal(other.where, 'Garden, 1 step · escrow #5');
  assert.equal(other.refunded, 'No part refunded');
});

test('refunded amount: integer arithmetic on base units, no float, no trailing zero', () => {
  assert.equal(formatBaseUnits(15000n, 6), '0.015');
  assert.equal(formatBaseUnits(30000n, 6), '0.03');
  assert.equal(formatBaseUnits(2000000n, 6), '2');
  assert.equal(formatBaseUnits(1n, 6), '0.000001');
  assert.equal(formatBaseUnits(0n, 6), '0');
  assert.equal(formatBaseUnits(12n, 0), '12');
  assert.equal(formatBaseUnits(-5n, 6), '0');
  const [sp1, sp2] = recordedSignedRuns(LIVE);
  assert.deepEqual([sp1.refundedAmount, sp2.refundedAmount], ['0.015', '0.03']);
  assert.deepEqual([sp1.steps, sp2.steps], [2, 1]);
  assert.match(read('logic/project-table.js'), /formatBaseUnits/);
});

test('SignedPlanWhy: the id the card scrolls to, the two sides from a data array, the button opens How to use or the form', () => {
  assert.match(WHY, /export const WHY_SECTION_ID = 'signed-home-why';/);
  assert.match(WHY, /id=\{WHY_SECTION_ID\}/);
  assert.match(CARD, /import \{ WHY_SECTION_ID \} from '\.\/SignedPlanWhy\.jsx';/);
  assert.match(WHY, /SIDES\.map\(/);
  assert.match(WHY, /document\.querySelector\('\.signed-howto-open'\)/);
  assert.match(WHY, /globalThis\.location\.hash = planHref/);
  assert.equal(t('signed.home.why.kicker'), 'Why a signed plan');
  assert.equal(t('signed.home.why.title'), 'I lock my money. In return, we agree on penalties.');
  assert.equal(t('signed.home.why.steps'), 'See how it works, step by step');
  assert.equal(t('signed.home.why.homeowner'), 'The homeowner');
  assert.equal(t('signed.home.why.trade'), 'The trade');
  assert.equal(t('signed.home.why.honest'), 'A signed plan does not remove the risk, it prices it: penalties are capped at half a step, and the third party is chosen by both sides.');
});

test('the old explainer is gone: no SignedPlanHow component, no signed.home.how key', () => {
  assert.equal(Object.keys(COPY).some((k) => k.startsWith('signed.home.how')), false);
  assert.equal(Object.keys(home).some((k) => k.startsWith('signed.home.how')), false);
  assert.throws(() => readFileSync(new URL('../apps/web/src/components/SignedPlanHow.jsx', import.meta.url)));
});

test('the only "tested for real" claim of the signed home copy matches the runs recorded in the registry', () => {
  const live = LIVE.liveScenarios;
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

test('the card shows, under the Plan your own button, a discreet line that links to Your projects (PLAN_NEW)', () => {
  assert.match(CARD, /import \{ PLAN_NEW, routeHash \} from '\.\.\/logic\/routes\.js';/);
  assert.match(CARD, /<a href=\{routeHash\(PLAN_NEW\)\}>\{t\('signed\.home\.card\.projects\.link'\)\}<\/a>/);
  assert.ok(CARD.indexOf('signed-home-card-projects') > CARD.indexOf('signed-home-own'), 'the line comes after the Plan your own button');
  assert.ok(CARD.indexOf('signed-home-card-projects') < CARD.indexOf('signed-home-note'), 'then the wallet note');
  assert.equal(routeHash(PLAN_NEW), '#/plan/new');
  assert.equal(t('signed.home.card.projects').replace('{link}', t('signed.home.card.projects.link')), 'Your plans are kept under Your projects.');
  assert.doesNotMatch(WHY, /PLAN_NEW|why\.projects/, 'the rectangle no longer carries that line');
  assert.match(CSS, /\.signed-home-card-projects \{[^}]*color: var\(--oe-text-muted\)/);
});
