// Security finding M-1 fixed: variant E2b replayed by the cockpit: ProofVerifier.submitProof rejects a proof
// submitted after the CURRENT deadline of the escrow (custom error of the frozen ABI, read from
// packages/contracts/abi/ProofVerifier.json, never written by hand). E2b: lock → CRON refund (state 3) → late proof
// rejected (attempt, no event): no MilestoneVerified, no callback, no CallbackSkipped, the escrow stays REFUNDED.
import test from 'node:test';
import assert from 'node:assert/strict';
import { hasCopy, t } from '../apps/web/src/copy/en.js';
import { errorEntry, errorInputNames, errorSignature } from '../apps/web/src/logic/abi-events.js';
import { reducer, initialState } from '../apps/web/src/logic/cockpit-reducer.js';
import { STATE, toState } from '../apps/web/src/logic/escrow-states.js';
import { proofLink } from '../apps/web/src/logic/explorers.js';
import { REVERT_REASONS, validateFixture } from '../apps/web/src/logic/fixtures.js';
import { EVENT_TO_EDGES, REJECTED_ATTEMPT_EDGE } from '../apps/web/src/logic/graph-model.js';
import { scenarioById, STEP_TYPES } from '../apps/web/src/logic/scenarios.js';
import { stepAnimation } from '../apps/web/src/logic/scenario-run.js';
import { fixtureToEvents } from '../apps/web/src/logic/sources/sim-source.js';
import { STATUS_CODES } from '../packages/subgraph/shared/transitions.mjs';
import { readFrozenAbi } from './abi-utils.mjs';
import { ABI_EVENT_NAMES, abiEntry, fixtureProblems, mockStore, read, readFixture, simulate } from './cockpit-scenario-helpers.mjs';

const PV_ABI = readFrozenAbi('ProofVerifier');
// Name of the error taken from the ABI file itself (the entry whose inputs carry the deadline), not from a literal.
const LATE_ERROR = PV_ABI.find((e) => e.type === 'error' && (e.inputs ?? []).some((i) => i.name === 'deadline'));
const ev = (contract, name) => abiEntry(contract, 'event', name).name;
const MILESTONE_VERIFIED = ev('ProofVerifier', 'MilestoneVerified');
const ESCROW_VERIFIED = ev('DAOEscrow', 'EscrowVerified');
const CALLBACK_SKIPPED = ev('DAOEscrow', 'CallbackSkipped');
const FUNDS_RELEASED = ev('DAOEscrow', 'FundsReleased');
const FUNDS_REFUNDED = ev('DAOEscrow', 'FundsRefunded');
const FORBIDDEN_EVENTS = [MILESTONE_VERIFIED, ESCROW_VERIFIED, CALLBACK_SKIPPED, FUNDS_RELEASED];
const errorInputs = (contract, name) => errorInputNames(readFrozenAbi(contract), name);

/** Current deadline of an escrow in a fixture: last DeadlineExtended.newDeadline, else EscrowTermsSet.deadline. */
function currentDeadline(fixture, escrowId) {
  const mine = fixture.events.filter((e) => String(e.args.escrowId) === String(escrowId));
  const extended = mine.filter((e) => e.event === ev('DAOEscrow', 'DeadlineExtended'));
  if (extended.length > 0) return String(extended.at(-1).args.newDeadline);
  return String(mine.find((e) => e.event === ev('DAOEscrow', 'EscrowTermsSet')).args.deadline);
}

test('ProofVerifier error read from the frozen ABI: signature derived from the inputs (escrowId uint256, deadline uint64)', () => {
  assert.ok(LATE_ERROR, 'error entry with a deadline input in ProofVerifier.json');
  assert.deepEqual(LATE_ERROR.inputs.map((i) => [i.name, i.type]), [['escrowId', 'uint256'], ['deadline', 'uint64']]);
  const entry = errorEntry(PV_ABI, LATE_ERROR.name);
  assert.equal(entry, LATE_ERROR);
  const derived = `${LATE_ERROR.name}(${LATE_ERROR.inputs.map((i) => i.type).join(',')})`;
  assert.equal(errorSignature(PV_ABI, LATE_ERROR.name), derived);
  assert.equal(errorSignature(PV_ABI, 'NoSuchError'), null);
  assert.deepEqual(errorInputNames(PV_ABI, LATE_ERROR.name), ['escrowId', 'deadline']);
  assert.ok(REVERT_REASONS.includes(LATE_ERROR.name), 'rejection reason known to the cockpit');
  assert.match(t(`reason.${LATE_ERROR.name}`), new RegExp(`^${LATE_ERROR.name}: .*current deadline`));
  // abi.js (browser) exposes access to errors by name, on the same JSON files.
  const abiJs = read('apps', 'web', 'src', 'logic', 'abi.js');
  assert.match(abiJs, /export function errorOf\(contract, name\)/);
  assert.match(abiJs, /packages\/contracts\/abi\/ProofVerifier\.json/);
  // This test file does not write the signature as a literal.
  const self = read('tests', 'cockpit-late-proof-rejected.test.mjs');
  assert.ok(!self.includes(derived), 'signature never written by hand');
});

test('e2b.json: no MilestoneVerified, EscrowVerified, CallbackSkipped or FundsReleased; final state 3; a single rejected step referencing the ABI error', () => {
  assert.deepEqual(fixtureProblems('e2b.json'), []);
  const fixture = readFixture('e2b.json');
  assert.deepEqual(validateFixture(fixture, { eventNames: ABI_EVENT_NAMES, errorInputs }), [], 'errorArgs = ABI inputs');
  for (const name of FORBIDDEN_EVENTS) assert.ok(!fixture.events.some((e) => e.event === name), `no ${name}`);
  assert.equal(fixture.attempts.length, 1, 'exactly one rejected attempt');
  const [attempt] = fixture.attempts;
  assert.equal(attempt.reason, LATE_ERROR.name, 'the fixture references the name of the ABI error');
  assert.equal(attempt.abi, 'packages/contracts/abi/ProofVerifier.json');
  assert.equal(attempt.contract, 'ProofVerifier');
  assert.equal(attempt.function, abiEntry('ProofVerifier', 'function', 'submitProof').name);
  assert.equal(attempt.stateAfter, STATE.REFUNDED);
  assert.ok(!/MilestoneVerified|CallbackSkipped/.test(fixture.description.replace(/no MilestoneVerified, no callback, no CallbackSkipped/, '')),
    'the description no longer tells of an accepted proof or a skipped callback');

  const { store, warnings } = mockStore('e2b.json');
  assert.deepEqual(warnings, [], 'no rejected transition: no more proof accepted after the refund');
  const escrow = store.get('2');
  assert.equal(escrow.status, 'REFUNDED');
  assert.equal(STATUS_CODES[escrow.status], 3);
  assert.equal(String(escrow.callbackSkippedCount ?? '0'), '0');
});

test('the rejected step of e2b.json has the same keys as the one of s3.json, without transaction hash or explorer link', () => {
  const [late] = readFixture('e2b.json').attempts;
  const [forged] = readFixture('s3.json').attempts;
  assert.deepEqual(Object.keys(late).sort(), Object.keys(forged).sort());
  assert.ok(!('txHash' in late) && !('event' in late), 'neither txHash nor event');
  const { rows, replay } = simulate(scenarioById('E2'));
  const obs = replay.observations['E2b.proof'];
  assert.equal(obs.rejected, true);
  assert.equal(obs.txHash, null);
  assert.equal(obs.event, null);
  assert.equal(obs.reason, LATE_ERROR.name);
  assert.equal(proofLink(obs), null, 'no explorer link');
  assert.equal(proofLink({ ...obs, txHash: readFixture('e2b.json').events[0].txHash }).explorer, 'sepolia', 'counter-check: a hash gives a link');
  assert.ok(rows.find((r) => r.stepId === 'E2b.proof'));
});

test('the deadline carried by the rejected step is the current deadline of the escrow (EscrowTermsSet, or last DeadlineExtended)', () => {
  const fixture = readFixture('e2b.json');
  const [late] = fixture.attempts;
  assert.equal(late.errorArgs.escrowId, late.escrowId);
  assert.equal(late.errorArgs.deadline, currentDeadline(fixture, late.escrowId));
  assert.ok(late.timestamp > Number(late.errorArgs.deadline), 'proof submitted after the deadline');
  const refund = fixture.events.find((e) => e.event === FUNDS_REFUNDED);
  assert.ok(refund.timestamp > Number(late.errorArgs.deadline), 'refund after the deadline');
  assert.ok(refund.timestamp < late.timestamp, 'the CRON refunds, then the late proof arrives');
  // Counter-check of the helper: an extension moves the current deadline (extendDeadline reopens the window).
  const extended = { events: [...fixture.events, { event: 'DeadlineExtended', args: { escrowId: '2', oldDeadline: '1794499500', newDeadline: '1794499900' } }] };
  assert.equal(currentDeadline(extended, '2'), '1794499900');
});

test('e2b.json replay (sim-source + cockpit-reducer): final state 3, no verifier → reactive or reactive → escrow edge after FundsRefunded', () => {
  const fixture = readFixture('e2b.json');
  const scenario = scenarioById('E2');
  const steps = scenario.steps.filter((s) => s.id.startsWith('E2b.'));
  assert.deepEqual(steps.map((s) => s.id), ['E2b.lock', 'E2b.refund', 'E2b.proof']);
  assert.equal(steps.at(-1).type, STEP_TYPES.REJECTED);
  assert.equal(steps.at(-1).reason, LATE_ERROR.name);

  const events = fixtureToEvents(fixture);
  assert.deepEqual(events.map((e) => e.name), ['FundsLocked', FUNDS_REFUNDED]);
  let state = initialState('sim');
  let now = 1000;
  const after = [];
  const seen = new Set();
  let refunded = false;
  const dispatch = (action) => {
    state = reducer(state, { ...action, now });
    for (const a of state.activeAnimations) {
      if (seen.has(a)) continue;
      seen.add(a);
      if (refunded) after.push(a);
    }
    now += 5000;
  };
  for (const e of events) {
    dispatch({ type: 'event', event: e });
    if (e.name === FUNDS_REFUNDED) refunded = true;
  }
  // Simulate screen: the replayed steps → graph actions (scenario-run.stepAnimation).
  const { replay } = simulate(scenario);
  const action = stepAnimation(steps.at(-1), replay.observations['E2b.proof']);
  assert.deepEqual(action, { type: 'attempt', reason: LATE_ERROR.name });
  dispatch(action);
  assert.equal(state.escrows['2'].facts.rejected, LATE_ERROR.name, 'ProofVerifier shows the late proof');
  assert.equal(state.escrows['2'].state, STATE.REFUNDED);
  assert.equal(toState(state.escrows['2'].state), 3);
  const forbidden = new Set([...EVENT_TO_EDGES.MilestoneVerified, 'verifier-reactive', 'reactive-escrow']);
  assert.ok(after.length > 0, 'the rejected attempt pulses once');
  for (const a of after) {
    assert.ok(!forbidden.has(a.edgeId), `edge ${a.edgeId} animated after FundsRefunded`);
    assert.equal(a.edgeId, REJECTED_ATTEMPT_EDGE);
    assert.equal(a.rejected, true);
  }
  // Expected column: REFUNDED after the refund and after the rejected attempt.
  for (const id of ['E2b.refund', 'E2b.proof']) {
    assert.equal(toState(replay.observations[id].state), STATE.REFUNDED, id);
  }
});

const DOCS = Object.freeze({
  'apps/web/src/copy/en.js': () => read('apps', 'web', 'src', 'copy', 'en.js'),
});
// Wordings of the old story (late proof accepted, late release skipped) or of an open finding.
const OLD_STORY = [
  /\b(?:Q\d-)?M-?1\b[^|\n]{0,60}\b(deferred|open|not fixed)\b/i,
  /contract fix deferred/i,
  /late proof is verified/i,
  /late release is ignored/i,
  /does not reject a late proof/i,
  /proof validated after the deadline but before any refund releases/i,
];
const RACE_SENTENCE = 'The first terminal action wins only in the race between a proof submitted before the deadline and the refund.';

test('en.js: E2b = refund then late proof rejected, the escrow stays REFUNDED; finding M-1 no longer open', () => {
  for (const [path, load] of Object.entries(DOCS)) {
    const text = load();
    for (const re of OLD_STORY) assert.doesNotMatch(text, re, `${path}: old story ${re}`);
    assert.ok(text.includes(LATE_ERROR.name), `${path}: error ${LATE_ERROR.name} cited`);
  }
  for (const [path, load] of Object.entries(DOCS)) assert.ok(load().includes(t('scenario.E2.note')), `${path}: Honest note word for word`);
  const story = t('scenario.E2.story');
  assert.match(story, /late proof is rejected/);
  assert.match(story, /stays REFUNDED/);
  assert.match(t('scenario.E2.note'), /current deadline/);
  assert.match(t('scenario.E2.note'), /extendDeadline reopens the window/);
  assert.match(t('steps.E2b.proof'), /rejected/);
  assert.equal(hasCopy('steps.E2b.skipped'), false, 'key of the old story removed');
  assert.equal(scenarioById('E2').noteKey, 'scenario.E2.note');
  assert.match(read('apps', 'web', 'src', 'components', 'StoryLevel.jsx'), /scenario\.noteKey/);
});

test('"first terminal action wins" only in the sentence about the race proof-before-deadline / refund', () => {
  const enJs = DOCS['apps/web/src/copy/en.js']();
  for (const [path, text] of [['en.js', enJs]]) {
    const hits = text.split('\n').filter((l) => /first terminal action wins/i.test(l));
    assert.ok(hits.length >= 1, `${path}: sentence present`);
    for (const line of hits) {
      const sentences = line.split(/(?<=\.)\s+/).filter((s) => /first terminal action wins/i.test(s));
      for (const s of sentences) assert.ok(s.includes(RACE_SENTENCE.slice(4, -1)), `${path}: "${s}"`);
    }
  }
  assert.ok(t('scenario.E2.note').endsWith(RACE_SENTENCE));
  for (const key of ['scenario.E2.story', 'scenario.E2.note', 'chapter.E2.2', 'steps.E2b.lock', 'steps.E2b.refund', 'steps.E2b.proof',
    'chapter.E2.1', 'steps.E2.lock', 'steps.E2.proof', 'steps.E2.tick', 'steps.E2.release', `reason.${LATE_ERROR.name}`]) {
    assert.ok(hasCopy(key), `en.js: key ${key}`);
  }
});

// No git-diff check on packages/contracts: source comments may change (translation, documentation) while the
// compiled contracts stay identical. What must not change is the interface, checked below against the frozen ABI.
test('frozen ABI intact (without git): exact signatures of the events and functions of the frozen ABI', () => {
  const FROZEN = {
    DAOEscrow: [
      'event CallbackSkipped(uint256 indexed,bytes4 indexed,uint8)', 'event DeadlineExtended(uint256 indexed,uint64,uint64)',
      'event EscrowTermsSet(uint256 indexed,address indexed,uint64)', 'event EscrowVerified(uint256 indexed,bytes32,uint64)',
      'event FallbackClaimed(uint256 indexed,address indexed,uint256,bytes32)', 'event FallbackDelaySet(uint64,uint64)',
      'event FundsLocked(uint256 indexed,address indexed,address indexed,uint256)', 'event FundsRefunded(uint256 indexed,address indexed,uint256)',
      'event FundsReleased(uint256 indexed,address indexed,uint256,bytes32)', 'event GasAlertThresholdSet(uint256,uint256)',
      'event GasFunded(address indexed,uint256)', 'event GasWithdrawn(address indexed,uint256)',
      // v2: re-announcement of an escrow missed by the reactive contract.
      'event EscrowResynced(uint256 indexed,address indexed,uint8,uint64,bytes32)', 'function RESYNC_COOLDOWN()',
      'function lastResyncAt(uint256)', 'function resyncTerms(uint256)',
      // v2 review (F1/F2): cap on re-announcements per escrow.
      'function MAX_RESYNCS()', 'function resyncCount(uint256)',
      'function DEFAULT_FALLBACK_DELAY()', 'function MAX_FALLBACK_DELAY()', 'function MIN_FALLBACK_DELAY()',
      'function _CALLBACK_SENDER()', 'function _SERVICE_PROVIDER()', 'function callbackProxy()', 'function claimFallback(uint256)',
      'function claimableAt(uint256)', 'function coverDebt()', 'function escrowCount()', 'function escrowState(uint256)',
      'function extendDeadline(uint256,uint64)', 'function fallbackDelay()', 'function gasAlertThreshold()', 'function gasStatus()',
      'function getEscrow(uint256)', 'function getEscrowTerms(uint256)', 'function getEscrowTimeline(uint256)', 'function isExpired(uint256)',
      'function lock(address,uint256,address,uint64)', 'function owner()', 'function pay(uint256)', 'function reactiveRvmId()',
      'function recordVerification(uint256)', 'function refund(uint256)', 'function refundExpired(address,uint256)',
      'function releaseFunds(address,uint256,bytes32)', 'function setFallbackDelay(uint64)', 'function setGasAlertThreshold(uint256)',
      'function token()', 'function verifier()', 'function withdrawGas(address,uint256)',
      // B13 (audit M7, ABI unfrozen by the owner for additions only): lock minimum and maximum deadline.
      'event MinLockAmountSet(uint256,uint256)', 'function MIN_LOCK_AMOUNT_FLOOR()', 'function MIN_LOCK_AMOUNT_CEILING()',
      'function MAX_LOCK_DURATION()', 'function minLockAmount()', 'function setMinLockAmount(uint256)',
    ],
    ProofVerifier: [
      'event MilestoneRegistered(uint256 indexed,address indexed)',
      'event MilestoneVerified(uint256 indexed,bytes32 indexed,address indexed,address)',
      'function digest(uint256,bytes32)', 'function escrow()', 'function isVerified(uint256)', 'function proofHashOf(uint256)',
      'function registerMilestone(uint256,address)', 'function signerOf(uint256)', 'function submitProof(uint256,bytes32,bytes)',
    ],
  };
  for (const [name, expected] of Object.entries(FROZEN)) {
    const entries = readFrozenAbi(name);
    const actual = entries.filter((e) => e.type === 'event' || e.type === 'function').map((e) => (e.type === 'event'
      ? `event ${e.name}(${e.inputs.map((i) => `${i.type}${i.indexed ? ' indexed' : ''}`).join(',')})`
      : `function ${e.name}(${e.inputs.map((i) => i.type).join(',')})`));
    assert.deepEqual([...actual].sort(), [...expected].sort(), `${name}.json differs from the frozen ABI`);
  }
});
