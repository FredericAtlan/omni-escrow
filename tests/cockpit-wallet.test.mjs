// "Try it with your wallet" — encoding checked against ethers and the frozen ABI (logic/wallet.js).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { ethers } from 'ethers';
import { ROOT } from './abi-utils.mjs';
import {
  calls, decodeUint, encodeSubmitProof, escrowIdFromReceipt, formatUnits, proofTypedData, REFUND_DEADLINE_S, SELECTORS,
} from '../apps/web/src/logic/wallet.js';
import { nextWalletAction, WALLET_SCRIPTS } from '../apps/web/src/logic/wallet-scripts.js';

const abi = (name) => JSON.parse(readFileSync(join(ROOT, 'packages', 'contracts', 'abi', `${name}.json`), 'utf8'));
const ESCROW = new ethers.utils.Interface(abi('DAOEscrow'));
const VERIFIER = new ethers.utils.Interface(abi('ProofVerifier'));
const ERC20 = new ethers.utils.Interface([
  'function approve(address,uint256)', 'function allowance(address,address) view returns (uint256)', 'function balanceOf(address) view returns (uint256)',
]);
const A = ethers.Wallet.createRandom();
const B = ethers.Wallet.createRandom().address;

test('selectors match keccak256 of each signature, and the frozen ABI', () => {
  for (const [sig, sel] of Object.entries(SELECTORS)) assert.equal(ethers.utils.id(sig).slice(2, 10), sel, sig);
  assert.ok(ESCROW.getFunction('lock(address,uint256,address,uint64)'));
  assert.ok(ESCROW.getFunction('escrowState(uint256)'));
  assert.ok(VERIFIER.getFunction('submitProof(uint256,bytes32,bytes)'));
});

test('calldata equals ethers encoding (static and dynamic arguments)', () => {
  assert.equal(calls.approve(B, 1_000_000n), ERC20.encodeFunctionData('approve', [B, 1_000_000]).toLowerCase());
  assert.equal(calls.allowance(A.address, B), ERC20.encodeFunctionData('allowance', [A.address, B]).toLowerCase());
  assert.equal(calls.lock(B, 1_000_000n, A.address, 1_900_000_000), ESCROW.encodeFunctionData('lock', [B, 1_000_000, A.address, 1_900_000_000]).toLowerCase());
  assert.equal(calls.escrowState(7), ESCROW.encodeFunctionData('escrowState', [7]).toLowerCase());
  const proof = ethers.utils.id('deliverable');
  const sig = `0x${'ab'.repeat(65)}`;
  assert.equal(encodeSubmitProof(7, proof, sig), VERIFIER.encodeFunctionData('submitProof', [7, proof, sig]).toLowerCase());
  assert.equal(decodeUint(ethers.utils.defaultAbiCoder.encode(['uint256'], [42])), 42n);
});

test('EIP-712 typed data gives the digest of ProofVerifier, and the wallet signature recovers the signer', async () => {
  const verifier = ethers.Wallet.createRandom().address;
  const proof = ethers.utils.id('deliverable');
  const td = proofTypedData(verifier, 3, proof);
  const { EIP712Domain, ...types } = td.types;
  assert.ok(EIP712Domain);
  // Same construction as ProofVerifier._digest: keccak256("\x19\x01" ‖ domainSeparator ‖ structHash).
  const domainSep = ethers.utils.keccak256(ethers.utils.defaultAbiCoder.encode(
    ['bytes32', 'bytes32', 'bytes32', 'uint256', 'address'],
    [ethers.utils.id('EIP712Domain(string name,string version,uint256 chainId,address verifyingContract)'),
      ethers.utils.id('OmniEscrowProofVerifier'), ethers.utils.id('1'), 11155111, verifier],
  ));
  const structHash = ethers.utils.keccak256(ethers.utils.defaultAbiCoder.encode(
    ['bytes32', 'uint256', 'bytes32'], [ethers.utils.id('Milestone(uint256 escrowId,bytes32 proofHash)'), 3, proof],
  ));
  const digest = ethers.utils.keccak256(ethers.utils.concat(['0x1901', domainSep, structHash]));
  assert.equal(ethers.utils._TypedDataEncoder.hash(td.domain, types, td.message), digest);
  const signature = await A._signTypedData(td.domain, types, td.message);
  assert.equal(ethers.utils.recoverAddress(digest, signature), A.address);
});

test('escrow id read from the lock receipt (FundsLocked: the only escrow event with 3 indexed arguments)', () => {
  const threeIndexed = ESCROW.fragments.filter((f) => f.type === 'event' && f.inputs.filter((i) => i.indexed).length === 3);
  assert.deepEqual(threeIndexed.map((f) => f.name), ['FundsLocked']);
  const escrow = ethers.Wallet.createRandom().address;
  const log = ESCROW.encodeEventLog(ESCROW.getEvent('FundsLocked'), [12, A.address, B, 1_000_000]);
  const receipt = { logs: [{ address: B, topics: log.topics }, { address: escrow.toLowerCase(), topics: log.topics, data: log.data }] };
  assert.equal(escrowIdFromReceipt(receipt, escrow, A.address), '12');
  assert.equal(escrowIdFromReceipt(receipt, escrow, B), null, 'another DAO');
});

test('steps follow the scenario script: S1 asks for a proof, S2 only waits for the CRON (deadline 60 s)', () => {
  const S1 = WALLET_SCRIPTS.S1;
  const base = { connected: true, chainOk: true, allowanceOk: false, escrowId: null };
  assert.equal(nextWalletAction(S1, { connected: false }), 'connect');
  assert.equal(nextWalletAction(S1, { ...base, chainOk: false }), 'switch');
  assert.equal(nextWalletAction(S1, base), 'approve');
  assert.equal(nextWalletAction(S1, { ...base, allowanceOk: true }), 'lock');
  assert.equal(nextWalletAction(S1, { ...base, escrowId: '3' }), 'sign');
  assert.equal(nextWalletAction(S1, { ...base, escrowId: '3', signature: '0x1' }), 'submit');
  assert.equal(nextWalletAction(S1, { ...base, escrowId: '3', signature: '0x1', submitted: true }), 'watch');
  assert.equal(nextWalletAction(WALLET_SCRIPTS.S2, { ...base, escrowId: '3' }), 'watch');
  assert.equal(WALLET_SCRIPTS.S2.deadlineS, REFUND_DEADLINE_S);
  assert.equal(REFUND_DEADLINE_S, 60);
  assert.equal(formatUnits(1_500_000n, 6, 'USDC'), '1.5 USDC');
});
