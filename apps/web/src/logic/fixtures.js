// Typed fixtures of the subgraph mock (packages/subgraph/mock/fixtures/*.json): validation and replay.
// Same shape as local-sim.json: { description, source, simulated: true, events: [{ contract, event, args, txHash,
// blockNumber, logIndex, timestamp }] }. Scenario fixtures may add `scenario` (catalog id) and `attempts`: annotated
// rejected calls ({ step, contract, function, reason, escrowId, stateAfter, timestamp }). A reverted call emits no
// event, so an attempt is never written as an ABI event.
// Pure module: the browser gets the JSON through logic/fixture-data.js, the tests read the files with fs.
// Event names are checked against a set passed by the caller (frozen ABI), never against a list copied here.
import { observeSteps } from './comparison.js';
import { STATE } from './escrow-states.js';
import { fixtureFiles, hasFixture } from './scenarios.js';

export const FIXTURE_EVENT_KEYS = Object.freeze(['contract', 'event', 'args', 'txHash', 'blockNumber', 'logIndex', 'timestamp']);
export const FIXTURE_REQUIRED_KEYS = Object.freeze(['description', 'source', 'simulated', 'events']);
export const FIXTURE_OPTIONAL_KEYS = Object.freeze(['scenario', 'v1Source', 'fallbackDelay', 'attempts', 'markers']);
// `reason` is the name of a custom error of the frozen ABI of `contract`, `abi` the path of that ABI file and
// `errorArgs` the values of its inputs (keys = input names read from the ABI, e.g. ProofAfterDeadline's deadline).
export const ATTEMPT_KEYS = Object.freeze(['step', 'contract', 'function', 'reason', 'abi', 'errorArgs', 'escrowId', 'stateAfter', 'timestamp']);
// Timeline markers: off-chain moments of a story that emit no event of the frozen ABIs (a 'deadline in 24 h' alert,
// a CRON tick on Lasna). Like attempts, a marker is never written as an ABI event.
export const MARKER_KEYS = Object.freeze(['step', 'kind', 'escrowIds', 'timestamp']);
export const MARKER_KINDS = Object.freeze(['deadline_alert', 'cron_tick']);
/** Revert names that have a reason sentence in the copy table (copy/en.js). */
export const REVERT_REASONS = Object.freeze(['InvalidSignature', 'ProofHashMismatch', 'AlreadyVerified', 'NotEscrowDAO', 'ProofAfterDeadline']);
export const CONTRACTS = Object.freeze(['DAOEscrow', 'ProofVerifier']);

const STATE_CODES = new Set(Object.values(STATE));
const HASH = /^0x[0-9a-f]{64}$/;
const sameKeys = (o, keys) => o && typeof o === 'object' && Object.keys(o).length === keys.length && keys.every((k) => k in o);

/**
 * Problems of a fixture (empty array = valid).
 * @param {object} fixture parsed JSON
 * @param {{ eventNames: Set<string>, errorInputs?: (contract: string, name: string) => string[]|null }} abi event
 *   names of the frozen ABIs; optional reader of the input names of an ABI error (null when the error is absent)
 */
export function validateFixture(fixture, { eventNames, errorInputs = null }) {
  const problems = [];
  if (!fixture || typeof fixture !== 'object') return ['fixture: not an object'];
  for (const k of FIXTURE_REQUIRED_KEYS) if (!(k in fixture)) problems.push(`missing key ${k}`);
  for (const k of Object.keys(fixture)) {
    if (!FIXTURE_REQUIRED_KEYS.includes(k) && !FIXTURE_OPTIONAL_KEYS.includes(k)) problems.push(`unexpected key ${k}`);
  }
  if (fixture.simulated !== true) problems.push('simulated must be true');
  if (!Array.isArray(fixture.events) || fixture.events.length === 0) return [...problems, 'events: non-empty array expected'];
  let previous = null;
  fixture.events.forEach((e, i) => {
    const at = `events[${i}]`;
    if (!sameKeys(e, FIXTURE_EVENT_KEYS)) problems.push(`${at}: keys ${Object.keys(e ?? {}).join(',')}`);
    if (!CONTRACTS.includes(e.contract)) problems.push(`${at}: contract ${e.contract}`);
    if (!eventNames.has(e.event)) problems.push(`${at}: event ${e.event} is not in the frozen ABI`);
    if (!/^\d+$/.test(String(e.args?.escrowId ?? ''))) problems.push(`${at}: args.escrowId`);
    if (!HASH.test(e.txHash ?? '')) problems.push(`${at}: txHash`);
    if (!Number.isInteger(e.blockNumber) || !Number.isInteger(e.logIndex) || !Number.isInteger(e.timestamp)) problems.push(`${at}: block, log or timestamp`);
    if (e.args && 'state' in e.args && !STATE_CODES.has(Number(e.args.state))) problems.push(`${at}: state code ${e.args.state}`);
    if (previous && (e.blockNumber < previous.blockNumber || (e.blockNumber === previous.blockNumber && e.logIndex <= previous.logIndex))) {
      problems.push(`${at}: not in chain order`);
    }
    if (previous && e.timestamp < previous.timestamp) problems.push(`${at}: timestamp goes back`);
    previous = e;
  });
  for (const [i, a] of (fixture.attempts ?? []).entries()) {
    const at = `attempts[${i}]`;
    if (!sameKeys(a, ATTEMPT_KEYS)) problems.push(`${at}: keys`);
    if (!REVERT_REASONS.includes(a.reason)) problems.push(`${at}: reason ${a.reason}`);
    if (!CONTRACTS.includes(a.contract)) problems.push(`${at}: contract ${a.contract}`);
    if (!STATE_CODES.has(a.stateAfter)) problems.push(`${at}: stateAfter ${a.stateAfter}`);
    if (!Number.isInteger(a.timestamp)) problems.push(`${at}: timestamp`);
    if (a.abi !== `packages/contracts/abi/${a.contract}.json`) problems.push(`${at}: abi ${a.abi}`);
    const args = a.errorArgs;
    if (!args || typeof args !== 'object' || Array.isArray(args) || !Object.values(args).every((v) => /^\d+$|^0x[0-9a-f]+$/i.test(String(v)))) {
      problems.push(`${at}: errorArgs`);
    }
    else if (errorInputs) {
      const inputs = errorInputs(a.contract, a.reason);
      if (inputs === null) problems.push(`${at}: error ${a.reason} is not in the frozen ABI of ${a.contract}`);
      else if (!sameKeys(args, inputs)) problems.push(`${at}: errorArgs ${Object.keys(args).join(',')} ≠ ABI inputs ${inputs.join(',')}`);
    }
  }
  for (const [i, m] of (fixture.markers ?? []).entries()) {
    const at = `markers[${i}]`;
    if (!sameKeys(m, MARKER_KEYS)) problems.push(`${at}: keys`);
    if (!MARKER_KINDS.includes(m?.kind)) problems.push(`${at}: kind ${m?.kind}`);
    if (typeof m?.step !== 'string' || m.step.length === 0) problems.push(`${at}: step`);
    if (!Array.isArray(m?.escrowIds) || m.escrowIds.length === 0 || !m.escrowIds.every((id) => /^\d+$/.test(String(id)))) {
      problems.push(`${at}: escrowIds`);
    }
    if (!Number.isInteger(m?.timestamp)) problems.push(`${at}: timestamp`);
  }
  return problems;
}

/** Timeline markers of a fixture for one step (empty array when none). */
export function fixtureMarkers(fixture, stepId = null) {
  const markers = Array.isArray(fixture?.markers) ? fixture.markers : [];
  return stepId === null ? markers : markers.filter((m) => m.step === stepId);
}

/** Normalised events of a fixture ({ name, contract, escrowId, txHash, timestamp, args, chain }), optional escrow filter. */
export function fixtureEvents(fixture, escrowIds = null) {
  const ids = escrowIds ? new Set(escrowIds.map(String)) : null;
  return fixture.events
    .filter((e) => ids === null || ids.has(String(e.args?.escrowId)))
    .map((e) => Object.freeze({
      name: e.event,
      contract: e.contract,
      escrowId: String(e.args?.escrowId),
      txHash: e.txHash,
      timestamp: e.timestamp,
      args: { ...e.args },
      chain: 'sepolia',
    }));
}

/**
 * Simulate replay of a scenario: observations of every expected step, chapter after chapter. Consecutive chapters
 * that share a fixture are replayed together (the story goes on); a chapter with its own fixture (E2b) starts it.
 * @param {object} scenario catalog entry
 * @param {Record<string, object>} fixtures parsed fixtures by file name
 * @returns {{ available: boolean, observations: Record<string, object|null>, missing: string[] }}
 */
export function replayScenario(scenario, fixtures) {
  if (!hasFixture(scenario)) return { available: false, observations: {}, missing: [] };
  const missing = fixtureFiles(scenario).filter((f) => !fixtures[f]);
  if (missing.length > 0) return { available: false, observations: {}, missing };
  const groups = [];
  scenario.chapters.forEach((c, index) => {
    const file = c.fixture ?? scenario.fixture;
    const steps = scenario.steps.filter((s) => s.chapter === index);
    const lastGroup = groups.at(-1);
    if (lastGroup && lastGroup.file === file) lastGroup.steps.push(...steps);
    else groups.push({ file, steps: [...steps] });
  });
  const observations = {};
  for (const g of groups) {
    const fixture = fixtures[g.file];
    const ids = g.file === scenario.fixture ? scenario.fixtureEscrowIds : null;
    Object.assign(observations, observeSteps(g.steps, fixtureEvents(fixture, ids), { attempts: fixture.attempts ?? [], confirmed: true }));
  }
  return { available: true, observations, missing: [] };
}
