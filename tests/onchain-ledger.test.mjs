// On-chain ledger (scripts/onchain-ledger.mjs): chain-only accounting per escrow, offline on a fixture.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { ROOT } from './abi-utils.mjs';
import {
  TOPICS, SELECTORS, PUBLIC_RPCS, collectEscrows, selectEscrows, blockRanges, buildLedger, conservation, problems,
  formatUnits, render, readChain, rpcClient, pickRpc,
} from '../scripts/onchain-ledger.mjs';

/** Expands the compact fixture into raw JSON-RPC shapes (topics, 32-byte words, transaction hashes). */
function expand(raw) {
  const A = raw.addresses;
  const word = (n) => `0x${BigInt(n).toString(16).padStart(64, '0')}`;
  const hash = (n) => word(n);
  const fx = structuredClone(raw);
  fx.registry = { ...raw.registry, daoEscrow: A.escrow, usdc: A.usdc, callbackProxy: A.proxy };
  fx.head = `0x${raw.head.toString(16)}`;
  fx.logs = raw.logs.map((l, i) => ({
    address: A.escrow, blockNumber: `0x${(1000 + i).toString(16)}`, logIndex: `0x${i.toString(16)}`, transactionHash: hash(l.tx),
    topics: [TOPICS[l.event], word(l.escrowId), word(BigInt(A[l.who]))], data: word(l.amount),
  }));
  fx.txs = Object.fromEntries(Object.entries(raw.txs).map(([n, t]) => [hash(n), { from: A[t.from], to: A[t.to] }]));
  return fx;
}
const FX = expand(JSON.parse(readFileSync(join(ROOT, 'tests', 'fixtures', 'onchain-ledger.json'), 'utf8')));

/** Fake origin chain answering from the fixture; records every call. */
function fakeRpc(fx = FX, { pruneLogs = false } = {}) {
  const calls = [];
  const rpc = async (method, params) => {
    calls.push({ method, params });
    if (method === 'eth_blockNumber') return fx.head;
    if (method === 'eth_getLogs') {
      if (pruneLogs) throw new Error('eth_getLogs: pruned history unavailable');
      const [{ address, fromBlock, toBlock, topics }] = params;
      return fx.logs.filter((l) => l.address === address
        && BigInt(l.blockNumber) >= BigInt(fromBlock) && BigInt(l.blockNumber) <= BigInt(toBlock)
        && topics[0].includes(l.topics[0]) && topics[1].includes(l.topics[1]));
    }
    if (method === 'eth_call') {
      const { to, data } = params[0];
      if (data.startsWith(SELECTORS.escrowState)) return `0x${BigInt(fx.states[String(Number(BigInt(`0x${data.slice(10)}`)))] ?? 0).toString(16).padStart(64, '0')}`;
      if (data === SELECTORS.totalOwed) {
        if (fx.totalOwed == null) throw new Error('eth_call: execution reverted');
        return `0x${BigInt(fx.totalOwed).toString(16)}`;
      }
      if (data.startsWith(SELECTORS.balanceOf) && to === fx.registry.usdc) return `0x${BigInt(fx.balance).toString(16)}`;
      throw new Error(`unexpected eth_call ${data}`);
    }
    if (method === 'eth_getTransactionByHash') return fx.txs[params[0]] ?? null;
    throw new Error(`write or unknown method ${method}`);
  };
  return { rpc, calls };
}

async function ledgerFrom(fx = FX, opts = {}) {
  const escrows = collectEscrows(fx.registry);
  const { rpc, calls } = fakeRpc(fx);
  const chain = await readChain(rpc, fx.registry, escrows, { chunk: 3, ...opts });
  const rows = buildLedger({ escrows, logs: chain.logs, states: chain.states, txs: chain.txs, callbackProxy: fx.registry.callbackProxy });
  return { rows, chain, calls, byId: (id) => rows.find((r) => r.escrowId === id) };
}

test('ledger: escrow ids collected per run from proofs and liveScenarios, first run wins, duplicates dropped', () => {
  assert.deepEqual(collectEscrows(FX.registry), [
    { run: 'proofs.success', escrowId: 1 }, { run: 'S5', escrowId: 2 }, { run: 'M10', escrowId: 3 },
    { run: 'M10', escrowId: 4 }, { run: 'X1', escrowId: 5 },
  ]);
  const all = collectEscrows(FX.registry);
  assert.deepEqual(selectEscrows(all, { run: 'M10' }).map((e) => e.escrowId), [3, 4]);
  assert.deepEqual(selectEscrows(all, { ids: [4, 99] }), [{ run: 'M10', escrowId: 4 }, { run: '-', escrowId: 99 }]);
});

test('ledger: real registry names every run it proves (escrows only, streams left out)', () => {
  const reg = JSON.parse(readFileSync(join(ROOT, 'deployments', 'testnet.json'), 'utf8'));
  const runs = new Set(collectEscrows(reg).map((e) => e.run));
  for (const r of ['proofs.success', 'proofs.cronRefund', 'S5', 'P1R', 'P4R']) assert.ok(runs.has(r), r);
  const p4 = collectEscrows(reg).filter((e) => e.run === 'P4R').map((e) => e.escrowId);
  assert.ok(p4.length > 0 && p4.every((id) => Number.isInteger(id)));
});

test('ledger: block ranges cover start..head without overlap', () => {
  assert.deepEqual(blockRanges(1000, 1008, 3), [[1000, 1002], [1003, 1005], [1006, 1008]]);
  assert.deepEqual(blockRanges(5, 5, 100), [[5, 5]]);
});

test('ledger: paid, refunded, credited and held add up to what was locked', async () => {
  const { byId } = await ledgerFrom();
  const e1 = byId(1);
  assert.equal(e1.state, 'RELEASED');
  assert.deepEqual([e1.locked, e1.paid, e1.refunded, e1.credited, e1.held, e1.gap], [1_000_000n, 1_000_000n, 0n, 0n, 0n, 0n]);
  const e2 = byId(2);
  assert.deepEqual([e2.refunded, e2.gap], [500_000n, 0n]);
  const e3 = byId(3);
  assert.deepEqual([e3.paid, e3.credited, e3.gap], [0n, 300_000n, 0n], 'a refused push is credited, not paid');
  const e4 = byId(4);
  assert.deepEqual([e4.state, e4.held, e4.gap], ['VERIFIED', 200_000n, 0n]);
});

test('ledger: closing transaction sent through the callback proxy is Reactive, anything else is a wallet', async () => {
  const { byId } = await ledgerFrom();
  assert.deepEqual(byId(1).closings.map((c) => c.sender), ['Reactive']);
  assert.deepEqual(byId(2).closings.map((c) => [c.kind, c.sender]), [['refund', 'wallet 0x000000000000000000000000000000000000da01']]);
  assert.deepEqual(byId(4).closings, [], 'still open: no closing');
});

test('ledger: a missing lock or a gap is a problem (exit code 1)', async () => {
  const { rows } = await ledgerFrom();
  assert.deepEqual(problems(rows), ['escrow 5: no FundsLocked on chain']);
  const fx = structuredClone(FX);
  fx.states['1'] = 1; // chain says LOCKED although a release was logged: the release would be counted twice
  const { rows: bad } = await ledgerFrom(fx);
  assert.equal(bad.find((r) => r.escrowId === 1).gap, -1_000_000n);
  assert.ok(problems(bad).includes('escrow 1: gap -1000000'));
});

test('ledger: contract-wide conservation (v3 totalOwed) and its absence on v2', async () => {
  const { chain } = await ledgerFrom();
  assert.deepEqual(conservation(chain), { available: true, ok: true, line: 'token balance 500000 >= totalOwed 500000' });
  assert.equal(conservation({ balance: 1n, totalOwed: 2n }).ok, false);
  const v2 = structuredClone(FX);
  v2.totalOwed = null;
  const { chain: c2 } = await ledgerFrom(v2);
  assert.equal(conservation(c2).available, false);
});

test('ledger: read-only — only reading methods, logs paged by range and filtered by escrow id', async () => {
  const { calls } = await ledgerFrom();
  const methods = new Set(calls.map((c) => c.method));
  assert.deepEqual([...methods].sort(), ['eth_blockNumber', 'eth_call', 'eth_getLogs', 'eth_getTransactionByHash']);
  const logCalls = calls.filter((c) => c.method === 'eth_getLogs');
  assert.equal(logCalls.length, 3, '1000..1008 in ranges of 3');
  assert.equal(logCalls[0].params[0].topics[1].length, 5, 'one topic per escrow id');
  assert.ok(logCalls[0].params[0].topics[0].includes(TOPICS.credited));
});

test('ledger: rpc client falls back to the next endpoint when one prunes old logs', async () => {
  const seen = [];
  const fetchFn = async (url) => {
    seen.push(url);
    const body = url === 'a' ? { error: { message: 'pruned history unavailable' } } : { result: [] };
    return { json: async () => body };
  };
  assert.deepEqual(await rpcClient(['a', 'b'], fetchFn)('eth_getLogs', [{}]), []);
  assert.deepEqual(seen, ['a', 'b']);
  await assert.rejects(rpcClient(['a'], fetchFn)('eth_getLogs', [{}]), /pruned/);
  assert.deepEqual(pickRpc({}, undefined, {}), [...PUBLIC_RPCS]);
  assert.deepEqual(pickRpc({ rpc: { origin: 'r' } }, undefined, { SEPOLIA_RPC_URL: 'e' }), ['r']);
  assert.deepEqual(pickRpc({}, 'cli', { SEPOLIA_RPC_URL: 'e' }), ['cli']);
});

test('ledger: amounts rendered in token units, one line per escrow', async () => {
  assert.equal(formatUnits(150_000n, 6), '0.15');
  assert.equal(formatUnits(-1_000_000n, 6), '-1');
  assert.equal(formatUnits(0n, 6), '0');
  const { rows } = await ledgerFrom();
  const out = render(rows).split('\n');
  assert.equal(out.length, 2 + rows.length);
  assert.match(out[2], /^proofs\.success\s+1\s+RELEASED\s+1\s+1\s+0\s+0\s+0\s+0\s+release: Reactive$/);
});

test('ledger: claimFallback (FundsReleased then FallbackClaimed, same tx) is counted once and named a fallback claim', () => {
  const w = (n) => `0x${BigInt(n).toString(16).padStart(64, '0')}`;
  const log = (topic, i, amount) => ({ blockNumber: '0x1', logIndex: `0x${i}`, transactionHash: '0xf1', topics: [topic, w(7)], data: w(amount) });
  const rows = buildLedger({
    escrows: [{ run: 'E1', escrowId: 7 }],
    logs: [log(TOPICS.locked, 0, 500_000), log(TOPICS.released, 1, 500_000), log(TOPICS.fallback, 2, 500_000)],
    states: { 7: 2 },
    txs: { '0xf1': { from: '0xbene', to: '0xescrow' } },
    callbackProxy: '0xproxy',
  });
  assert.deepEqual([rows[0].paid, rows[0].gap], [500_000n, 0n]);
  assert.deepEqual(rows[0].closings.map((c) => [c.kind, c.sender]), [['fallback claim', 'wallet 0xbene']]);
});
