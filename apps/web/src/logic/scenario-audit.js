// Audit of a 'What if…?' scenario's real testnet run (S1–S5, E1–E6), for the 'Audit this run' window of the Real run
// screen. Same shape as logic/run-audit.js (who's who, step by step, how to check, JSON). Sources, all public records
// passed in by the caller, nothing written here:
// - main stack (S1–S5, E2, E3, E5, E6): the escrows of the recorded subgraph snapshot (config/subgraph-snapshot.json:
//   lock, proof, release or refund, deadline extensions), plus the extra facts of deployments/testnet.json
//   (rejected attempts, Reactive decisions on Lasna for S1/S2, manual refund of S5);
// - dedicated stacks (E1 outage: deployments/testnet-outage.json, E4 out of gas: deployments/testnet-dry.json): their
//   own record, and the snapshot under the subgraph's ids for that stack (offset, logic/stacks.js), never the bare
//   ids, which are the main stack's escrows.
// Pure module (node --test).
import { addressUrl, isAddress, isTxHash, txUrl } from './explorers.js';
import { testAmount } from './token-amount.js';
import { indexedEscrowId } from './stacks.js';
import { registryVersion } from '../../../../packages/subgraph/shared/stacks.mjs';

const EXPLORER = Object.freeze({ sepolia: 'Etherscan', lasna: 'Reactscan' });
const link = (role, actor, chain, hash) => {
  if (!isTxHash(hash)) return null;
  const url = txUrl(chain, hash);
  return url ? Object.freeze({ role, actor, chain, explorer: EXPLORER[chain], hash, url }) : null;
};
const links = (...l) => Object.freeze(l.flat().filter(Boolean));
const placesOf = (m) => (m % 10000 === 0 ? 2 : 3);
const amountOf = (v) => {
  const m = typeof v === 'string' && /^\d+$/.test(v) ? Number(v) : Number.isSafeInteger(v) ? v : null;
  return m === null ? '' : testAmount(m, placesOf(m));
};
const same = (a, b) => isAddress(a) && isAddress(b) && a.toLowerCase() === b.toLowerCase();

/** Escrow ids and stack of a scenario in config/live-scenarios.json (a bare number, or { escrows, stack }). */
function mappingOf(entry) {
  if (typeof entry === 'number') return { ids: [entry], stack: null };
  return { ids: Array.isArray(entry?.escrows) ? entry.escrows : [], stack: entry?.stack ?? null };
}

/** The record of a scenario: S1/S2 in proofs (success, cronRefund), the others in liveScenarios of their stack. */
function recordOf(dep, id) {
  if (id === 'S1') return dep?.proofs?.success ? { date: dep.proofs.date, ...dep.proofs.success } : null;
  if (id === 'S2') return dep?.proofs?.cronRefund ? { date: dep.proofs.date, ...dep.proofs.cronRefund } : null;
  return dep?.liveScenarios?.[id] ?? null;
}

const REJECTED = Object.freeze({
  InvalidSignature: 'Forged proof rejected (not signed by Who approves)',
  ProofAfterDeadline: 'Late proof rejected (after the deadline)',
});
const rejectedLink = (r) => (r?.tx ? link(REJECTED[r.reason] ?? `Attempt rejected (${r.reason})`, 'Someone else', 'sepolia', r.tx) : null);

/** One escrow of the main stack, from its snapshot entry, completed by the scenario's record. */
function snapshotStep(e, n, rec, id) {
  const manual = rec?.refundTx && rec.refundTx === e.refundTxHash;
  const releasedBy = e.releasePath === 'FALLBACK' ? 'Fallback claim' : 'Reactive callback';
  const status = e.status === 'RELEASED' ? 'paid' : e.status === 'REFUNDED' ? 'refunded' : 'locked';
  const lastDeadline = Math.max(0, ...(e.deadlineExtensions ?? []).map((x) => Number(x.newDeadline) || 0));
  const extendedThenRefunded = status === 'refunded' && lastDeadline > 0 && Number(e.closedAt) >= lastDeadline;
  const decided = id === 'S1' ? link('Release decided', 'Reactive', 'lasna', rec?.reactiveReleaseRequestedTx)
    : id === 'S2' ? link('Refund decided', 'Reactive', 'lasna', rec?.reactiveRefundRequestedTx) : null;
  return Object.freeze({
    n, title: `Escrow #${e.escrowId}`, trade: 'Trade', mode: 'task', amount: amountOf(e.amount), outcome: status,
    to: status === 'refunded' ? 'homeowner' : 'trade',
    result: status === 'paid' ? `Paid to the trade by the ${e.releasePath === 'FALLBACK' ? 'fallback claim' : 'Reactive callback'}.`
      : status === 'refunded' ? (manual ? 'Refunded to the homeowner, who asked for it after the deadline.'
        // Extended escrow: the old deadline passed without a refund; the refund came only after the new one (S4).
        : extendedThenRefunded ? 'No refund at the old deadline: the extension counted. No proof came by the new deadline, so the Reactive cron refunded the homeowner afterwards.'
          : 'Refunded to the homeowner by the Reactive cron, after the deadline.')
        : 'Still locked when the run was recorded.',
    links: links(
      link('Locked', 'Homeowner', 'sepolia', e.lockTxHash),
      (e.deadlineExtensions ?? []).map((x) => link('Deadline extended', 'Homeowner', 'sepolia', x.txHash)),
      link('Proof submitted', 'Who approves', 'sepolia', e.proofTxHash),
      e.verifyTxHash !== e.proofTxHash ? link('Proof verified', 'Verifier', 'sepolia', e.verifyTxHash) : null,
      decided,
      link(`Released (${releasedBy})`, e.releasePath === 'FALLBACK' ? 'Trade' : 'Reactive', 'sepolia', e.releaseTxHash),
      link(manual ? 'Refunded (manual)' : 'Refunded (Reactive cron)', manual ? 'Homeowner' : 'Reactive', 'sepolia', e.refundTxHash),
    ),
  });
}

/** E1 (Reactive outage) and E4 (Reactive out of gas), from their own stack's record. */
function stackSteps(id, rec, indexed = new Map()) {
  if (id === 'E1') {
    return [Object.freeze({
      n: 1, title: `Escrow #${rec.escrowId}`, trade: 'Trade', mode: 'task', amount: '', outcome: 'paid', to: 'trade',
      result: 'Reactive never answered (contract out of funds): after the fallback delay, the trade claimed the payment directly. '
        + `Once Reactive was back (${rec.lateCallbackDate ?? 'later'}), its late callback was skipped: the escrow was already paid, nothing moved twice.`,
      links: links(
        link('Locked', 'Homeowner', 'sepolia', rec.lockTx),
        link('Proof submitted', 'Who approves', 'sepolia', rec.submitProofTx),
        link('Verification recorded (starts the fallback delay)', 'Anyone', 'sepolia', rec.recordVerificationTx),
        link('Claimed through the fallback', 'Trade', 'sepolia', rec.claimFallbackTx),
        link('Reactive contract topped up (its debt covered)', 'Homeowner', 'lasna', rec.reactiveBackTx),
        link('Late Reactive callback skipped (already paid)', 'Reactive', 'sepolia', rec.lateCallbackTx),
      ),
    })];
  }
  const ids = rec.escrowIds ?? [];
  return [
    ...ids.map((eid, i) => {
      const e = indexed.get(String(eid));
      const refunded = Boolean(e?.refundTxHash);
      return Object.freeze({
        n: i + 1, title: `Escrow #${eid}`, trade: 'Trade', mode: 'task', amount: amountOf(e?.amount), outcome: refunded ? 'refunded' : 'locked',
        to: refunded ? 'homeowner' : 'trade',
        result: refunded
          ? 'Its deadline passed while the Reactive contract had run out of gas; once topped up (below), the cron refunded it to the homeowner.'
          : 'Locked while the Reactive contract had run out of gas.',
        links: links(link('Locked', 'Homeowner', 'sepolia', rec.lockTxs?.[i]), link('Refunded (Reactive cron)', 'Reactive', 'sepolia', e?.refundTxHash)),
      });
    }),
    Object.freeze({
      n: ids.length + 1, title: 'Reactive back on its feet', trade: 'Homeowner', mode: 'task', amount: '', outcome: 'resumed', to: 'homeowner',
      result: 'The Reactive contract was topped up on Lasna, then the escrows were announced again (resync, no money moved) so that its cron sees them again.',
      links: links(
        link('Reactive contract topped up', 'Homeowner', 'lasna', rec.topUpTx),
        (rec.resyncTxs ?? []).map((h) => link('Terms announced again (resync)', 'Homeowner', 'sepolia', h)),
      ),
    }),
  ];
}

/**
 * Audit of a scenario's real run, or null when it has none.
 * @param {{ deployments: { main: object, e1?: object, e4?: object }, snapshot: object|null, mapping: object, scenarioId: string }} o
 */
export function scenarioAudit({ deployments, snapshot = null, mapping, scenarioId }) {
  const map = mappingOf(mapping?.[scenarioId]);
  if (map.ids.length === 0) return null;
  const dep = (map.stack && deployments?.[map.stack]) || (map.stack ? null : deployments?.main);
  if (!dep) return null;
  const rec = recordOf(dep, scenarioId);
  let steps = [];
  let escrows = [];
  if (map.stack) {
    if (!rec) return null;
    const all = snapshot?.responses?.escrows?.escrows ?? [];
    const indexed = new Map();
    for (const id of map.ids) {
      const e = all.find((x) => String(x.escrowId) === indexedEscrowId(id, map.stack));
      if (e) { indexed.set(String(id), e); escrows.push(e); }
    }
    steps = stackSteps(scenarioId, rec, indexed);
  } else {
    const all = snapshot?.responses?.escrows?.escrows ?? [];
    // A run replayed on the v3 main stack is indexed with the v3 offset (3,000,000 + n), as the subgraph stores it.
    const indexStack = registryVersion(dep) === 'v3' ? 'v3' : null;
    escrows = map.ids.map((id) => all.find((e) => String(e.escrowId) === indexedEscrowId(id, indexStack))).filter(Boolean);
    if (escrows.length === 0) return null;
    steps = escrows.map((e, i) => snapshotStep(e, i + 1, rec, scenarioId));
    const extra = [rejectedLink(rec?.rejected), rejectedLink(rec?.e2b?.rejected)].filter(Boolean);
    if (extra.length) {
      steps.push(Object.freeze({
        n: steps.length + 1, title: 'Rejected attempt', trade: 'Someone else', mode: 'task', amount: '', outcome: 'stopped', to: 'nobody',
        result: 'The contract refused it on-chain (the transaction failed): no money moved.', links: links(extra),
      }));
    }
  }

  const who = [];
  const add = (group, label, address, chain) => {
    const url = addressUrl(chain, address);
    if (url && !who.some((w) => same(w.address, address) && w.chain === chain)) who.push(Object.freeze({ group, label, address, chain, url }));
  };
  add('contract', 'Escrow contract', dep.daoEscrow, 'sepolia');
  add('contract', 'Proof verifier', dep.proofVerifier, 'sepolia');
  add('contract', 'Test USDC', dep.usdc, 'sepolia');
  add('contract', map.stack === 'e1' ? 'Reactive contract (out of funds)' : map.stack === 'e4' ? 'Reactive contract (ran out of gas)' : 'Reactive contract', dep.reactiveContract, 'lasna');
  if (map.stack) add('wallet', 'Homeowner and trade wallet', dep.sepoliaDeployer, 'sepolia');
  else {
    const roles = [];
    for (const e of escrows) {
      for (const [address, name] of [[e.dao, 'Homeowner'], [e.beneficiary, 'Trade']]) {
        const hit = roles.find((r) => same(r.address, address));
        if (hit) { if (!hit.names.includes(name)) hit.names.push(name); } else if (isAddress(address)) roles.push({ address, names: [name] });
      }
    }
    for (const r of roles) { const l = r.names.join(' and ').toLowerCase(); add('wallet', `${l[0].toUpperCase()}${l.slice(1)} wallet`, r.address, 'sepolia'); }
  }

  const vault = who.find((w) => w.address === dep.daoEscrow);
  const reactive = who.find((w) => w.address === dep.reactiveContract);
  const firstProof = steps.flatMap((s) => s.links).find((l) => l.role.startsWith('Proof submitted'));
  const checks = [
    { title: 'Read the contract events', text: 'Open the escrow contract on Etherscan, tab Events: every lock, release, refund and deadline change of this run is there, with its escrow id.', url: vault?.url ?? null },
    firstProof
      ? { title: 'Match the proof', text: 'Open the proof transaction: the verifier accepts it only when it is signed by Who approves, named at lock. A forged or late one fails on-chain.', url: firstProof.url }
      : { title: 'Check the deadline', text: 'No proof in this run: open the lock transaction to read the deadline, then the refund to see it came after it.', url: steps[0]?.links[0]?.url ?? null },
    { title: 'See who moved the money', text: map.stack === 'e1'
      ? 'With Reactive down, the payment comes from the fallback claim, after the delay set in the contract: open the Reactive contract to see it acted only once back, too late: its callback was skipped by the escrow.'
      : 'The payment or the refund comes from a Reactive callback, not from a person: open the Reactive contract on Reactscan.', url: reactive?.url ?? null },
  ].map((c) => Object.freeze(c));
  const date = rec?.date ?? null;
  return Object.freeze({
    scenarioId,
    date,
    chains: Object.freeze(['Ethereum Sepolia (funds and proofs)', 'Reactive Lasna (decisions)']),
    note: map.stack ? `Dedicated contract stack for this scenario (${map.stack === 'e1' ? 'Reactive outage' : 'Reactive out of gas'}), apart from the main one.` : null,
    who: Object.freeze(who),
    steps: Object.freeze(steps),
    purchases: Object.freeze([]),
    checks: Object.freeze(checks),
    file: Object.freeze({
      name: `omni-escrow-${scenarioId.toLowerCase()}-run-${date ?? 'testnet'}.json`,
      data: { scenario: scenarioId, stack: map.stack, date, addresses: who.map(({ label, address, chain }) => ({ label, address, chain })), record: rec, escrows },
    }),
  });
}
