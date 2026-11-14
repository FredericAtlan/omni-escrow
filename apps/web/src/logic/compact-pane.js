import { WAIT_ACTIONS } from './wallet-scripts.js';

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
