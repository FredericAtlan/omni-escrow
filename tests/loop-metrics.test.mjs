// Loop figures (scripts/loop-metrics.mjs): pure computation on fake data, no network.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { ROOT } from './abi-utils.mjs';
import { collectRejected, computeMetrics, renderMarkdown, renderText, scenarioIndex, stats } from '../scripts/loop-metrics.mjs';

// Built fake addresses and hashes (no 0x literal of 40/64 hex in the repository).
const addr = (c) => `0x${c.repeat(40)}`;
const hash = (c) => `0x${c.repeat(64)}`;
const PROXY = addr('a');
const ESCROW = addr('b');
const proxies = { main: PROXY, e1: PROXY, e4: PROXY, v3: PROXY };

const fixture = () => ({
  escrows: [
    { id: '1', stack: null, status: 'RELEASED', releasePath: 'REACTIVE', verifiedAt: '1000', closedAt: '1012', releaseTxHash: hash('1') },
    { id: '2', stack: null, status: 'REFUNDED', deadline: '2000', closedAt: '2042', refundTxHash: hash('2') },
    { id: '3', stack: null, status: 'RELEASED', releasePath: 'REACTIVE', verifiedAt: '3000', closedAt: '3030', releaseTxHash: hash('3') },
    { id: '5', stack: null, status: 'REFUNDED', deadline: '5000', closedAt: '5100', refundTxHash: hash('5') },
    { id: '4', stack: null, status: 'LOCKED', deadline: '9999' },
    { id: '1000001', stack: 'e1', status: 'RELEASED', releasePath: 'FALLBACK', verifiedAt: '100', closedAt: '500', releaseTxHash: hash('6') },
    { id: '2000001', stack: 'e4', status: 'REFUNDED', deadline: '7000', closedAt: '7600', refundTxHash: hash('7') },
    { id: '3000009', stack: 'v3', status: 'RELEASED', releasePath: 'REACTIVE', verifiedAt: '8000', closedAt: '8014', releaseTxHash: hash('d') },
  ],
  txs: {
    [hash('1')]: { to: PROXY.toUpperCase().replace('0X', '0x'), blockNumber: 10 },
    [hash('2')]: { to: PROXY, blockNumber: 12 },
    [hash('3')]: { to: PROXY, blockNumber: 20 },
    [hash('5')]: { to: ESCROW, blockNumber: 30 },
    [hash('6')]: { to: ESCROW, blockNumber: 40 },
    [hash('7')]: { to: PROXY, blockNumber: 50 },
    [hash('d')]: { to: PROXY, blockNumber: 55 },
  },
  callbackProxies: proxies,
  rejected: [
    { scenario: 'S3', step: 'S3.forged', reason: 'InvalidSignature', tx: hash('8') },
    { scenario: 'E2', step: 'E2b.proof', reason: 'ProofAfterDeadline', tx: hash('9') },
    { scenario: 'E6', step: 'E6.forged', reason: 'InvalidSignature', tx: hash('c') },
  ],
  receipts: { [hash('8')]: { status: 0, blockNumber: 15 }, [hash('9')]: { status: 0, blockNumber: 60 }, [hash('c')]: { status: 1, blockNumber: 61 } },
  liveMap: { S1: 1, S2: 2, S3: { escrows: [3], until: 1 }, E1: { escrows: [1], until: 2, stack: 'e1' }, E4: { escrows: [1], stack: 'e4' } },
  meta: { block: 70, timestamp: 1234, deployment: 'QmFake', hasIndexingErrors: false },
});

test('stats: median (even and odd), p90 at nearest rank, min, max, empty series', () => {
  assert.deepEqual(stats([]), { n: 0, median: null, p90: null, min: null, max: null });
  assert.deepEqual(stats([30, 10, 20]), { n: 3, median: 20, p90: 30, min: 10, max: 30 });
  assert.equal(stats([1, 2, 3, 4]).median, 2.5);
  const ten = stats([10, 9, 8, 7, 6, 5, 4, 3, 2, 1]);
  assert.equal(ten.p90, 9, 'p90 of 1..10 = 9th value');
  assert.equal(stats([1, NaN, 2]).n, 2);
});

test('loop: reactive releases and CRON refunds separated from human paths', () => {
  const m = computeMetrics(fixture());
  const main = m.stacks.main;
  assert.equal(main.escrows, 5);
  assert.deepEqual(main.reactiveRelease, { n: 2, median: 21, p90: 30, min: 12, max: 30 });
  assert.deepEqual(main.cronRefund, { n: 1, median: 42, p90: 42, min: 42, max: 42 }, 'escrow 5 refunded by hand: excluded');
  assert.equal(main.refundsWithoutHumanSigner, 1);
  assert.equal(main.manualRefunds, 1);
  assert.equal(m.stacks.e1.fallbackReleases, 1);
  assert.equal(m.stacks.e1.reactiveRelease.n, 0, 'claimFallback is not a reactive release');
  assert.equal(m.stacks.e4.cronRefund.median, 600);
  // The v3 main stack (20/11) is measured apart and counts in the total.
  assert.deepEqual(m.stacks.v3.reactiveRelease, { n: 1, median: 14, p90: 14, min: 14, max: 14 });
  assert.equal(m.stacks.v3.label, 'v3 main stack');
  assert.equal(m.total.reactiveRelease.n, 3);
  assert.equal(m.total.escrows, 8);
  assert.equal(m.total.refundsWithoutHumanSigner, 2);
  assert.deepEqual(m.total.cronRefund, { n: 2, median: 321, p90: 600, min: 42, max: 600 });
  assert.deepEqual(m.blockRange, { min: 10, max: 61 });
  assert.equal(m.subgraph.block, 70);
});

test('loop: frauds counted as rejected only if the transaction is mined as failed', () => {
  const m = computeMetrics(fixture());
  assert.equal(m.total.fraudAttempts, 3);
  assert.equal(m.total.fraudRejectedOnChain, 2);
  const noReceipt = computeMetrics({ ...fixture(), receipts: {} });
  assert.equal(noReceipt.total.fraudRejectedOnChain, 0);
  assert.equal(noReceipt.fraud[0].confirmedFailed, null);
});

test('loop: closing transaction not found → unclassified, not counted', () => {
  const f = fixture();
  delete f.txs[hash('2')];
  const m = computeMetrics(f);
  assert.equal(m.stacks.main.cronRefund.n, 0);
  assert.equal(m.stacks.main.unclassified, 1);
});

test('records: rejected at any depth (nested E2b), scenario index with stack offsets', () => {
  const run = { escrowIds: [7, 8], e2b: { escrowId: 8, rejected: { step: 'E2b.proof', reason: 'ProofAfterDeadline', tx: hash('9') } } };
  assert.deepEqual(collectRejected(run, 'E2'), [{ scenario: 'E2', step: 'E2b.proof', reason: 'ProofAfterDeadline', tx: hash('9') }]);
  assert.equal(collectRejected({ rejected: [{ tx: hash('1') }, { step: 'no tx' }] }).length, 1);
  const idx = scenarioIndex(fixture().liveMap);
  assert.deepEqual(idx.get('1'), ['S1']);
  assert.deepEqual(idx.get('1000001'), ['E1']);
  assert.deepEqual(idx.get('2000001'), ['E4']);
  // Runs without a stack were played on the live record: on v3 they carry its offset, E1/E4 keep their own stack.
  const v3 = scenarioIndex({ S1: 9, E1: { escrows: [1], stack: 'e1' } }, 'v3');
  assert.deepEqual(v3.get('3000009'), ['S1']);
  assert.equal(v3.get('9'), undefined);
  assert.deepEqual(v3.get('1000001'), ['E1']);
  assert.deepEqual(computeMetrics({ ...fixture(), liveMap: { S1: 9 }, liveStack: 'v3' }).escrows.find((e) => e.id === '3000009').scenarios, ['S1']);
  const m = computeMetrics(fixture());
  assert.deepEqual(m.escrows.find((e) => e.id === '3').scenarios, ['S3']);
});

test('renderings: text table and METRICS.md (English, method, timestamp, blocks)', () => {
  const m = computeMetrics(fixture());
  const txt = renderText(m);
  assert.match(txt, /median 21 s/);
  assert.match(txt, /frauds rejected on-chain 2\/3/);
  const md = renderMarkdown(m, '2026-11-14T12:00:00.000Z');
  assert.match(md, /^# Omni-Escrow — measured loop metrics/);
  assert.match(md, /\*\*Method\.\*\*/);
  assert.match(md, /Generated 2026-11-14T12:00:00\.000Z/);
  assert.match(md, /Subgraph block 70/);
  assert.match(md, /Sepolia blocks 10–61/);
  assert.match(md, /\| Reactive release \(proof → FundsReleased\) \| 3 \| 14 s \| 30 s \| 12 s \| 30 s \|/);
  assert.match(md, /Fraudulent attempts rejected on-chain: \*\*2\/3\*\*/);
  assert.doesNotMatch(md, /[àéèêç]/, 'English only');
});

test('loop-metrics: read-only — no key, no secrets file, no transaction, no address literal', () => {
  const src = readFileSync(join(ROOT, 'scripts', 'loop-metrics.mjs'), 'utf8');
  assert.doesNotMatch(src, /PRIVATE_KEY|testnet\.env|eth_sendTransaction|eth_sendRawTransaction|\.config\/omni-escrow/);
  for (const m of src.matchAll(/rpc\([^,]+, '([a-zA-Z_]+)'/g)) assert.match(m[1], /^eth_(getTransactionByHash|getTransactionReceipt|blockNumber)$/, m[1]);
  assert.doesNotMatch(src, /0x[0-9a-fA-F]{40}/);
});
