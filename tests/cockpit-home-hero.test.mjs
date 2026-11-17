// Home hero: what it does and that it works, without figures. Eyebrow, unchanged title, one sentence, three steps,
// a proof line shown only when P1 ran on testnet, one primary button and the expected links.
import test from 'node:test';
import assert from 'node:assert/strict';
import { COPY, t } from '../apps/web/src/copy/en.js';
import { HERO_STEPS, heroCards, homeHeroLinks } from '../apps/web/src/logic/hero-routes.js';
import { parseRoute } from '../apps/web/src/logic/routes.js';
import { read } from './cockpit-scenario-helpers.mjs';

const CONFIG = JSON.parse(read('config', 'live-scenarios.json'));
const HERO = read('apps', 'web', 'src', 'components', 'HomeHero.jsx');
const CODE = HERO.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');

test('no figure in the hero: no 0.85 USDC, 0.15 USDC nor 4 approvals, no live read', () => {
  const heroCopy = Object.entries(COPY).filter(([k]) => k.startsWith('home.hero.')).map(([, v]) => v).join('\n');
  for (const text of [HERO, heroCopy]) {
    assert.doesNotMatch(text, /0\.85 USDC|0\.15 USDC|4 approvals/);
  }
  assert.doesNotMatch(CODE, /heroStats|lp-stats|createPlanLiveSource|formatPlanAmount/);
});

test('eyebrow, title, sentence and the three steps, word for word', () => {
  assert.equal(t('home.hero.eyebrow'), 'Set it and forget it · Ethereum Sepolia · Reactive Network');
  // Title changed on 17/11: it no longer speaks of one payment mode only (two cards, P1 and P4).
  assert.equal(t('home.hero.title'), 'Build a pool. Pay by the step, or by the second.');
  assert.equal(t('home.hero.sentence'), 'Lock the budget once. Approve a step, the trade is paid. Miss a deadline, the money comes back to you.');
  assert.deepEqual(HERO_STEPS.map((s) => [t(s.titleKey), t(s.bodyKey)]), [
    ['Lock the budget once.', 'One escrow per step of your project.'],
    ['Approve a step, the trade is paid.', 'Reactive sees your approval and pays automatically.'],
    ['Missed deadline? The money comes back.', 'No reminder, no action from you.'],
  ]);
  // Order on screen: eyebrow, title, sentence, steps, the two cards (the proof is the fact line of P1), actions.
  const order = ["t('home.hero.eyebrow')", "t('home.hero.title')", "t('home.hero.sentence')", 'HERO_STEPS.map', 'card.facts.map', 'home-hero-actions'];
  const at = order.map((s) => CODE.indexOf(s));
  assert.ok(at.every((i) => i > 0), 'every part rendered');
  for (let i = 1; i < at.length; i += 1) assert.ok(at[i] > at[i - 1], order[i]);
});

test('proof line and "See the proofs" (Real run of P1) only when P1 has a testnet association', () => {
  const links = homeHeroLinks(CONFIG);
  assert.ok(links.proof);
  assert.equal(t(links.proof.textKey), 'Tested for real on Ethereum Sepolia: 6 escrows, 5 trades paid, 1 refund by the cron, re-assigned to a new trade.');
  assert.equal(t(links.proof.linkKey), 'See the proofs');
  assert.equal(links.proof.href, '#/scenario/P1/real-run');
  assert.deepEqual({ ...parseRoute(links.proof.href) }, { screen: 'plan', id: 'P1', mode: 'live' });
  const without = { ...CONFIG };
  delete without.P1;
  assert.equal(homeHeroLinks(without).proof, null);
  assert.equal(homeHeroLinks(null).proof, null);
  // The P1 card shows the proof line and 'See the proofs' only with the association.
  const proven = heroCards(CONFIG)[0];
  assert.deepEqual([...proven.facts], [t(links.proof.textKey)]);
  assert.equal(proven.links.find((l) => l.key === 'proofs').href, links.proof.href);
  for (const cfg of [without, null]) {
    const p1 = heroCards(cfg)[0];
    assert.deepEqual([...p1.facts], []);
    assert.equal(p1.live, false);
    assert.equal(p1.links.find((l) => l.key === 'proofs'), undefined);
  }
  assert.match(CODE, /card\.facts\.map\(/);
});

test('actions: one primary button to the pool project, "Try it with your wallet" and "Or plan your own project"', () => {
  const links = homeHeroLinks(CONFIG);
  assert.equal(t(links.primary.labelKey), 'Watch the pool project');
  assert.deepEqual({ ...parseRoute(links.primary.href) }, { screen: 'plan', id: 'P1' });
  assert.equal(t(links.secondary.labelKey), 'Try it with your wallet');
  assert.deepEqual({ ...parseRoute(links.secondary.href) }, { screen: 'planNew', preset: 'P1' }, 'form pre-filled with the pool');
  assert.equal(t(links.planOwn.labelKey), 'Or plan your own project');
  assert.equal(links.planOwn.href, '#/plan/new');
  assert.equal((CODE.match(/<button\b/g) ?? []).length, 1, 'one button');
  assert.equal((CODE.match(/className="primary/g) ?? []).length, 1, 'one primary action');
  assert.match(CODE, /onClick=\{onWatch\}>\{t\(links\.primary\.labelKey\)\}/);
  assert.match(CODE, /href=\{links\.secondary\.href\}/);
  assert.match(CODE, /href=\{links\.planOwn\.href\}/);
  assert.doesNotMatch(CODE, /home\.hero\.testWallet/, '"Test with your wallet" replaced in the hero');
  // Readable at 1280×720 and on a phone: dedicated rules, and the phone query of plan.css.
  const css = read('apps', 'web', 'src', 'plan.css');
  assert.match(css, /\.home-hero-steps \{/);
  assert.match(css, /@media \(max-width: 760px\) \{[^}]*\.home-hero \{/);
});
