// Audit of a recorded real run (the pool project: P1 'pay by milestone', P4 'I buy the kit and hire the trades'),
// for the 'Audit this run' window of the plan view: who's who (contracts and wallets), then, step by step, who locked
// the money, who proved the work, who decided, and where the money went, every link to its explorer. Then how to check
// it yourself, and the same public data as a JSON file. Everything is read from the deployment record passed in by the
// caller (deployments/testnet.json): no hash and no address is written here. Pure module (node --test).
import { isTxHash, txUrl } from './explorers.js';
import { runAddresses } from './run-addresses.js';
import { testAmount } from './token-amount.js';
import { t } from '../copy/en.js';

const RUN_KEYS = Object.freeze({ P1: 'P1R', P4: 'P4R' });
const EXPLORER = Object.freeze({ sepolia: 'Etherscan', lasna: 'Reactscan' });

/** A link of the audit: who did what, on which chain; null when the hash is missing or malformed. */
function link(role, actor, chain, hash) {
  if (!isTxHash(hash)) return null;
  const url = txUrl(chain, hash);
  return url ? Object.freeze({ role, actor, chain, explorer: EXPLORER[chain], hash, url }) : null;
}
const links = (...l) => Object.freeze(l.filter(Boolean));
const micro = (v) => (typeof v === 'string' && /^\d+$/.test(v) ? Number(v) : Number.isSafeInteger(v) ? v : null);
// Two decimals, or three when the third one carries something (a stream stopped mid-way: 0.066).
const placesOf = (m) => (m % 10000 === 0 ? 2 : 3);
const amountOf = (v) => (micro(v) === null ? '' : testAmount(micro(v), placesOf(micro(v))));

/** Who signs the approvals: 'Who approves' when the run has its own wallet (one wallet per role), else the homeowner. */
const approverOf = (run) => (run?.wallets?.approver ? 'Who approves' : 'Homeowner');
const paidOnApproval = (approver) => `Paid to the trade once ${approver === 'Homeowner' ? 'the homeowner' : 'Who approves'} approved the step.`;

/** P1: six task escrows; the Reactive decision is a transaction on Lasna (reactiveTx). */
function p1Steps(run) {
  const approver = approverOf(run);
  const replaced = new Set((run.stages ?? []).map((s) => s.replaces).filter((x) => x !== undefined && x !== null).map(Number));
  return (run.stages ?? []).map((s, i) => {
    const refunded = s.outcome === 'REFUNDED';
    return Object.freeze({
      n: i + 1,
      title: s.stage,
      trade: s.trade,
      mode: 'task',
      amount: amountOf(s.amount),
      outcome: refunded ? 'refunded' : 'paid',
      to: refunded ? 'homeowner' : 'trade',
      result: refunded
        ? `Refunded to the homeowner by the Reactive cron (no approval before the deadline)${replaced.has(Number(s.escrowId)) ? ', then locked again' : ''}.`
        : paidOnApproval(approver),
      links: links(
        link('Locked', 'Homeowner', 'sepolia', s.lockTx),
        link('Approved (proof)', approver, 'sepolia', s.submitProofTx),
        link(refunded ? 'Refund decided' : 'Release decided', 'Reactive', 'lasna', s.reactiveTx),
      ),
    });
  });
}

/** P4: task escrows (the release is the Reactive callback on Sepolia) and streams paid by the second. */
function p4Steps(run) {
  const approver = approverOf(run);
  const streams = run.streams ?? [];
  const out = [];
  const stages = [...(run.stages ?? [])].sort((a, b) => Number(a.step) - Number(b.step));
  for (const s of stages) {
    if (s.mode === 'task') {
      out.push(Object.freeze({
        n: Number(s.step), title: s.stage, trade: s.trade, mode: 'task', amount: amountOf(s.amount),
        outcome: s.outcome === 'REFUNDED' ? 'refunded' : 'paid', to: s.outcome === 'REFUNDED' ? 'homeowner' : 'trade',
        result: paidOnApproval(approver),
        links: links(
          link('Locked', 'Homeowner', 'sepolia', s.lockTx),
          link('Approved (proof)', approver, 'sepolia', s.submitProofTx),
          link('Released (Reactive callback)', 'Reactive', 'sepolia', s.reactiveTx),
        ),
      }));
      continue;
    }
    for (const st of streams.filter((x) => Number(x.step) === Number(s.step))) {
      const ev = (k) => (st.events ?? []).find((e) => e.kind === k)?.tx;
      const cb = (k) => (st.callbacks ?? []).find((e) => e.kind === k)?.tx;
      const paused = st.paused?.by === 'reactive';
      const back = micro(st.refundedToPayer) ?? 0;
      const held = micro(st.retention) ?? 0;
      out.push(Object.freeze({
        n: Number(s.step), title: s.stage, trade: st.beneficiaryLabel ?? st.role, mode: 'stream',
        amount: `${amountOf(st.paidToArtisan)} of ${amountOf(st.cap)}`,
        outcome: paused ? 'stopped' : 'paid', to: 'trade',
        result: paused
          ? `Paused by Reactive (no check-in), stopped by the homeowner: ${amountOf(st.paidToArtisan)} paid for the time worked, ${amountOf(back)} back to the budget for the next trade.`
          : held > 0
            ? `Paid by the second while the work went on; ${amountOf(st.retention)} held as a warranty retention and released to the trade by Reactive when the warranty ended.`
            : 'Paid by the second while the work went on, settled by Reactive at the end.',
        links: links(
          link('Stream opened', 'Homeowner', 'sepolia', ev('opened')),
          link('Checked in', 'Trade', 'sepolia', ev('checked-in')),
          link('Accepted', 'Homeowner', 'sepolia', ev('accepted')),
          link('Paused (Reactive callback)', 'Reactive', 'sepolia', cb('pauseForAbsence')),
          link('Stopped', 'Homeowner', 'sepolia', ev('stopped')),
          link(held > 0 ? 'Retention released (Reactive callback)' : 'Settled (Reactive callback)', 'Reactive', 'sepolia', cb('settleRetention')),
        ),
      }));
    }
  }
  return out;
}

/**
 * Audit of the real run of a scenario, or null when none is recorded.
 * @param {object} deployment deployments/testnet.json
 * @param {'P1'|'P4'} scenarioId
 * @returns {null | { scenarioId, date, chains: string[], who: object[], steps: object[], purchases: object[],
 *   checks: { title: string, text: string, url: string|null }[], file: { name: string, data: object } }}
 */
export function runAudit(deployment, scenarioId) {
  const key = RUN_KEYS[scenarioId];
  const run = key ? deployment?.liveScenarios?.[key] : null;
  if (!run) return null;
  const who = runAddresses(deployment, scenarioId);
  const steps = scenarioId === 'P4' ? p4Steps(run) : p1Steps(run);
  const purchases = (run.purchases ?? []).map((p) => Object.freeze({
    label: p.label, amount: amountOf(p.amount), link: link('Bought', 'Homeowner', 'sepolia', p.tx),
  }));
  const vault = who.find((a) => a.address === deployment.daoEscrow);
  const firstProof = steps.flatMap((s) => s.links).find((l) => l.role.startsWith('Approved'));
  const reactive = who.find((a) => a.address === deployment.reactiveContract);
  // P4 pays its trades by the second: the stream escrow and the stream relay hold the opening, the pause and the
  // settlement (M12). Read from the who's who (deployment.streams), never written here.
  const streamEscrow = who.find((a) => a.address === deployment.streams?.streamEscrow);
  const streamRelay = who.find((a) => a.address === deployment.streams?.streamReactiveRelay);
  const proofCheck = { title: 'Match the proof', text: `Open an approval transaction: the proof hash in its input is the one recorded for that step. The verifier contract accepts it only when it is signed by the approver named at lock, here ${approverOf(run) === 'Homeowner' ? 'the homeowner' : 'Who approves, a wallet distinct from the homeowner'}.`, url: firstProof?.url ?? null };
  const checks = (scenarioId === 'P4' && streamEscrow && streamRelay ? [
    { title: 'Read the stream events', text: 'Open the stream escrow on Etherscan, tab Events: every stream opened, check-in, pause, stop and settlement of the run is there, with its stream id and amount.', url: streamEscrow.url },
    proofCheck,
    { title: 'See that no human paused or settled', text: 'The pause for absence and the settlement come from a Reactive callback, not from the homeowner\'s wallet: open the Reactive stream relay on Reactscan.', url: streamRelay.url },
    { title: 'Read the task escrows', text: 'The steps paid on approval live in the budget vault: open it on Etherscan, tab Events, for each lock and release.', url: vault?.url ?? null },
  ] : [
    { title: 'Read the contract events', text: 'Open the budget vault on Etherscan, tab Events: every lock, release and refund of the run is there, with its escrow id and amount.', url: vault?.url ?? null },
    proofCheck,
    { title: 'See that no human paid', text: 'The payment comes from a Reactive transaction (or its callback), not from the homeowner\'s wallet: open the Reactive contract on Reactscan.', url: reactive?.url ?? null },
  ]).map((c) => Object.freeze(c));
  const data = {
    scenario: scenarioId, date: run.date ?? null, chains: { origin: deployment.originChainId, reactive: deployment.reactiveChainId },
    addresses: who.map(({ label, address, chain }) => ({ label, address, chain })),
    run,
  };
  return Object.freeze({
    scenarioId,
    date: run.date ?? null,
    chains: Object.freeze(['Ethereum Sepolia (funds and proofs)', 'Reactive Lasna (decisions)']),
    who,
    steps: Object.freeze(steps),
    purchases: Object.freeze(purchases),
    checks: Object.freeze(checks),
    file: Object.freeze({ name: `omni-escrow-${scenarioId.toLowerCase()}-run-${run.date ?? 'testnet'}.json`, data }),
  });
}

/** The who's who of an audit split into contracts and wallets (one list when the entries carry no group). */
export function whoGroupsOf(who) {
  const contracts = who.filter((w) => w.group === 'contract');
  const wallets = who.filter((w) => w.group === 'wallet');
  if (contracts.length + wallets.length !== who.length || !contracts.length || !wallets.length) return [{ key: 'all', title: null, items: who, note: null }];
  const perRole = wallets.some((w) => w.label === 'Who approves');
  return [
    { key: 'contracts', title: t('audit.contracts'), items: contracts, note: null },
    { key: 'wallets', title: `${t('audit.wallets')} (${wallets.length})`, items: wallets, note: perRole ? t('audit.walletsNote') : null },
  ];
}
