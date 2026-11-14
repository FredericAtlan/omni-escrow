// Scenario catalog of the cockpit: the 11 scenario cards (S1 to S5, E1 to E6), ids reused as
// written. Steps follow the scenario definitions ('Steps (expected)' and 'Chain (expected)');
// chained scenarios are split into chapters. Pure data, importable by node --test.
//
// Each expected step: { id, labelKey, type, event, state, reason?, detailKey? }.
// - type: 'transition' (an ABI event moves or keeps the state), 'wait' (no on-chain event indexed),
//   'attempt_rejected' (a reverted call: no event at all), 'skipped' (CallbackSkipped).
// - event: event name of the frozen ABI (checked against packages/contracts/abi/*.json by the tests) or null.
// - state: expected ABI state name after the step (LOCKED, VERIFIED, RELEASED, REFUNDED) or null.
// fixture: file of packages/subgraph/mock/fixtures, or null ('Fixture not available yet').
import { t } from '../copy/en.js';

export const STEP_TYPES = Object.freeze({
  TRANSITION: 'transition',
  WAIT: 'wait',
  REJECTED: 'attempt_rejected',
  SKIPPED: 'skipped',
});

const tr = (id, event, state) => Object.freeze({ id, labelKey: `steps.${id}`, type: STEP_TYPES.TRANSITION, event, state });
const wait = (id, state, detailKey = 'step.noEvent') => Object.freeze({ id, labelKey: `steps.${id}`, type: STEP_TYPES.WAIT, event: null, state, detailKey });
const note = (id, state) => wait(id, state, null);
const rejected = (id, reason, state) => Object.freeze({ id, labelKey: `steps.${id}`, type: STEP_TYPES.REJECTED, event: null, state, reason });
const skipped = (id, state) => Object.freeze({ id, labelKey: `steps.${id}`, type: STEP_TYPES.SKIPPED, event: 'CallbackSkipped', state });
const chapter = (titleKey, steps, fixture) => Object.freeze({ titleKey, steps: Object.freeze(steps), ...(fixture ? { fixture } : {}) });

function scenario({ id, kind, live, question, endState, endFallback = false, fixture = null, fixtureEscrowIds = null, noteKey = null, chapters }) {
  return Object.freeze({
    id,
    kind,
    titleKey: `scenario.${id}.name`,
    summaryKey: `scenario.${id}.story`,
    // Optional honest note shown under the story (e.g. E2: the proof is bounded by the current deadline).
    noteKey,
    live,
    // The scenario answers a key question of the home page (copy picker.question.<id>).
    question,
    endState,
    endFallback,
    fixture,
    fixtureEscrowIds: fixtureEscrowIds ? Object.freeze(fixtureEscrowIds) : null,
    chapters: Object.freeze(chapters),
    steps: Object.freeze(chapters.flatMap((c, index) => c.steps.map((s) => Object.freeze({ ...s, chapter: index })))),
  });
}

export const SCENARIOS = Object.freeze([
  scenario({
    id: 'S1', kind: 'single', live: true, question: false, endState: 'RELEASED',
    fixture: 'local-sim.json', fixtureEscrowIds: ['1'],
    chapters: [chapter(null, [tr('S1.lock', 'FundsLocked', 'LOCKED'), tr('S1.proof', 'MilestoneVerified', 'VERIFIED'), tr('S1.release', 'FundsReleased', 'RELEASED')])],
  }),
  scenario({
    id: 'S2', kind: 'single', live: true, question: false, endState: 'REFUNDED',
    fixture: 'local-sim.json', fixtureEscrowIds: ['2'],
    chapters: [chapter(null, [tr('S2.lock', 'FundsLocked', 'LOCKED'), wait('S2.deadline', 'LOCKED'), tr('S2.refund', 'FundsRefunded', 'REFUNDED')])],
  }),
  scenario({
    id: 'S3', kind: 'single', live: true, question: true, endState: 'LOCKED', fixture: 's3.json',
    chapters: [chapter(null, [tr('S3.lock', 'FundsLocked', 'LOCKED'), rejected('S3.forged', 'InvalidSignature', 'LOCKED')])],
  }),
  scenario({
    id: 'S4', kind: 'single', live: true, question: false, endState: 'LOCKED', fixture: 's4.json',
    chapters: [chapter(null, [
      tr('S4.lock', 'FundsLocked', 'LOCKED'), tr('S4.extend', 'DeadlineExtended', 'LOCKED'),
      wait('S4.oldDeadline', 'LOCKED'), note('S4.newDeadline', 'LOCKED'),
    ])],
  }),
  scenario({
    id: 'S5', kind: 'single', live: true, question: false, endState: 'REFUNDED', fixture: 's5.json',
    chapters: [chapter(null, [tr('S5.lock', 'FundsLocked', 'LOCKED'), wait('S5.deadline', 'LOCKED'), tr('S5.refund', 'FundsRefunded', 'REFUNDED')])],
  }),
  scenario({
    id: 'E1', kind: 'chained', live: true, question: true, endState: 'RELEASED', endFallback: true, fixture: 'e1.json',
    chapters: [
      chapter('chapter.E1.1', [tr('E1.lock', 'FundsLocked', 'LOCKED'), tr('E1.proof', 'MilestoneVerified', 'VERIFIED'), wait('E1.noCallback', 'VERIFIED')]),
      chapter('chapter.E1.2', [tr('E1.record', 'EscrowVerified', 'VERIFIED'), wait('E1.delay', 'VERIFIED'), tr('E1.claim', 'FallbackClaimed', 'RELEASED')]),
      chapter('chapter.E1.3', [skipped('E1.late', 'RELEASED')]),
    ],
  }),
  scenario({
    id: 'E2', kind: 'chained', live: true, question: true, endState: 'RELEASED', fixture: 'e2.json', noteKey: 'scenario.E2.note',
    chapters: [
      chapter('chapter.E2.1', [
        tr('E2.lock', 'FundsLocked', 'LOCKED'), tr('E2.proof', 'MilestoneVerified', 'VERIFIED'),
        wait('E2.tick', 'VERIFIED'), tr('E2.release', 'FundsReleased', 'RELEASED'),
      ]),
      // Variant E2b, its own escrow and fixture. A proof is bounded by the CURRENT deadline of the escrow: the CRON
      // refunds after the deadline, then ProofVerifier.submitProof rejects the late proof (error ProofAfterDeadline
      // of the frozen ABI). No MilestoneVerified, no callback, no CallbackSkipped: the escrow stays REFUNDED.
      chapter('chapter.E2.2', [
        tr('E2b.lock', 'FundsLocked', 'LOCKED'), tr('E2b.refund', 'FundsRefunded', 'REFUNDED'),
        rejected('E2b.proof', 'ProofAfterDeadline', 'REFUNDED'),
      ], 'e2b.json'),
    ],
  }),
  scenario({
    id: 'E3', kind: 'chained', live: true, question: false, endState: 'RELEASED', fixture: 'e3.json',
    chapters: [
      chapter('chapter.E3.1', [tr('E3.lock', 'FundsLocked', 'LOCKED'), note('E3.alert', 'LOCKED')]),
      chapter('chapter.E3.2', [tr('E3.extend', 'DeadlineExtended', 'LOCKED'), tr('E3.proof', 'MilestoneVerified', 'VERIFIED'), tr('E3.release', 'FundsReleased', 'RELEASED')]),
    ],
  }),
  scenario({
    id: 'E4', kind: 'chained', live: true, question: true, endState: 'REFUNDED', fixture: 'e4.json',
    chapters: [
      chapter('chapter.E4.1', [tr('E4.lock', 'FundsLocked', 'LOCKED'), note('E4.debt', 'LOCKED'), wait('E4.stalled', 'LOCKED'), note('E4.alert', 'LOCKED')]),
      chapter('chapter.E4.2', [note('E4.topup', 'LOCKED'), tr('E4.catchup', 'FundsRefunded', 'REFUNDED')]),
    ],
  }),
  scenario({
    // e5.json holds the 25 escrows and their 3 CRON ticks (markers 10/10/5); each tick step shows the last escrow
    // refunded by that tick (escrows 10, 20 and 25), so the three steps follow the three ticks in order.
    id: 'E5', kind: 'chained', live: true, question: false, endState: 'REFUNDED',
    fixture: 'e5.json', fixtureEscrowIds: ['10', '20', '25'],
    chapters: [chapter('chapter.E5.1', [
      tr('E5.lock', 'FundsLocked', 'LOCKED'), tr('E5.tick1', 'FundsRefunded', 'REFUNDED'), tr('E5.tick2', 'FundsRefunded', 'REFUNDED'), tr('E5.tick3', 'FundsRefunded', 'REFUNDED'),
    ])],
  }),
  scenario({
    id: 'E6', kind: 'chained', live: true, question: true, endState: 'RELEASED', fixture: 'e6.json',
    chapters: [
      chapter('chapter.E6.1', [tr('E6.lock', 'FundsLocked', 'LOCKED'), rejected('E6.forged', 'InvalidSignature', 'LOCKED')]),
      chapter('chapter.E6.2', [tr('E6.proof', 'MilestoneVerified', 'VERIFIED'), tr('E6.release', 'FundsReleased', 'RELEASED')]),
    ],
  }),
]);

export const SCENARIO_IDS = Object.freeze(SCENARIOS.map((s) => s.id));

/** Scenario by id, or null. */
export function scenarioById(id) {
  return SCENARIOS.find((s) => s.id === id) ?? null;
}

/** True when the scenario can be played in Simulate (a typed fixture exists for it). */
export function hasFixture(scenario) {
  return Boolean(scenario && scenario.fixture);
}

/** Fixture files of a scenario (main fixture plus chapter fixtures, e.g. E2 + E2b), without duplicates. */
export function fixtureFiles(scenario) {
  if (!hasFixture(scenario)) return [];
  return [...new Set([scenario.fixture, ...scenario.chapters.map((c) => c.fixture).filter(Boolean)])];
}

/**
 * Card texts of a scenario (home page), every string read from the copy table. `played` (optional): whether the
 * scenario has testnet escrows in config/live-scenarios.json. A live scenario never played says 'Not run on testnet
 * yet' rather than 'Live on testnet'; without `played` the card keeps the catalog wording.
 */
export function cardCopy(scenario, { played } = {}) {
  const chapters = scenario.chapters.length;
  const liveKey = !scenario.live ? 'picker.card.live.simOnly'
    : played === false ? 'live.notRunOnTestnet' : 'picker.card.live.yes';
  return {
    id: scenario.id,
    name: t(scenario.titleKey),
    story: t(scenario.summaryKey),
    live: t(liveKey),
    liveTag: !scenario.live ? 'sim-only' : played === false ? 'not-run' : 'live',
    // Card mention when it has no 'See the real run' button: Simulate only with its reason, or not run yet.
    mention: !scenario.live ? t('live.unavailable.simOnly') : t(liveKey),
    chapters: scenario.kind === 'chained' ? (chapters > 1 ? t('picker.card.chapters', { n: chapters }) : t('picker.card.chapter')) : null,
    // Key question of a scenario (catalog flag `question`): a plain subtitle under the name, no badge.
    question: scenario.question ? t(`picker.question.${scenario.id}`) : null,
    // Outcome in words (end state of the catalog); the card colours it with the end state tone.
    outcome: t(`picker.outcome.${scenario.id}`),
    noFixture: hasFixture(scenario) ? null : t('picker.card.noFixture'),
    openLabel: t('picker.card.show', { id: scenario.id, name: t(scenario.titleKey) }),
  };
}

/** Index of the chapter of a step, its 1-based number and its title (null for single scenarios). */
export function chapterOf(scenario, stepIndex) {
  const step = scenario.steps[stepIndex];
  if (!step) return null;
  const c = scenario.chapters[step.chapter];
  return { index: step.chapter, number: step.chapter + 1, total: scenario.chapters.length, title: c.titleKey ? t(c.titleKey) : null };
}
