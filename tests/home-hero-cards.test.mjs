// Home hero, finish of the two cards (17/11): P1 'I pay each trade when its step is done' and P4 'I buy the kit and hire the
// trades' share one shape (title, optional badge, text, fact line, links), one template, one link class with one
// font-size; the 3D link of P1 opens the replay of P1 directly; 'Plan it' on P1 only when ?scenario=P1 opens its plan view.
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
  assert.match(CODE, /<a className=\{l\.className\} href=\{l\.href\}>\{l\.label\}<\/a>/);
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

test('3D link: See it in 3D of P1 opens the replay of P1; See the proofs keeps its target; P4 3D link has scenario=P4', () => {
  const [p1, p4] = heroCards(CONFIG);
  const see3d = p1.links.find((l) => l.label === 'See it in 3D');
  assert.equal(see3d.href, './pool-3d.html?scenario=P1&view=3d');
  assert.match(see3d.href, /scenario=P1/);
  const proofs = p1.links.find((l) => l.label === 'See the proofs');
  assert.equal(proofs.href, homeHeroLinks(CONFIG).proof.href);
  assert.equal(proofs.href, '#/scenario/P1/real-run');
  assert.match(p4.links.find((l) => l.label === 'See it in 3D').href, /scenario=P4/);
});

test('symmetry: Plan it on P1 if and only if ?scenario=P1 opens the plan view of P1; shared links in the same order', () => {
  const entry = resolveEntry('?scenario=P1');
  const expected = entry.scenario === 'P1' && entry.screen === 'plan';
  assert.equal(p1HasPlanView(), expected);
  const [p1, p4] = heroCards(CONFIG);
  const plan = p1.links.find((l) => l.label === 'Plan it');
  if (expected) {
    assert.equal(plan.href, './pool-3d.html?scenario=P1');
    // P4's links ('Plan it', 'See it in 3D') come first on P1, at the same places; P1 adds only 'See the proofs'.
    assert.deepEqual(p1.links.slice(0, p4.links.length).map((l) => l.label), p4.links.map((l) => l.label));
    assert.deepEqual(p1.links.slice(p4.links.length).map((l) => l.label), ['See the proofs']);
  } else {
    assert.equal(plan, undefined);
  }
  // Without a testnet association P1 has exactly the links of P4, in the same order.
  const bare = heroCards(null)[0];
  assert.deepEqual(bare.links.map((l) => l.label), p4.links.map((l) => l.label));
});

test('copy: card texts in English, no 0x value, no % on P4, no 2D view button', () => {
  const cards = heroCards(CONFIG);
  const text = cards.flatMap((c) => [c.title, c.text, c.badge ?? '', ...c.facts, ...c.links.map((l) => l.label)]).join('\n');
  assert.doesNotMatch(text, /[À-ÿœ]/);
  assert.doesNotMatch(text, /0x[0-9a-fA-F]/);
  const p4 = cards[1];
  assert.doesNotMatch([p4.title, p4.text, ...p4.facts, ...p4.links.map((l) => l.label)].join(' '), /%/);
  assert.equal(COPY['home.hero.p1.plan'], 'Plan it');
  assert.doesNotMatch(HERO, /2D view/);
});
