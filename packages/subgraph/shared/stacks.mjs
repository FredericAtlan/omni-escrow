// Single source of the escrow id offsets of the subgraph (pure module, no dependency).
// The subgraph indexes several contract stacks in one version: their escrow ids all start from 1 on their own
// contract, so each stack but the first gets an offset in the index (packages/subgraph/src/escrow-entity.ts reads it
// from the data source context). subgraph.yaml repeats these values as literals (graph-cli reads no JS): the test
// tests/subgraph-manifest.test.mjs checks that every context equals this table. Read by the cockpit
// (apps/web/src/logic/stacks.js) and by scripts/subgraph-networks.mjs.
//
// Deployments: v2 = contracts deployed on 14/11 (main stack, plus the dedicated stacks E1 and E4), v3 = contracts
// redeployed in phase 2 (main stack). The v2 main stack keeps its ids (no offset), so the runs already published stay
// readable under the same ids.

/**
 * Offset of the v3 main stack: 3,000,000 (escrow 5 of the v3 contract is 3000005 in the subgraph).
 * PROPOSAL waiting for the decision of the project owner (phase 2 redeploy runbook): change it
 * here only, then the literal of the v3 sources in subgraph.yaml (the test names the line).
 */
export const V3_ESCROW_ID_OFFSET = 3_000_000;

/** Subgraph stack name → escrow id offset. The v2 main stack has no name (no context) and no offset. */
export const ESCROW_ID_OFFSETS = Object.freeze({
  e1: 1_000_000,
  e4: 2_000_000,
  v3: V3_ESCROW_ID_OFFSET,
});

/** Deployment of each named stack; the unnamed stack (v2 main) is 'v2'. */
export const STACK_DEPLOYMENTS = Object.freeze({ e1: 'v2', e4: 'v2', v3: 'v3' });

export const DEPLOYMENTS = Object.freeze(['v2', 'v3']);

/** Deployment a registry describes: its "version" field, 'v2' for a registry written before the field existed. */
export function registryVersion(registry) {
  const v = registry && typeof registry.version === 'string' ? registry.version : 'v2';
  return DEPLOYMENTS.includes(v) ? v : null;
}

/** Subgraph stack name of a stack of a deployment: dedicated stacks keep theirs, the v3 main stack is 'v3'. */
export function subgraphStack(stack, deployment = 'v2') {
  if (stack) return stack;
  return deployment === 'v2' ? null : deployment;
}

/** Offset of a subgraph stack name (null = v2 main stack: 0); throws on an unknown name. */
export function offsetOf(stackName) {
  if (stackName === null || stackName === undefined) return 0;
  const o = ESCROW_ID_OFFSETS[stackName];
  if (o === undefined) throw new TypeError(`unknown stack: ${stackName}`);
  return o;
}

/**
 * Stack name of an indexed escrow id, from the offsets (the largest offset below the id), or null for the v2 main
 * stack. Works because every stack stays below 1,000,000 escrows.
 */
export function stackOfIndexedId(id) {
  if (id === null || id === undefined || !/^\d+$/.test(String(id))) return null;
  const n = BigInt(String(id));
  let best = null;
  for (const [name, o] of Object.entries(ESCROW_ID_OFFSETS)) {
    if (n >= BigInt(o) && (best === null || o > ESCROW_ID_OFFSETS[best])) best = name;
  }
  return best;
}

/** Deployment of an indexed escrow id: 'v3' from 3,000,000, 'v2' below (main, E1, E4). */
export function deploymentOfIndexedId(id) {
  const s = stackOfIndexedId(id);
  return s ? STACK_DEPLOYMENTS[s] : 'v2';
}
