// 'Plan your own' with a simulated wallet (EIP-1193, in memory, no network, no real key:
// random throwaway accounts of ethers). Filling the form sends nothing; only the lock click sends: ONE
// wallet_sendCalls with the N + 1 calls when the wallet can batch, otherwise N + 1 transactions one after the other
// (never two in flight), resumed after a 'nonce too low'. Then the tracking page: Locked + Approve per step, and a
// click on Approve goes through the proof path (EIP-712 signature, submitProof) → Approved, then Paid (Reactive).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { ethers } from 'ethers';
import {
  addStep, APPROVAL_SELF, APPROVAL_THIRD, approverTyped, buildLockCalls, emptyPlan, escrowIdsFromReceipts, planFromHash, planToHash, setApproval, updateStep, validatePlan,
} from '../apps/web/src/logic/plan-builder.js';
import {
  approveStep, isRetryableNonceError, lockPlanFlow, mergeStepStatus, sendPlanCalls, signerOfCall, yourPlanRows,
} from '../apps/web/src/logic/plan-wallet.js';
import { proofTypedData, walletProofHash } from '../apps/web/src/logic/wallet.js';
import { proofDigest } from '../apps/web/src/logic/throwaway-key.js';
import { STEP_STATUS } from '../apps/web/src/logic/plan.js';
import { parseRoute, routeHash } from '../apps/web/src/logic/routes.js';
import { COPY } from '../apps/web/src/copy/en.js';

const read = (...p) => readFileSync(new URL(`../${p.join('/')}`, import.meta.url), 'utf8');
const ESC = new ethers.utils.Interface(JSON.parse(read('packages', 'contracts', 'abi', 'DAOEscrow.json')));
const VER = new ethers.utils.Interface(JSON.parse(read('packages', 'contracts', 'abi', 'ProofVerifier.json')));
const ERC20 = new ethers.utils.Interface(['function approve(address spender, uint256 amount) returns (bool)']);
const DEC = JSON.parse(read('config', 'token.json')).decimals;
const NOW = Math.floor(Date.now() / 1000);
const sleep = async () => {};

/** Revert data of ProofVerifier.InvalidSignature(), selector computed from the frozen ABI. */
const INVALID_SIGNATURE = VER.getSighash('InvalidSignature()');

/**
 * Simulated chain + wallet of one visitor (the approver). The proof check of the simulated ProofVerifier uses the
 * EIP-712 domain and types of logic/wallet.js proofTypedData, themselves checked against ProofVerifier.sol below.
 * Options: batch (EIP-5792), nonceErrors (first sends fail with 'nonce too low'), signWith (the wallet signs with
 * another key, e.g. a compromised extension), batchNoReceipts (confirmed batch without receipts), failSendAt (the
 * n-th eth_sendTransaction is rejected by the visitor).
 */
function simWallet({ batch, nonceErrors = 0, signWith = null, batchNoReceipts = false, failSendAt = null }) {
  const me = ethers.Wallet.createRandom();
  const addr = { escrow: ethers.Wallet.createRandom().address, usdc: ethers.Wallet.createRandom().address, verifier: ethers.Wallet.createRandom().address };
  const escrows = new Map();
  const receipts = new Map();
  const log = [];
  let nextId = 300;
  let inFlight = 0;
  let maxInFlight = 0;
  let nonceLeft = nonceErrors;
  let sends = 0;
  let n = 0;
  const typed0 = proofTypedData(addr.verifier, 0, ethers.constants.HashZero);
  const { EIP712Domain, ...types } = typed0.types;
  const recover = (a) => ethers.utils.verifyTypedData(typed0.domain, types, { escrowId: a.escrowId.toString(), proofHash: a.proofHash }, a.signature);
  /** What submitProof would do (no state change): null when it passes, else the revert data. */
  function checkProof(data) {
    const a = VER.decodeFunctionData('submitProof', data);
    const e = escrows.get(a.escrowId.toString());
    if (!e || e.state !== 1) return '0xb45ed200';
    return recover(a) === e.signer ? null : INVALID_SIGNATURE;
  }
  function apply({ to, data }) {
    const logs = [];
    let status = '0x1';
    if (to === addr.usdc) ERC20.decodeFunctionData('approve', data);
    else if (to === addr.escrow) {
      const a = ESC.decodeFunctionData('lock', data);
      const id = nextId++;
      escrows.set(String(id), { state: 1, signer: a.signer, deadline: a.deadline.toNumber(), beneficiary: a.beneficiary });
      logs.push({ address: addr.escrow, ...ESC.encodeEventLog(ESC.getEvent('FundsLocked'), [id, me.address, a.beneficiary, a.amount]) });
    } else if (to === addr.verifier) {
      if (checkProof(data) !== null) status = '0x0';
      else escrows.get(VER.decodeFunctionData('submitProof', data).escrowId.toString()).state = 4;
    } else status = '0x0';
    n += 1;
    return { status, transactionHash: `0x${n.toString(16).padStart(64, '0')}`, logs };
  }
  async function request({ method, params }) {
    log.push(method);
    switch (method) {
      case 'eth_chainId': return '0xaa36a7';
      case 'wallet_getCapabilities': return batch ? { '0xaa36a7': { atomic: { status: 'supported' } } } : {};
      case 'wallet_sendCalls': {
        if (!batch) throw new Error('unsupported');
        const rs = params[0].calls.map(apply);
        receipts.set('batch-1', rs);
        return { id: 'batch-1' };
      }
      case 'wallet_getCallsStatus': return batchNoReceipts ? { status: 200 } : { status: 200, receipts: receipts.get(params[0]) };
      case 'eth_sendTransaction': {
        if (inFlight > 0) throw new Error('two transactions in flight');
        if (nonceLeft > 0) { nonceLeft -= 1; throw Object.assign(new Error('nonce too low'), { code: -32000 }); }
        sends += 1;
        if (failSendAt !== null && sends === failSendAt) throw Object.assign(new Error('User rejected the request'), { code: 4001 });
        inFlight += 1;
        maxInFlight = Math.max(maxInFlight, inFlight);
        const r = apply(params[0]);
        receipts.set(r.transactionHash, r);
        return r.transactionHash;
      }
      case 'eth_getTransactionReceipt': {
        inFlight = 0;
        return receipts.get(params[0]) ?? null;
      }
      case 'eth_signTypedData_v4': {
        const td = JSON.parse(params[1]);
        return (signWith ?? me)._signTypedData(td.domain, { Milestone: td.types.Milestone }, td.message);
      }
      case 'eth_call': {
        const [{ to, data }] = params;
        if (to === addr.verifier && data.startsWith(VER.getSighash('signerOf'))) {
          const id = VER.decodeFunctionData('signerOf', data).escrowId.toString();
          return ethers.utils.defaultAbiCoder.encode(['address'], [escrows.get(id)?.signer ?? ethers.constants.AddressZero]);
        }
        if (to === addr.verifier && data.startsWith(VER.getSighash('submitProof'))) {
          const revert = checkProof(data);
          if (revert) throw Object.assign(new Error('execution reverted'), { code: 3, data: revert });
          return '0x';
        }
        throw new Error(`unexpected eth_call ${data.slice(0, 10)}`);
      }
      default: throw new Error(`unexpected ${method}`);
    }
  }
  /** Reactive loop: every VERIFIED escrow is released. */
  const reactiveTick = () => { for (const e of escrows.values()) if (e.state === 4) e.state = 2; };
  const chainView = () => Object.fromEntries([...escrows].map(([id, e]) => [id, { state: e.state }]));
  return { me, addr, request, log, escrows, reactiveTick, chainView, get maxInFlight() { return maxInFlight; } };
}

// Adapted 21/11 (v3, SignerIsPayer): the plans locked through lockPlanFlow name a second account as Who approves.
const SECOND = ethers.Wallet.createRandom().address;
function filledPlan(approver) {
  let p = { ...emptyPlan(), approver: approver };
  p = { ...p, name: 'Garden' };
  p = addStep(addStep(p));
  [['Fence', '0.2'], ['Lawn', '0.3'], ['Shed', '0.5']].forEach(([label, amount], i) => {
    p = updateStep(p, i, 'label', label);
    p = updateStep(p, i, 'amount', amount);
    p = updateStep(p, i, 'trade', ethers.Wallet.createRandom().address);
    p = updateStep(p, i, 'deadlineMinutes', 30 + i * 30);
  });
  return p;
}

test('filling the form sends nothing to the wallet; only the lock click does', () => {
  const sim = simWallet({ batch: true });
  const plan = filledPlan(sim.me.address);
  assert.equal(validatePlan(plan, { decimals: DEC, nowSec: NOW }).ok, true);
  buildLockCalls(plan, { escrowAddress: sim.addr.escrow, tokenAddress: sim.addr.usdc, decimals: DEC, nowSec: NOW });
  assert.deepEqual(sim.log, [], 'no wallet request while composing the plan');
  // The form component sends only from the click handler; the hook polls nothing without escrows.
  const builder = read('apps', 'web', 'src', 'components', 'PlanBuilder.jsx');
  assert.match(builder, /usePlanWallet\(\)/, 'the form follows no escrow');
  assert.match(builder, /onClick=\{onLock\}/);
  assert.equal((builder.match(/lockPlan\(/g) ?? []).length, 1, 'lockPlan called in one place: the click handler');
  const hook = read('apps', 'web', 'src', 'hooks', 'usePlanWallet.js');
  assert.match(hook, /if \(!provider \|\| ids\.length === 0\) return undefined;/);
});

test('a wallet that can batch gets ONE wallet_sendCalls with the N + 1 calls', async () => {
  const sim = simWallet({ batch: true });
  const plan = filledPlan(sim.me.address);
  const calls = buildLockCalls(plan, { escrowAddress: sim.addr.escrow, tokenAddress: sim.addr.usdc, decimals: DEC, nowSec: NOW });
  const out = await sendPlanCalls({ request: sim.request, account: sim.me.address, calls, sleep });
  assert.equal(out.batched, true);
  assert.equal(sim.log.filter((m) => m === 'wallet_sendCalls').length, 1);
  assert.equal(sim.log.filter((m) => m === 'eth_sendTransaction').length, 0);
  assert.equal(out.receipts.length, plan.steps.length + 1);
  assert.deepEqual(escrowIdsFromReceipts(out.receipts, { escrowAddress: sim.addr.escrow }), [300, 301, 302]);
});

test('without batching, N + 1 sequential sends, never two in flight, resumed after "nonce too low"', async () => {
  const sim = simWallet({ batch: false, nonceErrors: 1 });
  const plan = filledPlan(sim.me.address);
  const calls = buildLockCalls(plan, { escrowAddress: sim.addr.escrow, tokenAddress: sim.addr.usdc, decimals: DEC, nowSec: NOW });
  const progress = [];
  const out = await sendPlanCalls({ request: sim.request, account: sim.me.address, calls, sleep, onProgress: (p) => progress.push(p.sent) });
  assert.equal(out.batched, false);
  assert.equal(sim.log.filter((m) => m === 'eth_sendTransaction').length, plan.steps.length + 2, 'N + 1 sends plus the retried one');
  assert.equal(out.receipts.length, plan.steps.length + 1);
  assert.equal(sim.maxInFlight, 1, 'one in flight at a time');
  assert.deepEqual(progress, [1, 2, 3, 4]);
  assert.deepEqual(escrowIdsFromReceipts(out.receipts, { escrowAddress: sim.addr.escrow }), [300, 301, 302]);
  for (const m of ['nonce too low', 'in-flight transaction limit', 'replacement transaction underpriced', 'gapped-nonce tx']) {
    assert.equal(isRetryableNonceError(new Error(m)), true, m);
  }
  assert.equal(isRetryableNonceError(new Error('User rejected the request')), false);
  const rejecting = { request: async ({ method }) => { if (method === 'eth_sendTransaction') throw new Error('User rejected'); return {}; } };
  await assert.rejects(sendPlanCalls({ request: rejecting.request, account: sim.me.address, calls, sleep }), /User rejected/);
});

test('tracking page — Locked + Approve per step; Approve → Approved, then Paid; nothing approved without a click', async () => {
  const sim = simWallet({ batch: true });
  const plan = filledPlan(sim.me.address);
  const calls = buildLockCalls(plan, { escrowAddress: sim.addr.escrow, tokenAddress: sim.addr.usdc, decimals: DEC, nowSec: NOW });
  const { receipts } = await sendPlanCalls({ request: sim.request, account: sim.me.address, calls, sleep });
  const ids = escrowIdsFromReceipts(receipts, { escrowAddress: sim.addr.escrow });
  const hash = planToHash(plan, ids);
  const route = parseRoute(hash);
  assert.equal(route.screen, 'planYours');
  assert.equal(routeHash(route), hash);
  const yours = planFromHash(hash);
  let rows = yourPlanRows(yours, sim.chainView(), { nowSec: NOW, connected: true });
  assert.equal(rows.length, 3);
  for (const r of rows) {
    assert.equal(r.status, STEP_STATUS.LOCKED);
    assert.equal(r.canApprove, true);
  }
  assert.equal(yourPlanRows(yours, sim.chainView(), { nowSec: NOW, connected: false })[0].canApprove, false, 'no wallet, no Approve');
  // Time passes, the Reactive loop runs: nothing is approved without a click.
  const before = sim.log.length;
  sim.reactiveTick();
  rows = yourPlanRows(yours, sim.chainView(), { nowSec: NOW, connected: true });
  assert.ok(rows.every((r) => r.status === STEP_STATUS.LOCKED));
  assert.equal(sim.log.length, before);
  // Click on Approve of step 2: signerOf read, signature by the approver, eth_call replay, submitProof.
  const receipt = await approveStep({ request: sim.request, account: sim.me.address, verifier: sim.addr.verifier, escrowId: yours.steps[1].escrowId, sleep });
  assert.equal(receipt.status, '0x1');
  assert.deepEqual(sim.log.slice(before), ['eth_chainId', 'eth_call', 'eth_signTypedData_v4', 'eth_call', 'eth_sendTransaction', 'eth_getTransactionReceipt']);
  rows = yourPlanRows(yours, sim.chainView(), { nowSec: NOW, connected: true });
  assert.deepEqual(rows.map((r) => r.status), [STEP_STATUS.LOCKED, STEP_STATUS.APPROVED, STEP_STATUS.LOCKED]);
  assert.equal(rows[1].canApprove, false);
  sim.reactiveTick();
  rows = yourPlanRows(yours, sim.chainView(), { nowSec: NOW, connected: true });
  assert.deepEqual(rows.map((r) => r.status), [STEP_STATUS.LOCKED, STEP_STATUS.PAID, STEP_STATUS.LOCKED]);
  // The chain is often ahead of the subgraph: the furthest status wins.
  assert.equal(mergeStepStatus(STEP_STATUS.LOCKED, STEP_STATUS.PAID), STEP_STATUS.PAID);
  assert.equal(mergeStepStatus(STEP_STATUS.DEADLINE_PASSED, STEP_STATUS.LOCKED), STEP_STATUS.DEADLINE_PASSED);
  assert.equal(mergeStepStatus(null, null), null);
  // Audit v3, M26: an approval on the chain wins over a deadline the late subgraph still shows, both ways round.
  assert.equal(mergeStepStatus(STEP_STATUS.DEADLINE_PASSED, STEP_STATUS.APPROVED), STEP_STATUS.APPROVED);
  assert.equal(mergeStepStatus(STEP_STATUS.APPROVED, STEP_STATUS.DEADLINE_PASSED), STEP_STATUS.APPROVED);
  // Paid or refunded still wins over an approval.
  assert.equal(mergeStepStatus(STEP_STATUS.APPROVED, STEP_STATUS.PAID), STEP_STATUS.PAID);
  assert.equal(mergeStepStatus(STEP_STATUS.REFUNDED, STEP_STATUS.APPROVED), STEP_STATUS.REFUNDED);
  // The screen renders the Approve button only through the card, from copy/en.js.
  const card = read('apps', 'web', 'src', 'components', 'PlanStepCard.jsx');
  assert.match(card, /onApprove && canApprove/);
  assert.match(card, /t\('plan\.yours\.approve'\)/);
  assert.match(read('apps', 'web', 'src', 'components', 'PlanScreen.jsx'), /onApprove=\{approve\}/);
});

test('Approve uses the proof path of the wallet scenarios; domain and typehash checked against ProofVerifier.sol', async () => {
  const src = read('packages', 'contracts', 'src', 'ProofVerifier.sol');
  const lit = (re) => re.exec(src)?.[1] ?? null;
  const typed = proofTypedData(ethers.Wallet.createRandom().address, 7, ethers.constants.HashZero);
  assert.equal(typed.domain.name, lit(/NAME_HASH\s*=\s*keccak256\("([^"]+)"\)/));
  assert.equal(typed.domain.version, lit(/VERSION_HASH\s*=\s*keccak256\("([^"]+)"\)/));
  const milestone = `${typed.primaryType}(${typed.types.Milestone.map((f) => `${f.type} ${f.name}`).join(',')})`;
  assert.equal(milestone, lit(/MILESTONE_TYPEHASH\s*=\s*keccak256\("([^"]+)"\)/));
  const domainType = `EIP712Domain(${typed.types.EIP712Domain.map((f) => `${f.type} ${f.name}`).join(',')})`;
  assert.ok(src.replace(/\s+/g, ' ').includes(`keccak256("${domainType}")`), 'EIP712Domain type of the contract');
  // The digest of the typed data is the contract digest (throwaway-key.js proofDigest = ProofVerifier._digest,
  // pinned by packages/contracts/test/ProofDigestVector.t.sol).
  const { EIP712Domain, ...types } = typed.types;
  assert.equal(ethers.utils._TypedDataEncoder.hash(typed.domain, types, typed.message), proofDigest(typed.domain.verifyingContract, 7, ethers.constants.HashZero));
  // Same proof hash generator as the wallet scenarios (hooks/useWalletRun.js, tests/cockpit-wallet-e2e.test.mjs).
  const plan = read('apps', 'web', 'src', 'logic', 'plan-wallet.js');
  assert.match(plan, /walletProofHash\(account, escrowId\)/);
  assert.doesNotMatch(plan, /omni-escrow plan/);
  assert.match(read('apps', 'web', 'src', 'hooks', 'useWalletRun.js'), /walletProofHash\(account, run\.escrowId\)/);
  const me = ethers.Wallet.createRandom().address;
  const { createHash } = await import('node:crypto');
  assert.equal(await walletProofHash(me, 12), `0x${createHash('sha256').update(`omni-escrow try ${me} escrow 12`).digest('hex')}`);
  // signerOf: selector from the frozen ProofVerifier ABI.
  assert.equal(signerOfCall(5).slice(0, 10), VER.getSighash('signerOf'));
  assert.equal(VER.decodeFunctionData('signerOf', signerOfCall(5)).escrowId.toString(), '5');
});

test('a wallet that is not the approver is stopped before any signature or transaction', async () => {
  const sim = simWallet({ batch: true });
  const plan = filledPlan(sim.me.address);
  const calls = buildLockCalls(plan, { escrowAddress: sim.addr.escrow, tokenAddress: sim.addr.usdc, decimals: DEC, nowSec: NOW });
  const { receipts } = await sendPlanCalls({ request: sim.request, account: sim.me.address, calls, sleep });
  const [id] = escrowIdsFromReceipts(receipts, { escrowAddress: sim.addr.escrow });
  const before = sim.log.length;
  const stranger = ethers.Wallet.createRandom().address;
  await assert.rejects(
    approveStep({ request: sim.request, account: stranger, verifier: sim.addr.verifier, escrowId: id, sleep }),
    (err) => err.code === 'NOT_APPROVER' && err.message === COPY['plan.yours.error.notApprover'],
  );
  assert.deepEqual(sim.log.slice(before), ['eth_chainId', 'eth_call'], 'only the network check and the signerOf read: no signature, no transaction');
  assert.equal(sim.escrows.get(String(id)).state, 1, 'the step stays Locked');
});

test('a proof that does not recover to the approver is refused by the replay; nothing is sent', async () => {
  const sim = simWallet({ batch: true, signWith: ethers.Wallet.createRandom() });
  const plan = filledPlan(sim.me.address);
  const calls = buildLockCalls(plan, { escrowAddress: sim.addr.escrow, tokenAddress: sim.addr.usdc, decimals: DEC, nowSec: NOW });
  const { receipts } = await sendPlanCalls({ request: sim.request, account: sim.me.address, calls, sleep });
  const [id] = escrowIdsFromReceipts(receipts, { escrowAddress: sim.addr.escrow });
  const before = sim.log.length;
  await assert.rejects(
    approveStep({ request: sim.request, account: sim.me.address, verifier: sim.addr.verifier, escrowId: id, sleep }),
    (err) => err.code === 'REVERTED' && err.reason === 'InvalidSignature',
  );
  assert.deepEqual(sim.log.slice(before), ['eth_chainId', 'eth_call', 'eth_signTypedData_v4', 'eth_call']);
  assert.equal(sim.log.slice(before).includes('eth_sendTransaction'), false);
  assert.equal(sim.escrows.get(String(id)).state, 1);
});

test('a batch confirmed without receipts is an explicit error, never an empty plan', async () => {
  const sim = simWallet({ batch: true, batchNoReceipts: true });
  const plan = filledPlan(SECOND);
  const calls = buildLockCalls(plan, { escrowAddress: sim.addr.escrow, tokenAddress: sim.addr.usdc, decimals: DEC, nowSec: NOW });
  await assert.rejects(
    sendPlanCalls({ request: sim.request, account: sim.me.address, calls, sleep }),
    (err) => err.code === 'BATCH_NO_RECEIPTS' && err.message === COPY['builder.error.batchNoReceipts'],
  );
  await assert.rejects(
    lockPlanFlow({ request: sim.request, account: sim.me.address, plan, escrowAddress: sim.addr.escrow, tokenAddress: sim.addr.usdc, decimals: DEC, nowSec: NOW, sleep }),
    (err) => err.code === 'BATCH_NO_RECEIPTS' && err.partialHash === null,
  );
});

test('interrupted sequence — the receipts already mined come back with the error, with the tracking link', async () => {
  // Rejected at the 2nd send: only the approve was mined, no escrow yet.
  let sim = simWallet({ batch: false, failSendAt: 2 });
  let plan = filledPlan(SECOND);
  const args = (s, p) => ({ request: s.request, account: s.me.address, plan: p, escrowAddress: s.addr.escrow, tokenAddress: s.addr.usdc, decimals: DEC, nowSec: NOW, sleep });
  await assert.rejects(lockPlanFlow(args(sim, plan)), (err) => err.sent === 1 && err.total === 4 && err.receipts.length === 1
    && err.partialIds.length === 0 && err.partialHash === null && /User rejected/.test(err.message));
  // Rejected at the 4th send: the first two steps are locked; their tracking page is returned.
  sim = simWallet({ batch: false, failSendAt: 4 });
  plan = filledPlan(SECOND);
  let caught = null;
  await lockPlanFlow(args(sim, plan)).catch((e) => { caught = e; });
  assert.ok(caught);
  assert.equal(caught.sent, 3);
  assert.deepEqual(caught.partialIds, [300, 301]);
  const back = planFromHash(caught.partialHash);
  assert.deepEqual(back.steps.map((s) => ({ ...s })), [{ label: 'Fence', escrowId: 300 }, { label: 'Lawn', escrowId: 301 }]);
  assert.equal(sim.log.filter((m) => m === 'eth_sendTransaction').length, 4, 'nothing sent after the rejection');
  // Retries are bounded per call: retries + 1 sends at most, then the nonce error comes back.
  sim = simWallet({ batch: false, nonceErrors: 50 });
  plan = filledPlan(SECOND);
  const calls = buildLockCalls(plan, { escrowAddress: sim.addr.escrow, tokenAddress: sim.addr.usdc, decimals: DEC, nowSec: NOW });
  await assert.rejects(sendPlanCalls({ request: sim.request, account: sim.me.address, calls, sleep, retries: 2 }), (err) => /nonce too low/.test(err.message) && err.sent === 0);
  assert.equal(sim.log.filter((m) => m === 'eth_sendTransaction').length, 3);
  // Success path of the flow: one hash for the whole plan.
  sim = simWallet({ batch: false });
  plan = filledPlan(SECOND);
  const ok = await lockPlanFlow(args(sim, plan));
  assert.deepEqual([...ok.ids], [300, 301, 302]);
  assert.equal(planFromHash(ok.hash).steps.length, 3);
});

test('filling the whole form — every edit sends nothing; the lock click is the first and only wallet request path', async () => {
  const sim = simWallet({ batch: true });
  // The edits the form makes (PlanBuilder.jsx calls exactly these pure functions from its onChange handlers).
  let plan = { ...emptyPlan(), approver: SECOND };
  plan = { ...plan, name: 'Garden' };
  plan = addStep(addStep(plan));
  [['Fence', '0.2'], ['Lawn', '0.3'], ['Shed', '0.5']].forEach(([label, amount], i) => {
    plan = updateStep(updateStep(updateStep(plan, i, 'label', label), i, 'amount', amount), i, 'trade', ethers.Wallet.createRandom().address);
    validatePlan(plan, { decimals: DEC, nowSec: NOW });
  });
  assert.deepEqual(sim.log, [], 'typing and validating send nothing');
  // The click: lockPlanFlow, the function the hook's click handler calls.
  const out = await lockPlanFlow({ request: sim.request, account: sim.me.address, plan, escrowAddress: sim.addr.escrow, tokenAddress: sim.addr.usdc, decimals: DEC, nowSec: NOW, sleep });
  assert.equal(out.batched, true);
  assert.deepEqual(sim.log, ['eth_chainId', 'wallet_getCapabilities', 'wallet_sendCalls', 'wallet_getCallsStatus']);
  // In the React layer, the only wallet entry points are inside the click callbacks of the hook.
  const hook = read('apps', 'web', 'src', 'hooks', 'usePlanWallet.js');
  assert.equal((hook.match(/lockPlanFlow\(/g) ?? []).length, 1);
  assert.equal((hook.match(/approveStep\(/g) ?? []).length, 1);
  assert.match(hook, /const lockPlan = useCallback\(async \(plan\) => \{[\s\S]*?lockPlanFlow\(/);
  assert.match(hook, /const approve = useCallback\(async \(escrowId, proofHash = null\) => \{[\s\S]*?approveStep\(/);
  assert.doesNotMatch(hook, /eth_sendTransaction|wallet_sendCalls|eth_signTypedData/, 'no direct send in the hook');
});

test('new texts of the form and the visitor plan are English, never "DAO"', () => {
  const keys = Object.keys(COPY).filter((k) => k.startsWith('builder.') || k.startsWith('plan.yours.') || k === 'plan.timeline.deadlineOffScale');
  assert.ok(keys.length >= 30);
  for (const k of keys) {
    assert.doesNotMatch(COPY[k], /\bDAO\b/, k);
    assert.doesNotMatch(COPY[k], /\b(beneficiar|signer)/i, k);
    assert.doesNotMatch(COPY[k], /[àâçéèêëîïôûùüÿœ]/i, k);
  }
  for (const code of ['EMPTY_NAME', 'EMPTY_LABEL', 'INVALID_AMOUNT', 'ZERO_AMOUNT', 'TOO_MANY_DECIMALS', 'INVALID_ADDRESS', 'ZERO_ADDRESS', 'TRADE_IS_APPROVER', 'DEADLINE_IN_PAST', 'OVER_CAP']) {
    assert.ok(COPY[`builder.error.${code}`], code);
  }
});

test('no 0x address of 40 hex characters in the new web sources; apps/web/package.json declares no new dependency', () => {
  for (const f of ['logic/plan-builder.js', 'logic/plan-wallet.js', 'hooks/usePlanWallet.js', 'components/PlanBuilder.jsx', 'components/PlanScreen.jsx', 'logic/plan.js']) {
    assert.doesNotMatch(read('apps', 'web', 'src', ...f.split('/')), /0x[0-9a-fA-F]{40}/, f);
    assert.doesNotMatch(read('apps', 'web', 'src', ...f.split('/')), /https?:\/\//, f);
  }
  const pkg = JSON.parse(read('apps', 'web', 'package.json'));
  assert.deepEqual(Object.keys(pkg.dependencies ?? {}).sort(), ['@noble/curves', '@noble/hashes', '@xyflow/react', 'react', 'react-dom']);
  assert.deepEqual(Object.keys(pkg.devDependencies ?? {}).sort(), ['@vitejs/plugin-react', 'vite']);
});

test('no third party: the approval key of the tab signs, the homeowner wallet sends; without that key, nothing is sent', async () => {
  const { createApproverKey } = await import('../apps/web/src/logic/approver-key.js');
  const sim = simWallet({ batch: true });
  const key = createApproverKey();
  const plan = filledPlan(key.address);
  const calls = buildLockCalls(plan, { escrowAddress: sim.addr.escrow, tokenAddress: sim.addr.usdc, decimals: DEC, nowSec: NOW });
  const { receipts } = await sendPlanCalls({ request: sim.request, account: sim.me.address, calls, sleep });
  const [id] = escrowIdsFromReceipts(receipts, { escrowAddress: sim.addr.escrow });
  const keyFor = (address) => (address === key.address.toLowerCase() ? key : null);
  // Reloaded page: the key is gone, the homeowner is stopped before any signature or transaction.
  let before = sim.log.length;
  await assert.rejects(
    approveStep({ request: sim.request, account: sim.me.address, verifier: sim.addr.verifier, escrowId: id, sleep, approverKeyFor: () => null }),
    (err) => err.code === 'NOT_APPROVER',
  );
  assert.deepEqual(sim.log.slice(before), ['eth_chainId', 'eth_call']);
  // Same tab: the key signs in memory (no wallet signature request), the homeowner wallet sends submitProof.
  before = sim.log.length;
  const receipt = await approveStep({ request: sim.request, account: sim.me.address, verifier: sim.addr.verifier, escrowId: id, sleep, approverKeyFor: keyFor });
  assert.equal(receipt.status, '0x1');
  assert.deepEqual(sim.log.slice(before), ['eth_chainId', 'eth_call', 'eth_call', 'eth_sendTransaction', 'eth_getTransactionReceipt']);
  key.wipe();
});

test('the empty plan: the homeowner approves by default (one wallet); a third party is typed only when chosen', () => {
  const p = emptyPlan();
  assert.equal(p.approval, APPROVAL_SELF);
  assert.equal(approverTyped(p), false);
  assert.equal(approverTyped(setApproval(p, APPROVAL_THIRD)), true);
  const ok = { ...p, name: 'Kitchen', steps: [{ label: 'Cabinets', amount: '0.05', deadlineMinutes: 60, trade: ethers.Wallet.createRandom().address }] };
  assert.deepEqual(validatePlan(ok, { decimals: DEC, nowSec: NOW }).errors, []);
  assert.deepEqual(validatePlan(setApproval(ok, APPROVAL_THIRD), { decimals: DEC, nowSec: NOW }).errors.map((e) => e.code), ['INVALID_ADDRESS']);
});
