// Shared helpers of the per-scenario Run live tests: read-only access to the public configuration,
// to deployments/testnet.json and to the simulated subgraph response; simulated fetch with a counter; full Run live
// of a scenario (filtered source → observations → rows → view model), with no network and no key.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { ROOT } from './abi-utils.mjs';
import { buildRows, LIVE_STATUS } from '../apps/web/src/logic/comparison.js';
import { replayScenario } from '../apps/web/src/logic/fixtures.js';
import { emptyLiveRun } from '../apps/web/src/logic/live-availability.js';
import { liveRunPlan } from '../apps/web/src/logic/scenario-run.js';
import { stepViewRows } from '../apps/web/src/logic/scenario-view.js';
import { fixtureFiles, scenarioById } from '../apps/web/src/logic/scenarios.js';
import { createScenarioLiveSource, liveObservations } from '../apps/web/src/logic/sources/live-source.js';

export const read = (...p) => readFileSync(join(ROOT, ...p), 'utf8');
export const readJson = (...p) => JSON.parse(read(...p));

/** Public scenario → escrow table (read through fs, no import attributes). */
export const MAPPING = readJson('config', 'live-scenarios.json');
/** Testnet deployment, read-only. */
export const TESTNET = readJson('deployments', 'testnet.json');
/** Value of deployments/testnet.json at the given path ("proofs.success.lockTx"). */
export function testnetValue(path) {
  const value = path.split('.').reduce((o, k) => (o && typeof o === 'object' ? o[k] : undefined), TESTNET);
  assert.equal(typeof value, 'string', `deployments/testnet.json: ${path} missing`);
  return value;
}

/** Replaces each "testnet:<path>" string with the value of deployments/testnet.json (single source of hashes). */
function resolveTestnetRefs(node) {
  if (typeof node === 'string') return node.startsWith('testnet:') ? testnetValue(node.slice('testnet:'.length)) : node;
  if (Array.isArray(node)) return node.map(resolveTestnetRefs);
  if (node && typeof node === 'object') return Object.fromEntries(Object.entries(node).map(([k, v]) => [k, resolveTestnetRefs(v)]));
  return node;
}

/** Escrows of the latest proof run (S1: success, S2: CRON refund); they change on every replay. */
export const S1_ID = String(TESTNET.proofs.success.escrowId);
export const S2_ID = String(TESTNET.proofs.cronRefund.escrowId);

/** Fixture: ids "1" and "2" stand for the S1 and S2 escrows; the recorded ones are put in their place. */
function remapFixtureIds(response) {
  const ids = { 1: S1_ID, 2: S2_ID };
  for (const e of response.data.escrows) for (const k of ['id', 'escrowId']) if (e[k] in ids) e[k] = ids[e[k]];
  return response;
}

/** Simulated subgraph response: S1 and S2 escrows, hashes resolved from deployments/testnet.json. */
export const RESPONSE = remapFixtureIds(resolveTestnetRefs(readJson('tests', 'fixtures', 'live-subgraph-response.json')));
// Test URL (never the real subgraph URL); the simulated fetch never leaves the process.
export const TEST_URL = 'http://subgraph.invalid/graphql';

/** Entries of the proofs section of deployments/testnet.json that carry an escrowId. */
export function proofEntries() {
  return Object.entries(TESTNET.proofs).filter(([, v]) => v && typeof v === 'object' && 'escrowId' in v);
}

/** Proofs entry of a given escrow (read-only). */
export function proofOf(escrowId) {
  const found = proofEntries().find(([, v]) => String(v.escrowId) === String(escrowId));
  assert.ok(found, `escrow ${escrowId} missing from deployments/testnet.json (proofs)`);
  return found[1];
}

/** Simulated fetch: returns `payload` and counts the calls. */
export function countingFetch(payload) {
  const calls = [];
  const fetch = async (url, init) => {
    calls.push({ url, body: JSON.parse(init.body) });
    return { ok: true, status: 200, json: async () => structuredClone(payload) };
  };
  return { fetch, calls };
}

/** Simulate observations of the scenario (real fixtures of packages/subgraph/mock/fixtures). */
export function fixtureReplay(scenario) {
  const fixtures = Object.fromEntries(fixtureFiles(scenario).map((f) => [f, readJson('packages', 'subgraph', 'mock', 'fixtures', f)]));
  return replayScenario(scenario, fixtures);
}

/** Simulate rows played until Done (Expected fully revealed), Live not started. */
export function simulateRows(id) {
  const scenario = scenarioById(id);
  const replay = fixtureReplay(scenario);
  const sim = { ran: true, observations: replay.observations, revealed: scenario.steps.length };
  return buildRows(scenario, { mode: 'simulate', sim, live: emptyLiveRun(), liveStatus: LIVE_STATUS.NOT_STARTED });
}

/**
 * Full Run live of a scenario on a simulated response, like ScenarioScreen: plan (config) → filtered source →
 * events → observations → rows (Expected = fixture) → view model.
 */
export async function runLive(id, payload = RESPONSE, mapping = MAPPING) {
  const scenario = scenarioById(id);
  assert.ok(scenario, `unknown scenario ${id}`);
  const plan = liveRunPlan(scenario, mapping);
  const { fetch, calls } = countingFetch(payload);
  const source = createScenarioLiveSource(id, mapping, { url: TEST_URL, fetch, schedule: () => () => {} });
  const events = [];
  const errors = [];
  let polled = false;
  const result = await source.start((ev) => events.push(ev), (err) => errors.push(err), () => { polled = true; });
  source.stop();
  const replay = fixtureReplay(scenario);
  const notRunOnTestnet = plan.status === 'not-run';
  const live = notRunOnTestnet ? emptyLiveRun() : liveObservations(scenario, events, { indexed: polled });
  const liveStatus = notRunOnTestnet ? LIVE_STATUS.NOT_STARTED : LIVE_STATUS.DONE;
  const rows = buildRows(scenario, {
    mode: 'live', sim: { ran: false, revealed: 0, observations: {} }, live, liveStatus,
    expectedObservations: replay.available ? replay.observations : null, notRunOnTestnet,
  });
  return { scenario, plan, source, result, calls, events, errors, rows, view: stepViewRows(rows, { mode: 'live' }) };
}
