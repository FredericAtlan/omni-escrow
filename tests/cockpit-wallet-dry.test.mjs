// Your wallet mode, E4 (Reactive out of gas) on its dedicated stack: "still dry" check on Lasna (debt, reserve,
// balance), Reactive faucet (Sepolia → lREACT), depositTo top-up of the debt + a small margin (the contract runs dry
// again for the next visitor), back to Sepolia; public constants read from config/reactive-lasna.json.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { ethers } from 'ethers';
import { ROOT } from './abi-utils.mjs';
import {
  dryStatus, FAUCET_STEP_WEI, faucetValue, lasnaCalls, lasnaChainParams, LASNA_SELECTORS, readDryStatus, TOPUP_MARGIN_WEI, topUpAmount,
} from '../apps/web/src/logic/wallet-dry.js';
import { nextWalletAction, WALLET_SCRIPTS } from '../apps/web/src/logic/wallet-scripts.js';
import { COPY } from '../apps/web/src/copy/en.js';

const read = (...p) => readFileSync(join(ROOT, ...p), 'utf8');
const LASNA = JSON.parse(read('config', 'reactive-lasna.json'));
const E = 10n ** 18n;

test('Lasna: public constants identical to the scripts, selectors recomputed', () => {
  const topup = read('scripts', 'reactive-topup.sh');
  assert.ok(topup.includes(`SYSTEM_CONTRACT="${LASNA.systemContract}"`));
  // B16: the scripts read the faucet from this file (no address written in them) and check its code before sending.
  assert.ok(topup.includes('REACTIVE_FAUCET=$(lasna_config faucet.address)'));
  assert.ok(!topup.includes(LASNA.faucet.address), 'no faucet address written in reactive-topup.sh');
  assert.equal(LASNA.chainId, 5318007);
  assert.equal(LASNA.faucet.chainId, 11155111);
  assert.equal(LASNA.rpcUrl, 'https://lasna-rpc.rnk.dev/');
  for (const [sig, sel] of Object.entries(LASNA_SELECTORS)) assert.equal(ethers.utils.id(sig).slice(2, 10), sel, sig);
  const who = `0x${'ab'.repeat(20)}`;
  assert.equal(lasnaCalls.depositTo(who), `0xb760faf9${'0'.repeat(24)}${'ab'.repeat(20)}`);
  assert.deepEqual(lasnaChainParams(LASNA)[0].chainId, '0x512577');
  assert.equal(lasnaChainParams(LASNA)[0].nativeCurrency.symbol, 'lREACT');
  assert.doesNotMatch(read('apps', 'web', 'src', 'logic', 'wallet-dry.js'), /0x[0-9a-fA-F]{40}/, 'no address in the code');
});

test('E4: "dry" = a debt, or not enough to pay a tick; top-up = debt + margin < one tick', () => {
  const tick = BigInt(LASNA.tickCostWei);
  assert.equal(dryStatus({ debt: 1n, reserve: E, balance: E, tickCost: tick }).status, 'dry');
  assert.equal(dryStatus({ debt: 0n, reserve: 0n, balance: tick - 1n, tickCost: tick }).status, 'dry');
  assert.equal(dryStatus({ debt: 0n, reserve: tick, balance: 0n, tickCost: tick }).status, 'funded');
  assert.equal(topUpAmount(67n * 10n ** 15n), 67n * 10n ** 15n + TOPUP_MARGIN_WEI);
  assert.equal(topUpAmount(0n), TOPUP_MARGIN_WEI);
  // Past bug: a margin below one tick left the contract "dry" right after the top-up.
  assert.ok(TOPUP_MARGIN_WEI >= tick, 'the margin pays at least one tick: the refund goes through after the top-up');
  assert.ok(TOPUP_MARGIN_WEI < 2n * tick, 'but less than two: the contract runs dry again for the next visitor');
  // Faucet: 100 lREACT per ETH, rounded up to the next thousandth of ETH; nothing if the balance is enough.
  assert.equal(faucetValue(13n * 10n ** 16n, 0n, 100), 2n * FAUCET_STEP_WEI);
  assert.equal(faucetValue(10n ** 17n, 0n, 100), FAUCET_STEP_WEI);
  assert.equal(faucetValue(10n ** 17n, 10n ** 17n, 100), 0n);
});

test('E4: reading the debt, the reserve and the balance through the public Lasna RPC', async () => {
  const seen = [];
  const fetchFn = async (url, init) => {
    const body = JSON.parse(init.body);
    seen.push([url, body.method, body.params[0]?.data?.slice(0, 10) ?? body.params[0]]);
    const result = body.method === 'eth_getBalance' ? '0x0' : body.params[0].data.startsWith('0x2ecd4e7d') ? '0x10' : '0x0';
    return { json: async () => ({ jsonrpc: '2.0', id: 1, result }) };
  };
  const r = await readDryStatus(LASNA, `0x${'cd'.repeat(20)}`, fetchFn);
  assert.equal(r.status, 'dry');
  assert.equal(r.debt, 16n);
  assert.ok(seen.every(([url]) => url === LASNA.rpcUrl));
  assert.deepEqual(seen.map((x) => x[1]).sort(), ['eth_call', 'eth_call', 'eth_getBalance']);
});

test('E4 script: lock, blocked CRON observed, faucet, top-up, re-announcement (v2), catch-up; engine and panel', () => {
  const E4 = WALLET_SCRIPTS.E4;
  assert.deepEqual([...E4.actions], ['approve', 'lock', 'stall', 'faucet', 'topup', 'resync', 'watch']);
  assert.equal(E4.dryStack, true);
  assert.equal(E4.deadlineS, 60);
  for (const k of [E4.introKey, E4.waitKey, E4.watchKey, 'wallet.step.stall', 'wallet.step.faucet', 'wallet.step.topup',
    'wallet.dry.reading', 'wallet.dry.isDry', 'wallet.dry.isEmpty', 'wallet.dry.notDry', 'wallet.dry.stall', 'wallet.dry.faucet', 'wallet.dry.faucetWait',
    'wallet.dry.topup', 'wallet.dry.refundedAnyway', 'wallet.step.resync', 'wallet.resync.why', 'wallet.tx.resyncTerms']) assert.ok(COPY[k], k);
  const base = { connected: true, chainOk: true, allowanceOk: true, escrowId: '5' };
  assert.equal(nextWalletAction(E4, base), 'stall');
  assert.equal(nextWalletAction(E4, { ...base, stallSeen: true }), 'faucet');
  assert.equal(nextWalletAction(E4, { ...base, stallSeen: true, lasnaOk: true }), 'topup');
  // v2: the dry contract missed the escrow registration; after the top-up, the DAO re-announces it.
  assert.equal(nextWalletAction(E4, { ...base, stallSeen: true, lasnaOk: true, toppedUp: true }), 'resync');
  assert.equal(nextWalletAction(E4, { ...base, stallSeen: true, lasnaOk: true, toppedUp: true, resynced: true }), 'watch');
  assert.equal(nextWalletAction(E4, { ...base, stallSeen: true, lasnaOk: true, toppedUp: true, closed: true }), 'watch', 'already refunded: nothing to re-announce');
  assert.equal(nextWalletAction(E4, { ...base, chainOk: false, stallSeen: true, lasnaOk: true, toppedUp: true }), 'switch');
  const hook = read('apps', 'web', 'src', 'hooks', 'useWalletRun.js');
  assert.match(hook, /lasnaCalls\.depositTo\(REACTIVE\), 'depositTo', \{ value: topUp \}/);
  assert.match(hook, /lasnaCalls\.request\(account\), 'faucet', \{ value \}/);
  assert.match(hook, /send\(ESCROW, calls\.resyncTerms\(run\.escrowId\), 'resyncTerms'\)/);
  assert.match(hook, /method: 'wallet_switchEthereumChain', params: \[\{ chainId: SEPOLIA_CHAIN_HEX \}\]/);
  assert.match(hook, /method: 'wallet_addEthereumChain', params: lasnaChainParams\(LASNA\)/);
  assert.match(hook, /script\?\.ownFallback \|\| \(dryRun && !run\.toppedUp\) \? \{ \.\.\.fallbackRaw, refund: false, claim: false \}/);
  const panel = read('apps', 'web', 'src', 'components', 'WalletPanel.jsx');
  assert.match(panel, /script\.dryStack && run\.escrowId === null && w\.dry\?\.status !== 'dry'/, 'no lock if the contract is not dry');
});
