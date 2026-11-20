// "Launchpad" home page: no more filter row; two sections (Single S1–S5,
// Extended E1–E6); each card carries what can be done with its scenario ("Test with your wallet",
// "See the real run", or its note) and its result sentence; no more "Key question" label; step
// trail, split of the promise and contract of the launchpad.css sheet.
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { groupScenarios, idList, idRange, isPlayed, SCENARIO_GROUPS, splitPromise, stepTrail } from '../apps/web/src/logic/picker.js';
import { cardCopy, SCENARIOS, scenarioById } from '../apps/web/src/logic/scenarios.js';
import { COPY, hasCopy, t } from '../apps/web/src/copy/en.js';
import { hasWalletScript } from '../apps/web/src/logic/wallet-scripts.js';
import { parseRoute, routeHash, TRY } from '../apps/web/src/logic/routes.js';

const MAPPING = JSON.parse(readFileSync(new URL('../config/live-scenarios.json', import.meta.url), 'utf8'));
const read = (rel) => readFileSync(new URL(`../${rel}`, import.meta.url), 'utf8');
const ids = (list) => list.map((s) => s.id);

test('no more filters: files, keys and styles removed; the three sections stay displayed', () => {
  assert.equal(existsSync(new URL('../apps/web/src/components/PickerFilters.jsx', import.meta.url)), false);
  assert.equal(existsSync(new URL('../apps/web/src/logic/picker-filters.js', import.meta.url)), false);
  assert.deepEqual(Object.keys(COPY).filter((k) => k.startsWith('picker.filter.')), []);
  assert.doesNotMatch(read('apps/web/src/launchpad.css'), /lp-chip|lp-filters/);
  const picker = read('apps/web/src/components/ScenarioPicker.jsx');
  assert.doesNotMatch(picker, /PickerFilters|filterScenarios|useState\(\s*['"]all/);
  // Only home page state: the scenario shown by the hero animation (click on a card; S1, or the one we come back from).
  assert.match(picker, /const \[heroId, setHeroId\] = useState\(\(\) => \(focusId && scenarioById\(focusId\) \? focusId : 'S1'\)\);/);
  // Three sections told by outcome, each with its catalog scenarios; each scenario in a single one.
  assert.match(picker, /const GROUPS = groupScenarios\(SCENARIOS\);/);
  const groups = groupScenarios(SCENARIOS);
  assert.deepEqual(groups.map((g) => g.id), ['promise', 'cheat', 'failure']);
  assert.deepEqual(groups.map((g) => idList(g.list)), ['S1 · S2 · S4 · S5 · E3', 'S3 · E6 · E2', 'E1 · E4 · E5']);
  const placed = groups.flatMap((g) => g.list.map((s) => s.id));
  assert.equal(new Set(placed).size, placed.length, 'no scenario in two sections');
  assert.deepEqual([...placed].sort(), SCENARIOS.map((s) => s.id).sort(), 'the whole catalog is on the home page');
  assert.equal(t('picker.group.promise'), 'It does what it promises');
  assert.equal(t('picker.group.cheat'), 'Someone cheats');
  assert.equal(t('picker.group.failure'), 'The network fails');
  for (const g of SCENARIO_GROUPS) assert.ok(t(`picker.group.${g.id}.note`).length > 10, g.id);
  assert.equal(idList([]), null);
  assert.equal(idRange([]), null);
  assert.equal(idRange([{ id: 'S3' }]), 'S3');
});

test('no more "Key question" / "Jury pick" label; the question stays a discreet subtitle', () => {
  for (const v of Object.values(COPY)) assert.doesNotMatch(v, /^(Key questions?|Jury pick)$/);
  const card = read('apps/web/src/components/ScenarioCard.jsx');
  const css = read('apps/web/src/launchpad.css');
  assert.doesNotMatch(card + css, /lp-card-jury|is-jury/);
  assert.match(card, /\{copy\.question && <span className="lp-card-question">\{copy\.question\}<\/span>\}/);
  for (const s of SCENARIOS) {
    const copy = cardCopy(s);
    assert.equal(copy.question, s.question ? t(`picker.question.${s.id}`) : null, s.id);
    assert.equal('jury' in copy, false);
  }
});

test('card: no button inside a button; body → Simulate, "Test with your wallet" → Your wallet, "See the real run" → Real run', () => {
  const card = read('apps/web/src/components/ScenarioCard.jsx');
  assert.doesNotMatch(card, /lp-card-button/);
  // The name is the only button of the body; it is closed before the actions (no nesting).
  const open = card.indexOf('className="lp-card-open"');
  assert.ok(open > 0 && card.indexOf('</button>', open) < card.indexOf('className="lp-card-actions"'));
  assert.match(card, /onClick=\{\(\) => onOpen\(scenario\.id, 'simulate'\)\}/);
  assert.match(card, /\{walletScript && \(/);
  assert.match(card, /onClick=\{\(\) => onOpen\(scenario\.id, 'wallet'\)\}/);
  assert.match(card, /const realRun = scenario\.live && played === true;/);
  assert.match(card, /onClick=\{\(\) => onOpen\(scenario\.id, 'live'\)\}/);
  assert.match(card, /\{!realRun && \(/, 'note only without a Real run button');
  const css = read('apps/web/src/launchpad.css');
  assert.match(css, /\.lp-card-open::after \{ content: ''; position: absolute; inset: 0;/, 'clickable card body');
  assert.match(css, /\.lp-card-actions \{ position: relative; z-index: 1;/);
  assert.match(css, /\.lp-card-actions button \{[^}]*min-height: var\(--oe-target\)/, "target: 32 px with a mouse, 44 px with a finger (cockpit-density)");
  // Data: all eleven scenarios have a wallet script. A card only offers "See the real run" for a scenario
  // actually played on testnet (present in config/live-scenarios.json); the others say they have not
  // been yet. After a redeployment, scenarios are replayed one by one: never a fake "played".
  assert.deepEqual(ids(SCENARIOS.filter((s) => hasWalletScript(s))), ['S1', 'S2', 'S3', 'S4', 'S5', 'E1', 'E2', 'E3', 'E4', 'E5', 'E6']);
  for (const s of SCENARIOS) {
    const inMapping = Object.prototype.hasOwnProperty.call(MAPPING, s.id);
    assert.equal(isPlayed(s, MAPPING), inMapping, `${s.id}: played if and only if in the mapping`);
    if (!inMapping) assert.equal(cardCopy(s, { played: false }).mention, 'Not run on testnet yet', s.id);
  }
  // Every scenario is played on testnet: no "Simulate only" card.
  for (const s of SCENARIOS) assert.equal(s.live, true, s.id);
  assert.equal(cardCopy(scenarioById('E1'), { played: false }).mention, 'Not run on testnet yet');
});

test('each scenario has its result sentence, coloured by the tone of its final state with an icon', () => {
  for (const s of SCENARIOS) {
    assert.ok(hasCopy(`picker.outcome.${s.id}`), s.id);
    assert.equal(cardCopy(s).outcome, t(`picker.outcome.${s.id}`));
    assert.ok(t(`picker.outcome.${s.id}`).length <= 60, s.id);
  }
  // Vocabulary of the pool story: the beneficiary is shown as the trade.
  assert.equal(t('picker.outcome.S1'), 'Trade paid');
  assert.equal(t('picker.outcome.E1'), 'Trade paid via fallback');
  const card = read('apps/web/src/components/ScenarioCard.jsx');
  assert.doesNotMatch(card, /StateBadge/, 'no more state badge on the card');
  assert.match(card, /stateStyle\(STATE\[scenario\.endState\], \{ fallback: scenario\.endFallback \}\)/);
  assert.match(card, /<Icon name=\{end\.icon\} size=\{12\} \/> \{copy\.outcome\}/);
  assert.match(read('apps/web/src/launchpad.css'), /\.lp-card-outcome \{[^}]*color: var\(--oe-tone/);
});

test('banner: no second S1 entry (duplicate of the card); #/try always leads to S1 in Your wallet mode', () => {
  assert.deepEqual({ ...TRY }, { screen: 'scenario', id: 'S1', mode: 'wallet' });
  assert.equal(routeHash(TRY), '#/scenario/S1/wallet');
  assert.deepEqual({ ...parseRoute('#/try') }, { ...TRY });
  const picker = read('apps/web/src/components/ScenarioPicker.jsx');
  assert.doesNotMatch(picker, /lp-try|onTryWallet|onPlayTour/, 'everything starts from the cards: no entry button in the banner');
  assert.match(picker, /<HeroLoop scenarioId=\{heroId\}/);
});

test('card: "See the real run with proof" and "See the simulation"', () => {
  assert.equal(t('picker.card.realRun'), 'See the real run with proof');
  assert.equal(t('picker.card.simulate'), 'See the simulation');
  const card = read('apps/web/src/components/ScenarioCard.jsx');
  assert.match(card, /className="lp-card-sim"[\s\S]*?onClick=\{\(\) => onOpen\(scenario\.id, 'simulate'\)\}/);
});

test('step trail: one mark per catalog step, rejection and wait typed', () => {
  for (const s of SCENARIOS) assert.equal(stepTrail(s).length, s.steps.length, s.id);
  assert.deepEqual(stepTrail(scenarioById('S1')).map((m) => m.tone), ['LOCKED', 'VERIFIED', 'RELEASED']);
  assert.deepEqual(stepTrail(scenarioById('S3')).map((m) => m.kind), ['transition', 'rejected']);
  assert.deepEqual(stepTrail(scenarioById('S2')).map((m) => m.kind), ['transition', 'wait', 'transition']);
  const e1 = stepTrail(scenarioById('E1'));
  assert.ok(e1.some((m) => m.tone === 'FALLBACK'), 'E1: FallbackClaimed');
  assert.equal(e1.at(-1).kind, 'skipped', 'E1: late callback ignored');
});

test('hero promise: split at the first comma, text intact', () => {
  const p = splitPromise(t('app.promise'));
  assert.equal(`${p.lead} ${p.highlight}`, t('app.promise'));
  assert.equal(p.highlight, 'then the payout runs automatically.');
  // The promise separates the human approval (Who approves) from the automatic release.
  assert.match(t('app.promise'), /^Who approves signs off/);
  assert.doesNotMatch(t('app.promise'), /no human/i);
  assert.match(t('wallet.done.released'), /Who approves signed off/);
  assert.doesNotMatch(t('wallet.done.released'), /no human/i);
  assert.deepEqual(splitPromise('No comma here'), { lead: '', highlight: 'No comma here' });
});

test('launchpad.css: colour literals only in :root, durations ≤ 300 ms, reduced motion, 44 px targets', () => {
  const css = read('apps/web/src/launchpad.css').replace(/\/\*[\s\S]*?\*\//g, '');
  const rest = css.replace(/:root\s*\{[^}]*\}/g, '');
  assert.equal(/#[0-9a-fA-F]{3,8}\b|\brgba?\(|\bhsla?\(/.exec(rest), null, 'colour literal outside :root');
  for (const m of css.matchAll(/(\d+)ms/g)) assert.ok(Number(m[1]) <= 300, `${m[0]} > 300 ms`);
  assert.match(css, /@media \(prefers-reduced-motion: reduce\)/);
  for (const m of css.matchAll(/transition:\s*([^;]+);/g)) {
    for (const part of m[1].split(/,(?![^(]*\))/)) assert.match(part.trim(), /^(transform|opacity)\b/, part);
  }
  assert.match(read('apps/web/src/components/ScenarioPicker.jsx'), /import '\.\.\/launchpad\.css';/);
});

test('home page: no misleading "human signers" seal, texts taken from en.js', () => {
  for (const f of ['ScenarioPicker.jsx', 'ScenarioCard.jsx', 'HeroLoop.jsx']) {
    const src = read(`apps/web/src/components/${f}`);
    assert.doesNotMatch(src, /BYPASSED|0 \/ 0/i, f);
  }
});
