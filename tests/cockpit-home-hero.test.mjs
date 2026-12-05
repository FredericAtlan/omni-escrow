// Home hero: what it does and that it works, without figures. Eyebrow, title, three steps,
// a proof line shown only when P1 ran on testnet, the card buttons (one primary: Replay in 3D), no 'Or plan your own project'.
import test from 'node:test';
import assert from 'node:assert/strict';
import { COPY, t } from '../apps/web/src/copy/en.js';
import { HERO_STEPS, heroCards, homeHeroLinks, SIGNED_PLAN_HREF } from '../apps/web/src/logic/hero-routes.js';
import { parseRoute } from '../apps/web/src/logic/routes.js';
import { MAIN_PLAN_ID, planById } from '../apps/web/src/logic/scenarios.js';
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

test('eyebrow, title and the three steps, word for word; no sentence repeating the steps', () => {
  assert.equal(t('home.hero.eyebrow'), 'Set it and forget it · Ethereum Sepolia · Reactive Network');
  // Title changed on 17/11: it no longer speaks of one payment mode only (two cards, P1 and P4); on 05/12 it names the
  // third way to pay, the signed plan.
  assert.equal(t('home.hero.title'), 'Build a pool. The budget is locked; Reactive pays each trade — per task, continuously or on a signed plan.');
  // The sentence under the title said the three steps again: removed on 17/11, the steps carry it.
  assert.equal(COPY['home.hero.sentence'], undefined);
  assert.deepEqual(HERO_STEPS.map((s) => [t(s.titleKey), t(s.bodyKey)]), [
    ['Your money is locked once, up front.', 'One escrow per step of your project.'],
    ['The trade is paid when the work is approved.', 'Reactive sees the approval and pays. Nobody presses pay.'],
    ['Late or missed? The rules you both signed apply.', 'No reminder, no action from you.'],
  ]);
  // Order on screen: eyebrow, title, the budget schema, the three promises, the cards (the proof is the fact line of P1), card buttons.
  const order = ["t('home.hero.eyebrow')", "t('home.hero.title')", "t('home.hero.budget.title')", 'HERO_STEPS.map', 'card.facts.map', 'home-hero-card-actions'];
  const at = order.map((s) => CODE.indexOf(s));
  assert.ok(at.every((i) => i > 0), 'every part rendered');
  for (let i = 1; i < at.length; i += 1) assert.ok(at[i] > at[i - 1], order[i]);
});

test('proof line and "Real run, with proofs" (Real run of P1, its audit open) only when P1 has a testnet association', () => {
  const links = homeHeroLinks(CONFIG);
  assert.ok(links.proof);
  assert.equal(t(links.proof.textKey), 'Tested for real on Ethereum Sepolia: 6 escrows, 5 steps paid by Reactive Network, 1 refund by the Reactive cron, re-assigned to a new trade.');
  assert.match(t(links.proof.textKey), /Reactive/, 'Reactive named in the first lines (lot 2)');
  assert.equal(t(links.proof.linkKey), 'Real run, with proofs');
  assert.equal(links.proof.href, '#/scenario/P1/real-run?audit=1');
  assert.deepEqual({ ...parseRoute(links.proof.href) }, { screen: 'plan', id: 'P1', mode: 'live', audit: true });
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

test('actions: card buttons (one primary, Watch in 3D), then the signed-plan card with "Plan your own"', () => {
  const links = homeHeroLinks(CONFIG);
  assert.equal('primary' in links, false, '"Watch the pool project" replaced by the card buttons (17/11)');
  assert.equal('secondary' in links, false);
  assert.equal('planOwn' in links, false, '"Try with your wallet" opens the same form, pre-filled (17/11)');
  assert.equal(COPY['home.hero.planOwnLink'], undefined);
  const [p1, p4] = heroCards(CONFIG);
  for (const card of [p1, p4]) assert.deepEqual(card.links.filter((l) => l.primary).map((l) => l.label), ['Watch in 3D']);
  // Signed plan (03/12): 'Try with your wallet' left the P1 card; P4 never had it.
  for (const card of [p1, p4]) assert.equal(card.links.find((l) => l.key === 'wallet'), undefined, card.id);
  assert.equal((CODE.match(/<button\b/g) ?? []).length, 0, 'links only, no button element');
  assert.match(CODE, /l\.primary \? ' is-primary' : ''/);
  // Signed plan (03/12): 'Plan your own' is the primary button of the third card (#/plan/sign); under the cards the
  // 'Why a signed plan' rectangle (05/12, it replaced the explainer) leads to the same form. The old paragraph is gone.
  assert.match(CODE, /<SignedPlanCard runs=\{signedRuns\} ownHref=\{SIGNED_PLAN_HREF\} \/>/);
  assert.deepEqual({ ...parseRoute(SIGNED_PLAN_HREF) }, { screen: 'planSign' });
  assert.match(CODE, /<SignedPlanWhy planHref=\{SIGNED_PLAN_HREF\} \/>/);
  assert.doesNotMatch(CODE, /home-hero-own/);
  assert.doesNotMatch(CODE, /home\.hero\.testWallet|onWatch/);
  // Readable at 1280×720 and on a phone: dedicated rules, and the phone query of plan.css.
  const css = read('apps', 'web', 'src', 'plan.css');
  assert.match(css, /\.home-hero-steps \{/);
  assert.match(css, /@media \(max-width: 760px\) \{[^}]*\.home-hero \{/);
});

test('top of the page (05/12): the budget schema on the left with its title, the three promises on the right, one column under 900 px', () => {
  assert.equal(t('home.hero.budget.title'), 'Where the budget goes');
  assert.equal(t('home.hero.budget.lead'), 'Five steps, each paid when approved. One step comes back and is locked again.');
  // The sentence says five steps: the schema draws as many as the plan of the pool project has.
  assert.equal(planById(MAIN_PLAN_ID).steps.length, 5);
  assert.ok(CODE.indexOf('className="home-budget"') < CODE.indexOf('HERO_STEPS.map'), 'budget schema first (left), promises second (right)');
  const css = read('apps', 'web', 'src', 'plan.css');
  assert.match(css, /\.home-hero-row \{ display: grid; grid-template-columns: minmax\(0, 1\.15fr\) minmax\(0, 1fr\);/);
  assert.match(css, /@media \(max-width: 900px\) \{\s*\.home-hero-row \{ grid-template-columns: minmax\(0, 1fr\); \}/);
  assert.match(read('apps', 'web', 'src', 'launchpad.css'), /@media \(max-width: 900px\) \{\s*\.jury-path \{ grid-template-columns: minmax\(0, 1fr\); \}/);
});
