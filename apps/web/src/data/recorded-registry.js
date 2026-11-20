// Registry each recorded run is read on (logic/deployment-registry.js recordRegistry): the recorded runs of the pool
// project (P1R, P4R) and of the 'What if…?' scenarios (S1–S5, E2, E3, E5, E6) were made on the v2 contracts; once
// deployments/testnet.json is v3 (phase 2), they are read on the archived v2 registry, the runs replayed on v3 on the
// live one. Both registries are public records (no address in the code).
import LIVE from '../../../../deployments/testnet.json' with { type: 'json' };
import ARCHIVED_V2 from '../../../../deployments/archive/testnet-v2.json' with { type: 'json' };
import { recordDeployment, recordRegistry } from '../logic/deployment-registry.js';
import { stackOf } from '../logic/stacks.js';
import { RUN_KEYS } from '../logic/reactive-decisions.js';

/** The record of a scenario in a registry: S1/S2 in the proofs block, P1/P4 under their run key, the others by id. */
export function recordIn(registry, scenarioId) {
  if (scenarioId === 'S1' || scenarioId === 'S2') return registry?.proofs ?? null;
  return registry?.liveScenarios?.[RUN_KEYS[scenarioId] ?? scenarioId] ?? null;
}

/** Registry the recorded run of a scenario is read on (live registry while it is v2). */
export function recordedRegistryOf(scenarioId, live = LIVE, archivedV2 = ARCHIVED_V2) {
  return recordRegistry(live, archivedV2, recordIn(live, scenarioId));
}

/**
 * Subgraph stack of a scenario's recorded run, which gives its escrow id offset (logic/stacks.js): its dedicated stack
 * (E1, E4), 'v3' for a run replayed on the v3 main stack (its ids are 3,000,000 + n in the subgraph), null for a v2
 * main-stack run. Same decision as recordedRegistryOf: the record's own deployment.
 */
export function recordedIndexStack(scenarioId, live = LIVE) {
  const dedicated = stackOf(scenarioId);
  if (dedicated) return dedicated;
  return recordDeployment(live, recordIn(live, scenarioId)) === 'v3' ? 'v3' : null;
}
