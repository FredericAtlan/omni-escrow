#!/usr/bin/env node
// On-chain ledger of the escrows named in a deployment registry. Reads the origin chain only: no subgraph, no key,
// no transaction (eth_getLogs, eth_call, eth_getTransactionByHash, eth_blockNumber).
//
//   node scripts/onchain-ledger.mjs                       every run of deployments/testnet.json
//   node scripts/onchain-ledger.mjs --run P1R             one run (name as in liveScenarios, or proofs.success)
//   node scripts/onchain-ledger.mjs --escrow 214,215      explicit escrow ids
//   node scripts/onchain-ledger.mjs --deployment deployments/testnet-dry.json --json
//
// Per escrow: locked, paid, refunded, credited (payments the token refused, kept for the recipient), still held, who
// sent the closing transaction (the Reactive callback proxy, or a wallet), and the gap:
//   gap = locked - paid - refunded - credited - held        (0 when every token is accounted for)
// Exit code 1 if a gap is not 0 or an escrow id has no lock on chain; 2 if the chain cannot be read.
//
// RPC: --rpc, else field rpc.origin of the registry, else SEPOLIA_RPC_URL, else public Sepolia endpoints tried in
// order (some public endpoints prune old logs: the next one is then asked).
import { readFileSync } from 'node:fs';
import { dirname, isAbsolute, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
export const PUBLIC_RPCS = Object.freeze(['https://ethereum-sepolia-rpc.publicnode.com', 'https://sepolia.gateway.tenderly.co']);

/** Event topics (keccak-256 of the signature) and read selectors of DAOEscrow. */
export const TOPICS = Object.freeze({
  // FundsLocked(uint256 indexed escrowId, address indexed dao, address indexed beneficiary, uint256 amount)
  locked: '0x7095a30abb52211f453208acd965f61d0dee4bb3ba2695453309f77245c95b6d',
  // FundsReleased(uint256 indexed escrowId, address indexed beneficiary, uint256 amount, bytes32 proofHash)
  released: '0xece49599def9baf16cc9f5448a9516c8668736c3e7677a4448ffa33a697c52b1',
  // FundsRefunded(uint256 indexed escrowId, address indexed dao, uint256 amount)
  refunded: '0x80b577b4fc190ab86d963549e29f496afd079c5d81a2480d61217d4b5060a28c',
  // FallbackClaimed(uint256 indexed escrowId, address indexed beneficiary, uint256 amount, bytes32 proofHash)
  fallback: '0xc51a5f4b99025aa14a2bf27f41e44280aa70a26d3cc97e4ac59b4311247b4e8f',
  // EscrowPaymentCredited(uint256 indexed escrowId, address indexed to, uint256 amount) — v3 only
  credited: '0x93b45065d6d26e47a1e3c2428a691dfc0d664048c35332c44864c7b394d14cfb',
});
export const SELECTORS = Object.freeze({
  escrowState: '0x87e75b0c', // escrowState(uint256) → uint8
  totalOwed: '0xe7fa9f7d', // totalOwed() → uint256 (v3 only)
  balanceOf: '0x70a08231', // balanceOf(address) → uint256
});
/** DAOEscrow status codes (same as escrowState / getEscrow). */
export const STATUS = Object.freeze({ 0: 'NONE', 1: 'LOCKED', 2: 'RELEASED', 3: 'REFUNDED', 4: 'VERIFIED' });
const OPEN = new Set([1, 4]);

const word = (n) => BigInt(n).toString(16).padStart(64, '0');
const addrWord = (a) => a.slice(2).toLowerCase().padStart(64, '0');
const topicId = (t) => Number(BigInt(t));
const firstWord = (data) => BigInt(`0x${data.slice(2, 66) || '0'}`);

/**
 * Escrow ids named by the registry, grouped by run. Reads proofs.success / proofs.cronRefund and every escrowId or
 * escrowIds found under each liveScenarios entry (stages, e2b, …). Streams are not escrows and are left out.
 * @returns {{ run: string, escrowId: number }[]} first run naming an id wins, ids in registry order.
 */
export function collectEscrows(registry) {
  const out = [];
  const seen = new Set();
  const add = (run, id) => {
    const n = Number(id);
    if (!Number.isInteger(n) || n < 0 || seen.has(n)) return;
    seen.add(n);
    out.push({ run, escrowId: n });
  };
  const walk = (run, node) => {
    if (Array.isArray(node)) return node.forEach((x) => walk(run, x));
    if (!node || typeof node !== 'object') return;
    for (const [k, v] of Object.entries(node)) {
      if (k === 'escrowId') add(run, v);
      else if (k === 'escrowIds' && Array.isArray(v)) v.forEach((id) => add(run, id));
      else if (typeof v === 'object') walk(run, v);
    }
  };
  for (const key of ['success', 'cronRefund']) if (registry.proofs?.[key]) walk(`proofs.${key}`, registry.proofs[key]);
  for (const [name, entry] of Object.entries(registry.liveScenarios ?? {})) walk(name, entry);
  return out;
}

/** Keeps the escrows of one run (`--run`) or of explicit ids (`--escrow`); ids absent from the registry get run "-". */
export function selectEscrows(all, { run, ids } = {}) {
  if (ids?.length) return ids.map((id) => all.find((e) => e.escrowId === id) ?? { run: '-', escrowId: id });
  if (run) return all.filter((e) => e.run === run);
  return all;
}

/** Contiguous [from, to] block ranges of at most `size` blocks. */
export function blockRanges(from, to, size) {
  const out = [];
  for (let a = from; a <= to; a += size) out.push([a, Math.min(to, a + size - 1)]);
  return out;
}

/**
 * Ledger rows from raw chain data (pure, tested offline).
 * @param {object} p
 * @param {{ run: string, escrowId: number }[]} p.escrows
 * @param {object[]} p.logs        eth_getLogs entries of the escrow contract (any order)
 * @param {Record<number, number|null>} p.states   escrowState per id (null: read failed or unknown id)
 * @param {Record<string, { from: string, to: string }>} p.txs   transactions of the closing events, by hash
 * @param {string} p.callbackProxy  address that delivers Reactive callbacks on the origin chain
 */
export function buildLedger({ escrows, logs, states, txs, callbackProxy }) {
  const proxy = callbackProxy?.toLowerCase();
  const byId = new Map(escrows.map((e) => [e.escrowId, {
    run: e.run, escrowId: e.escrowId, state: STATUS[states[e.escrowId]] ?? 'UNKNOWN',
    locked: 0n, paid: 0n, refunded: 0n, credited: 0n, held: 0n, closings: [], lockSeen: false,
  }]));
  const sorted = [...logs].sort((a, b) => Number(BigInt(a.blockNumber) - BigInt(b.blockNumber)) || Number(BigInt(a.logIndex) - BigInt(b.logIndex)));
  for (const log of sorted) {
    const row = byId.get(topicId(log.topics[1]));
    if (!row) continue;
    const amount = firstWord(log.data);
    const topic = log.topics[0].toLowerCase();
    if (topic === TOPICS.locked) {
      row.locked += amount;
      row.lockSeen = true;
    } else if (topic === TOPICS.credited) {
      // Emitted just before the FundsReleased / FundsRefunded of the same payment: that amount stays in the contract.
      row.credited += amount;
      row.pendingCredit = (row.pendingCredit ?? 0n) + amount;
    } else if (topic === TOPICS.fallback) {
      // claimFallback emits FundsReleased then FallbackClaimed in the same transaction: the amount is already counted,
      // only the name of the closing changes.
      const c = row.closings.find((x) => x.tx.toLowerCase() === log.transactionHash.toLowerCase());
      if (c) c.kind = 'fallback claim';
    } else if (topic === TOPICS.released || topic === TOPICS.refunded) {
      const pushed = amount - (row.pendingCredit ?? 0n);
      row.pendingCredit = 0n;
      if (topic === TOPICS.refunded) row.refunded += pushed;
      else row.paid += pushed;
      const tx = txs[log.transactionHash.toLowerCase()] ?? txs[log.transactionHash];
      const kind = topic === TOPICS.refunded ? 'refund' : 'release';
      const sender = !tx ? 'unknown' : tx.to?.toLowerCase() === proxy ? 'Reactive' : `wallet ${tx.from}`;
      row.closings.push({ kind, sender, tx: log.transactionHash });
    }
  }
  return [...byId.values()].map((r) => {
    const open = OPEN.has(states[r.escrowId]);
    const held = open ? r.locked : 0n;
    const gap = r.locked - r.paid - r.refunded - r.credited - held;
    const { pendingCredit, ...rest } = r;
    return { ...rest, held, gap };
  });
}

/** Contract-wide conservation (v3): token balance of the escrow contract against totalOwed. */
export function conservation({ balance, totalOwed }) {
  if (totalOwed == null) return { available: false, line: 'totalOwed() not exposed by this contract (v2): per-escrow check only' };
  const ok = balance >= totalOwed;
  return { available: true, ok, line: `token balance ${balance} ${ok ? '>=' : '<'} totalOwed ${totalOwed}${ok ? '' : '  INSOLVENT'}` };
}

/** Verdict over the rows: problems that make the exit code 1. */
export function problems(rows) {
  const out = [];
  for (const r of rows) {
    if (!r.lockSeen) out.push(`escrow ${r.escrowId}: no FundsLocked on chain`);
    if (r.gap !== 0n) out.push(`escrow ${r.escrowId}: gap ${r.gap}`);
  }
  return out;
}

export function formatUnits(v, decimals) {
  const neg = v < 0n;
  const a = neg ? -v : v;
  const base = 10n ** BigInt(decimals);
  const frac = (a % base).toString().padStart(decimals, '0').replace(/0+$/, '');
  return `${neg ? '-' : ''}${a / base}${frac ? `.${frac}` : ''}`;
}

/** Text table (one line per escrow), amounts in token units. */
export function render(rows, { decimals = 6, symbol = 'USDC' } = {}) {
  const f = (v) => formatUnits(v, decimals);
  const head = ['run', 'escrow', 'state', 'locked', 'paid', 'refunded', 'credited', 'held', 'gap', 'closed by'];
  const body = rows.map((r) => [
    r.run, String(r.escrowId), r.state, f(r.locked), f(r.paid), f(r.refunded), f(r.credited), f(r.held), f(r.gap),
    r.closings.map((c) => `${c.kind}: ${c.sender}`).join('; ') || '-',
  ]);
  const widths = head.map((h, i) => Math.max(h.length, ...body.map((b) => b[i].length)));
  const line = (cells) => cells.map((c, i) => (i === cells.length - 1 ? c : c.padEnd(widths[i]))).join('  ');
  return [`amounts in ${symbol}`, line(head), ...body.map(line)].join('\n');
}

// ---------------------------------------------------------------- network

/**
 * Minimal JSON-RPC client over fetch. With several endpoints, a failing call is retried on the next one (public
 * endpoints differ in log history and range limits); the last error is thrown when every endpoint failed.
 */
export function rpcClient(urls, fetchFn = fetch) {
  const list = [].concat(urls);
  let id = 0;
  return async (method, params) => {
    let last;
    for (const url of list) {
      try {
        const res = await fetchFn(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: ++id, method, params }) });
        const body = await res.json();
        if (body.error) throw new Error(`${method}: ${body.error.message}`);
        return body.result;
      } catch (e) {
        last = e;
      }
    }
    throw last;
  };
}

async function pool(items, limit, fn) {
  const out = new Array(items.length);
  let next = 0;
  const worker = async () => { while (next < items.length) { const i = next++; out[i] = await fn(items[i]); } };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return out;
}

/**
 * Reads the chain for the given escrows (read-only calls).
 * @param {(method: string, params: unknown[]) => Promise<any>} rpc
 */
export async function readChain(rpc, registry, escrows, { chunk = 9_000, concurrency = 4 } = {}) {
  const contract = registry.daoEscrow;
  const head = Number(BigInt(await rpc('eth_blockNumber', [])));
  const start = Number(registry.escrowStartBlock ?? 0);
  const idTopics = escrows.map((e) => `0x${word(e.escrowId)}`);
  const topics = [[TOPICS.locked, TOPICS.released, TOPICS.refunded, TOPICS.fallback, TOPICS.credited], idTopics];
  const logs = [];
  for (const [from, to] of blockRanges(start, head, chunk)) {
    const part = await rpc('eth_getLogs', [{ address: contract, fromBlock: `0x${from.toString(16)}`, toBlock: `0x${to.toString(16)}`, topics }]);
    logs.push(...part);
  }
  const states = {};
  await pool(escrows, concurrency, async (e) => {
    try {
      const r = await rpc('eth_call', [{ to: contract, data: SELECTORS.escrowState + word(e.escrowId) }, 'latest']);
      states[e.escrowId] = Number(BigInt(r));
    } catch {
      states[e.escrowId] = null;
    }
  });
  const closingHashes = [...new Set(logs.filter((l) => l.topics[0].toLowerCase() !== TOPICS.locked).map((l) => l.transactionHash.toLowerCase()))];
  const txs = {};
  await pool(closingHashes, concurrency, async (h) => {
    const tx = await rpc('eth_getTransactionByHash', [h]);
    if (tx) txs[h] = { from: tx.from, to: tx.to };
  });
  let totalOwed = null;
  try {
    totalOwed = BigInt(await rpc('eth_call', [{ to: contract, data: SELECTORS.totalOwed }, 'latest']));
  } catch { /* v2: no totalOwed() */ }
  let balance = null;
  if (registry.usdc) {
    balance = BigInt(await rpc('eth_call', [{ to: registry.usdc, data: SELECTORS.balanceOf + addrWord(contract) }, 'latest']));
  }
  return { head, logs, states, txs, totalOwed, balance };
}

function parseArgs(argv) {
  const opt = { deployment: 'deployments/testnet.json', json: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--json') opt.json = true;
    else if (a === '--run') opt.run = argv[++i];
    else if (a === '--escrow') opt.ids = argv[++i].split(',').map((s) => Number(s.trim())).filter(Number.isInteger);
    else if (a === '--deployment') opt.deployment = argv[++i];
    else if (a === '--rpc') opt.rpc = argv[++i];
    else if (a === '--chunk') opt.chunk = Number(argv[++i]);
    else throw new Error(`unknown option ${a}`);
  }
  return opt;
}

/** RPC endpoints: --rpc, then rpc.origin of the registry, then SEPOLIA_RPC_URL, then the public endpoints. */
export function pickRpc(registry, cli, env = process.env) {
  const first = cli || registry.rpc?.origin || env.SEPOLIA_RPC_URL;
  return first ? [first] : [...PUBLIC_RPCS];
}

async function main() {
  const opt = parseArgs(process.argv.slice(2));
  const path = isAbsolute(opt.deployment) ? opt.deployment : join(ROOT, opt.deployment);
  const registry = JSON.parse(readFileSync(path, 'utf8'));
  let token = { decimals: 6, symbol: 'USDC' };
  try { token = JSON.parse(readFileSync(join(ROOT, 'config', 'token.json'), 'utf8')); } catch { /* defaults */ }
  const escrows = selectEscrows(collectEscrows(registry), { run: opt.run, ids: opt.ids });
  if (!escrows.length) throw new Error(opt.run ? `no escrow for run ${opt.run}` : 'no escrow in the registry');
  const url = pickRpc(registry, opt.rpc);
  const chain = await readChain(rpcClient(url), registry, escrows, { chunk: opt.chunk || 9_000 });
  const rows = buildLedger({ escrows, logs: chain.logs, states: chain.states, txs: chain.txs, callbackProxy: registry.callbackProxy });
  const cons = conservation({ balance: chain.balance, totalOwed: chain.totalOwed });
  const issues = problems(rows);
  if (cons.available && !cons.ok) issues.push('contract balance below totalOwed');
  if (opt.json) {
    const big = (_k, v) => (typeof v === 'bigint' ? v.toString() : v);
    console.log(JSON.stringify({ contract: registry.daoEscrow, version: registry.version ?? null, head: chain.head, rows, conservation: cons, problems: issues }, big, 2));
  } else {
    console.log(`escrow contract ${registry.daoEscrow} (${registry.version ?? 'unversioned'}), block ${chain.head}`);
    console.log(render(rows, token));
    console.log(`\ncontract: ${cons.line}`);
    console.log(issues.length ? `\n${issues.length} problem(s):\n- ${issues.join('\n- ')}` : `\n${rows.length} escrow(s), every token accounted for`);
  }
  process.exitCode = issues.length ? 1 : 0;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  main().catch((e) => { console.error(`Ledger read failed: ${e.message}`); process.exitCode = 2; });
}
