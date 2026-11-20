// Contracts of each testnet stack (logic/stacks.js) and of each deployment (logic/deployment-registry.js), from the
// public deployment records: never written in the code.
// deployments/testnet.json is the live deployment (v2 today, v3 after phase 2). The v2 main registry is archived in
// deployments/archive/testnet-v2.json before the redeploy (scripts/archive-v2-registry.mjs): read through a glob, so the
// build does not need the file before it exists.
import LIVE from '../../../../deployments/testnet.json';
import E1 from '../../../../deployments/testnet-outage.json';
import E4 from '../../../../deployments/testnet-dry.json';
import { STACK_OFFSETS, stackContracts, stackOf } from '../logic/stacks.js';
import { deploymentRegistries, playTarget, registryOfRun, walletStacks } from '../logic/deployment-registry.js';

const ARCHIVE = import.meta.glob('../../../../deployments/archive/testnet-v2.json', { eager: true, import: 'default' });

/** Registries by deployment: { live, v2: { main, e1, e4 }, v3: { main } | null }. */
export const REGISTRIES = deploymentRegistries({ live: LIVE, archivedV2: Object.values(ARCHIVE)[0] ?? null, e1: E1, e4: E4 });

/** Deployment new runs play ('v2' or 'v3'). */
export const LIVE_DEPLOYMENT = REGISTRIES.live;

/** Stack records of the live deployment ({ main, e1, e4 }): what a scenario plays on now. */
export const DEPLOYMENTS = Object.freeze({ main: playTarget(REGISTRIES, null).registry, e1: E1, e4: E4 });

/**
 * Stack records for the audit of the 'Your wallet' runs (logic/wallet-run-audit.js): main = v2 main stack, plus 'v3'
 * once deployed, so each run is audited on the contracts of its own deployment.
 */
export const WALLET_DEPLOYMENTS = walletStacks(REGISTRIES);

/**
 * Contracts a scenario plays on: its dedicated stack (E1, E4) or the main stack of the live deployment, with
 * deployment ('v2' | 'v3') and indexStack (subgraph stack name giving the escrow id offset: null, 'e1', 'e4', 'v3').
 */
export function contractsFor(scenarioId) {
  const target = playTarget(REGISTRIES, stackOf(scenarioId));
  return Object.freeze({
    ...stackContracts(DEPLOYMENTS, target.stack),
    deployment: target.deployment,
    indexStack: target.indexStack,
    offset: target.indexStack ? STACK_OFFSETS[target.indexStack] : 0,
  });
}

/** Registry a saved run is read on (its own deployment), or null when unknown. */
export function registryForRun(record) {
  return registryOfRun(REGISTRIES, record);
}
