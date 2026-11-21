#!/usr/bin/env node
// Measured figures of the Omni-Escrow loop on testnet (v2 and v3 contracts, four stacks), read-only:
// public subgraph (deployments/testnet.json → subgraph.queryUrl) and public Sepolia RPC. No key, no transaction.
//
//   node scripts/loop-metrics.mjs                text table (SEPOLIA_RPC_URL, SEPOLIA_ARCHIVE_RPC_URL: optional)
//   node scripts/loop-metrics.mjs --json         same figures as JSON
//   node scripts/loop-metrics.mjs --md [path]    writes docs/METRICS.md or the given path
//   node scripts/loop-metrics.mjs --app          writes apps/web/src/data/loop-metrics.json (cockpit): numbers and
//                                                a date, no URL or address (see appMetrics)
//
// Measurements (on-chain block timestamps, indexed by the subgraph):
// - reactive release: accepted proof (MilestoneVerified) → FundsReleased executed by the Reactive callback;
// - CRON refund: deadline (final, after extensions) → FundsRefunded executed by the Reactive callback;
// - "no human signer": refund transaction sent to the Callback Proxy (by the Reactive network), not to the
//   escrow contract by a person (manual refund);
// - fraudulent attempts: "rejected" entries of the records (liveScenarios, proofs), confirmed by their receipt
//   (transaction mined as failed).
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { registryVersion, subgraphStack, V3_ESCROW_ID_OFFSET } from '../packages/subgraph/shared/stacks.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const SEPOLIA_RPC = process.env.SEPOLIA_RPC_URL || 'https://ethereum-sepolia-rpc.publicnode.com';
// Optional archive RPC, asked only for a receipt the main RPC no longer serves (old v2 transactions, pruned history).
const SEPOLIA_ARCHIVE_RPC = process.env.SEPOLIA_ARCHIVE_RPC_URL || null;
export const DEFAULT_MD = 'docs/METRICS.md';
export const APP_JSON = 'apps/web/src/data/loop-metrics.json';

/**
 * Stacks: key, label, record, value of the escrows' `stack` field in the subgraph, escrowId offset. The v2 main stack
 * is read on its archived record since the v3 redeploy (20/11); the live record (deployments/testnet.json) is v3.
 */
export const STACKS = Object.freeze([
  { key: 'main', label: 'v2 main stack', file: 'deployments/archive/testnet-v2.json', subgraphStack: null, idOffset: 0 },
  { key: 'e1', label: 'E1 (Reactive down)', file: 'deployments/testnet-outage.json', subgraphStack: 'e1', idOffset: 1_000_000 },
  { key: 'e4', label: 'E4 (Reactive out of funds)', file: 'deployments/testnet-dry.json', subgraphStack: 'e4', idOffset: 2_000_000 },
  { key: 'v3', label: 'v3 main stack', file: 'deployments/testnet.json', subgraphStack: 'v3', idOffset: V3_ESCROW_ID_OFFSET },
]);
/** The live record: subgraph URL and deployment id, stack of the runs that name none. */
export const LIVE_STACK_KEY = 'v3';

const lower = (s) => (typeof s === 'string' ? s.toLowerCase() : s);
const num = (v) => (v === null || v === undefined ? null : Number(v));

/** Statistics of a series of durations in seconds: n, median, p90 (nearest rank), min, max. */
export function stats(values) {
  const v = values.filter((x) => Number.isFinite(x)).sort((a, b) => a - b);
  const n = v.length;
  if (!n) return { n: 0, median: null, p90: null, min: null, max: null };
  const median = n % 2 ? v[(n - 1) / 2] : (v[n / 2 - 1] + v[n / 2]) / 2;
  const p90 = v[Math.max(0, Math.ceil(0.9 * n) - 1)];
  return { n, median, p90, min: v[0], max: v[n - 1] };
}

/** All { step, reason, tx } entries found under a "rejected" key (object or array), at any depth. */
export function collectRejected(node, scenario = null, out = []) {
  if (!node || typeof node !== 'object') return out;
  if (Array.isArray(node)) {
    for (const x of node) collectRejected(x, scenario, out);
    return out;
  }
  for (const [k, v] of Object.entries(node)) {
    if (k === 'rejected') {
      for (const r of Array.isArray(v) ? v : [v]) {
        if (r && typeof r === 'object' && r.tx) out.push({ scenario, step: r.step ?? null, reason: r.reason ?? null, tx: r.tx });
      }
    } else if (v && typeof v === 'object') {
      collectRejected(v, scenario, out);
    }
  }
  return out;
}

/**
 * Escrow (subgraph id) → scenarios that played it, from config/live-scenarios.json (S1/S2: bare number). A run that
 * names no stack was played on the live record: `liveStack` is its subgraph stack (null: the v2 main stack).
 */
export function scenarioIndex(liveMap, liveStack = null) {
  const idx = new Map();
  for (const [scenario, entry] of Object.entries(liveMap || {})) {
    if (scenario.startsWith('_')) continue;
    const ids = typeof entry === 'number' ? [entry] : Array.isArray(entry?.escrows) ? entry.escrows : [];
    const stack = STACKS.find((s) => s.subgraphStack === (entry?.stack || liveStack || null)) || STACKS[0];
    for (const id of ids) {
      const key = String(stack.idOffset + Number(id));
      idx.set(key, [...(idx.get(key) || []), scenario]);
    }
  }
  return idx;
}

/**
 * Loop figures (pure function, tested on fake data).
 * @param {object} input {
 *   escrows: subgraph Escrow entities (id, stack, status, deadline, verifiedAt, closedAt, releasePath, releaseTxHash, refundTxHash),
 *   txs: { [lowercase hash]: { to, blockNumber } } closing transactions read from the RPC,
 *   callbackProxies: { [stack key]: Callback Proxy address },
 *   rejected: [{ scenario, step, reason, tx }], receipts: { [lowercase hash]: { status, blockNumber } },
 *   liveMap: config/live-scenarios.json, meta: { block, timestamp, deployment, hasIndexingErrors } }
 */
export function computeMetrics(input) {
  const { escrows = [], txs = {}, callbackProxies = {}, rejected = [], receipts = {}, liveMap = {}, meta = {}, liveStack = null } = input;
  const scen = scenarioIndex(liveMap, liveStack);
  const blocks = [];
  const perStack = {};
  const all = { releases: [], refunds: [] };
  const rows = [];
  for (const s of STACKS) {
    const mine = escrows.filter((e) => (e.stack || null) === s.subgraphStack);
    const proxy = lower(callbackProxies[s.key]);
    const viaCallback = (hash) => {
      const t = txs[lower(hash)];
      if (!t) return null;
      if (t.blockNumber !== undefined && t.blockNumber !== null) blocks.push(Number(t.blockNumber));
      return Boolean(proxy) && lower(t.to) === proxy;
    };
    const status = { LOCKED: 0, VERIFIED: 0, RELEASED: 0, REFUNDED: 0 };
    const releaseSecs = [];
    const refundSecs = [];
    let fallbackReleases = 0;
    let manualRefunds = 0;
    let unknownTx = 0;
    for (const e of mine) {
      status[e.status] = (status[e.status] || 0) + 1;
      const row = { stack: s.key, id: e.id, scenarios: scen.get(String(e.id)) || [], status: e.status, kind: null, seconds: null };
      if (e.status === 'RELEASED') {
        if (e.releasePath === 'FALLBACK') {
          fallbackReleases += 1;
          row.kind = 'fallback-release';
        } else {
          const cb = viaCallback(e.releaseTxHash);
          if (cb === null) unknownTx += 1;
          if (cb && e.verifiedAt != null && e.closedAt != null) {
            row.kind = 'reactive-release';
            row.seconds = num(e.closedAt) - num(e.verifiedAt);
            releaseSecs.push(row.seconds);
          }
        }
      } else if (e.status === 'REFUNDED') {
        const cb = viaCallback(e.refundTxHash);
        if (cb === null) unknownTx += 1;
        else if (cb && e.deadline != null && e.closedAt != null) {
          row.kind = 'cron-refund';
          row.seconds = num(e.closedAt) - num(e.deadline);
          refundSecs.push(row.seconds);
        } else if (!cb) {
          manualRefunds += 1;
          row.kind = 'manual-refund';
        }
      }
      rows.push(row);
    }
    all.releases.push(...releaseSecs);
    all.refunds.push(...refundSecs);
    perStack[s.key] = {
      label: s.label,
      escrows: mine.length,
      status,
      reactiveRelease: stats(releaseSecs),
      cronRefund: stats(refundSecs),
      refundsWithoutHumanSigner: refundSecs.length,
      manualRefunds,
      fallbackReleases,
      unclassified: unknownTx,
    };
  }
  const fraud = rejected.map((r) => {
    const rc = receipts[lower(r.tx)];
    if (rc?.blockNumber != null) blocks.push(Number(rc.blockNumber));
    const failed = rc ? Number(rc.status) === 0 : null;
    return { ...r, confirmedFailed: failed };
  });
  return {
    subgraph: { block: meta.block ?? null, timestamp: meta.timestamp ?? null, deployment: meta.deployment ?? null, hasIndexingErrors: meta.hasIndexingErrors ?? null },
    total: {
      escrows: escrows.length,
      reactiveRelease: stats(all.releases),
      cronRefund: stats(all.refunds),
      refundsWithoutHumanSigner: all.refunds.length,
      fraudAttempts: fraud.length,
      fraudRejectedOnChain: fraud.filter((f) => f.confirmedFailed === true).length,
    },
    stacks: perStack,
    fraud,
    escrows: rows,
    blockRange: blocks.length ? { min: Math.min(...blocks), max: Math.max(...blocks) } : null,
  };
}

const sec = (x) => (x === null ? '—' : `${Number.isInteger(x) ? x : x.toFixed(1)} s`);
const statLine = (st) => (st.n ? `n=${st.n} · median ${sec(st.median)} · p90 ${sec(st.p90)} · min ${sec(st.min)} · max ${sec(st.max)}` : 'n=0');

/** Text table. */
export function renderText(m) {
  const L = [];
  L.push(`Subgraph block ${m.subgraph.block ?? '?'}${m.subgraph.hasIndexingErrors ? ' (INDEXING ERRORS)' : ''} · ${m.total.escrows} escrow(s)`);
  for (const [key, s] of Object.entries(m.stacks)) {
    L.push('');
    L.push(`[${key}] ${s.label}: ${s.escrows} escrow(s) — ${Object.entries(s.status).filter(([, n]) => n).map(([k, n]) => `${k} ${n}`).join(', ') || 'none'}`);
    L.push(`  reactive release (proof → FundsReleased)      ${statLine(s.reactiveRelease)}`);
    L.push(`  CRON refund (deadline → FundsRefunded)        ${statLine(s.cronRefund)}`);
    L.push(`  refunds with no human signer ${s.refundsWithoutHumanSigner} · manual refund ${s.manualRefunds} · claimFallback fallback ${s.fallbackReleases}${s.unclassified ? ` · unclassified ${s.unclassified}` : ''}`);
  }
  L.push('');
  L.push(`[total] reactive release  ${statLine(m.total.reactiveRelease)}`);
  L.push(`[total] CRON refund       ${statLine(m.total.cronRefund)}`);
  L.push(`[total] frauds rejected on-chain ${m.total.fraudRejectedOnChain}/${m.total.fraudAttempts}`);
  for (const f of m.fraud) L.push(`  ${f.scenario ?? '?'} ${f.step ?? ''} ${f.reason ?? ''}: ${f.confirmedFailed === true ? 'on-chain failure confirmed' : f.confirmedFailed === false ? 'TRANSACTION SUCCEEDED (?)' : 'receipt not found'}`);
  if (m.blockRange) L.push(`Sepolia blocks of the measured transactions: ${m.blockRange.min} → ${m.blockRange.max}`);
  return L.join('\n');
}

/** docs/METRICS.md (Markdown report). */
export function renderMarkdown(m, generatedAt) {
  const row = (name, st) => `| ${name} | ${st.n} | ${sec(st.median)} | ${sec(st.p90)} | ${sec(st.min)} | ${sec(st.max)} |`;
  const L = [];
  L.push('# Omni-Escrow — measured loop metrics (testnet)');
  L.push('');
  L.push(`Generated ${generatedAt} by \`node scripts/loop-metrics.mjs --md\` (read-only: public subgraph and public Sepolia RPC, no key, no transaction).`);
  L.push('');
  L.push('**Method.** Every duration is the difference between two on-chain block timestamps indexed by the subgraph: a reactive release runs from the block that accepted the signed proof (`MilestoneVerified`) to the block of `FundsReleased` executed by the Reactive callback; a CRON refund runs from the escrow deadline (after any extension) to the block of `FundsRefunded`; a refund counts as "no human signer" when its Sepolia transaction was sent to the Reactive Callback Proxy rather than to the escrow by a person; a fraudulent attempt counts as rejected when its transaction was mined as failed.');
  L.push('');
  L.push(`Subgraph block ${m.subgraph.block ?? '?'}${m.subgraph.deployment ? ` (deployment \`${m.subgraph.deployment}\`)` : ''}${m.blockRange ? ` · measured transactions in Sepolia blocks ${m.blockRange.min}–${m.blockRange.max}` : ''}. Contracts v2 and v3, four stacks.`);
  L.push('');
  L.push('## Headline');
  L.push('');
  L.push('| Metric | n | median | p90 | min | max |');
  L.push('|---|---|---|---|---|---|');
  L.push(row('Reactive release (proof → FundsReleased)', m.total.reactiveRelease));
  L.push(row('CRON refund (deadline → FundsRefunded)', m.total.cronRefund));
  L.push('');
  L.push(`- Escrows: **${m.total.escrows}**`);
  L.push(`- Refunds with no human signer: **${m.total.refundsWithoutHumanSigner}**`);
  L.push(`- Fraudulent attempts rejected on-chain: **${m.total.fraudRejectedOnChain}/${m.total.fraudAttempts}**`);
  L.push('');
  L.push('## Per stack');
  L.push('');
  L.push('| Stack | Escrows | Reactive releases (median) | CRON refunds (median) | No-human refunds | Manual refunds | Fallback claims |');
  L.push('|---|---|---|---|---|---|---|');
  for (const s of Object.values(m.stacks)) {
    L.push(`| ${s.label} | ${s.escrows} | ${s.reactiveRelease.n} (${sec(s.reactiveRelease.median)}) | ${s.cronRefund.n} (${sec(s.cronRefund.median)}) | ${s.refundsWithoutHumanSigner} | ${s.manualRefunds} | ${s.fallbackReleases} |`);
  }
  L.push('');
  L.push('E4 refunds include the time the reactive contract spent in debt before a top-up; E1 has no reactive contract funding, so its releases go through the fallback claim.');
  if (m.fraud.length) {
    L.push('');
    L.push('## Rejected attempts');
    L.push('');
    L.push('| Scenario | Step | Reason | Mined as failed |');
    L.push('|---|---|---|---|');
    for (const f of m.fraud) L.push(`| ${f.scenario ?? '?'} | ${f.step ?? ''} | \`${f.reason ?? ''}\` | ${f.confirmedFailed === true ? 'yes' : f.confirmedFailed === false ? 'no' : 'receipt not found'} |`);
  }
  L.push('');
  return L.join('\n');
}

const count = (x) => (Number.isFinite(Number(x)) ? Number(x) : 0);
const secs = (x) => (x === null || x === undefined || !Number.isFinite(Number(x)) ? null : Math.round(Number(x) * 10) / 10);

/**
 * Cockpit figures (apps/web/src/data/loop-metrics.json): only numbers and the generation date, never a URL,
 * address, hash or label (the repository forbids 0x addresses in apps/web/src).
 * Refunds: those executed by the CRON (Reactive callback, no human signer) out of those of the stacks where
 * Reactive runs (the E1 stack simulates Reactive being down: its manual refunds are the scenario, not a failure).
 */
export function appMetrics(m, generatedAt) {
  const t = m?.total ?? {};
  const rel = t.reactiveRelease ?? {};
  const live = Object.entries(m?.stacks ?? {}).filter(([key]) => key !== 'e1').map(([, s]) => s);
  const cron = live.reduce((a, s) => a + count(s.refundsWithoutHumanSigner), 0);
  const manual = live.reduce((a, s) => a + count(s.manualRefunds), 0);
  return {
    generatedAt: String(generatedAt),
    escrows: count(t.escrows),
    release: { n: count(rel.n), median: secs(rel.median), p90: secs(rel.p90) },
    refunds: { cron, total: cron + manual },
    forged: { rejected: count(t.fraudRejectedOnChain), attempts: count(t.fraudAttempts) },
  };
}

async function rpc(url, method, params, fetchFn) {
  const res = await fetchFn(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) });
  const body = await res.json();
  if (body.error) throw new Error(`${method}: ${body.error.message}`);
  return body.result;
}

async function gql(url, query, fetchFn) {
  const res = await fetchFn(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ query }) });
  const body = await res.json();
  if (!body?.data) throw new Error(`subgraph: ${JSON.stringify(body?.errors ?? body).slice(0, 200)}`);
  return body.data;
}

/** Calls in small batches (rate-limited public RPC). */
async function inBatches(items, size, fn) {
  const out = [];
  for (let i = 0; i < items.length; i += size) out.push(...(await Promise.all(items.slice(i, i + size).map(fn))));
  return out;
}

/** Network reads (public subgraph, public Sepolia RPC). */
export async function readAll(fetchFn = fetch) {
  const deps = Object.fromEntries(STACKS.map((s) => [s.key, JSON.parse(readFileSync(join(ROOT, s.file), 'utf8'))]));
  const liveMap = JSON.parse(readFileSync(join(ROOT, 'config', 'live-scenarios.json'), 'utf8'));
  const live = deps[LIVE_STACK_KEY];
  const url = live.subgraph.queryUrl;
  const fields = 'id escrowId stack status deadline lockedAt verifiedAt closedAt releasePath releaseTxHash refundTxHash';
  const escrows = [];
  let lastId = '';
  for (;;) {
    const d = await gql(url, `{ escrows(first: 1000, orderBy: id, where: { id_gt: ${JSON.stringify(lastId)} }) { ${fields} } }`, fetchFn);
    escrows.push(...d.escrows);
    if (d.escrows.length < 1000) break;
    lastId = d.escrows[d.escrows.length - 1].id;
  }
  const metaData = await gql(url, '{ _meta { block { number timestamp } deployment hasIndexingErrors } }', fetchFn);
  const meta = { block: metaData._meta.block.number, timestamp: metaData._meta.block.timestamp, deployment: metaData._meta.deployment, hasIndexingErrors: metaData._meta.hasIndexingErrors };

  const hashes = [...new Set(escrows.flatMap((e) => [e.releaseTxHash, e.refundTxHash]).filter(Boolean).map(lower))];
  const txs = {};
  await inBatches(hashes, 5, async (h) => {
    const t = await rpc(SEPOLIA_RPC, 'eth_getTransactionByHash', [h], fetchFn);
    if (t) txs[h] = { to: t.to, blockNumber: t.blockNumber ? Number(BigInt(t.blockNumber)) : null };
  });

  const rejected = [];
  for (const s of STACKS) {
    const d = deps[s.key];
    for (const [scenario, run] of Object.entries(d.liveScenarios || {})) collectRejected(run, scenario, rejected);
    if (d.proofs) collectRejected(d.proofs, 'proofs', rejected);
  }
  const uniqRejected = [...new Map(rejected.map((r) => [lower(r.tx), r])).values()];
  const receipts = {};
  await inBatches(uniqRejected, 5, async (r) => {
    let rc = await rpc(SEPOLIA_RPC, 'eth_getTransactionReceipt', [r.tx], fetchFn);
    if (!rc && SEPOLIA_ARCHIVE_RPC) rc = await rpc(SEPOLIA_ARCHIVE_RPC, 'eth_getTransactionReceipt', [r.tx], fetchFn).catch(() => null);
    if (rc) receipts[lower(r.tx)] = { status: Number(BigInt(rc.status)), blockNumber: Number(BigInt(rc.blockNumber)) };
  });

  const callbackProxies = Object.fromEntries(STACKS.map((s) => [s.key, deps[s.key].callbackProxy]));
  const liveStack = subgraphStack(null, registryVersion(live) ?? 'v2');
  return { escrows, txs, callbackProxies, rejected: uniqRejected, receipts, liveMap, meta, liveStack, expectedDeployment: live.subgraph.deploymentId };
}

async function main() {
  const args = process.argv.slice(2);
  const input = await readAll();
  const m = computeMetrics(input);
  if (input.expectedDeployment && m.subgraph.deployment && input.expectedDeployment !== m.subgraph.deployment) {
    console.error(`Warning: the queried subgraph (${m.subgraph.deployment}) is not the one in the record (${input.expectedDeployment}).`);
  }
  const mdAt = args.indexOf('--md');
  if (mdAt >= 0) {
    const next = args[mdAt + 1];
    const out = resolve(ROOT, next && !next.startsWith('--') ? next : DEFAULT_MD);
    writeFileSync(out, renderMarkdown(m, new Date().toISOString()));
    console.log(`Written: ${out}`);
  }
  if (args.includes('--app')) {
    const out = resolve(ROOT, APP_JSON);
    mkdirSync(dirname(out), { recursive: true });
    writeFileSync(out, `${JSON.stringify(appMetrics(m, new Date().toISOString()), null, 2)}\n`);
    console.log(`Written: ${out}`);
  }
  if (args.includes('--json')) console.log(JSON.stringify(m, null, 2));
  else if (mdAt < 0 && !args.includes('--app')) console.log(renderText(m));
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  main().catch((e) => { console.error(`Measurement failed: ${e.message}`); process.exitCode = 2; });
}
