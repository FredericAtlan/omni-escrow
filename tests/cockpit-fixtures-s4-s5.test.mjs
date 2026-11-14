// Scenario catalog: typed fixtures S4 (deadline extension) and S5 (manual refund), loaded by the
// subgraph mock, and their cards playable in Simulate. Event names are read from the frozen ABI.
import test from 'node:test';
import assert from 'node:assert/strict';
import { t } from '../apps/web/src/copy/en.js';
import { STATE, toState } from '../apps/web/src/logic/escrow-states.js';
import { stepAnimation } from '../apps/web/src/logic/scenario-run.js';
import { cardCopy, fixtureFiles, hasFixture, scenarioById, STEP_TYPES } from '../apps/web/src/logic/scenarios.js';
import { simulateScenario } from '../apps/web/src/logic/sources/sim-source.js';
import { STATUS_CODES } from '../packages/subgraph/shared/transitions.mjs';
import { ABI_EVENT_NAMES, abiEntry, fixtureProblems, mockStore, read, readFixture, simulate } from './cockpit-scenario-helpers.mjs';

const EV = Object.freeze({
  locked: abiEntry('DAOEscrow', 'event', 'FundsLocked').name,
  terms: abiEntry('DAOEscrow', 'event', 'EscrowTermsSet').name,
  extended: abiEntry('DAOEscrow', 'event', 'DeadlineExtended').name,
  refunded: abiEntry('DAOEscrow', 'event', 'FundsRefunded').name,
  released: abiEntry('DAOEscrow', 'event', 'FundsReleased').name,
  verified: abiEntry('ProofVerifier', 'event', 'MilestoneVerified').name,
});

test('s4.json and s5.json: valid fixtures (format of the existing fixtures, events of the frozen ABI)', () => {
  for (const f of ['s4.json', 's5.json']) {
    assert.deepEqual(fixtureProblems(f), [], f);
    const fx = readFixture(f);
    assert.equal(fx.simulated, true);
    for (const e of fx.events) assert.ok(ABI_EVENT_NAMES.has(e.event), `${f}: ${e.event}`);
    assert.equal(new Set(fx.events.map((e) => e.args.escrowId)).size, 1, `${f}: a single escrowId`);
  }
  assert.equal(readFixture('s4.json').scenario, 'S4');
  assert.equal(readFixture('s5.json').scenario, 'S5');
});

test('S4: DeadlineExtended pushes back the lock deadline (newDeadline > oldDeadline), escrow still LOCKED', () => {
  const { events } = readFixture('s4.json');
  const terms = events.find((e) => e.event === EV.terms);
  const ext = events.filter((e) => e.event === EV.extended);
  assert.equal(ext.length, 1);
  const { oldDeadline, newDeadline } = ext[0].args;
  assert.ok(BigInt(newDeadline) > BigInt(oldDeadline), 'newDeadline > oldDeadline');
  assert.equal(oldDeadline, terms.args.deadline, 'oldDeadline = deadline set at lock time');
  assert.ok(ext[0].timestamp < Number(oldDeadline), 'extended before the old deadline');
  assert.ok(BigInt(newDeadline) > BigInt(ext[0].timestamp), 'new deadline in the future (extendDeadline)');
  const order = events.map((e) => e.event);
  assert.ok(order.indexOf(EV.locked) < order.indexOf(EV.extended), 'lock before extension');
  for (const n of [EV.refunded, EV.released, EV.verified]) assert.ok(!order.includes(n), `no ${n} in S4`);

  const { store, warnings } = mockStore('s4.json');
  assert.deepEqual(warnings, []);
  const escrow = store.get('1');
  assert.equal(escrow.status, 'LOCKED');
  assert.equal(STATUS_CODES[escrow.status], STATE.LOCKED);
  assert.equal(escrow.deadline, newDeadline, 'the mock keeps the new deadline');
  assert.equal(escrow.deadlineExtensionCount, '1');
});

test('S5: FundsRefunded to the DAO that locked, after the deadline, state 3 (REFUNDED), never released', () => {
  const { events } = readFixture('s5.json');
  const lock = events.find((e) => e.event === EV.locked);
  const terms = events.find((e) => e.event === EV.terms);
  const last = events.at(-1);
  assert.equal(last.event, EV.refunded, 'S5 ends with FundsRefunded');
  assert.equal(last.args.dao, lock.args.dao, 'refunded to the DAO that locked');
  assert.equal(last.args.amount, lock.args.amount);
  assert.ok(last.timestamp > Number(terms.args.deadline), 'refund after the deadline');
  assert.ok(!events.some((e) => e.event === EV.verified), 'no proof');
  const at = events.indexOf(last);
  assert.ok(!events.slice(at + 1).some((e) => e.event === EV.released), 'no FundsReleased after the refund');
  assert.ok(!events.some((e) => e.event === EV.released));

  const { store, warnings } = mockStore('s5.json');
  assert.deepEqual(warnings, []);
  const escrow = store.get('1');
  assert.equal(escrow.status, 'REFUNDED');
  assert.equal(STATUS_CODES[escrow.status], 3);
  assert.equal(STATE.REFUNDED, 3);
  assert.equal(escrow.refundTxHash, last.txHash);
});

test('S4 and S5 cards playable in Simulate: no longer marked unavailable, expected final state reached', () => {
  for (const id of ['S4', 'S5']) {
    const scenario = scenarioById(id);
    assert.ok(hasFixture(scenario), `${id} has a fixture`);
    assert.deepEqual(fixtureFiles(scenario), [`${id.toLowerCase()}.json`]);
    assert.equal(cardCopy(scenario).noFixture, null, `${id}: no more "Fixture not available yet"`);
    const fixtures = { [scenario.fixture]: readFixture(scenario.fixture) };
    const replay = simulateScenario(scenario, fixtures);
    assert.equal(replay.available, true);
    assert.deepEqual(replay.missing, []);
    for (const step of scenario.steps) assert.ok(replay.observations[step.id], `${id}: step ${step.id} observed`);
    const lastStep = scenario.steps.at(-1);
    assert.equal(toState(replay.observations[lastStep.id].state), STATE[scenario.endState], `${id}: final state ${scenario.endState}`);
    for (const step of scenario.steps.filter((s) => s.type === STEP_TYPES.TRANSITION)) {
      assert.ok(stepAnimation(step, replay.observations[step.id]), `${id}: ${step.id} animates the graph`);
    }
    const { rows } = simulate(scenario);
    assert.equal(rows.length, scenario.steps.length);
    for (const r of rows) {
      assert.ok(r.expectedObs, `${id}: Expected filled for ${r.stepId}`);
      assert.equal(toState(r.expectedObs.state), r.expected.code, `${id}: ${r.stepId} matches the expectation`);
    }
  }
  assert.equal(scenarioById('S4').endState, 'LOCKED');
  assert.equal(scenarioById('S5').endState, 'REFUNDED');
});

/** Rows of S4 and S5 in the scenario definitions (which are authoritative): { flow, endState }. */
const CATALOG = Object.freeze({
  S4: { flow: 'lock → DAO extends deadline → old deadline passes, CRON ignores it → new deadline', endState: 'LOCKED (then S1 or S2)' },
  S5: { flow: 'lock → deadline passes → DAO calls `refund` itself (CRON not needed)', endState: 'REFUNDED' },
});

function catalogRow(id) {
  const row = CATALOG[id];
  assert.ok(row, `${id}: row missing from the scenario definitions`);
  return row;
}

test('S4 and S5 follow exactly the flow of the scenario definitions (final state and steps)', () => {
  // Scenario definitions (authoritative): S4 = "lock → DAO extends deadline → old deadline passes, CRON ignores it → new
  // deadline", end state "LOCKED (then S1 or S2)". S4 isolates the extension: the proof/release part is S1 (and E3,
  // which chains extension → proof → RELEASED, see tests/cockpit-fixtures-e3-e5.test.mjs).
  const s4 = catalogRow('S4');
  assert.match(s4.endState, /^LOCKED\b/, 'S4 ends LOCKED');
  assert.match(s4.endState, /then S1 or S2/, 'S4 continues as S1 or S2');
  assert.equal(scenarioById('S4').endState, s4.endState.split(/\s/)[0]);
  assert.match(s4.flow, /extends deadline/);
  assert.match(s4.flow, /old deadline passes, CRON ignores it/);
  assert.deepEqual(scenarioById('S4').steps.map((s) => s.event), ['FundsLocked', 'DeadlineExtended', null, null]);
  assert.match(t(scenarioById('S4').steps.at(-1).labelKey), /continues as S1 or S2/, 'the card announces the S1/S2 follow-up');
  const s5 = catalogRow('S5');
  assert.equal(scenarioById('S5').endState, s5.endState);
  assert.match(s5.flow, /DAO calls `refund` itself/);
  // The extension continued by a proof and a release is covered end to end by E3 (RELEASED).
  const e3 = scenarioById('E3');
  assert.equal(e3.endState, 'RELEASED');
  assert.ok(e3.steps.some((s) => s.event === 'DeadlineExtended') && e3.steps.some((s) => s.event === 'FundsReleased'));
});

test('fixture-data.js imports s4.json and s5.json from packages/subgraph/mock/fixtures, without copying them', () => {
  const src = read('apps', 'web', 'src', 'logic', 'fixture-data.js');
  for (const f of ['s4', 's5']) {
    assert.match(src, new RegExp(`import ${f} from '\\.\\./\\.\\./\\.\\./\\.\\./packages/subgraph/mock/fixtures/${f}\\.json'`));
    assert.match(src, new RegExp(`'${f}\\.json': ${f},`));
  }
  assert.doesNotMatch(src, /"events"/);
});
