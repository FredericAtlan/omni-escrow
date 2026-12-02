// The reactive loop, step by step, on our own runs: approval mined on Sepolia → reaction mined on Lasna → payment
// mined on Sepolia (the callback). Read-only: block timestamps of transactions already recorded, no key, no subgraph.
//
//   node scripts/loop-steps.mjs            releases of deployments/testnet.json (Markdown table)
//   node scripts/loop-steps.mjs --json
//
// A release is counted when the registry records its approval and its Lasna reaction, and its payment is known: from
// the registry (callbackFundsReleasedTx) or from the recorded subgraph snapshot (releaseTxHash). Nothing else is used.
// RPC: SEPOLIA_RPC_URL else public Sepolia endpoints (scripts/onchain-ledger.mjs); LASNA_RPC_URL else the public one.
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { PUBLIC_RPCS, rpcClient } from './onchain-ledger.mjs';
import { stats } from './loop-metrics.mjs';
import { offsetOf, registryVersion, subgraphStack } from '../packages/subgraph/shared/stacks.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const LASNA_PUBLIC_RPC = 'https://lasna-rpc.rnk.dev/';
const HASH = /^0x[0-9a-fA-F]{64}$/;

/**
 * Every recorded release with its three transactions: { run, escrowId, approvalTx, lasnaTx, paymentTx }.
 * `snapshotReleases` maps a subgraph escrow id to its releaseTxHash; `offset` is the id offset of the live stack.
 */
export function collectReleases(registry, snapshotReleases = new Map(), offset = 0) {
  const out = [];
  const seen = new Set();
  const add = (run, o) => {
    const approvalTx = o.originSubmitProofTx ?? o.submitProofTx;
    const lasnaTx = o.reactiveReleaseRequestedTx ?? o.reactiveTx;
    const escrowId = Number(o.escrowId);
    if (!Number.isInteger(escrowId) || !HASH.test(approvalTx ?? '') || !HASH.test(lasnaTx ?? '')) return;
    const paymentTx = o.callbackFundsReleasedTx ?? snapshotReleases.get(String(escrowId + offset)) ?? null;
    if (!HASH.test(paymentTx ?? '') || seen.has(escrowId)) return;
    seen.add(escrowId);
    out.push({ run, escrowId, approvalTx, lasnaTx, paymentTx });
  };
  if (registry.proofs?.success) add('proofs.success', registry.proofs.success);
  for (const [run, rec] of Object.entries(registry.liveScenarios ?? {})) {
    for (const s of [].concat(rec.stages ?? [], rec.steps ?? [])) add(run, s);
  }
  return out;
}

/**
 * Durations in seconds from the three block timestamps; null when one is missing or the payment precedes the approval.
 * The two chains stamp their blocks independently: a Lasna block can carry a timestamp a second or so before the
 * Sepolia block it reacts to, so the first step may be slightly negative. It is kept as measured, never adjusted.
 */
export function stepDurations(t) {
  if (![t.approval, t.lasna, t.payment].every(Number.isFinite)) return null;
  const toLasna = t.lasna - t.approval;
  const toPayment = t.payment - t.lasna;
  if (t.payment < t.approval || toPayment < 0) return null;
  return { toLasna, toPayment, total: t.payment - t.approval };
}

export function summarize(measured) {
  const ok = measured.filter((m) => m.durations);
  return {
    n: ok.length,
    toLasna: stats(ok.map((m) => m.durations.toLasna)),
    toPayment: stats(ok.map((m) => m.durations.toPayment)),
    total: stats(ok.map((m) => m.durations.total)),
  };
}

export function renderMarkdown(summary, { version, date }) {
  const row = (label, s) => `| ${label} | ${s.median} s | ${s.p90} s | ${s.max} s |`;
  return [
    `Measured on ${date} over ${summary.n} releases of the ${version} runs (\`node scripts/loop-steps.mjs\`).`,
    '',
    '| Step | Median | p90 | Worst |',
    '|---|---|---|---|',
    row('Approval on Sepolia → reaction on Lasna', summary.toLasna),
    row('Reaction on Lasna → Trade paid on Sepolia (callback)', summary.toPayment),
    row('Approval → Trade paid', summary.total),
    '',
  ].join('\n');
}

async function blockTime(rpc, hash, cache) {
  if (cache.has(hash)) return cache.get(hash);
  const tx = await rpc('eth_getTransactionReceipt', [hash]);
  if (!tx?.blockNumber) return null;
  const block = await rpc('eth_getBlockByNumber', [tx.blockNumber, false]);
  const t = block ? Number(BigInt(block.timestamp)) : null;
  cache.set(hash, t);
  return t;
}

async function main() {
  const registry = JSON.parse(readFileSync(join(ROOT, 'deployments', 'testnet.json'), 'utf8'));
  const version = registryVersion(registry) ?? 'v2';
  const offset = offsetOf(subgraphStack(null, version));
  const snapshotReleases = new Map();
  try {
    const snap = JSON.parse(readFileSync(join(ROOT, 'config', 'subgraph-snapshot.json'), 'utf8'));
    for (const e of snap.responses?.escrows?.escrows ?? []) if (e.releaseTxHash) snapshotReleases.set(String(e.escrowId ?? e.id), e.releaseTxHash);
  } catch { /* no snapshot: registry only */ }
  const releases = collectReleases(registry, snapshotReleases, offset);
  const sepolia = rpcClient(process.env.SEPOLIA_RPC_URL ? [process.env.SEPOLIA_RPC_URL] : [...PUBLIC_RPCS]);
  const lasna = rpcClient([process.env.LASNA_RPC_URL || LASNA_PUBLIC_RPC]);
  const cache = new Map();
  const measured = [];
  for (const r of releases) {
    const t = {
      approval: await blockTime(sepolia, r.approvalTx, cache),
      lasna: await blockTime(lasna, r.lasnaTx, cache),
      payment: await blockTime(sepolia, r.paymentTx, cache),
    };
    measured.push({ ...r, ...t, durations: stepDurations(t) });
  }
  const summary = summarize(measured);
  if (process.argv.includes('--json')) process.stdout.write(`${JSON.stringify({ version, summary, measured }, null, 2)}\n`);
  else process.stdout.write(renderMarkdown(summary, { version, date: new Date().toISOString().slice(0, 10) }));
  if (summary.n < releases.length) process.stderr.write(`${releases.length - summary.n} release(s) without the three timestamps\n`);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  main().catch((e) => { process.stderr.write(`${e.message}\n`); process.exit(2); });
}
