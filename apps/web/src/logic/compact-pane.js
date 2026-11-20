import { WAIT_ACTIONS, WALLET_ACTIONS as A } from './wallet-scripts.js';

/**
 * Compact screens (Graph | Steps | Wallet, one pane at a time): which pane the run should show by itself.
 * - the wallet needs the visitor (connect, switch network, approve, lock, sign, submit…) → Wallet, with a '!' badge
 *   on its tab whenever another pane is shown;
 * - nothing to click (Reactive holds, releases or refunds; the run is over) → back to the Graph, where the nodes light up.
 * Edge-triggered: the pane changes only when the next step (or the end) changes, so a pane picked by hand stays.
 */
export function walletNeedsYou({ step, closed, busy }) {
  return step !== null && step !== undefined && !closed && busy !== 'mining' && !WAIT_ACTIONS.includes(step);
}

export function autoPane(prev, next) {
  if (prev && prev.step === next.step && Boolean(prev.closed) === Boolean(next.closed)) return null;
  return walletNeedsYou(next) ? 'wallet' : 'graph';
}

/** Copy key of the wallet's next action (banner 'Next in your wallet'). */
export function nextStepKey(step) {
  if (step === 'connect') return 'wallet.connect';
  if (step === 'switch') return 'wallet.switch';
  return `wallet.step.${step}`;
}

/**
 * Graph node where the visitor's next wallet action lands (logic/graph-model.js node ids): the DAO approves, locks,
 * extends or refunds; the proof goes to ProofVerifier; the verification is recorded and the fallback claimed on DAOEscrow; the faucet and the top-up
 * feed the Reactive contract. Wait actions (Reactive acts, nothing to click) → null: the graph's own halo stays.
 */
const ACTION_NODE = Object.freeze({
  [A.APPROVE]: 'dao', [A.LOCK]: 'dao', [A.EXTEND]: 'dao', [A.REFUND]: 'dao', [A.REAPPROVE]: 'dao', [A.RELOCK]: 'dao', [A.BATCH]: 'dao',
  [A.SIGN]: 'verifier', [A.SUBMIT]: 'verifier', [A.FORGE]: 'verifier', [A.LATE]: 'verifier',
  [A.RECORD]: 'escrow', [A.CLAIM]: 'escrow', [A.RESYNC]: 'escrow',
  [A.FAUCET]: 'reactive', [A.TOPUP]: 'reactive',
});

export function walletHereNode(now) {
  // While the transaction is mined the halo stays where the action lands.
  return walletNeedsYou({ ...now, busy: null }) ? ACTION_NODE[now.step] ?? null : null;
}

/** Nodes with the turning halo moved to `here` (references kept for the nodes that do not change). */
export function withHere(nodes, here) {
  if (here === null) return nodes;
  return nodes.map((n) => (Boolean(n.data.here) === (n.id === here) ? n : { ...n, data: { ...n.data, here: n.id === here } }));
}
