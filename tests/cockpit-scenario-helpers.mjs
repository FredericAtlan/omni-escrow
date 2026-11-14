// Shared helpers of the scenario-catalog tests (S4, S5, E2b, E3, E5, Prove mapping, live amount).
// Not a test file: node --test does not load it (name outside the *.test.mjs pattern).
// Event names and signatures are read from the frozen ABI files (packages/contracts/abi/*.json), never copied here.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { CONTRACTS, ROOT, readFrozenAbi } from './abi-utils.mjs';
import { errorInputNames, eventNames } from '../apps/web/src/logic/abi-events.js';
import { buildRows } from '../apps/web/src/logic/comparison.js';
import { replayScenario, validateFixture } from '../apps/web/src/logic/fixtures.js';
import { emptyLiveRun } from '../apps/web/src/logic/live-availability.js';
import { fixtureFiles } from '../apps/web/src/logic/scenarios.js';
import { loadFixtureEvents } from '../packages/subgraph/mock/server.mjs';
import { buildStore } from '../packages/subgraph/mock/store.mjs';

export const FIXTURE_DIR = join(ROOT, 'packages', 'subgraph', 'mock', 'fixtures');
export const read = (...p) => readFileSync(join(ROOT, ...p), 'utf8');
export const readFixture = (file) => JSON.parse(readFileSync(join(FIXTURE_DIR, file), 'utf8'));

/** Every event name of the frozen ABIs. */
export const ABI_EVENT_NAMES = new Set(CONTRACTS.flatMap((c) => eventNames(readFrozenAbi(c))));

/** ABI entry of an event or function of a frozen contract (throws if absent: the name must exist in the ABI). */
export function abiEntry(contract, type, name) {
  const entry = readFrozenAbi(contract).find((e) => e.type === type && e.name === name);
  if (!entry) throw new Error(`${type} ${contract}.${name} absent from packages/contracts/abi/${contract}.json`);
  return entry;
}

/** Problems of a fixture against the frozen ABI (empty array = valid). */
export const fixtureProblems = (file) => validateFixture(readFixture(file), {
  eventNames: ABI_EVENT_NAMES,
  // Attempts: the revert reason is a custom error of the frozen ABI, errorArgs keys = its input names.
  errorInputs: (contract, name) => errorInputNames(readFrozenAbi(contract), name),
});

/** Fixture loaded by the subgraph mock (server.mjs loadFixtureEvents + store.mjs buildStore). */
export function mockStore(file) {
  const warnings = [];
  const store = buildStore(loadFixtureEvents(join(FIXTURE_DIR, file)), { warnings });
  return { store, warnings };
}

/** Simulate run of a scenario: replay of its fixtures, then every step revealed (as ScenarioScreen once Done). */
export function simulate(scenario) {
  const fixtures = Object.fromEntries(fixtureFiles(scenario).map((f) => [f, readFixture(f)]));
  const replay = replayScenario(scenario, fixtures);
  const sim = { ran: true, observations: replay.observations, revealed: scenario.steps.length };
  const rows = replay.available ? buildRows(scenario, { mode: 'simulate', sim, live: emptyLiveRun() }) : [];
  return { replay, rows };
}
