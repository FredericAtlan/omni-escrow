// Home hero, finish of the two cards (17/11): P1 'I pay each trade when its step is done' and P4 'I buy the kit and hire the
// trades' share one shape (title, optional badge, text, fact line, links), one template, one link class with one
// font-size; the 3D link of P1 opens the replay of P1 directly; 'The plan' on P1 only when ?scenario=P1 opens its plan view.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { ROOT } from './abi-utils.mjs';

import { COPY } from '../apps/web/src/copy/en.js';
import { HERO_CARD_LINK_CLASS, heroCards, homeHeroLinks, p1HasPlanView } from '../apps/web/src/logic/hero-routes.js';
import { resolveEntry } from '../apps/web/src/pool3d/opening.js';

const read = (...p) => readFileSync(join(ROOT, ...p), 'utf8');
const CONFIG = JSON.parse(read('config', 'live-scenarios.json'));
const HERO = read('apps', 'web', 'src', 'components', 'HomeHero.jsx');
const CODE = HERO.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
const SRC = join(ROOT, 'apps', 'web', 'src');
const CSS_FILES = readdirSync(SRC).filter((f) => f.endsWith('.css')).map((f) => [f, read('apps', 'web', 'src', f)]);

/** CSS rules (selector, body), comments removed; nested @media blocks are flattened to their inner rules. */
function rules(css) {
  const out = [];
  const text = css.replace(/\/\*[\s\S]*?\*\//g, '');
  for (const m of text.matchAll(/([^{}]+)\{([^{}]*)\}/g)) out.push({ selector: m[1].trim(), body: m[2] });
  return out;
}
const LINK_SEL = new RegExp(`\\.${HERO_CARD_LINK_CLASS}(?![\\w-])`);

test('cards: two cards P1 then P4 with the same keys (badge optional); the P1 fact line holds no link', () => {
  const cards = heroCards(CONFIG);
  assert.deepEqual(cards.map((c) => c.id), ['P1', 'P4']);
  const keys = (c) => Object.keys(c).filter((k) => k !== 'badge').sort();
  assert.deepEqual(keys(cards[0]), keys(cards[1]));
  for (const k of ['title', 'text', 'facts', 'links']) assert.ok(keys(cards[0]).includes(k), k);
  for (const c of cards) {
    assert.equal(typeof c.title, 'string');
    assert.equal(typeof c.text, 'string');
    assert.ok(Array.isArray(c.facts) && c.facts.every((f) => typeof f === 'string'));
    for (const l of c.links) assert.deepEqual(['className', 'href', 'label'].filter((k) => typeof l[k] === 'string'), ['className', 'href', 'label']);
  }
  // P4 was 'Simulated' until its real run was recorded (run 9 on Sepolia, 17/11): no badge on either card now.
  assert.equal('badge' in cards[1], false);
  assert.equal('badge' in cards[0], false);
  const p1Facts = cards[0].facts.join(' ');
  assert.doesNotMatch(p1Facts, /See the proofs|See it in 3D|href|<a/);
  // The rendered fact line is plain text; no proof link left in the hero source.
  assert.doesNotMatch(CODE, /home-hero-proof/);
  assert.doesNotMatch(CODE, /links\.proof/);
});

test('link class: every card link has the same class; one font-size for it, never overridden per card', () => {
  const classes = new Set(heroCards(CONFIG).flatMap((c) => c.links.map((l) => l.className)));
  assert.deepEqual([...classes], [HERO_CARD_LINK_CLASS]);
  assert.match(CODE, /className=\{`\$\{HERO_CARD_LINK_CLASS\}\$\{l\.primary \? ' is-primary' : ''\}`\} href=\{l\.href\}>\{l\.label\}<\/a>/);
  const sized = [];
  for (const [file, css] of CSS_FILES) {
    for (const r of rules(css)) {
      if (LINK_SEL.test(r.selector) && /font-size\s*:/.test(r.body)) sized.push([file, r.selector]);
      // No rule of a single card (.is-p1 / .is-p4) touches the link or the links line.
      if (/\.is-p[14]\b/.test(r.selector) && /home-hero-card-link/.test(r.selector)) assert.fail(`per-card rule ${r.selector}`);
    }
  }
  assert.deepEqual(sized, [['launchpad.css', `.${HERO_CARD_LINK_CLASS}`]], 'one font-size rule, on the shared class only');
  // The container of the links sets no font-size of its own.
  for (const [, css] of CSS_FILES) for (const r of rules(css)) if (/\.home-hero-card-links(?![\w-])/.test(r.selector)) assert.doesNotMatch(r.body, /font-size/);
});

test('3D button: Watch in 3D of P1 opens the replay of P1; Check the proofs keeps its target (audit open); P4 3D button has scenario=P4', () => {
  const [p1, p4] = heroCards(CONFIG);
  const see3d = p1.links.find((l) => l.label === 'Watch in 3D');
  assert.equal(see3d.href, './pool-3d.html?scenario=P1&view=3d');
  const proofs = p1.links.find((l) => l.label === 'Check the proofs');
  assert.equal(proofs.href, homeHeroLinks(CONFIG).proof.href);
  assert.equal(proofs.href, '#/scenario/P1/real-run?audit=1');
  assert.match(p4.links.find((l) => l.label === 'Watch in 3D').href, /scenario=P4/);
  assert.equal(p4.links.find((l) => l.label === 'Check the proofs').href, '#/scenario/P4/real-run?audit=1');
});

test('symmetry: See the plan on P1 if and only if ?scenario=P1 opens the plan view of P1; same buttons in the same order', () => {
  const entry = resolveEntry('?scenario=P1');
  const expected = entry.scenario === 'P1' && entry.screen === 'planning';
  assert.equal(p1HasPlanView(), expected);
  const [p1, p4] = heroCards(CONFIG);
  const plan = p1.links.find((l) => l.label === 'See the plan');
  if (expected) {
    assert.equal(plan.href, './pool-3d.html?scenario=P1');
    // Both proven (P1 association, P4R recorded): the same buttons in the same order ('Try with your wallet' left P1
    // with the signed plan, 03/12).
    assert.deepEqual(p4.links.map((l) => l.label), ['See the plan', 'Watch in 3D', 'Check the proofs']);
    assert.deepEqual(p1.links.map((l) => l.label), ['See the plan', 'Watch in 3D', 'Check the proofs']);
  } else {
    assert.equal(plan, undefined);
  }
  // Without a testnet association P1 has no 'Real run'.
  const bare = heroCards(null)[0];
  assert.deepEqual(bare.links.map((l) => l.key), [...(expected ? ['plan'] : []), 'see3d']);
});

test('copy: card texts in English, no 0x value, no % on P4, no 2D view button', () => {
  const cards = heroCards(CONFIG);
  const text = cards.flatMap((c) => [c.title, c.text, c.badge ?? '', ...c.facts, ...c.links.map((l) => l.label)]).join('\n');
  assert.doesNotMatch(text, /[À-ÿœ]/);
  assert.doesNotMatch(text, /0x[0-9a-fA-F]/);
  const p4 = cards[1];
  assert.doesNotMatch([p4.title, p4.text, ...p4.facts, ...p4.links.map((l) => l.label)].join(' '), /%/);
  assert.equal(COPY['home.hero.p1.plan'], 'See the plan');
  assert.doesNotMatch(HERO, /2D view/);
});

test('hero title: the two ways to pay stand out (violet step, green second); buttons share one call-to-action style', async () => {
  const { heroTitleParts } = await import('../apps/web/src/logic/hero-routes.js');
  const parts = heroTitleParts('Build a pool. The budget is locked; Reactive pays each trade — per task or continuously.');
  assert.deepEqual(parts.map((p) => p.accent ?? ''), ['', 'step', '', 'second', '']);
  assert.equal(parts.map((p) => p.text).join(''), 'Build a pool. The budget is locked; Reactive pays each trade — per task or continuously.');
  assert.deepEqual(heroTitleParts('Other title'), [{ text: 'Other title' }]);
  // 05/12: the title names the third way to pay; 'on a signed plan' takes its own accent (blue), the first two are unchanged.
  const three = heroTitleParts('Build a pool. The budget is locked; Reactive pays each trade — per task, continuously or on a signed plan.');
  assert.deepEqual(three.map((p) => p.accent ?? ''), ['', 'step', '', 'second', '', 'signed', '']);
  assert.equal(three.map((p) => p.text).join(''), 'Build a pool. The budget is locked; Reactive pays each trade — per task, continuously or on a signed plan.');
  assert.equal(three[5].text, 'on a signed plan');
  const { readFileSync } = await import('node:fs');
  const css = (f) => readFileSync(new URL(`../apps/web/src/${f}`, import.meta.url), 'utf8');
  assert.match(css('styles.css'), /--oe-primary-bg: linear-gradient/);
  assert.match(css('styles.css'), /button\.primary \{ background: var\(--oe-primary-bg\)/);
  assert.match(css('launchpad.css'), /\.home-hero-card-link\.is-primary \{ background: var\(--oe-primary-bg\)/);
  assert.match(css('plan.css'), /\.home-hero-title \.is-second \{ color: var\(--oe-state-released\); \}/);
  assert.match(css('plan.css'), /\.home-hero-title \.is-signed \{ color: var\(--oe-state-verified\); \}/);
});

test('"What if…?" panel: the story of the scenario is shown whole, never cut by an ellipsis', async () => {
  const { readFileSync } = await import('node:fs');
  const css = readFileSync(new URL('../apps/web/src/launchpad.css', import.meta.url), 'utf8');
  const rule = /\.what-if-panel-story \{([^}]*)\}/.exec(css)[1];
  assert.doesNotMatch(rule, /line-clamp|overflow: hidden/);
});

test('plan form: amounts in test USDC, the total alone (the limit only once passed), fields aligned on one line', async () => {
  const { readFileSync } = await import('node:fs');
  const src = (f) => readFileSync(new URL(`../apps/web/src/${f}`, import.meta.url), 'utf8');
  const copy = src('copy/en.js');
  assert.match(copy, /'builder\.step\.amount': 'Amount \(test \{symbol\}\)'/);
  assert.match(copy, /'builder\.step\.deadline': 'Deadline \(min after lock, 30 or more\)'/); // 02/12, owner request
  assert.match(copy, /'builder\.total': 'Total: \{total\}'/);
  assert.match(copy, /'builder\.totalOverCap': 'Total: \{total\}, above the \{cap\} limit'/);
  const jsx = src('components/PlanBuilder.jsx');
  assert.match(jsx, /> BigInt\(PLAN_CAP_BASE_UNITS\)\s*\? t\('builder\.totalOverCap'/);
  assert.match(jsx, /t\('builder\.total', \{ total: formatTokenAmount\(check\.totalBaseUnits, token\) \}\)/);
  const css = src('plan.css');
  assert.match(css, /\.builder-step \{[^}]*align-items: end;/);
  assert.match(css, /\.builder-field \{[^}]*justify-content: flex-end;/);
});

test('hero cards: the description reads first, the real-run proof is a green callout', async () => {
  const { readFileSync } = await import('node:fs');
  const css = readFileSync(new URL('../apps/web/src/launchpad.css', import.meta.url), 'utf8');
  assert.match(css, /\.home-hero-card-mode \{ color: var\(--oe-text\); font-size: var\(--oe-fs-lg\);/);
  assert.match(css, /\.home-hero-card-mode \+ \.home-hero-card-facts \{[^}]*border-left: 3px solid var\(--oe-state-released\)/);
});
