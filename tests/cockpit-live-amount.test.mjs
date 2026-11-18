// Scenario catalog: in Run live, a scenario sentence shows an amount only when it is computed from the
// real escrow read in the subgraph (amount + decimals + symbol); otherwise the sentence has no amount. No amount
// literal (e.g. 50,000 USDC) is hard-coded in the live sentences of en.js nor in live-scenarios.js.
import test from 'node:test';
import assert from 'node:assert/strict';
import { COPY, t } from '../apps/web/src/copy/en.js';
import { amountLabel, liveSentence, scenarioSentence } from '../apps/web/src/logic/live-scenarios.js';
import { captionFor, RUN_STATUS } from '../apps/web/src/logic/scenario-run.js';
import { SCENARIOS, scenarioById } from '../apps/web/src/logic/scenarios.js';
import { read } from './cockpit-scenario-helpers.mjs';

// An amount followed by a token symbol ('50,000 USDC', '5 USDC', '1.5 DAI').
const AMOUNT = /\d[\d,]*(\.\d+)?\s+(test\s+)?(USDC|USDT|DAI|ETH|WETH|REACT|lREACT)\b/;
const REAL = Object.freeze({ amount: '5000000', decimals: 6, symbol: 'USDC' });
const NO_DECIMALS = Object.freeze({ amount: '5000000' });

/** Every sentence of a scenario (story + step labels) as Run live renders it for an escrow. */
const liveSentences = (scenario, escrow) => [
  scenarioSentence(scenario.summaryKey, { mode: 'live', escrow }),
  ...scenario.steps.map((s) => scenarioSentence(s.labelKey, { mode: 'live', escrow })),
];

test('amountLabel: amount computed from the real escrow (5 test USDC for 5000000 / 6), null if a piece of data is missing', () => {
  assert.equal(amountLabel(REAL), '5 test USDC');
  assert.equal(amountLabel({ amount: '50000000000', decimals: 6, symbol: 'USDC' }), '50,000 test USDC');
  assert.equal(amountLabel({ amount: '1500000', decimals: '6', symbol: 'USDC' }), '1.5 test USDC');
  assert.equal(amountLabel({ amount: 5n, decimals: 0, symbol: 'TKN' }), '5 test TKN');
  assert.equal(amountLabel(NO_DECIMALS), null, 'without decimals');
  assert.equal(amountLabel({ amount: '5000000', decimals: 6 }), null, 'without symbol');
  assert.equal(amountLabel({ decimals: 6, symbol: 'USDC' }), null, 'without amount');
  assert.equal(amountLabel({ amount: '-5', decimals: 6, symbol: 'USDC' }), null);
  assert.equal(amountLabel({ amount: '5', decimals: 99, symbol: 'USDC' }), null);
  assert.equal(amountLabel(null), null);
});

test('Run live: the S1 sentence shows the real amount, or no amount; never 50,000 test USDC without data', () => {
  const s1 = scenarioById('S1');
  const withAmount = liveSentence(s1.summaryKey, REAL);
  assert.match(withAmount, /\b5 test USDC\b/);
  assert.doesNotMatch(withAmount, /50,000/);
  const withoutAmount = liveSentence(s1.summaryKey, NO_DECIMALS);
  assert.doesNotMatch(withoutAmount, AMOUNT);
  assert.equal(withoutAmount, t('live.scenario.S1.story.noAmount'));
  assert.equal(liveSentence(s1.summaryKey, null), t('live.scenario.S1.story.noAmount'));
  const lock = s1.steps.find((s) => s.event === 'FundsLocked');
  assert.equal(liveSentence(lock.labelKey, REAL), 'You lock 5 test USDC in DAOEscrow');
  assert.doesNotMatch(liveSentence(lock.labelKey, NO_DECIMALS), AMOUNT);
  // Simulate keeps the fixture text (amount of the simulated data).
  assert.equal(scenarioSentence(s1.summaryKey, { mode: 'simulate' }), t(s1.summaryKey));
});

test('no live sentence of any scenario announces an amount missing from the escrow data', () => {
  for (const scenario of SCENARIOS) {
    for (const text of liveSentences(scenario, NO_DECIMALS)) assert.doesNotMatch(text, AMOUNT, `${scenario.id}: "${text}"`);
    for (const text of liveSentences(scenario, null)) assert.doesNotMatch(text, AMOUNT, `${scenario.id}: "${text}"`);
    for (const text of liveSentences(scenario, REAL)) {
      const m = text.match(AMOUNT);
      if (m) assert.equal(m[0], '5 test USDC', `${scenario.id}: only the real amount appears`);
    }
  }
  const s1 = scenarioById('S1');
  const caption = captionFor(s1, { status: RUN_STATUS.RUNNING, current: 0, mode: 'live', escrow: NO_DECIMALS });
  assert.doesNotMatch(caption, AMOUNT, 'Run live caption without an amount');
  assert.match(captionFor(s1, { status: RUN_STATUS.RUNNING, current: 0, mode: 'live', escrow: REAL }), /5 test USDC/);
});

test('each live sentence of each scenario: no amount if decimals, symbol or escrow is missing; real amount otherwise', () => {
  const MISSING = [null, undefined, {}, NO_DECIMALS, { amount: '5000000', decimals: 6 }, { decimals: 6, symbol: 'USDC' }];
  let liveKeys = 0;
  for (const scenario of SCENARIOS) {
    for (const key of [scenario.summaryKey, ...scenario.steps.map((s) => s.labelKey)]) {
      for (const escrow of MISSING) {
        const text = liveSentence(key, escrow);
        assert.doesNotMatch(text, AMOUNT, `${scenario.id} ${key} (${JSON.stringify(escrow)}): "${text}"`);
        assert.doesNotMatch(text, /\{amount\}/, `${key}: template not filled`);
      }
      if (!COPY[`live.${key}`]) continue;
      liveKeys += 1;
      assert.equal(liveSentence(key, NO_DECIMALS), t(`live.${key}.noAmount`), `${key}: variant without amount`);
      assert.match(liveSentence(key, REAL), /\b5 test USDC\b/, `${key}: real amount of the escrow`);
      assert.match(liveSentence(key, { amount: '2500000000000000000', decimals: 18, symbol: 'TKN' }), /\b2\.5 test TKN\b/, `${key}: other token`);
    }
  }
  assert.ok(liveKeys >= 1, 'at least one live sentence carries an amount');
});

test('no hard-coded amount literal in the live sentences of en.js nor in live-scenarios.js', () => {
  const liveKeys = Object.keys(COPY).filter((k) => k.startsWith('live.scenario.') || k.startsWith('live.steps.'));
  assert.ok(liveKeys.length >= 4);
  for (const k of liveKeys) {
    assert.doesNotMatch(COPY[k], AMOUNT, `${k}: amount literal`);
    assert.doesNotMatch(COPY[k], /\d{1,3}(,\d{3})+/, `${k}: number literal`);
    if (!k.endsWith('.noAmount')) assert.match(COPY[k], /\{amount\}/, `${k}: parameterised amount`);
  }
  // Each sentence whose Simulate text carries an amount has a live variant.
  for (const [k, v] of Object.entries(COPY)) {
    if ((k.startsWith('scenario.') || k.startsWith('steps.')) && AMOUNT.test(v)) {
      assert.ok(COPY[`live.${k}`] && COPY[`live.${k}.noAmount`], `${k}: live variants expected`);
    }
  }
  const src = read('apps', 'web', 'src', 'logic', 'live-scenarios.js');
  assert.doesNotMatch(src, AMOUNT);
  assert.doesNotMatch(src, /USDC/);
  assert.doesNotMatch(src, /50[,  ]?000/);
  assert.doesNotMatch(src, /decimals\s*[:=]\s*6\b/);
  // No assumed token scale anywhere (literal 6 decimals, 10**6, 1e6, 1_000_000), nor a default symbol.
  const code = src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
  assert.doesNotMatch(code, /(?<![\w.])6n?(?![\w.])/, 'no literal 6 (assumed decimals)');
  assert.doesNotMatch(code, /\b10n?\s*\*\*\s*6n?\b|\b1e6\b|\b1_?000_?000n?\b/, 'no hard-coded 10^6 scale');
  assert.doesNotMatch(code, /symbol\s*(=|\?\?|\|\|)\s*['"`]/, 'no default symbol');
  assert.doesNotMatch(code, /decimals\s*(\?\?|\|\|)\s*\d/, 'no default decimals');
  // The components render the sentences through scenarioSentence (StoryLevel, StepsLevel, ProofLevel).
  for (const c of ['StoryLevel.jsx', 'StepsLevel.jsx', 'ProofLevel.jsx']) {
    assert.match(read('apps', 'web', 'src', 'components', c), /scenarioSentence\(/, c);
  }
  assert.doesNotMatch(read('apps', 'web', 'src', 'components', 'StoryLevel.jsx'), /t\(scenario\.summaryKey\)/);
});
