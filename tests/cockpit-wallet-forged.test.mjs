// Your wallet mode, S3 (forged proof) and E6 (fraud then valid proof): throwaway browser key, rejected
// attempt read from the visitor receipt, reason decoded by the error ABI, "attempt rejected" step ticked in
// Actual, expected final state distinct from the return of the funds (S3: CRON refund after the scenario).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { ethers } from 'ethers';
import { ROOT } from './abi-utils.mjs';
import {
  encodeSubmitProof, FORGED_REFUND_DEADLINE_S, forgedOutcome, fundsAfterScenario, PROOF_ERRORS, proofRevertReason,
  proofTypedData, replayProofReason, REVERT_GAS, RELEASE_DEADLINE_S, STATUS, waitReceipt, walletAttempts,
} from '../apps/web/src/logic/wallet.js';
import { forgeProofSignature, proofDigest } from '../apps/web/src/logic/throwaway-key.js';
import {
  durationLabel, nextWalletAction, walletChecklist, walletScriptFor, WALLET_SCRIPTS,
} from '../apps/web/src/logic/wallet-scripts.js';
import { buildRows, COMPARISON, LIVE_STATUS, observeSteps } from '../apps/web/src/logic/comparison.js';
import { liveObservations } from '../apps/web/src/logic/sources/live-source.js';
import { makeEvent } from '../apps/web/src/logic/sources/event.js';
import { stepViewRows } from '../apps/web/src/logic/scenario-view.js';
import { scenarioById, STEP_TYPES } from '../apps/web/src/logic/scenarios.js';
import { COPY } from '../apps/web/src/copy/en.js';

const read = (...p) => readFileSync(join(ROOT, ...p), 'utf8');
const VERIFIER_ABI = new ethers.utils.Interface(JSON.parse(read('packages', 'contracts', 'abi', 'ProofVerifier.json')));
const TESTNET = JSON.parse(read('deployments', 'testnet.json'));
const VERIFIER = TESTNET.proofVerifier;
// Half of the secp256k1 order (HALF_ORDER of ProofVerifier), written without a 0x + 64 hex literal (safeguard).
const HALF_ORDER = (2n ** 256n - 0x14551231950b75fc4402da1732fc9bebfn) / 2n;
const DESIGNATED = ethers.Wallet.createRandom();
const hash = (label) => ethers.utils.id(label);

/** Same checks as ProofVerifier._recover then submitProof: the error it would revert with, or null when accepted. */
function verifierCheck(digest, signature, designated) {
  const bytes = ethers.utils.arrayify(signature);
  if (bytes.length !== 65) return 'InvalidSignature';
  const s = BigInt(ethers.utils.hexlify(bytes.slice(32, 64)));
  const v = bytes[64];
  if (s > HALF_ORDER || (v !== 27 && v !== 28)) return 'InvalidSignature';
  const recovered = ethers.utils.recoverAddress(digest, signature);
  return recovered.toLowerCase() === designated.toLowerCase() ? null : 'InvalidSignature';
}

test('ProofVerifier errors: selectors identical to the frozen ABI', () => {
  for (const [selector, name] of Object.entries(PROOF_ERRORS)) {
    const fragment = Object.values(VERIFIER_ABI.errors).find((e) => e.name === name);
    assert.ok(fragment, name);
    assert.equal(VERIFIER_ABI.getSighash(fragment).slice(2), selector, name);
  }
  assert.equal(REVERT_GAS, Number(/^REVERT_GAS=(\d+)$/m.exec(read('scripts', 'live-scenarios.sh'))[1]), 'same limit as the test bench');
});

test('EIP-712 digest: identical to ProofVerifier.digest (forge vector) and to the typed data signed by the wallet', () => {
  const vector = JSON.parse(read('tests', 'fixtures', 'proof-digest-vector.json'));
  assert.equal(proofDigest(vector.verifyingContract, vector.escrowId, `0x${vector.proofHash}`, vector.chainId), `0x${vector.digest}`);
  const td = proofTypedData(VERIFIER, '42', hash('p'));
  const types = { Milestone: td.types.Milestone };
  assert.equal(proofDigest(VERIFIER, '42', hash('p')), ethers.utils._TypedDataEncoder.hash(td.domain, types, td.message));
});

test('forged proof: signature in the format expected by the contract, signed by a third party, rejected InvalidSignature', () => {
  const proofHash = hash('forged');
  const digest = proofDigest(VERIFIER, '7', proofHash);
  const forged = forgeProofSignature({ verifier: VERIFIER, escrowId: '7', proofHash });
  assert.deepEqual(Object.keys(forged).sort(), ['address', 'signature'], 'the key is never returned');
  assert.match(forged.signature, /^0x[0-9a-f]{130}$/);
  const bytes = ethers.utils.arrayify(forged.signature);
  assert.ok(bytes[64] === 27 || bytes[64] === 28);
  assert.ok(BigInt(ethers.utils.hexlify(bytes.slice(32, 64))) <= HALF_ORDER, 's bas');
  assert.equal(ethers.utils.recoverAddress(digest, forged.signature), ethers.utils.getAddress(forged.address));
  assert.notEqual(forged.address.toLowerCase(), DESIGNATED.address.toLowerCase());
  assert.equal(verifierCheck(digest, forged.signature, DESIGNATED.address), 'InvalidSignature');
  // Control: the same check accepts the signature of the designated signer.
  const real = ethers.utils.joinSignature(DESIGNATED._signingKey().signDigest(digest));
  assert.equal(verifierCheck(digest, real, DESIGNATED.address), null);
  // A new key on every call.
  assert.notEqual(forgeProofSignature({ verifier: VERIFIER, escrowId: '7', proofHash }).address, forged.address);
  // Calldata sent by the visitor = ethers encoding.
  assert.equal(encodeSubmitProof('7', proofHash, forged.signature),
    VERIFIER_ABI.encodeFunctionData('submitProof', [7, proofHash, forged.signature]).toLowerCase());
});

test('throwaway key: never stored, logged or sent (source reading), wiped after use', () => {
  const strip = (src) => src.replace(/\/\/.*$/gm, '').replace(/\/\*[\s\S]*?\*\//g, '');
  const mod = strip(read('apps', 'web', 'src', 'logic', 'throwaway-key.js'));
  const hook = strip(read('apps', 'web', 'src', 'hooks', 'useWalletRun.js'));
  for (const [name, src] of [['throwaway-key.js', mod], ['useWalletRun.js', hook]]) {
    for (const bad of [/localStorage/, /sessionStorage/, /indexedDB/i, /console\./, /\blocation\b/, /history\./, /postMessage/, /\bfetch\(/, /document\.cookie/]) {
      assert.doesNotMatch(src, bad, `${name}: ${bad}`);
    }
  }
  // The key: a local variable, wiped in finally, never exported or returned.
  assert.match(mod, /let key = secp256k1\.utils\.randomSecretKey\(\);/);
  assert.match(mod, /finally \{\s*key\.fill\(0\);\s*key = null;\s*\}/);
  assert.equal((mod.match(/\bkey\b/g) ?? []).length, 5, 'no other use of the key');
  assert.doesNotMatch(mod, /export (const|let) /, 'no exported module state');
  assert.doesNotMatch(mod, /^let |^var /m, 'no module state');
  // The hook only receives the signature; the key only signs the proof digest computed by the module.
  assert.match(hook, /const \{ signature \} = forgeProofSignature\(\{ verifier: VERIFIER, escrowId: run\.escrowId, proofHash \}\);/);
  assert.match(mod, /export function forgeProofSignature\(\{ verifier, escrowId, proofHash, chainId = SEPOLIA_CHAIN_ID \}\)/);
  // The attempt leaves from the visitor wallet, with an explicit gas limit and an accepted 0x0 receipt.
  assert.match(hook, /send\(VERIFIER, data, 'forgedProof', \{ gas: REVERT_GAS, allowRevert: true \}\)/);
});

test('rejection reason: wallet revert data decoded by the error ABI, eth_call replay', async () => {
  const sel = (name) => VERIFIER_ABI.getSighash(Object.values(VERIFIER_ABI.errors).find((e) => e.name === name));
  assert.equal(proofRevertReason({ code: 3, message: 'execution reverted', data: sel('InvalidSignature') }), 'InvalidSignature');
  assert.equal(proofRevertReason({ code: -32603, data: { originalError: { code: 3, data: sel('InvalidSignature') } } }), 'InvalidSignature');
  assert.equal(proofRevertReason({ error: { data: { data: VERIFIER_ABI.encodeErrorResult('ProofAfterDeadline', [3, 99]) } } }), 'ProofAfterDeadline');
  assert.equal(proofRevertReason({ message: `execution reverted (data="${sel('AlreadyVerified')}${'0'.repeat(63)}1")` }), 'AlreadyVerified');
  assert.equal(proofRevertReason({ message: 'execution reverted' }), null, 'hidden data: unknown reason');
  assert.equal(proofRevertReason({ data: '0xdeadbeef' }), null, 'error outside the ABI');
  assert.equal(proofRevertReason(null), null);
  const calls = [];
  const reverting = async (args) => { calls.push(args); throw { data: sel('InvalidSignature') }; };
  const tx = { from: DESIGNATED.address, to: VERIFIER, data: '0x' };
  assert.equal(await replayProofReason(reverting, tx), 'InvalidSignature');
  assert.deepEqual(calls[0], { method: 'eth_call', params: [tx, 'latest'] });
  assert.equal(await replayProofReason(async () => '0x', tx), null, 'no revert: no reason');
});

test('attempt receipt: 0x0 rejected (with reason), 0x1 accepted = alert; waitReceipt returns a 0x0 on request', async () => {
  const txh = hash('tx');
  const rejected = forgedOutcome({ status: '0x0', transactionHash: txh, blockNumber: '0x10' }, 'InvalidSignature');
  assert.deepEqual({ ...rejected }, { status: 'rejected', txHash: txh, blockNumber: '0x10', reason: 'InvalidSignature' });
  const accepted = forgedOutcome({ status: '0x1', transactionHash: txh }, 'InvalidSignature');
  assert.equal(accepted.status, 'accepted');
  assert.equal(accepted.reason, null);
  assert.equal(forgedOutcome(null, null), null);
  assert.deepEqual(walletAttempts('S3.forged', { ...accepted, timestamp: 5 }, 'ProofVerifier'), [], 'an acceptance ticks nothing');
  assert.deepEqual(walletAttempts(null, rejected, 'ProofVerifier'), []);
  const [a] = walletAttempts('S3.forged', { ...rejected, timestamp: 1000 }, 'ProofVerifier');
  assert.deepEqual({ ...a }, { step: 'S3.forged', contract: 'ProofVerifier', function: 'submitProof', reason: 'InvalidSignature', txHash: txh, timestamp: 1000 });
  const provider = { request: async () => ({ status: '0x0', transactionHash: txh }) };
  await assert.rejects(waitReceipt(provider, txh, { sleep: async () => {} }), /reverted/);
  assert.equal((await waitReceipt(provider, txh, { allowRevert: true })).status, '0x0');
});

test('S3 and E6 scripts: actions, deadlines, honest durations, rejected step of the catalog', () => {
  const S3 = walletScriptFor('S3');
  const E6 = walletScriptFor('E6');
  assert.deepEqual([...S3.actions], ['approve', 'lock', 'forge', 'watch']);
  assert.deepEqual([...E6.actions], ['approve', 'lock', 'forge', 'sign', 'submit', 'watch']);
  assert.equal(FORGED_REFUND_DEADLINE_S, 180);
  assert.equal(S3.deadlineS, 180);
  assert.equal(E6.deadlineS, RELEASE_DEADLINE_S);
  // S3: approve + lock ~1 min, deadline 3 min after the lock, CRON every ~2 min → 4 to 6 min. E6: 2 to 3 min.
  assert.equal(durationLabel(S3), '~4–6 min');
  assert.equal(durationLabel(E6), '~2–3 min');
  assert.ok(S3.minutes[0] >= 1 + S3.deadlineS / 60 && S3.minutes[1] >= 1 + S3.deadlineS / 60 + 2);
  for (const s of [S3, E6]) {
    const step = scenarioById(s.scenarioId).steps.find((x) => x.id === s.forgedStep);
    assert.equal(step.type, STEP_TYPES.REJECTED);
    assert.equal(step.reason, 'InvalidSignature');
    for (const key of [s.introKey, s.waitKey, s.watchKey]) assert.ok(COPY[key], key);
  }
  assert.equal(S3.endsBeforeClose, true);
  assert.equal(E6.endsBeforeClose, false);
  assert.equal(scenarioById('S3').endState, 'LOCKED');
  assert.equal(scenarioById('E6').endState, 'RELEASED');
  // The S1 / S2 scripts do not change.
  assert.equal(WALLET_SCRIPTS.S1.forgedStep, null);
  assert.equal(WALLET_SCRIPTS.S2.forgedStep, null);
  const base = { connected: true, chainOk: true, allowanceOk: true, escrowId: '9' };
  assert.equal(nextWalletAction(E6, base), 'forge');
  assert.equal(nextWalletAction(E6, { ...base, forged: { status: 'rejected' } }), 'sign');
  assert.equal(nextWalletAction(E6, { ...base, forged: { status: 'rejected' }, signature: '0x1' }), 'submit');
  assert.equal(nextWalletAction(S3, base), 'forge');
  assert.equal(nextWalletAction(S3, { ...base, forged: { status: 'rejected' } }), 'watch');
  assert.deepEqual(walletChecklist(S3, { ...base, forged: { status: 'rejected' } }).map((c) => c.status), ['done', 'done', 'done', 'current']);
  assert.equal(nextWalletAction(S3, { ...base, escrowId: null, forged: { status: 'rejected' } }), 'lock', 'an attempt without an escrow does not count');
});

test('texts: exact warning before sending, help on the throwaway key', () => {
  assert.equal(COPY['wallet.forge.warning'], 'Your wallet will warn that this transaction will fail: that is the point, the contract must reject it. It costs a little gas.');
  assert.match(COPY['help.wallet.forged'], /throwaway key created in your browser, never stored/);
  const panel = read('apps', 'web', 'src', 'components', 'WalletPanel.jsx');
  assert.match(panel, /\{step === 'forge' && \(\s*<div className="wallet-warn"/);
  assert.match(panel, /t\('wallet\.forged\.accepted'\)/);
  assert.match(read('apps', 'web', 'src', 'components', 'HelpButton.jsx'), /t\('help\.wallet\.forged'\)/);
});

// ---------- Expected vs Actual ----------
const ESCROW_ID = '41';
const lockEv = makeEvent({ name: 'FundsLocked', escrowId: ESCROW_ID, txHash: hash('lock'), blockTimestamp: 1000 });
const refundEv = makeEvent({ name: 'FundsRefunded', escrowId: ESCROW_ID, txHash: hash('refund'), blockTimestamp: 1300 });
const proofEv = makeEvent({ name: 'MilestoneVerified', escrowId: ESCROW_ID, txHash: hash('proof'), blockTimestamp: 1100 });
const releaseEv = makeEvent({ name: 'FundsReleased', escrowId: ESCROW_ID, txHash: hash('release'), blockTimestamp: 1200 });
const forgedTx = hash('forged-tx');
const attemptOf = (step, reason = 'InvalidSignature', timestamp = 1050) => walletAttempts(
  step, { ...forgedOutcome({ status: '0x0', transactionHash: forgedTx }, reason), timestamp }, 'ProofVerifier',
);
const rowsOf = (scenario, events, attempts, wallet = true) => buildRows(scenario, {
  mode: 'live', sim: null, live: liveObservations(scenario, events, { indexed: true, attempts }),
  liveStatus: LIVE_STATUS.RUNNING, expectedObservations: null, attemptsFromReceipts: wallet,
});
const statuses = (rows) => rows.map((r) => r.status);

test('S3 in Your wallet: the rejected step comes from the receipt (Matched, explorer link), even after the CRON refund', () => {
  const S3 = scenarioById('S3');
  // Before the attempt: pending (never "Not indexed" by itself).
  assert.deepEqual(statuses(rowsOf(S3, [lockEv], [])), [COMPARISON.MATCHED, COMPARISON.PENDING]);
  // Real run (no receipt) keeps its behaviour: "Not indexed".
  assert.deepEqual(statuses(rowsOf(S3, [lockEv], [], false)), [COMPARISON.MATCHED, COMPARISON.NOT_INDEXED]);
  const attempts = attemptOf('S3.forged');
  const rows = rowsOf(S3, [lockEv], attempts);
  assert.deepEqual(statuses(rows), [COMPARISON.MATCHED, COMPARISON.MATCHED]);
  assert.equal(rows[1].actualObs.txHash, forgedTx);
  assert.equal(rows[1].actualObs.reason, 'InvalidSignature');
  assert.equal(rows[1].actualObs.contract, 'ProofVerifier');
  const view = stepViewRows(rows, { mode: 'live' });
  assert.match(view[1].proof.url, new RegExp(`/tx/${forgedTx}$`));
  // The CRON refunds afterwards: the step reads the state at the time of the attempt (LOCKED), not the final state.
  const later = rowsOf(S3, [lockEv, refundEv], attempts);
  assert.deepEqual(statuses(later), [COMPARISON.MATCHED, COMPARISON.MATCHED]);
  assert.equal(later[1].actualObs.state, STATUS.LOCKED);
  // Reason hidden by the wallet: read like Real run (Not indexed · state unchanged), never Matched without a reason.
  assert.deepEqual(statuses(rowsOf(S3, [lockEv], attemptOf('S3.forged', null))), [COMPARISON.MATCHED, COMPARISON.NOT_INDEXED]);
  // Another reason: Diverged.
  assert.deepEqual(statuses(rowsOf(S3, [lockEv], attemptOf('S3.forged', 'ProofAfterDeadline'))), [COMPARISON.MATCHED, COMPARISON.DIVERGED]);
  // Final state of the funds, distinct from the expected end of the scenario.
  assert.equal(fundsAfterScenario(STATUS.LOCKED), 'held');
  assert.equal(fundsAfterScenario(STATUS.REFUNDED), 'refunded');
  assert.equal(fundsAfterScenario(STATUS.RELEASED), 'released');
  assert.equal(fundsAfterScenario(null), null);
});

test('E6 in Your wallet: lock, rejected attempt (receipt), proof, release → every step Matched', () => {
  const E6 = scenarioById('E6');
  const attempts = attemptOf('E6.forged');
  assert.deepEqual(statuses(rowsOf(E6, [lockEv], [])), [COMPARISON.MATCHED, COMPARISON.PENDING, COMPARISON.PENDING, COMPARISON.PENDING]);
  assert.deepEqual(statuses(rowsOf(E6, [lockEv], attempts)), [COMPARISON.MATCHED, COMPARISON.MATCHED, COMPARISON.PENDING, COMPARISON.PENDING]);
  const all = rowsOf(E6, [lockEv, proofEv, releaseEv], attempts);
  assert.deepEqual(statuses(all), Array(4).fill(COMPARISON.MATCHED));
  assert.equal(all[1].actualObs.state, STATUS.LOCKED);
  // observeSteps without an attempt: Real run unchanged (rejected false).
  const obs = observeSteps(E6.steps, [lockEv, proofEv].map((e) => ({ ...e, timestamp: e.blockTimestamp })), { confirmed: true });
  assert.equal(obs['E6.forged'].rejected, false);
  assert.equal(obs['E6.forged'].txHash, null);
});
