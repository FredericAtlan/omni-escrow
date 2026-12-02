#!/usr/bin/env node
// Demo pre-flight: state of the three testnet stacks, read-only (public RPCs, no key, no transaction).
//
//   node scripts/demo-preflight.mjs          OK / WARN / BLOCK table, exit code 1 if there is a BLOCK
//   node scripts/demo-preflight.mjs --json   same findings as JSON
//
// Each stack must be in the state its scenario expects:
// - main (S1-S5, E2, E3, E5, E6): reactive contract funded for several ticks, no debt;
// - E1 (Reactive down): reactive contract NOT funded (otherwise it reacts and E1 no longer shows the fallback);
// - E4 (Reactive out of funds): reactive contract dry for the Your wallet mode (funded: E4 stays visible in Real run).
// Everywhere: contracts deployed, escrow callback gas on Sepolia (escrow balance + proxy deposit) without debt, subgraph up to date without error.
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const SEPOLIA_RPC = process.env.SEPOLIA_RPC_URL || 'https://ethereum-sepolia-rpc.publicnode.com';

/** Read selectors (debts/reserves: Lasna system contract and Sepolia Callback Proxy, same interface). */
export const SELECTORS = Object.freeze({ debts: '0x2ecd4e7d', reserves: '0xd66bd524' });
/** Thresholds: main stack ticks ahead, minimal callback deposit, subgraph lag in blocks. */
export const THRESHOLDS = Object.freeze({
  mainTicksOk: 10n, mainTicksMin: 2n, callbackOkWei: 5_000_000_000_000_000n, subgraphLagOk: 50, subgraphLagMax: 500,
});
export const LEVELS = Object.freeze({ OK: 'OK', WARN: 'WARN', BLOCK: 'BLOCK' });

const STACKS = Object.freeze([
  { key: 'main', label: 'main stack', file: 'deployments/testnet.json', expect: 'funded' },
  { key: 'e1', label: 'E1 stack (down)', file: 'deployments/testnet-outage.json', expect: 'unfunded' },
  { key: 'e4', label: 'E4 stack (dry)', file: 'deployments/testnet-dry.json', expect: 'dry' },
]);

const pad = (a) => a.slice(2).toLowerCase().padStart(64, '0');
const fmt = (wei) => `${(Number(wei / 10n ** 12n) / 1e6).toFixed(4)}`;

/**
 * Findings from the reads (pure function, tested): one { level, stack, item, detail } row per check.
 * @param {object} r { tickCost, stacks: [{ key, label, expect, codes: {escrow, verifier, reactive}, lasna: {debt, reserve,
 *   balance}, callback: {debt, reserve, balance} }], subgraph: { block, errors, head } | { failure } }
 */
export function assess(r) {
  const out = [];
  const add = (level, stack, item, detail) => out.push({ level, stack, item, detail });
  for (const s of r.stacks) {
    for (const [name, has] of Object.entries(s.codes)) {
      add(has ? LEVELS.OK : LEVELS.BLOCK, s.label, `contract ${name}`, has ? 'deployed' : 'no code at this address');
    }
    const { debt, reserve, balance } = s.lasna;
    const funds = reserve + balance;
    const ticks = r.tickCost > 0n ? funds / r.tickCost : 0n;
    const lasna = `reserve ${fmt(reserve)} + balance ${fmt(balance)} lREACT, debt ${fmt(debt)} (≈ ${ticks} tick(s))`;
    if (s.expect === 'funded') {
      const level = debt > 0n || ticks < THRESHOLDS.mainTicksMin ? LEVELS.BLOCK : ticks < THRESHOLDS.mainTicksOk ? LEVELS.WARN : LEVELS.OK;
      add(level, s.label, 'reactive contract funded', level === LEVELS.OK ? lasna : `${lasna}: top up (scripts/reactive-topup.sh)`);
    } else if (s.expect === 'unfunded') {
      const silent = debt > 0n || funds < r.tickCost;
      add(silent ? LEVELS.OK : LEVELS.BLOCK, s.label, 'reactive contract silent (E1)', silent ? lasna : `${lasna}: funded, it would react and E1 would no longer show the fallback`);
    } else {
      const dry = debt > 0n || funds < r.tickCost;
      add(dry ? LEVELS.OK : LEVELS.WARN, s.label, 'reactive contract dry (E4)', dry ? lasna : `${lasna}: not dry, E4 can be watched in Real run but not played with your own wallet`);
    }
    const cb = s.callback;
    // E1: the reactive contract never requests a callback, a low deposit does not matter there.
    const unused = s.expect === 'unfunded';
    // The escrow pays each callback from its own ETH (AbstractCallback pay(), topped up by depositGas): that balance
    // counts, as well as a deposit held by the Callback Proxy for the escrow.
    const cbBalance = cb.balance ?? 0n;
    const cbFunds = cb.reserve + cbBalance;
    const cbLevel = cb.debt > 0n ? LEVELS.BLOCK : cbFunds < THRESHOLDS.callbackOkWei && !unused ? LEVELS.WARN : LEVELS.OK;
    add(cbLevel, s.label, 'callback gas (Sepolia)', `escrow ${fmt(cbBalance)} + proxy deposit ${fmt(cb.reserve)} ETH, debt ${fmt(cb.debt)}${unused ? ' (unused in E1)' : ''}${cbLevel === LEVELS.WARN ? ': top up (TOPUP_TARGET=daoEscrow scripts/reactive-topup.sh)' : ''}`);
  }
  const g = r.subgraph;
  if (g.failure) {
    add(LEVELS.BLOCK, 'subgraph', 'query', g.failure);
  } else {
    const lag = g.head - g.block;
    const level = g.errors ? LEVELS.BLOCK : lag > THRESHOLDS.subgraphLagMax ? LEVELS.BLOCK : lag > THRESHOLDS.subgraphLagOk ? LEVELS.WARN : LEVELS.OK;
    add(level, 'subgraph', 'indexing', `block ${g.block}, ${lag} block(s) behind${g.errors ? ', INDEXING ERRORS' : ''}`);
  }
  return out;
}

async function rpc(url, method, params, fetchFn) {
  const res = await fetchFn(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) });
  const body = await res.json();
  if (body.error) throw new Error(`${method}: ${body.error.message}`);
  return body.result;
}

/** Network reads (public RPCs, public subgraph). */
export async function readAll(fetchFn = fetch) {
  const lasnaCfg = JSON.parse(readFileSync(join(ROOT, 'config', 'reactive-lasna.json'), 'utf8'));
  const L = lasnaCfg.rpcUrl;
  const call = (url, to, sel, who) => rpc(url, 'eth_call', [{ to, data: sel + pad(who) }, 'latest'], fetchFn).then(BigInt);
  const hasCode = (url, a) => rpc(url, 'eth_getCode', [a, 'latest'], fetchFn).then((c) => typeof c === 'string' && c.length > 2);
  const stacks = [];
  for (const s of STACKS) {
    const d = JSON.parse(readFileSync(join(ROOT, s.file), 'utf8'));
    const [escrow, verifier, reactive, debt, reserve, balance, cbDebt, cbReserve, cbBalance] = await Promise.all([
      hasCode(SEPOLIA_RPC, d.daoEscrow), hasCode(SEPOLIA_RPC, d.proofVerifier), hasCode(L, d.reactiveContract),
      call(L, lasnaCfg.systemContract, SELECTORS.debts, d.reactiveContract),
      call(L, lasnaCfg.systemContract, SELECTORS.reserves, d.reactiveContract),
      rpc(L, 'eth_getBalance', [d.reactiveContract, 'latest'], fetchFn).then(BigInt),
      call(SEPOLIA_RPC, d.callbackProxy, SELECTORS.debts, d.daoEscrow),
      call(SEPOLIA_RPC, d.callbackProxy, SELECTORS.reserves, d.daoEscrow),
      rpc(SEPOLIA_RPC, 'eth_getBalance', [d.daoEscrow, 'latest'], fetchFn).then(BigInt),
    ]);
    stacks.push({ ...s, codes: { escrow, verifier, reactive }, lasna: { debt, reserve, balance }, callback: { debt: cbDebt, reserve: cbReserve, balance: cbBalance } });
  }
  const main = JSON.parse(readFileSync(join(ROOT, 'deployments', 'testnet.json'), 'utf8'));
  let subgraph;
  try {
    const head = Number(BigInt(await rpc(SEPOLIA_RPC, 'eth_blockNumber', [], fetchFn)));
    const res = await fetchFn(main.subgraph.queryUrl, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ query: '{ _meta { block { number } hasIndexingErrors } }' }) });
    const body = await res.json();
    const meta = body?.data?._meta;
    subgraph = meta ? { block: meta.block.number, errors: meta.hasIndexingErrors, head } : { failure: JSON.stringify(body?.errors ?? body).slice(0, 200) };
  } catch (e) {
    subgraph = { failure: e.message };
  }
  return { tickCost: BigInt(lasnaCfg.tickCostWei), stacks, subgraph };
}

async function main() {
  const findings = assess(await readAll());
  if (process.argv.includes('--json')) {
    console.log(JSON.stringify(findings, null, 2));
  } else {
    for (const f of findings) console.log(`${f.level.padEnd(9)} ${f.stack.padEnd(20)} ${f.item.padEnd(28)} ${f.detail}`);
    const blocks = findings.filter((f) => f.level === LEVELS.BLOCK).length;
    const warns = findings.filter((f) => f.level === LEVELS.WARN).length;
    console.log(`\n${blocks ? `${blocks} BLOCK(S)` : 'Ready for the demo'}${warns ? ` · ${warns} warning(s)` : ''}`);
  }
  process.exitCode = findings.some((f) => f.level === LEVELS.BLOCK) ? 1 : 0;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  main().catch((e) => { console.error(`Pre-flight failed: ${e.message}`); process.exitCode = 2; });
}
