// Cockpit "Your wallet" mode, end to end, without MetaMask or network: each script of WALLET_SCRIPTS
// (logic/wallet-scripts.js) is replayed by nextWalletAction against the in-memory fake EIP-1193 provider
// (tests/fake-eip1193.mjs). The driver below mirrors, action by action, what the React engine does
// (hooks/useWalletRun.js, not importable under node: React, Vite JSON imports) with the pure modules only:
// logic/wallet.js, wallet-batch.js, wallet-dry.js, stacks.js. FAKE contract addresses (no real deployment),
// chains read from logic/wallet.js and config/reactive-lasna.json. fetch is disabled for the whole suite.
// Deliberate differences from the real engine: the forged attempt (S3, E6) uses a fake signature unknown to the simulated
// verifier instead of logic/throwaway-key.js (which depends on @noble, outside the built-in node: modules); the lREACT need
// of the faucet is topUpAmount(debt) without the gas margin LASNA_GAS_WEI, private to the hook (the fake Lasna charges no gas).
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createFakeProvider, SUPPORTED_METHODS } from './fake-eip1193.mjs';
import { createApproverKey } from '../apps/web/src/logic/approver-key.js';
import { hasFunction, readFrozenAbi } from './abi-utils.mjs';
import { actionDone, nextWalletAction, WALLET_ACTIONS, WALLET_SCRIPTS, walletChecklist } from '../apps/web/src/logic/wallet-scripts.js';
import {
  calls, CRON_PERIOD_S, decodeUint, encodeSubmitProof, escrowIdFromReceipt, extendedDeadline, forgedOutcome, holdCheckAt, HOLD_AFTER_OLD_S,
  proofTypedData, refundPreflight, refundWinner, replayProofReason, REVERT_GAS, SELECTORS, SEPOLIA_CHAIN_HEX, STATUS, TRY_AMOUNT, waitReceipt,
} from '../apps/web/src/logic/wallet.js';
import {
  callsOutcome, E5_AMOUNT, E5_BATCH_DEADLINE_S, E5_SEQUENTIAL_DEADLINE_S, escrowIdsFromReceipts, refundedCount, sendCallsParams, supportsAtomicBatch, waitBatchLocks,
} from '../apps/web/src/logic/wallet-batch.js';
import {
  faucetValue, lasnaCalls, lasnaChainParams, readDryStatus, rpc, toHex, topUpAmount,
} from '../apps/web/src/logic/wallet-dry.js';
import { indexedEscrowId, STACK_OFFSETS, stackContracts, stackOf } from '../apps/web/src/logic/stacks.js';

// --- No network: fetch throws for the whole suite, and must never have been called. ---
const realFetch = globalThis.fetch;
const fetchAttempts = [];
globalThis.fetch = (...args) => {
  fetchAttempts.push(String(args[0]));
  throw new Error('network forbidden in cockpit-wallet-e2e');
};
after(() => { globalThis.fetch = realFetch; });

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, '..');
const LASNA = JSON.parse(readFileSync(join(ROOT, 'config', 'reactive-lasna.json'), 'utf8'));
const LASNA_HEX = toHex(LASNA.chainId);
const lc = (a) => String(a ?? '').toLowerCase();

// FAKE addresses (0x…0101 etc.): they represent no deployment.
const fake = (n) => `0x${n.toString(16).padStart(40, '0')}`;
const DEPLOYMENTS = Object.freeze({
  main: { daoEscrow: fake(0x101), proofVerifier: fake(0x102), reactiveContract: fake(0x103), usdc: fake(0x104) },
  e1: { daoEscrow: fake(0x201), proofVerifier: fake(0x202), reactiveContract: fake(0x203) },
  e4: { daoEscrow: fake(0x301), proofVerifier: fake(0x302), reactiveContract: fake(0x303) },
});
const ACCOUNT = `0x${'a1'.repeat(20)}`;
const E = 10n ** 18n;
// Reactive contract of the "dry" E4 stack: a debt, a small own balance, no reserve (fake values).
const DRY_DEBT = 67n * 10n ** 15n;
const DRY_BALANCE = 3n * 10n ** 16n;
const WAIT_STEP_S = CRON_PERIOD_S / 4;
const MAX_STEPS = 200;

function providerFor(overrides = {}) {
  const c = (stack) => stackContracts(DEPLOYMENTS, stack);
  const stacks = [
    { ...pick(c(null)), mode: 'online', distinctApprover: true }, // third version: SignerIsPayer
    { ...pick(c('e1')), mode: 'outage' },
    { ...pick(c('e4')), mode: 'lasna' },
  ];
  return createFakeProvider({
    accounts: [ACCOUNT],
    chainId: LASNA_HEX, // the wallet starts elsewhere: the "switch" step is played
    knownChains: [SEPOLIA_CHAIN_HEX, LASNA_HEX],
    homeChain: SEPOLIA_CHAIN_HEX,
    lasna: LASNA,
    stacks,
    gasBalanceByAddress: { [DEPLOYMENTS.e4.reactiveContract]: DRY_BALANCE },
    debtByAddress: { [DEPLOYMENTS.e4.reactiveContract]: DRY_DEBT },
    ...overrides,
  });
}
function pick(s) {
  return { escrow: s.escrow, verifier: s.verifier, usdc: s.usdc, reactive: s.reactive };
}

const sha256Hex = (text) => `0x${createHash('sha256').update(text).digest('hex')}`;
const isClosedCode = (code) => code === STATUS.RELEASED || code === STATUS.REFUNDED;

/**
 * Driver of a scenario: same state, same calls and same progress computation as hooks/useWalletRun.js (referenced
 * by line in the comments), the wallet being the fake provider.
 */
function createRun(scenarioId, provider) {
  const script = WALLET_SCRIPTS[scenarioId];
  const stack = stackOf(scenarioId);
  const c = stackContracts(DEPLOYMENTS, stack);
  const request = (args) => provider.request(args);
  const now = () => provider.state.world.now;
  const r = {
    script, stack, c, account: null, chainOk: false, allowance: null, onchain: null, facts: { verified: null, claimableAt: null },
    manyStates: [], dry: null, lasnaBalance: null, errors: [], trace: [], dryBeforeLock: null,
    run: {
      escrowId: null, signature: null, proofHash: null, submitted: false, deadline: null, dao: null, beneficiary: null, forged: null,
      extended: false, firstDeadline: null, refund: null, second: null, late: null, recorded: false, claimed: false, many: [], batched: null,
      faucetTx: null, toppedUp: null, resynced: null,
    },
  };
  const run = r.run;
  // Who approves of the run (useWalletRun.js approverFor): a stand-in key, never the visitor's account.
  const approver = createApproverKey();
  r.approver = approver.address;
  const readCall = (to, data) => request({ method: 'eth_call', params: [{ to, data }, 'latest'] });

  async function readEscrow(id) { // useWalletRun.js l.106-114
    const [state, verified] = await Promise.all([readCall(c.escrow, calls.escrowState(id)), readCall(c.verifier, calls.isVerified(id))]);
    const code = Number(decodeUint(state));
    const at = code === STATUS.VERIFIED ? decodeUint(await readCall(c.escrow, calls.claimableAt(id))) : null;
    return { code, verified: decodeUint(verified) !== 0n, claimableAt: at === null ? null : Number(at) };
  }
  function apply(read) {
    r.onchain = read.code;
    r.facts = { verified: read.verified, claimableAt: read.claimableAt };
  }
  const followedId = () => run.second?.escrowId ?? run.many.at(-1) ?? run.escrowId;

  /** Periodic reads of the engine: network and allowance (wallet-connection.jsx refresh), followed escrow, E5, E4. */
  async function poll() {
    r.chainOk = lc(await request({ method: 'eth_chainId' })) === SEPOLIA_CHAIN_HEX;
    if (r.account && script.dryStack && !run.toppedUp) { // l.272-289
      r.dry = await readDryStatus(LASNA, c.reactive, provider.rpcFetch);
      r.lasnaBalance = BigInt(await rpc(LASNA.rpcUrl, 'eth_getBalance', [r.account, 'latest'], provider.rpcFetch));
    }
    if (!r.account || !r.chainOk) return;
    r.allowance = decodeUint(await readCall(c.usdc, calls.allowance(r.account, c.escrow)));
    const id = followedId();
    if (id !== null && id !== undefined && !isClosedCode(r.onchain)) apply(await readEscrow(id));
    if (script.many && run.many.length >= script.many && refundedCount(r.manyStates) < run.many.length) { // l.128-141
      r.manyStates = await Promise.all(run.many.map(async (m) => Number(decodeUint(await readCall(c.escrow, calls.escrowState(m))))));
    }
  }

  function progress() { // l.450-472
    const nowS = now();
    const checkAt = script.holdS && run.extended ? holdCheckAt(run.firstDeadline, script.holdS) : null;
    const perEscrow = script.many ? E5_AMOUNT : TRY_AMOUNT;
    const need = topUpAmount(r.dry?.debt ?? 0n);
    return {
      connected: Boolean(r.account), chainOk: r.chainOk, escrowId: run.escrowId,
      allowanceOk: r.allowance !== null && r.allowance >= perEscrow * BigInt(script.many ? Math.max(1, script.many - run.many.length) : 1),
      signature: run.signature, submitted: run.submitted, forged: run.forged, extended: run.extended,
      held: checkAt !== null && nowS >= checkAt,
      refundBy: script.callerSteps.length ? refundWinner(run.refund, r.onchain) : null,
      released1: run.second !== null || (Boolean(script.race) && r.onchain === STATUS.RELEASED),
      escrowId2: run.second?.escrowId ?? null, refunded2: run.second !== null && r.onchain === STATUS.REFUNDED, late: run.late,
      recorded: run.recorded || r.onchain === STATUS.VERIFIED || r.onchain === STATUS.RELEASED,
      claimReady: r.onchain === STATUS.RELEASED || (r.facts.claimableAt !== null && nowS >= r.facts.claimableAt),
      claimed: run.claimed || r.onchain === STATUS.RELEASED,
      lockedMany: run.many.length, many: script.many ?? 0,
      stallSeen: Boolean(script.dryStack) && run.deadline !== null && nowS >= run.deadline + HOLD_AFTER_OLD_S && r.onchain === STATUS.LOCKED,
      lasnaOk: r.lasnaBalance !== null && r.lasnaBalance >= need,
      toppedUp: Boolean(run.toppedUp),
      resynced: Boolean(run.resynced), closed: r.onchain === STATUS.REFUNDED || r.onchain === STATUS.RELEASED,
    };
  }

  function closed(step) { // l.474-478
    const allBack = !script.many || refundedCount(r.manyStates) >= script.many;
    const raceLost = Boolean(script.race) && run.second === null && run.escrowId !== null && r.onchain === STATUS.REFUNDED;
    return (isClosedCode(r.onchain) && allBack && (!script.secondDeadlineS || step === WALLET_ACTIONS.WATCH)) || raceLost;
  }

  async function send(to, data, { gas = null, allowRevert = false, value = null } = {}) { // l.192-199
    const tx = { from: r.account, to, data, ...(gas ? { gas: `0x${gas.toString(16)}` } : {}), ...(value ? { value: toHex(value) } : {}) };
    const hash = await request({ method: 'eth_sendTransaction', params: [tx] });
    return waitReceipt(provider, hash, { allowRevert, intervalMs: 0, sleep: async () => {} });
  }

  async function lockOne(deadlineS) {
    const deadline = now() + deadlineS;
    const receipt = await send(c.escrow, calls.lock(r.account, TRY_AMOUNT, approver.address, deadline));
    const id = escrowIdFromReceipt(receipt, c.escrow, r.account);
    if (id === null) throw new Error('FundsLocked not found in the receipt');
    r.onchain = STATUS.LOCKED;
    r.facts = { verified: null, claimableAt: null };
    return { id, deadline };
  }

  async function signProof(escrowId, label) {
    const proofHash = sha256Hex(`omni-escrow try ${r.account} escrow ${escrowId}${label}`);
    // Signed by the run's Who approves in the tab (useWalletRun.js sign / late): no wallet prompt.
    const signature = approver.signProof({ verifier: c.verifier, escrowId, proofHash });
    return { proofHash, signature };
  }

  async function revertingProof(escrowId, proofHash, signature) { // l.318-338 and l.385-404
    const data = encodeSubmitProof(escrowId, proofHash, signature);
    const call = { from: r.account, to: c.verifier, data };
    const before = await replayProofReason(request, call);
    const receipt = await send(c.verifier, data, { gas: REVERT_GAS, allowRevert: true });
    const afterReason = receipt.status === '0x0' ? await replayProofReason(request, call) : null;
    return forgedOutcome(receipt, afterReason ?? before);
  }

  const ACTIONS = {
    connect: async () => {
      const accounts = await request({ method: 'eth_requestAccounts' });
      r.account = accounts[0] ?? null;
    },
    switch: async () => { await request({ method: 'wallet_switchEthereumChain', params: [{ chainId: SEPOLIA_CHAIN_HEX }] }); },
    approve: async () => { // l.203-206
      await send(c.usdc, calls.approve(c.escrow, script.many ? E5_AMOUNT * BigInt(script.many) : TRY_AMOUNT));
    },
    lock: async () => { // l.207-216
      if (script.dryStack) r.dryBeforeLock = r.dry; // WalletPanel: no lock if the contract is not dry
      if (script.dryStack && r.dry?.status !== 'dry') throw new Error('dry stack not dry');
      const { id, deadline } = await lockOne(script.deadlineS);
      Object.assign(run, { escrowId: id, dao: r.account, beneficiary: r.account, deadline });
    },
    batch: async () => { // l.219-266
      let { batched } = run;
      if (batched === null) {
        try {
          batched = supportsAtomicBatch(await request({ method: 'wallet_getCapabilities', params: [r.account] }));
        } catch {
          batched = false;
        }
      }
      const deadline = run.deadline ?? now() + (batched ? E5_BATCH_DEADLINE_S : E5_SEQUENTIAL_DEADLINE_S);
      if (deadline <= now() + 30) throw new Error('wallet.batch.late');
      Object.assign(run, { batched, deadline, dao: r.account, beneficiary: r.account });
      const lockData = calls.lock(r.account, E5_AMOUNT, approver.address, deadline);
      let ids = [...run.many];
      if (batched && ids.length === 0) {
        const sent = await request({
          method: 'wallet_sendCalls',
          params: sendCallsParams({ from: r.account, calls: Array.from({ length: script.many }, () => ({ to: c.escrow, data: lockData })) }),
        });
        const callsId = typeof sent === 'string' ? sent : sent?.id;
        ({ ids } = await waitBatchLocks({
          request, callsId, escrowAddress: c.escrow, dao: r.account, expected: script.many, sleep: async () => {},
        }));
        ids = [...ids];
        Object.assign(run, { many: ids, escrowId: ids[0] });
      } else {
        while (ids.length < script.many) {
          const receipt = await send(c.escrow, lockData);
          const id = escrowIdsFromReceipts([receipt], c.escrow, r.account)[0];
          if (!id) throw new Error('FundsLocked not found in the receipt');
          ids = [...ids, id];
          Object.assign(run, { many: ids, escrowId: ids[0] });
        }
      }
      r.onchain = STATUS.LOCKED;
    },
    forge: async () => {
      const proofHash = sha256Hex(`omni-escrow try ${r.account} escrow ${run.escrowId} forged`);
      // Fake signature of a throwaway key: never issued by the wallet, so unknown to the simulated verifier.
      const signature = `0x${createHash('sha256').update(`throwaway r ${run.escrowId}`).digest('hex')}${createHash('sha256').update(`throwaway s ${run.escrowId}`).digest('hex')}1c`;
      run.forged = await revertingProof(run.escrowId, proofHash, signature);
    },
    extend: async () => { // l.340-345
      const newDeadline = extendedDeadline(run.deadline, script.extendByS, now());
      await send(c.escrow, calls.extendDeadline(run.escrowId, newDeadline));
      Object.assign(run, { extended: true, firstDeadline: run.deadline, deadline: newDeadline });
    },
    sign: async () => { // l.405-410
      const { proofHash, signature } = await signProof(run.escrowId, '');
      Object.assign(run, { proofHash, signature });
    },
    submit: async () => { // l.411-414
      await send(c.verifier, encodeSubmitProof(run.escrowId, run.proofHash, run.signature));
      Object.assign(run, { submitted: true });
    },
    refund: async () => { // l.349-371; the visitor waits for the deadline before clicking
      if (now() <= run.deadline) provider.advance(run.deadline + 1 - now());
      const read = await readEscrow(run.escrowId);
      apply(read);
      if (read.code === STATUS.REFUNDED) { run.refund = { status: 'skipped', txHash: null, reason: 'AlreadyRefunded' }; return; }
      const data = calls.refund(run.escrowId);
      const pre = await refundPreflight(request, { from: r.account, to: c.escrow, data });
      if (!pre.ok && pre.reason === 'AlreadyRefunded') { run.refund = { status: 'skipped', txHash: null, reason: pre.reason }; apply(await readEscrow(run.escrowId)); return; }
      if (!pre.ok) throw new Error(`refund would revert: ${pre.reason}`);
      const receipt = await send(c.escrow, data, { allowRevert: true });
      const reason = receipt.status === '0x0' ? (await refundPreflight(request, { from: r.account, to: c.escrow, data })).reason : null;
      run.refund = { status: receipt.status === '0x1' ? 'ok' : 'reverted', txHash: receipt.transactionHash ?? null, reason };
      apply(await readEscrow(run.escrowId));
    },
    reapprove: async () => { await ACTIONS.approve(); },
    relock: async () => { // l.373-382
      const { id, deadline } = await lockOne(script.secondDeadlineS);
      run.second = { escrowId: id, deadline };
    },
    late: async () => { // l.385-404
      const escrowId = run.second.escrowId;
      const { proofHash, signature } = await signProof(escrowId, ' late');
      run.late = await revertingProof(escrowId, proofHash, signature);
    },
    record: async () => { // l.436-440
      await send(c.escrow, calls.recordVerification(run.escrowId));
      run.recorded = true;
      apply(await readEscrow(followedId()));
    },
    claim: async () => { // l.441-445
      await send(c.escrow, calls.claimFallback(run.escrowId));
      run.claimed = true;
      apply(await readEscrow(followedId()));
    },
    faucet: async () => { // l.293-299
      const value = faucetValue(topUpAmount(r.dry?.debt ?? 0n), r.lasnaBalance ?? 0n, LASNA.faucet.lreactPerEth);
      r.faucetValue = value;
      if (value === 0n) return;
      const receipt = await send(LASNA.faucet.address, lasnaCalls.request(r.account), { value });
      run.faucetTx = receipt.transactionHash ?? null;
    },
    topup: async () => { // useWalletRun.js, topup (same sequence of calls, checked against the source below)
      const topUp = topUpAmount(r.dry?.debt ?? 0n);
      r.topUp = topUp;
      const switchToLasna = () => request({ method: 'wallet_switchEthereumChain', params: [{ chainId: LASNA_HEX }] });
      try {
        await switchToLasna();
      } catch (e) {
        if (e?.code !== 4902 && e?.data?.originalError?.code !== 4902) throw e;
        await request({ method: 'wallet_addEthereumChain', params: lasnaChainParams(LASNA) });
        await switchToLasna();
      }
      const onChain = await request({ method: 'eth_chainId' });
      if (String(onChain).toLowerCase() !== LASNA_HEX.toLowerCase()) throw new Error('wallet not on Lasna');
      const receipt = await send(LASNA.systemContract, lasnaCalls.depositTo(c.reactive), { value: topUp });
      run.toppedUp = receipt.transactionHash ?? 'sent';
      await request({ method: 'wallet_switchEthereumChain', params: [{ chainId: SEPOLIA_CHAIN_HEX }] });
    },
    resync: async () => { // useWalletRun.js, resync (contrats v2)
      const receipt = await send(c.escrow, calls.resyncTerms(run.escrowId));
      run.resynced = receipt.transactionHash ?? 'sent';
      apply(await readEscrow(followedId()));
    },
  };

  /** One step: reads, next action of the script, execution (a wait advances the simulated clock). */
  async function step() {
    await poll();
    const action = nextWalletAction(script, progress());
    if (r.trace.at(-1) !== action) r.trace.push(action);
    const fn = ACTIONS[action];
    if (!fn) { provider.advance(WAIT_STEP_S); return action; } // hold, release, expire, delay, stall, watch
    try {
      await fn();
    } catch (e) { // act() of the engine: the error is shown, the run state does not move
      r.errors.push({ action, code: e?.code ?? null, message: e?.message ?? String(e) });
    }
    return action;
  }

  /** Plays until the end (watch and escrow(s) closed), in at most maxSteps steps. */
  async function playToEnd(maxSteps = MAX_STEPS) {
    for (let i = 0; i < maxSteps; i += 1) {
      await poll();
      const action = nextWalletAction(script, progress());
      if (action === WALLET_ACTIONS.WATCH && closed(action)) {
        if (r.trace.at(-1) !== action) r.trace.push(action);
        return { done: true, steps: i };
      }
      await step();
      const last = r.errors.slice(-5);
      if (last.length === 5 && last.every((e) => e.action === action)) return { done: false, steps: i, stuck: action };
    }
    return { done: false, steps: maxSteps };
  }

  /** Plays until nextWalletAction proposes `target` (without running it). */
  async function playUntil(target, maxSteps = MAX_STEPS) {
    for (let i = 0; i < maxSteps; i += 1) {
      await poll();
      if (nextWalletAction(script, progress()) === target) return true;
      await step();
    }
    return false;
  }

  async function snapshot() {
    await poll();
    const p = progress();
    const next = nextWalletAction(script, p);
    return { p, next, checklist: walletChecklist(script, p, { closed: closed(next) }) };
  }

  return { r, script, c, step, poll, progress, playToEnd, playUntil, snapshot };
}

const sends = (provider) => provider.calls.filter((x) => x.method === 'eth_sendTransaction').map((x) => x.params[0]);
const selectorOf = (data) => String(data).slice(2, 10);
// E2 ends with late: once everything is done, nextWalletAction returns watch (fallback "?? WALLET_ACTIONS.WATCH").
const expectedTrace = (script) => ['connect', 'switch', ...script.actions, ...(script.actions.at(-1) === WALLET_ACTIONS.WATCH ? [] : [WALLET_ACTIONS.WATCH])];

async function playAndCheck(t, scenarioId, overrides = {}) {
  const provider = providerFor(overrides);
  const driver = createRun(scenarioId, provider);
  const end = await driver.playToEnd();
  assert.equal(end.done, true, `${scenarioId}: end not reached (${JSON.stringify(end)}, trace ${driver.r.trace.join(' > ')}, errors ${JSON.stringify(driver.r.errors)})`);
  assert.ok(end.steps < MAX_STEPS, 'loop guard');
  const { next, checklist } = await driver.snapshot();
  assert.equal(next, WALLET_ACTIONS.WATCH);
  assert.deepEqual(checklist.map((x) => x.status), checklist.map(() => 'done'), `${scenarioId}: not every action of the list is done`);
  assert.ok(actionDone(driver.script.actions.at(-1), driver.progress()) || driver.script.actions.at(-1) === WALLET_ACTIONS.WATCH);
  return { provider, driver };
}

// ---------------------------------------------------------------------------------------------------------------
// The fake provider itself.
// ---------------------------------------------------------------------------------------------------------------

test('fake provider: the 10 methods answer in the expected EIP-1193 format', async () => {
  const atomic = { [SEPOLIA_CHAIN_HEX]: { atomic: { status: 'supported' } } };
  const p = providerFor({ capabilities: atomic });
  const main = stackContracts(DEPLOYMENTS, null);
  assert.deepEqual(SUPPORTED_METHODS.length, 10);
  assert.deepEqual(await p.request({ method: 'eth_requestAccounts' }), [ACCOUNT]);
  assert.equal(await p.request({ method: 'eth_chainId' }), lc(LASNA_HEX));
  assert.equal(await p.request({ method: 'wallet_switchEthereumChain', params: [{ chainId: SEPOLIA_CHAIN_HEX }] }), null);
  assert.equal(await p.request({ method: 'eth_chainId' }), SEPOLIA_CHAIN_HEX);
  const unknown = toHex(BigInt(LASNA.chainId) + 1n); // built unknown chain, not an assumed real chain
  await assert.rejects(p.request({ method: 'wallet_switchEthereumChain', params: [{ chainId: unknown }] }), (e) => e.code === 4902);
  assert.equal(await p.request({ method: 'wallet_addEthereumChain', params: [{ chainId: unknown }] }), null);
  assert.equal(await p.request({ method: 'wallet_switchEthereumChain', params: [{ chainId: SEPOLIA_CHAIN_HEX }] }), null);
  const hash = await p.request({ method: 'eth_sendTransaction', params: [{ from: ACCOUNT, to: main.usdc, data: calls.approve(main.escrow, TRY_AMOUNT) }] });
  assert.match(hash, /^0x[0-9a-f]{64}$/);
  const receipt = await p.request({ method: 'eth_getTransactionReceipt', params: [hash] });
  assert.equal(receipt.status, '0x1');
  assert.equal(receipt.transactionHash, hash);
  assert.match(receipt.blockNumber, /^0x[0-9a-f]+$/);
  assert.deepEqual(receipt.logs, []);
  assert.equal(await p.request({ method: 'eth_getTransactionReceipt', params: [`0x${'0'.repeat(64)}`] }), null);
  assert.equal(decodeUint(await p.request({ method: 'eth_call', params: [{ to: main.usdc, data: calls.allowance(ACCOUNT, main.escrow) }, 'latest'] })), TRY_AMOUNT);
  assert.deepEqual(await p.request({ method: 'wallet_getCapabilities', params: [ACCOUNT] }), atomic);
  const sent = await p.request({
    method: 'wallet_sendCalls',
    params: sendCallsParams({ from: ACCOUNT, calls: [{ to: main.escrow, data: calls.lock(ACCOUNT, TRY_AMOUNT, fake(0x999), p.state.world.now + 600) }] }),
  });
  assert.match(sent.id, /^0x[0-9a-f]{64}$/);
  const pending = await p.request({ method: 'wallet_getCallsStatus', params: [sent.id] });
  assert.equal(callsOutcome(pending).state, 'pending');
  const done = await p.request({ method: 'wallet_getCallsStatus', params: [sent.id] });
  assert.equal(callsOutcome(done).state, 'ok');
  assert.deepEqual(escrowIdsFromReceipts(done.receipts, main.escrow, ACCOUNT), ['1']);
  // The log keeps every call, with the current chain.
  for (const m of SUPPORTED_METHODS) assert.ok(p.calls.some((x) => x.method === m), m);
  // Two successive hashes differ; two worlds replayed identically give the same ones (deterministic).
  const q = providerFor({ capabilities: atomic });
  await q.request({ method: 'eth_requestAccounts' });
  await q.request({ method: 'wallet_switchEthereumChain', params: [{ chainId: SEPOLIA_CHAIN_HEX }] });
  assert.equal(await q.request({ method: 'eth_sendTransaction', params: [{ from: ACCOUNT, to: main.usdc, data: calls.approve(main.escrow, TRY_AMOUNT) }] }), hash);
});

test('fake provider: unsupported method and injected rejection (4001)', async () => {
  const p = providerFor({ rejectNext: { method: 'eth_requestAccounts', code: 4001 } });
  await assert.rejects(p.request({ method: 'eth_mining' }), (e) => typeof e.code === 'number' && e.code === 4200 && typeof e.message === 'string');
  await assert.rejects(p.request({ method: 'eth_requestAccounts' }), (e) => e.code === 4001);
  assert.deepEqual(await p.request({ method: 'eth_requestAccounts' }), [ACCOUNT], 'the rejection only applies to one call');
  p.injectReject({ method: 'eth_sendTransaction', code: 4001 });
  await p.request({ method: 'wallet_switchEthereumChain', params: [{ chainId: SEPOLIA_CHAIN_HEX }] });
  const main = stackContracts(DEPLOYMENTS, null);
  await assert.rejects(p.request({ method: 'eth_sendTransaction', params: [{ from: ACCOUNT, to: main.usdc, data: calls.approve(main.escrow, 1n) }] }), (e) => e.code === 4001);
  // Missing capabilities: wallet_getCapabilities rejects; a call that would fail is rejected at estimation.
  const q = providerFor({ capabilities: null });
  await assert.rejects(q.request({ method: 'wallet_getCapabilities', params: [ACCOUNT] }), (e) => e.code === 4200);
  await q.request({ method: 'eth_requestAccounts' });
  await q.request({ method: 'wallet_switchEthereumChain', params: [{ chainId: SEPOLIA_CHAIN_HEX }] });
  await assert.rejects(q.request({ method: 'eth_sendTransaction', params: [{ from: ACCOUNT, to: main.escrow, data: calls.refund(1) }] }), (e) => e.code === -32603);
});

// ---------------------------------------------------------------------------------------------------------------
// The 11 scripts, replayed until their final action.
// ---------------------------------------------------------------------------------------------------------------

test('WALLET_SCRIPTS counts exactly 11 scenarios', () => {
  assert.equal(Object.keys(WALLET_SCRIPTS).length, 11);
  assert.deepEqual(Object.keys(WALLET_SCRIPTS).sort(), ['E1', 'E2', 'E3', 'E4', 'E5', 'E6', 'S1', 'S2', 'S3', 'S4', 'S5']);
});

for (const scenarioId of Object.keys(WALLET_SCRIPTS)) {
  test(`${scenarioId}: nextWalletAction → fake provider → final action (${WALLET_SCRIPTS[scenarioId].actions.join(' > ')})`, async (t) => {
    const { provider, driver } = await playAndCheck(t, scenarioId);
    const { script, r } = driver;
    assert.deepEqual(r.trace, expectedTrace(script), `${scenarioId}: order of the actions`);
    assert.deepEqual(r.errors, [], `${scenarioId}: no error on the nominal path`);
    // Each transaction leaves from the escrow chain (or from Lasna for the E4 top-up).
    for (const call of provider.calls.filter((x) => x.method === 'eth_sendTransaction')) {
      const onLasna = lc(call.params[0].to) === lc(LASNA.systemContract);
      assert.equal(call.chainId, onLasna ? lc(LASNA_HEX) : SEPOLIA_CHAIN_HEX, `${scenarioId}: chain of ${selectorOf(call.params[0].data)}`);
    }
    const world = provider.state.world;
    const finals = world.events.filter((e) => e.escrow === lc(driver.c.escrow) && ['FundsReleased', 'FundsRefunded', 'FallbackClaimed'].includes(e.name));
    if (script.forgedStep) {
      assert.equal(r.run.forged.status, 'rejected');
      assert.equal(r.run.forged.reason, 'InvalidSignature');
    }
    if (script.path === 'refund') assert.ok(finals.length > 0 && finals.every((e) => e.name === 'FundsRefunded'), `${scenarioId}: refunded`);
    if (scenarioId === 'S4') assert.equal(provider.escrow(driver.c.escrow, r.run.escrowId).deadline, r.run.deadline, 'S4: new deadline');
    if (scenarioId === 'S5') assert.ok(['visitor', 'cron'].includes(refundWinner(r.run.refund, r.onchain)));
    if (scenarioId === 'E2') {
      assert.equal(provider.escrow(driver.c.escrow, r.run.escrowId).status, STATUS.RELEASED);
      assert.equal(provider.escrow(driver.c.escrow, r.run.second.escrowId).status, STATUS.REFUNDED);
      assert.equal(r.run.late.status, 'rejected');
      assert.equal(r.run.late.reason, 'ProofAfterDeadline');
    }
    if (['S1', 'E3', 'E6'].includes(scenarioId)) {
      assert.deepEqual(finals.map((e) => [e.name, e.source]), [['FundsReleased', 'reactive']], `${scenarioId}: reactive release`);
    }
  });
}

// ---------------------------------------------------------------------------------------------------------------
// E5 as an atomic batch, then as a sequential fallback.
// ---------------------------------------------------------------------------------------------------------------

test('E5 atomic batch: wallet_sendCalls then wallet_getCallsStatus, no lock through eth_sendTransaction', async (t) => {
  const { provider, driver } = await playAndCheck(t, 'E5', { capabilities: { [SEPOLIA_CHAIN_HEX]: { atomic: { status: 'supported' } } } });
  const methods = provider.calls.map((x) => x.method);
  const sendCalls = methods.indexOf('wallet_sendCalls');
  assert.ok(sendCalls > 0 && methods.indexOf('wallet_getCallsStatus', sendCalls) > sendCalls);
  const lockSel = SELECTORS['lock(address,uint256,address,uint64)'];
  // Only the approval (one signature) goes through eth_sendTransaction; the 25 locks are in the batch.
  assert.deepEqual(sends(provider).map((tx) => selectorOf(tx.data)), [SELECTORS['approve(address,uint256)']]);
  const batch = provider.calls.find((x) => x.method === 'wallet_sendCalls').params[0];
  assert.equal(batch.atomicRequired, true);
  assert.equal(batch.calls.length, WALLET_SCRIPTS.E5.many);
  assert.ok(batch.calls.every((cl) => selectorOf(cl.data) === lockSel && lc(cl.to) === lc(driver.c.escrow)));
  assert.equal(driver.r.run.batched, true);
  assert.equal(driver.r.run.deadline - provider.state.world.events.find((e) => e.name === 'FundsLocked').at, E5_BATCH_DEADLINE_S);
  assert.deepEqual(driver.r.run.many, Array.from({ length: 25 }, (_, i) => String(i + 1)));
  assert.equal(refundedCount(driver.r.manyStates), 25);
  const ticks = new Set(provider.state.world.events.filter((e) => e.name === 'FundsRefunded').map((e) => e.at));
  assert.equal(ticks.size, 3, 'at most 10 refunds per tick: 3 ticks');
});

test('E5 without capabilities: sequential fallback, one eth_sendTransaction per lock, no wallet_sendCalls', async (t) => {
  for (const capabilities of [null, {}]) {
    const { provider, driver } = await playAndCheck(t, 'E5', { capabilities });
    assert.equal(provider.calls.filter((x) => x.method === 'wallet_sendCalls').length, 0);
    assert.equal(provider.calls.filter((x) => x.method === 'wallet_getCallsStatus').length, 0);
    const lockSel = SELECTORS['lock(address,uint256,address,uint64)'];
    const order = sends(provider).map((tx) => selectorOf(tx.data));
    assert.deepEqual(order, [SELECTORS['approve(address,uint256)'], ...Array(25).fill(lockSel)], 'approve then 25 locks, in script order');
    assert.equal(driver.r.run.batched, false);
    assert.equal(driver.r.run.deadline - provider.state.world.events.find((e) => e.name === 'FundsLocked').at, E5_SEQUENTIAL_DEADLINE_S);
    assert.deepEqual(driver.r.run.many, Array.from({ length: 25 }, (_, i) => String(i + 1)));
  }
});

// ---------------------------------------------------------------------------------------------------------------
// E4 on a dry Lasna contract, then topped up.
// ---------------------------------------------------------------------------------------------------------------

test('E4: dry (readDryStatus), positive and consistent faucet and top-up, then no longer dry and final action', async () => {
  const provider = providerFor();
  const driver = createRun('E4', provider);
  const reactive = DEPLOYMENTS.e4.reactiveContract;
  const dry = await readDryStatus(LASNA, reactive, provider.rpcFetch);
  assert.equal(dry.status, 'dry');
  assert.equal(dry.debt, DRY_DEBT);
  assert.equal(dry.balance, DRY_BALANCE);
  const topUp = topUpAmount(dry.debt);
  assert.ok(topUp > 0n && topUp > DRY_DEBT, 'the top-up covers the injected debt');
  const value = faucetValue(topUp, 0n, LASNA.faucet.lreactPerEth);
  assert.ok(value > 0n);
  assert.ok(value * BigInt(LASNA.faucet.lreactPerEth) >= topUp, 'the faucet gives enough to top up');

  assert.equal(await driver.playUntil('stall'), true);
  assert.equal(driver.r.dryBeforeLock.status, 'dry', 'the lock is only played on a dry contract');
  // The CRON does not go through: deadline + one period, the escrow stays LOCKED.
  assert.equal(await driver.playUntil('faucet'), true);
  assert.equal(provider.escrow(driver.c.escrow, driver.r.run.escrowId).status, STATUS.LOCKED);
  assert.ok(provider.state.world.events.some((e) => e.name === 'CronStalled'));
  assert.equal(await driver.playUntil('topup'), true);
  assert.equal(driver.r.faucetValue, value);
  assert.ok(driver.r.lasnaBalance >= topUp);
  await driver.step(); // depositTo top-up on Lasna, back to the escrow chain
  assert.equal(driver.r.topUp, topUp);
  const after = await readDryStatus(LASNA, reactive, provider.rpcFetch);
  assert.equal(after.status, 'funded', 'after the top-up, no longer dry');
  assert.equal(after.debt, 0n);
  const end = await driver.playToEnd();
  assert.equal(end.done, true, JSON.stringify(driver.r.errors));
  assert.deepEqual(driver.r.trace, expectedTrace(WALLET_SCRIPTS.E4));
  assert.equal(provider.escrow(driver.c.escrow, driver.r.run.escrowId).status, STATUS.REFUNDED);
  // Debt + small margin: the contract runs dry again after one tick, for the next visitor.
  assert.equal((await readDryStatus(LASNA, reactive, provider.rpcFetch)).status, 'dry');
  assert.equal(indexedEscrowId(driver.r.run.escrowId, 'e4'), String(STACK_OFFSETS.e4 + Number(driver.r.run.escrowId)));
});

test('E4 (v1, observed on testnet): top-up without re-announcement → the CRON does not see the missed escrow, it stays LOCKED', async () => {
  const provider = providerFor();
  const driver = createRun('E4', provider);
  assert.equal(await driver.playUntil('resync'), true, 'after the top-up, the next step is the re-announcement');
  const id = driver.r.run.escrowId;
  assert.equal(provider.escrow(driver.c.escrow, id).tracked, false, 'lock during the debt: missed registration');
  provider.advance(30 * 60); // 30 min of ticks with a topped-up contract
  assert.equal(provider.escrow(driver.c.escrow, id).status, STATUS.LOCKED, 'without resyncTerms, never refunded');
  const end = await driver.playToEnd();
  assert.equal(end.done, true, JSON.stringify(driver.r.errors));
  assert.equal(provider.escrow(driver.c.escrow, id).status, STATUS.REFUNDED, 're-announced: refunded by the CRON');
  assert.ok(provider.state.world.events.some((e) => e.name === 'EscrowResynced'));
});

test('E4: Lasna unknown to the wallet (4902) → wallet_addEthereumChain then top-up', async () => {
  const provider = providerFor({ chainId: SEPOLIA_CHAIN_HEX, knownChains: [SEPOLIA_CHAIN_HEX] });
  const driver = createRun('E4', provider);
  const end = await driver.playToEnd();
  assert.equal(end.done, true, JSON.stringify(driver.r.errors));
  assert.deepEqual(driver.r.trace, ['connect', ...WALLET_SCRIPTS.E4.actions], 'already on the right chain: no switch');
  const add = provider.calls.find((x) => x.method === 'wallet_addEthereumChain');
  assert.deepEqual(add.params, lasnaChainParams(LASNA));
  const deposit = provider.calls.find((x) => x.method === 'eth_sendTransaction' && lc(x.params[0].to) === lc(LASNA.systemContract));
  assert.equal(deposit.chainId, lc(LASNA_HEX));
});

test('E4: top-up = debt + margin on a contract without its own balance → readDryStatus "funded" expected', async () => {
  const reactive = DEPLOYMENTS.e4.reactiveContract;
  const provider = providerFor({ gasBalanceByAddress: {}, debtByAddress: { [reactive]: DRY_DEBT } });
  const driver = createRun('E4', provider);
  assert.equal(await driver.playUntil('topup'), true);
  await driver.step();
  const after = await readDryStatus(LASNA, reactive, provider.rpcFetch);
  assert.equal(after.debt, 0n);
  assert.equal(after.status, 'funded');
});

test('E4: wallet that adds Lasna without switching to it → the top-up must still go out on Lasna', async () => {
  const provider = providerFor({ chainId: SEPOLIA_CHAIN_HEX, knownChains: [SEPOLIA_CHAIN_HEX], switchOnAdd: false });
  const driver = createRun('E4', provider);
  assert.equal(await driver.playUntil('topup'), true);
  await driver.step();
  const deposit = provider.calls.find((x) => x.method === 'eth_sendTransaction' && lc(x.params[0].to) === lc(LASNA.systemContract));
  assert.equal(deposit.chainId, lc(LASNA_HEX));
  // The copy above follows the hook: switch requested again after adding, chain checked before depositTo.
  const hook = readFileSync(join(ROOT, 'apps', 'web', 'src', 'hooks', 'useWalletRun.js'), 'utf8');
  assert.match(hook, /params: lasnaChainParams\(LASNA\) \}\);\s*\/\/[^\n]*\n\s*await switchToLasna\(\);/);
  assert.match(hook, /const onChain = await provider\.request\(\{ method: 'eth_chainId' \}\);[\s\S]{0,80}if \(String\(onChain\)\.toLowerCase\(\) !== lasnaHex\.toLowerCase\(\)\) throw new Error\(t\('wallet\.dry\.wrongChain'\)\);/);
});

// ---------------------------------------------------------------------------------------------------------------
// E1 through the fallback (claimFallback), never through the reactive release.
// ---------------------------------------------------------------------------------------------------------------

test('E1: final action through recordVerification then claimFallback (frozen ABI), without reactive release', async (t) => {
  const abi = readFrozenAbi('DAOEscrow');
  assert.ok(hasFunction(abi, 'claimFallback(uint256)'), 'claimFallback(uint256) in the frozen ABI');
  assert.ok(hasFunction(abi, 'recordVerification(uint256)'));
  assert.ok(Object.hasOwn(SELECTORS, 'claimFallback(uint256)'));
  const { provider, driver } = await playAndCheck(t, 'E1');
  const id = driver.r.run.escrowId;
  assert.equal(driver.r.stack, 'e1');
  assert.equal(lc(driver.c.escrow), lc(DEPLOYMENTS.e1.daoEscrow), 'dedicated outage stack');
  const claim = sends(provider).find((tx) => tx.data === calls.claimFallback(id));
  assert.ok(claim, 'the log contains the encoded claimFallback call');
  assert.equal(lc(claim.to), lc(DEPLOYMENTS.e1.daoEscrow));
  assert.equal(selectorOf(claim.data), SELECTORS['claimFallback(uint256)']);
  const order = sends(provider).map((tx) => selectorOf(tx.data));
  assert.ok(order.indexOf(SELECTORS['recordVerification(uint256)']) < order.indexOf(SELECTORS['claimFallback(uint256)']));
  const evs = provider.state.world.events.filter((e) => e.escrow === lc(DEPLOYMENTS.e1.daoEscrow) && e.escrowId === id);
  assert.ok(evs.some((e) => e.name === 'FallbackClaimed' && e.source === 'tx'));
  assert.ok(!evs.some((e) => e.name === 'FundsReleased'), 'no reactive release');
  assert.equal(provider.escrow(DEPLOYMENTS.e1.daoEscrow, id).status, STATUS.RELEASED);
  assert.equal(indexedEscrowId(id, 'e1'), String(STACK_OFFSETS.e1 + Number(id)));
});

// ---------------------------------------------------------------------------------------------------------------
// A signature rejection (4001) leaves the scenario resumable.
// ---------------------------------------------------------------------------------------------------------------

for (const [scenarioId, action, method] of [
  ['S1', 'lock', 'eth_sendTransaction'],
  ['E3', 'submit', 'eth_sendTransaction'],
  ['E1', 'claim', 'eth_sendTransaction'],
  ['E5', 'batch', 'wallet_sendCalls'],
  ['S2', 'switch', 'wallet_switchEthereumChain'],
]) {
  test(`${scenarioId}: 4001 rejection on "${action}" (${method}), same action offered again, then resumed until the end`, async () => {
    const capabilities = scenarioId === 'E5' ? { [SEPOLIA_CHAIN_HEX]: { atomic: { status: 'ready' } } } : undefined;
    const provider = providerFor({ capabilities });
    const driver = createRun(scenarioId, provider);
    assert.equal(await driver.playUntil(action), true);
    // Fields that move the script forward (E5 also keeps, like the hook, the mode and the deadline chosen for the resume).
    const advancing = (run) => JSON.stringify({
      escrowId: run.escrowId, many: run.many, signature: run.signature, submitted: run.submitted, recorded: run.recorded,
      claimed: run.claimed, toppedUp: run.toppedUp, forged: run.forged, extended: run.extended, second: run.second, late: run.late,
    });
    const before = advancing(driver.r.run);
    const account = driver.r.account;
    provider.injectReject({ method, code: 4001 });
    assert.equal(await driver.step(), action);
    assert.equal(driver.r.errors.length, 1);
    assert.equal(driver.r.errors[0].code, 4001);
    assert.equal(advancing(driver.r.run), before, 'the run state does not move forward');
    assert.equal(driver.r.account, account);
    const { p, next, checklist } = await driver.snapshot();
    assert.equal(next, action, 'the same action is offered again');
    if (driver.script.actions.includes(action)) {
      assert.equal(actionDone(action, p), false, 'not marked done');
      assert.equal(checklist.find((x) => x.action === action).status, 'current');
    }
    const end = await driver.playToEnd();
    assert.equal(end.done, true, JSON.stringify(driver.r.errors));
    assert.deepEqual(driver.r.trace, expectedTrace(driver.script));
    assert.equal(driver.r.errors.length, 1, 'the second attempt goes through');
  });
}

// ---------------------------------------------------------------------------------------------------------------
// Isolation (imports) and no network.
// ---------------------------------------------------------------------------------------------------------------

test('both files only import node: modules and repository files', () => {
  for (const file of ['fake-eip1193.mjs', 'cockpit-wallet-e2e.test.mjs']) {
    const src = readFileSync(join(HERE, file), 'utf8');
    const specs = [...src.matchAll(/^import\s[^;]*?from\s+'([^']+)'/gms)].map((m) => m[1]);
    assert.ok(specs.length > 0, file);
    for (const spec of specs) {
      if (spec.startsWith('node:')) continue;
      assert.ok(spec.startsWith('./') || spec.startsWith('../'), `${file}: import ${spec}`);
      const target = resolve(HERE, spec);
      assert.ok(target.startsWith(ROOT) && !target.includes('node_modules') && existsSync(target), `${file}: ${spec}`);
    }
    assert.doesNotMatch(src, new RegExp(['process', 'env'].join('\\.')), `${file}: no environment variable read`);
    assert.doesNotMatch(src, /import\(/, `${file}: no dynamic import`);
  }
});

test('fetch, disabled, was never called (no network)', () => {
  assert.notEqual(globalThis.fetch, realFetch);
  assert.deepEqual(fetchAttempts, []);
});

// ---------------------------------------------------------------------------------------------------------------
// Third version (SignerIsPayer): the visitor can no longer be Who approves of their own escrow; the run designates
// its stand-in key instead (logic/approver-key.js), and the escrow is released on that key's proof.
// ---------------------------------------------------------------------------------------------------------------

test('main stack (third version): a lock naming the visitor as Who approves is refused; the run approver is not the visitor', async () => {
  const provider = providerFor({ chainId: SEPOLIA_CHAIN_HEX });
  const main = stackContracts(DEPLOYMENTS, null);
  await provider.request({ method: 'eth_requestAccounts' });
  await provider.request({ method: 'eth_sendTransaction', params: [{ from: ACCOUNT, to: main.usdc, data: calls.approve(main.escrow, TRY_AMOUNT) }] });
  const self = { from: ACCOUNT, to: main.escrow, data: calls.lock(ACCOUNT, TRY_AMOUNT, ACCOUNT, provider.state.world.now + 600) };
  await assert.rejects(provider.request({ method: 'eth_sendTransaction', params: [self] }), (e) => /SignerIsPayer/.test(e.message));
  // S1 played to the end: released on the proof of the run's key, which is not the visitor's account.
  const played = providerFor();
  const driver = createRun('S1', played);
  const end = await driver.playToEnd();
  assert.equal(end.done, true, JSON.stringify(driver.r.errors));
  assert.notEqual(lc(driver.r.approver), lc(ACCOUNT));
  const e = played.escrow(main.escrow, driver.r.run.escrowId);
  assert.equal(lc(e.signer), lc(driver.r.approver), 'the lock designates the run approver');
  assert.equal(lc(e.dao), lc(ACCOUNT));
  assert.equal(e.status, STATUS.RELEASED);
});
