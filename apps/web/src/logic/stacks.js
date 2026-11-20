// Contract stacks of the testnet deployment. The main stack (deployments/testnet.json) plays every scenario except two
// that need a broken Reactive loop, each on its own dedicated stack (same contracts, other addresses):
// - E1, Reactive outage: deployments/testnet-outage.json, a Reactive contract never funded, so it never reacts;
// - E4, Reactive out of gas: deployments/testnet-dry.json, a Reactive contract left without lREACT.
// The subgraph indexes the three stacks together; a dedicated stack's escrows get an id offset (packages/subgraph,
// escrow-entity.ts): escrow 1 of the E1 stack is escrow 1000001 in the subgraph. The v3 main stack (phase 2) is indexed
// the same way under the name 'v3' (logic/deployment-registry.js). Pure module (node --test): the deployment records
// are passed in by the caller (hooks/stack-contracts.js).
// Offsets: single table of packages/subgraph/shared/stacks.mjs (the subgraph's own).
import { ESCROW_ID_OFFSETS } from '../../../../packages/subgraph/shared/stacks.mjs';

export const STACK_OFFSETS = ESCROW_ID_OFFSETS;
export const SCENARIO_STACKS = Object.freeze({ E1: 'e1', E4: 'e4' });

/** Stack of a scenario: 'e1', 'e4', or null for the main stack. */
export function stackOf(scenarioId) {
  return Object.prototype.hasOwnProperty.call(SCENARIO_STACKS, scenarioId) ? SCENARIO_STACKS[scenarioId] : null;
}

/** Subgraph id of an escrow of a stack (decimal string): the contract's escrowId plus the stack's offset. */
export function indexedEscrowId(escrowId, stack = null) {
  if (escrowId === null || escrowId === undefined) return null;
  const offset = stack ? STACK_OFFSETS[stack] : 0;
  if (offset === undefined) throw new TypeError(`unknown stack: ${stack}`);
  return (BigInt(escrowId) + BigInt(offset)).toString(10);
}

/**
 * Contracts of a stack, from the deployment records { main, e1, e4 } (each one a deployments/*.json object):
 * { stack, escrow, verifier, reactive, usdc, offset }. An unknown or missing stack falls back to the main one.
 */
export function stackContracts(deployments, stack = null) {
  const dep = (stack && deployments?.[stack]) || deployments.main;
  const used = stack && deployments?.[stack] ? stack : null;
  return Object.freeze({
    stack: used,
    escrow: dep.daoEscrow,
    verifier: dep.proofVerifier,
    reactive: dep.reactiveContract ?? null,
    usdc: dep.usdc ?? deployments.main.usdc,
    offset: used ? STACK_OFFSETS[used] : 0,
  });
}

/**
 * Live plan of a scenario (logic/live-scenarios.js resolveLiveEscrow) with the subgraph ids of its stack: on a
 * dedicated stack (E1, E4) every escrow id carries the stack's offset, as the subgraph indexes it; the main stack's
 * plan is returned as it is. Without this, E1's escrow 4 would read the main stack's escrow 4.
 */
export function indexedPlan(plan, stack = null) {
  if (!stack || plan?.status !== 'mapped') return plan;
  return Object.freeze({
    ...plan,
    escrowId: indexedEscrowId(plan.escrowId, stack),
    escrowIds: Object.freeze(plan.escrowIds.map((id) => indexedEscrowId(id, stack))),
  });
}

/**
 * Escrow id to show: the id on its own contract stack. The subgraph indexes a dedicated stack's escrows with its offset
 * (E1's escrow 4 is 1000004 there, E4's 8 and 9 are 2000008 and 2000009); the screen shows #4, #8, #9, as the
 * contract and the explorers do. Main-stack ids (below every offset) are shown as they are. Display only: queries keep
 * the indexed id.
 */
export function shownEscrowId(id) {
  if (id === null || id === undefined || !/^\d+$/.test(String(id))) return id;
  const n = BigInt(String(id));
  const offsets = Object.values(STACK_OFFSETS).map(BigInt).sort((a, b) => (a > b ? -1 : 1));
  for (const o of offsets) if (n >= o) return (n - o).toString(10);
  return String(id);
}
