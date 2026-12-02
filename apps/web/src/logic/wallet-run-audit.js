// Audit of a run played with the visitor's own wallet (a record of logic/wallet-history.js), in the shape of
// logic/scenario-audit.js, for the same 'Audit' window (components/RunAudit.jsx) and the same JSON download. Sources:
// the record (the visitor's transactions, the events read from the subgraph, the refused attempts) and the public
// addresses of the stack the scenario plays on (deployments/*.json, passed in). Pure module (node --test).
import { addressUrl, isAddress, isTxHash, txUrl } from './explorers.js';
import { testAmount } from './token-amount.js';
import { shownEscrowId } from './stacks.js';
import { runFileName } from './wallet-history.js';
import { planFromHash } from './plan-builder.js';
import { registryVersion, runDeployment, runStack } from './deployment-registry.js';

const EXPLORER = Object.freeze({ sepolia: 'Etherscan', lasna: 'Reactscan' });
const link = (role, actor, chain, hash) => {
  if (!isTxHash(hash)) return null;
  const url = txUrl(chain, hash);
  return url ? Object.freeze({ role, actor, chain, explorer: EXPLORER[chain], hash, url }) : null;
};
const amountOf = (v) => (typeof v === 'string' && /^\d+$/.test(v) ? testAmount(Number(v), Number(v) % 10000 === 0 ? 2 : 3) : '');
const isoDate = (s) => (Number.isFinite(s) ? new Date(s * 1000).toISOString().slice(0, 10) : null);

const REJECTED = Object.freeze({
  InvalidSignature: 'Forged proof rejected (not signed by Who approves)',
  ProofAfterDeadline: 'Late proof rejected (after the deadline)',
});
const OUTCOME_TEXT = Object.freeze({
  paid: 'Paid to the trade by Reactive, on the approval.',
  fallback: 'Reactive did not answer: the trade claimed the payment through the fallback, after its delay.',
  refunded: 'Sent back to the homeowner.',
  locked: 'Still held in the escrow when the run was saved.',
});

/** One escrow of the run: its events, in order, with who did each one. */
function escrowStep(id, n, record, label = null) {
  const events = record.events.filter((e) => e.escrowId === id).sort((a, b) => (a.time ?? 0) - (b.time ?? 0));
  const sent = new Set(record.txs.map((x) => x.hash));
  const of = (name) => events.filter((e) => e.name === name);
  const fallback = of('FallbackClaimed').length > 0;
  const refund = of('FundsRefunded')[0];
  const manual = Boolean(refund && (refund.args.refundBy === 'homeowner' || sent.has(refund.txHash)));
  const lock = of('FundsLocked')[0];
  const out = [
    lock && link('Locked', 'You (Homeowner)', 'sepolia', lock.txHash),
    ...of('DeadlineExtended').map((e) => link('Deadline extended', 'You (Homeowner)', 'sepolia', e.txHash)),
    ...of('MilestoneVerified').map((e) => link('Proof submitted', 'You (Who approves)', 'sepolia', e.txHash)),
    ...of('EscrowVerified').filter((e) => !of('MilestoneVerified').some((m) => m.txHash === e.txHash))
      .map((e) => link('Verification recorded (starts the fallback delay)', 'You', 'sepolia', e.txHash)),
    ...(fallback ? of('FallbackClaimed').map((e) => link('Claimed through the fallback', 'You (Trade)', 'sepolia', e.txHash))
      : of('FundsReleased').map((e) => link('Released (Reactive callback)', 'Reactive', 'sepolia', e.txHash))),
    refund && link(manual ? 'Refunded (manual)' : 'Refunded (Reactive cron)', manual ? 'You (Homeowner)' : 'Reactive', 'sepolia', refund.txHash),
    ...of('CallbackSkipped').map((e) => link('Late Reactive callback skipped', 'Reactive', 'sepolia', e.txHash)),
  ].filter(Boolean);
  const status = fallback ? 'fallback' : of('FundsReleased').length ? 'paid' : refund ? 'refunded' : 'locked';
  return Object.freeze({
    n, title: label ? `${label} · escrow #${shownEscrowId(id)}` : `Escrow #${shownEscrowId(id)}`, trade: 'Trade', mode: 'task', amount: amountOf(lock?.args.amount ?? null),
    outcome: status === 'fallback' ? 'paid' : status, to: status === 'refunded' ? 'homeowner' : status === 'locked' ? 'nobody' : 'trade',
    result: OUTCOME_TEXT[status], links: Object.freeze(out),
  });
}

/**
 * @param {object} record a run of logic/wallet-history.js
 * @param {{ main: object, e1?: object, e4?: object, v3?: object }} deployments the stack records (deployments/*.json):
 *   main = v2 main stack, v3 = v3 main stack (hooks/stack-contracts.js WALLET_DEPLOYMENTS)
 * @returns the audit (who, steps, checks, file), or null without a record or a stack record of the run's deployment
 */
export function walletRunAudit(record, deployments) {
  if (!record || !Array.isArray(record.escrowIds) || record.escrowIds.length === 0) return null;
  // The run's own deployment, from its subgraph ids (the v3 main stack carries its offset): a run saved before v3 is
  // audited on the v2 contracts, never on the contracts deployed since. A map without 'v3' (only { main, e1, e4 })
  // still serves a v3 run when its main record is the v3 one.
  const deployment = runDeployment(record);
  const key = record.stack ?? runStack(record) ?? 'main';
  const dep = deployments?.[key] ?? (key === 'v3' ? deployments?.main : null);
  if (!dep || registryVersion(dep) !== deployment) return null;

  // A plan run: the step labels typed in the form, read from its tracking address.
  const labels = new Map((planFromHash(record.track)?.steps ?? []).map((s) => [String(s.escrowId), s.label]));
  const steps = record.escrowIds.map((id, i) => escrowStep(id, i + 1, record, labels.get(shownEscrowId(id)) || labels.get(String(id)) || null));
  const refused = record.attempts.filter((a) => a.reason && !a.checkpoint && !a.caller)
    .map((a) => link(REJECTED[a.reason] ?? `Attempt rejected (${a.reason})`, 'You (to test the contract)', 'sepolia', a.txHash)).filter(Boolean);
  if (refused.length) {
    steps.push(Object.freeze({
      n: steps.length + 1, title: 'Rejected attempt', trade: 'You', mode: 'task', amount: '', outcome: 'stopped', to: 'nobody',
      result: 'The contract refused it on-chain (the transaction failed): no money moved.', links: Object.freeze(refused),
    }));
  }
  const ops = [
    link('Reactive contract topped up', 'You', 'lasna', record.extra?.topUpTx),
    link('Escrow re-announced to Reactive', 'You', 'sepolia', record.extra?.resyncTx),
  ].filter(Boolean);
  if (ops.length) {
    steps.push(Object.freeze({
      n: steps.length + 1, title: 'Reactive contract', trade: 'You', mode: 'task', amount: '', outcome: 'paid', to: 'nobody',
      result: 'You funded the Reactive contract again, then re-announced the escrow so the cron could act.', links: Object.freeze(ops),
    }));
  }

  const who = [];
  const add = (group, label, address, chain) => {
    const url = addressUrl(chain, address);
    if (url && isAddress(address) && !who.some((w) => w.address.toLowerCase() === address.toLowerCase() && w.chain === chain)) {
      who.push(Object.freeze({ group, label, address, chain, url }));
    }
  };
  add('contract', 'Escrow contract', dep.daoEscrow, 'sepolia');
  add('contract', 'Proof verifier', dep.proofVerifier, 'sepolia');
  add('contract', 'Test USDC', dep.usdc, 'sepolia');
  add('contract', record.stack === 'e1' ? 'Reactive contract (out of funds)' : record.stack === 'e4' ? 'Reactive contract (ran out of gas)' : 'Reactive contract', dep.reactiveContract, 'lasna');
  add('wallet', 'Your wallet (Homeowner, Trade and Who approves)', record.account, 'sepolia');

  const vault = who.find((w) => w.label === 'Escrow contract');
  const reactive = who.find((w) => w.label.startsWith('Reactive contract'));
  const proof = steps.flatMap((s) => s.links).find((l) => l.role === 'Proof submitted');
  const checks = [
    { title: 'Read the contract events', text: 'Open the escrow contract on Etherscan, tab Events: every lock, release, refund and deadline change of your run is there, with its escrow id.', url: vault?.url ?? null },
    proof
      ? { title: 'Match the proof', text: 'Open your proof transaction: the verifier accepted it because it is signed by Who approves, named at lock (your wallet).', url: proof.url }
      : { title: 'Check the deadline', text: 'No proof in this run: open the lock transaction to read the deadline, then the refund to see it came after it.', url: steps[0]?.links[0]?.url ?? null },
    { title: 'See who moved the money', text: record.stack === 'e1'
      ? 'With Reactive down on this stack, the payment comes from your fallback claim: open the Reactive contract to see it did not act.'
      : 'A payment or refund marked ⚡ comes from a Reactive callback, not from your wallet: open the Reactive contract on Reactscan.', url: reactive?.url ?? null },
  ].map((c) => Object.freeze(c));

  const date = isoDate(record.startedAt);
  const name = runFileName(record);
  return Object.freeze({
    scenarioId: record.scenarioId,
    date,
    chains: Object.freeze(['Ethereum Sepolia (funds and proofs)', 'Reactive Lasna (decisions)']),
    note: `Your run ${record.n} of this ${record.track ? 'plan' : 'scenario'}, played with your own wallet.${record.stack ? ` Dedicated contract stack (${record.stack === 'e1' ? 'Reactive outage' : 'Reactive out of gas'}).` : ''}`,
    who: Object.freeze(who),
    steps: Object.freeze(steps),
    purchases: Object.freeze([]),
    checks: Object.freeze(checks),
    file: Object.freeze({
      name,
      data: {
        scenario: record.scenarioId, run: record.n, stack: record.stack, deployment, date, startedAt: record.startedAt, endedAt: record.endedAt,
        outcome: record.outcome, account: record.account, ...(record.track ? { plan: planFromHash(record.track) } : {}),
        addresses: who.map(({ label, address, chain }) => ({ label, address, chain })),
        escrows: record.escrowIds.map((id) => ({ subgraphId: id, escrowId: shownEscrowId(id) })),
        transactions: record.txs, attempts: record.attempts, events: record.events, extra: record.extra,
      },
    }),
  });
}
