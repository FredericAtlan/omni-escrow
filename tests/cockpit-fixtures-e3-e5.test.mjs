// Scenario catalog: fixtures E3 (24 h alert → extension → proof → release) and E5 (25 escrows,
// CRON ticks bounded 10/10/5 → 25 REFUNDED). Event names are read from the frozen ABI.
import test from 'node:test';
import assert from 'node:assert/strict';
import { STATE, toState } from '../apps/web/src/logic/escrow-states.js';
import { fixtureMarkers, validateFixture } from '../apps/web/src/logic/fixtures.js';
import { cardCopy, hasFixture, scenarioById } from '../apps/web/src/logic/scenarios.js';
import { STATUS_CODES } from '../packages/subgraph/shared/transitions.mjs';
import { ABI_EVENT_NAMES, abiEntry, fixtureProblems, mockStore, read, readFixture, simulate } from './cockpit-scenario-helpers.mjs';

const EV = Object.freeze({
  locked: abiEntry('DAOEscrow', 'event', 'FundsLocked').name,
  terms: abiEntry('DAOEscrow', 'event', 'EscrowTermsSet').name,
  extended: abiEntry('DAOEscrow', 'event', 'DeadlineExtended').name,
  escrowVerified: abiEntry('DAOEscrow', 'event', 'EscrowVerified').name,
  released: abiEntry('DAOEscrow', 'event', 'FundsReleased').name,
  refunded: abiEntry('DAOEscrow', 'event', 'FundsRefunded').name,
  claimed: abiEntry('DAOEscrow', 'event', 'FallbackClaimed').name,
  verified: abiEntry('ProofVerifier', 'event', 'MilestoneVerified').name,
});
const DAY = 24 * 60 * 60;

/** Default bound of a CRON tick, read from the deploy script (DEFAULT_MAX_PER_TICK), never assumed here. */
function defaultMaxPerTick() {
  const src = read('packages', 'contracts', 'script', 'DeployReactive.s.sol');
  const m = src.match(/DEFAULT_MAX_PER_TICK\s*=\s*(\d+)\s*;/);
  assert.ok(m, 'DEFAULT_MAX_PER_TICK read from DeployReactive.s.sol');
  return Number(m[1]);
}

test('e3.json and e5.json: valid fixtures, markers outside the ABI', () => {
  for (const f of ['e3.json', 'e5.json']) {
    assert.deepEqual(fixtureProblems(f), [], f);
    const fx = readFixture(f);
    for (const e of fx.events) assert.ok(ABI_EVENT_NAMES.has(e.event), `${f}: ${e.event}`);
    for (const m of fixtureMarkers(fx)) assert.ok(!ABI_EVENT_NAMES.has(m.kind), `${f}: marker ${m.kind} is not an event`);
  }
  // A malformed marker is rejected by the validation.
  const bad = { ...readFixture('e3.json'), markers: [{ step: 'E3.alert', kind: 'FundsLocked', escrowIds: [], timestamp: 'x' }] };
  const problems = validateFixture(bad, { eventNames: ABI_EVENT_NAMES });
  assert.ok(problems.some((p) => p.includes('kind')));
  assert.ok(problems.some((p) => p.includes('escrowIds')));
  assert.ok(problems.some((p) => p.includes('timestamp')));
});

test('E3: 24 h alert → DeadlineExtended → MilestoneVerified → EscrowVerified → FundsReleased, final state 2 (RELEASED)', () => {
  const fx = readFixture('e3.json');
  const { events } = fx;
  assert.equal(new Set(events.map((e) => e.args.escrowId)).size, 1);
  const terms = events.find((e) => e.event === EV.terms);
  const [alert] = fixtureMarkers(fx, 'E3.alert');
  assert.ok(alert, '24 h alert marker');
  assert.equal(alert.kind, 'deadline_alert');
  assert.equal(alert.timestamp, Number(terms.args.deadline) - DAY, 'alert 24 h before the deadline');

  const seq = [EV.extended, EV.verified, EV.escrowVerified, EV.released];
  const idx = seq.map((n) => events.findIndex((e) => e.event === n));
  for (const [k, i] of idx.entries()) assert.ok(i >= 0, `${seq[k]} present`);
  for (let k = 1; k < idx.length; k += 1) assert.ok(idx[k - 1] < idx[k], `${seq[k - 1]} before ${seq[k]}`);
  assert.ok(events.findIndex((e) => e.event === EV.locked) < idx[0], 'lock first');
  assert.ok(alert.timestamp < events[idx[0]].timestamp, 'alert before the extension');
  assert.equal(events.at(-1).event, EV.released, 'FundsReleased last');

  const ext = events[idx[0]];
  assert.equal(ext.args.oldDeadline, terms.args.deadline);
  assert.ok(BigInt(ext.args.newDeadline) > BigInt(ext.args.oldDeadline), 'newDeadline > oldDeadline');
  assert.ok(ext.timestamp < Number(ext.args.oldDeadline), 'extended before the deadline');
  assert.ok(events[idx[1]].timestamp < Number(ext.args.newDeadline), 'proof before the new deadline');
  assert.ok(events[idx[1]].timestamp > Number(ext.args.oldDeadline) - DAY, 'proof after the alert');
  assert.ok(!events.some((e) => e.event === EV.refunded), 'no refund');

  const { store, warnings } = mockStore('e3.json');
  assert.deepEqual(warnings, []);
  const escrow = store.get('1');
  assert.equal(escrow.status, 'RELEASED');
  assert.equal(STATUS_CODES[escrow.status], 2);
  assert.equal(STATE.RELEASED, 2);
  assert.equal(escrow.deadline, ext.args.newDeadline);
  assert.equal(escrow.releasePath, 'REACTIVE');
});

test('E3 card playable in Simulate: every step observed, ends RELEASED', () => {
  const e3 = scenarioById('E3');
  assert.ok(hasFixture(e3));
  assert.equal(cardCopy(e3).noFixture, null);
  const { replay, rows } = simulate(e3);
  assert.equal(replay.available, true);
  for (const r of rows) {
    assert.ok(r.expectedObs, `E3: ${r.stepId} observed`);
    assert.equal(toState(r.expectedObs.state), r.expected.code, `E3: ${r.stepId}`);
  }
  assert.equal(toState(rows.at(-1).expectedObs.state), STATE.RELEASED);
});

test('E5: 25 distinct escrows, 3 CRON ticks of 10, 10 and 5 (never more than 10), 25 REFUNDED, none released', () => {
  const fx = readFixture('e5.json');
  const { events } = fx;
  const locked = events.filter((e) => e.event === EV.locked).map((e) => e.args.escrowId);
  assert.equal(locked.length, 25);
  assert.equal(new Set(locked).size, 25, '25 distinct escrows');
  const deadlines = new Set(events.filter((e) => e.event === EV.terms).map((e) => e.args.deadline));
  assert.equal(deadlines.size, 1, 'all 25 expire together');
  const [deadline] = [...deadlines];

  const max = defaultMaxPerTick();
  assert.equal(max, 10, 'scenario definitions: ticks bounded to 10; DeployReactive.s.sol DEFAULT_MAX_PER_TICK must match');
  const ticks = fixtureMarkers(fx).filter((m) => m.kind === 'cron_tick');
  assert.deepEqual(ticks.map((m) => m.step), ['E5.tick1', 'E5.tick2', 'E5.tick3']);
  assert.deepEqual(ticks.map((m) => m.escrowIds.length), [10, 10, 5], 'exactly three ticks: 10, 10, 5');
  for (const m of ticks) assert.ok(m.escrowIds.length <= max, `${m.step}: at most ${max}`);
  const ticked = ticks.flatMap((m) => m.escrowIds);
  assert.equal(new Set(ticked).size, 25, 'each escrow handled by a single tick');
  assert.deepEqual([...ticked].sort(), [...locked].sort());

  const refunds = events.filter((e) => e.event === EV.refunded);
  assert.equal(refunds.length, 25);
  for (const [k, m] of ticks.entries()) {
    assert.ok(m.timestamp > Number(deadline), `${m.step} after the deadline`);
    if (k > 0) assert.ok(m.timestamp > ticks[k - 1].timestamp, 'ticks in order');
    const inTick = refunds.filter((e) => e.timestamp === m.timestamp).map((e) => e.args.escrowId);
    assert.deepEqual(inTick, m.escrowIds, `${m.step}: refunds of this tick`);
  }
  assert.ok(!events.some((e) => [EV.released, EV.claimed, EV.verified, EV.escrowVerified].includes(e.event)), 'no release');

  const { store, warnings } = mockStore('e5.json');
  assert.deepEqual(warnings, []);
  assert.equal(store.size, 25);
  for (const escrow of store.values()) {
    assert.equal(escrow.status, 'REFUNDED', `escrow ${escrow.id}`);
    assert.equal(STATUS_CODES[escrow.status], 3);
    assert.equal(escrow.releaseTxHash, null);
  }
});

test('E5 card playable in Simulate: the 3 tick steps follow the 3 ticks, ends REFUNDED', () => {
  const e5 = scenarioById('E5');
  assert.ok(hasFixture(e5));
  assert.equal(cardCopy(e5).noFixture, null);
  const ticks = fixtureMarkers(readFixture('e5.json')).filter((m) => m.kind === 'cron_tick');
  const { replay, rows } = simulate(e5);
  assert.equal(replay.available, true);
  // First step: the lock (without it, the graph rejects "refunded" on an unknown escrow).
  assert.equal(rows[0].stepId, 'E5.lock');
  assert.equal(toState(rows[0].expectedObs.state), STATE.LOCKED);
  rows.slice(1).forEach((r, i) => {
    assert.ok(r.expectedObs, `E5: ${r.stepId} observed`);
    assert.equal(toState(r.expectedObs.state), STATE.REFUNDED);
    assert.equal(r.expectedObs.timestamp, ticks[i].timestamp, `${r.stepId} = tick ${i + 1}`);
    assert.equal(r.expectedObs.escrowId, ticks[i].escrowIds.at(-1));
  });
});

test('fixture-data.js imports e3.json and e5.json from packages/subgraph/mock/fixtures', () => {
  const src = read('apps', 'web', 'src', 'logic', 'fixture-data.js');
  for (const f of ['e3', 'e5']) {
    assert.match(src, new RegExp(`import ${f} from '\\.\\./\\.\\./\\.\\./\\.\\./packages/subgraph/mock/fixtures/${f}\\.json'`));
    assert.match(src, new RegExp(`'${f}\\.json': ${f},`));
  }
});
