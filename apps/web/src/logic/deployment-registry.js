// Contract deployments the cockpit plays and reads again: v2 (14/11: main stack, dedicated stacks E1 and E4) and v3
// (phase 2: main stack redeployed). Pure module (node --test): the registries (deployments/*.json) are passed in by
// hooks/stack-contracts.js. Never an address in the code.
//
// - The live deployment is the one deployments/testnet.json describes ("version", 'v2' when absent). New runs play it.
// - The v2 main registry is deployments/archive/testnet-v2.json once archived (scripts/archive-v2-registry.mjs), else
//   deployments/testnet.json while it is still v2.
// - A run is read again on the contracts of its own deployment, found from its subgraph escrow ids: the v3 main stack
//   carries the offset of packages/subgraph/shared/stacks.mjs (3,000,000), so no field needs to be stored with the run
//   and the runs saved before v3 (ids below every v3 id) stay v2.
import {
  deploymentOfIndexedId, registryVersion, stackOfIndexedId, subgraphStack,
} from '../../../../packages/subgraph/shared/stacks.mjs';

export { deploymentOfIndexedId, registryVersion };

/**
 * Registries by deployment: { live, v2: { main, e1, e4 }, v3: { main } | null }.
 * @param {{ live: object, archivedV2?: object|null, e1: object, e4: object }} records deployments/*.json objects
 * Throws when the live registry is v3 and the v2 one is not archived (the v2 runs would read the v3 contracts).
 */
export function deploymentRegistries({ live, archivedV2 = null, e1, e4 }) {
  const version = registryVersion(live);
  if (!version) throw new TypeError(`unknown deployment version: ${live?.version}`);
  if (archivedV2 && registryVersion(archivedV2) !== 'v2') throw new TypeError('archived v2 registry: "version" must be v2');
  const v2main = version === 'v2' ? live : archivedV2;
  if (!v2main) throw new TypeError('the live registry is v3: deployments/archive/testnet-v2.json is required');
  return Object.freeze({
    live: version,
    v2: Object.freeze({ main: v2main, e1, e4 }),
    v3: version === 'v3' ? Object.freeze({ main: live }) : null,
  });
}

/**
 * Stack records in the shape logic/wallet-run-audit.js reads ({ main, e1, e4 } keyed by record.stack), plus 'v3':
 * main is the v2 main registry, so a run saved before v3 is audited on the v2 contracts.
 */
export function walletStacks(regs) {
  return Object.freeze({ ...regs.v2, ...(regs.v3 ? { v3: regs.v3.main } : {}) });
}

/** Deployment of a run of logic/wallet-history.js, from its escrow ids ('v2' for an empty run). */
export function runDeployment(record) {
  const id = Array.isArray(record?.escrowIds) ? record.escrowIds[0] : null;
  return id === undefined || id === null ? 'v2' : deploymentOfIndexedId(id);
}

/** Subgraph stack name of a run ('e1', 'e4', 'v3', or null for the v2 main stack), from its escrow ids. */
export function runStack(record) {
  const id = Array.isArray(record?.escrowIds) ? record.escrowIds[0] : null;
  return id === undefined || id === null ? null : stackOfIndexedId(id);
}

/**
 * Registry a run is read on: its dedicated stack (E1, E4), else the main stack of its deployment; null when that
 * deployment's registry is not known (never another deployment's contracts).
 */
export function registryOfRun(regs, record) {
  const stack = record?.stack ?? runStack(record);
  if (stack === 'e1' || stack === 'e4') return regs.v2[stack] ?? null;
  const dep = runDeployment(record);
  return dep === 'v3' ? regs.v3?.main ?? null : regs.v2.main;
}

/**
 * Where a scenario plays now: E1 and E4 on their dedicated v2 stacks (decision D2: they stay v2), every other one on
 * the main stack of the live deployment. stack: the cockpit's stack (null = main); indexStack: the subgraph's stack
 * name that gives the escrow id offset (null, 'e1', 'e4' or 'v3').
 */
export function playTarget(regs, stack) {
  if (stack === 'e1' || stack === 'e4') return Object.freeze({ deployment: 'v2', registry: regs.v2[stack], stack, indexStack: stack });
  const deployment = regs.live;
  const registry = deployment === 'v3' ? regs.v3.main : regs.v2.main;
  return Object.freeze({ deployment, registry, stack: null, indexStack: subgraphStack(null, deployment) });
}

/**
 * Deployment a recorded run was made on (an entry of liveScenarios, or the proofs block of S1/S2): its own
 * "deployment" field when it has one; else, once the live registry is v3, 'v2' for a run dated before the day the
 * v3 stack was deployed (deployedAt) and 'v3' from that day on. Recorded ids are raw contract ids (no offset), so the
 * date is what tells them apart. Phase 2 (20/11): every v2 run is dated 18/11 or before.
 */
export function recordDeployment(live, record) {
  if (record?.deployment === 'v2' || record?.deployment === 'v3') return record.deployment;
  if (registryVersion(live) !== 'v3') return 'v2';
  const day = String(record?.date ?? '').slice(0, 10);
  const v3Day = String(live?.deployedAt ?? '').slice(0, 10);
  return day && v3Day && day < v3Day ? 'v2' : 'v3';
}

/**
 * Registry a recorded run is read on (its contracts, and the run itself as recorded then): the archived v2 registry
 * for a v2 run once the live one is v3, the live registry otherwise. Never another deployment's contracts.
 */
export function recordRegistry(live, archivedV2, record) {
  if (recordDeployment(live, record) === 'v2' && registryVersion(live) === 'v3') {
    if (!archivedV2 || registryVersion(archivedV2) !== 'v2') throw new TypeError('the live registry is v3: deployments/archive/testnet-v2.json is required');
    return archivedV2;
  }
  return live;
}
