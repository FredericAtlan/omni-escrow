// Your wallet mode, E1 (Reactive down) on its dedicated stack: addresses read from deployments/testnet-outage.json,
// ids offset on the subgraph side (1 000 000 + id), fallback path played by the visitor (recordVerification, delay,
// claimFallback), without the generic 'Claim fallback' button or the 'Reactive late' alert.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { ROOT } from './abi-utils.mjs';
import { indexedEscrowId, SCENARIO_STACKS, STACK_OFFSETS, stackContracts, stackOf } from '../apps/web/src/logic/stacks.js';
import { nextWalletAction, walletChecklist, WALLET_SCRIPTS } from '../apps/web/src/logic/wallet-scripts.js';
import { COPY } from '../apps/web/src/copy/en.js';

const read = (...p) => readFileSync(join(ROOT, ...p), 'utf8');
const DEPLOYMENTS = {
  main: JSON.parse(read('deployments', 'testnet.json')),
  e1: JSON.parse(read('deployments', 'testnet-outage.json')),
  e4: JSON.parse(read('deployments', 'testnet-dry.json')),
};

test('stacks: E1 and E4 on their dedicated stack, offsets identical to the subgraph manifest', () => {
  assert.deepEqual({ ...SCENARIO_STACKS }, { E1: 'e1', E4: 'e4' });
  assert.equal(stackOf('S1'), null);
  assert.equal(stackOf('toString'), null, 'no inherited key');
  const manifest = read('packages', 'subgraph', 'subgraph.yaml');
  for (const [stack, offset] of Object.entries(STACK_OFFSETS)) {
    assert.match(manifest, new RegExp(`data: ${stack}\\n {6}escrowIdOffset:\\n {8}type: BigInt\\n {8}data: "${offset}"`), stack);
    // Phase 2: the v3 offset is written in the registry only once it describes v3 (subgraph.stacks.v3).
    if (stack === 'v3' && DEPLOYMENTS.main.version !== 'v3') continue;
    assert.equal(DEPLOYMENTS.main.subgraph.stacks[stack].escrowIdOffset, offset, `${stack}: testnet.json`);
  }
  assert.deepEqual(Object.keys(STACK_OFFSETS), ['e1', 'e4', 'v3']);
  assert.equal(indexedEscrowId('1', 'e1'), '1000001');
  assert.equal(indexedEscrowId(2n, 'e4'), '2000002');
  assert.equal(indexedEscrowId('7'), '7');
  assert.equal(indexedEscrowId(null, 'e1'), null);
  assert.throws(() => indexedEscrowId('1', 'zz'));
});

test('stacks: addresses read from the deployment files, never those of the main stack', () => {
  const e1 = stackContracts(DEPLOYMENTS, 'e1');
  assert.equal(e1.escrow, DEPLOYMENTS.e1.daoEscrow);
  assert.equal(e1.verifier, DEPLOYMENTS.e1.proofVerifier);
  assert.equal(e1.reactive, DEPLOYMENTS.e1.reactiveContract);
  assert.equal(e1.offset, 1_000_000);
  assert.notEqual(e1.escrow, DEPLOYMENTS.main.daoEscrow);
  const main = stackContracts(DEPLOYMENTS, null);
  assert.equal(main.escrow, DEPLOYMENTS.main.daoEscrow);
  assert.equal(main.offset, 0);
  assert.equal(stackContracts(DEPLOYMENTS, 'e4').escrow, DEPLOYMENTS.e4.daoEscrow);
  // No address written in the cockpit code: they come from the deployment files.
  for (const f of ['logic/stacks.js', 'hooks/stack-contracts.js', 'hooks/useWalletRun.js']) {
    assert.doesNotMatch(read('apps', 'web', 'src', ...f.split('/')), /0x[0-9a-fA-F]{40}/, f);
  }
});

test('E1 script: proof, then fallback played by the visitor (record, delay, claim), ~7–9 min', () => {
  const E1 = WALLET_SCRIPTS.E1;
  assert.deepEqual([...E1.actions], ['approve', 'lock', 'sign', 'submit', 'record', 'delay', 'claim', 'watch']);
  assert.equal(E1.ownFallback, true);
  assert.equal(E1.deadlineS, 3600);
  assert.deepEqual([...E1.minutes], [7, 9]);
  assert.ok(Number(DEPLOYMENTS.e1.fallbackDelay) <= 300, 'fallback delay of the E1 stack: 5 min at most');
  for (const k of [E1.introKey, E1.watchKey, 'wallet.step.record', 'wallet.step.delay', 'wallet.step.claim',
    'wallet.outage.record', 'wallet.outage.delay', 'wallet.outage.delayUnknown']) assert.ok(COPY[k], k);
  const base = { connected: true, chainOk: true, allowanceOk: true, escrowId: '3', signature: '0x1', submitted: true };
  assert.equal(nextWalletAction(E1, base), 'record');
  assert.equal(nextWalletAction(E1, { ...base, recorded: true }), 'delay');
  assert.equal(nextWalletAction(E1, { ...base, recorded: true, claimReady: true }), 'claim');
  assert.equal(nextWalletAction(E1, { ...base, recorded: true, claimReady: true, claimed: true }), 'watch');
  // No record before the proof is submitted.
  assert.equal(nextWalletAction(E1, { ...base, submitted: false, signature: null, recorded: true }), 'sign');
  assert.deepEqual(walletChecklist(E1, { ...base, recorded: true }).map((c) => c.status),
    ['done', 'done', 'done', 'done', 'done', 'current', 'next', 'next']);
});

test('E1 engine and panel: record / claim buttons, generic fallback and late alert hidden, ids offset for the subgraph', () => {
  const hook = read('apps', 'web', 'src', 'hooks', 'useWalletRun.js');
  assert.match(hook, /calls\.recordVerification\(run\.escrowId\), 'recordVerification'/);
  assert.match(hook, /calls\.claimFallback\(run\.escrowId\), 'claimFallback'/);
  assert.match(hook, /script\?\.ownFallback \|\| \(dryRun && !run\.toppedUp\) \? \{ \.\.\.fallbackRaw, refund: false, claim: false \}/);
  assert.match(hook, /\.map\(\(id\) => indexedEscrowId\(id, indexStack\)\)/);
  assert.match(hook, /setSpender\(ESCROW\)/);
  const panel = read('apps', 'web', 'src', 'components', 'WalletPanel.jsx');
  assert.match(panel, /record: 'wallet\.step\.record', claim: 'wallet\.step\.claim'/);
  assert.match(panel, /stalled && !script\.ownFallback/);
  const conn = read('apps', 'web', 'src', 'hooks', 'wallet-connection.jsx');
  assert.match(conn, /calls\.allowance\(who, spender\)/);
});
