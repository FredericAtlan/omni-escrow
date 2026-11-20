// Cockpit, phase 2 (v3 redeploy): registries by deployment, 'Your wallet' runs read again on the contracts of their
// own deployment, payable lock (callbackFee) and credited payments (credits / withdrawCredit) encoded from the v3 ABI.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { ROOT } from './abi-utils.mjs';
import {
  deploymentRegistries, playTarget, registryOfRun, runDeployment, runStack, walletStacks,
} from '../apps/web/src/logic/deployment-registry.js';
import { lockValue, selectorOf, v3Calls } from '../apps/web/src/logic/abi-v3.js';
import { runRecord } from '../apps/web/src/logic/wallet-history.js';
import { walletRunAudit } from '../apps/web/src/logic/wallet-run-audit.js';
import { indexedEscrowId, shownEscrowId } from '../apps/web/src/logic/stacks.js';

const read = (...p) => readFileSync(join(ROOT, ...p), 'utf8');
const json = (...p) => JSON.parse(read(...p));
const A = (c) => `0x${c.repeat(40)}`;
const REG_V2 = { version: 'v2', daoEscrow: A('1'), proofVerifier: A('2'), usdc: A('9'), reactiveContract: A('3') };
const REG_V3 = { version: 'v3', daoEscrow: A('5'), proofVerifier: A('6'), usdc: A('9'), reactiveContract: A('7') };
const E1 = { daoEscrow: A('a'), proofVerifier: A('b'), usdc: A('9') };
const E4 = { daoEscrow: A('c'), proofVerifier: A('d'), usdc: A('9') };
const ME = A('e');
const lockEvent = (id) => ({ name: 'FundsLocked', escrowId: id, txHash: `0x${'4'.repeat(64)}`, blockTimestamp: 1_800_000_000, args: { dao: ME, amount: '10000' } });

test('registries: v2 live today; after the redeploy v3 live and v2 from the archive (required)', () => {
  const today = deploymentRegistries({ live: REG_V2, e1: E1, e4: E4 });
  assert.equal(today.live, 'v2');
  assert.equal(today.v3, null);
  assert.equal(playTarget(today, null).registry, REG_V2);
  assert.equal(playTarget(today, null).indexStack, null);
  const after = deploymentRegistries({ live: REG_V3, archivedV2: REG_V2, e1: E1, e4: E4 });
  assert.equal(after.live, 'v3');
  assert.deepEqual(playTarget(after, null), { deployment: 'v3', registry: REG_V3, stack: null, indexStack: 'v3' });
  assert.deepEqual(playTarget(after, 'e1'), { deployment: 'v2', registry: E1, stack: 'e1', indexStack: 'e1' }, 'E1 stays v2 (D2)');
  assert.throws(() => deploymentRegistries({ live: REG_V3, e1: E1, e4: E4 }), /archive\/testnet-v2\.json is required/);
  assert.throws(() => deploymentRegistries({ live: REG_V3, archivedV2: REG_V3, e1: E1, e4: E4 }), /must be v2/);
  assert.deepEqual(walletStacks(after), { main: REG_V2, e1: E1, e4: E4, v3: REG_V3 });
  // The repository since the v3 redeploy (20/11): testnet.json is v3, the v2 main registry is read from the archive.
  const repo = deploymentRegistries({ live: json('deployments', 'testnet.json'), archivedV2: json('deployments', 'archive', 'testnet-v2.json'), e1: E1, e4: E4 });
  assert.equal(repo.live, 'v3');
  assert.equal(repo.v2.main.version, 'v2');
});

test('a run is read on its own deployment, found from its subgraph ids (v3 ids carry the 3,000,000 offset)', () => {
  const regs = deploymentRegistries({ live: REG_V3, archivedV2: REG_V2, e1: E1, e4: E4 });
  const v2run = { escrowIds: ['159'] };
  const v3run = { escrowIds: [indexedEscrowId('5', 'v3')] };
  assert.equal(v3run.escrowIds[0], '3000005');
  assert.equal(shownEscrowId('3000005'), '5', 'shown as on its contract');
  assert.equal(runDeployment(v2run), 'v2');
  assert.equal(runDeployment(v3run), 'v3');
  assert.equal(runStack(v3run), 'v3');
  assert.equal(registryOfRun(regs, v2run), REG_V2);
  assert.equal(registryOfRun(regs, v3run), REG_V3);
  assert.equal(registryOfRun(regs, { stack: 'e1', escrowIds: ['1000004'] }), E1);
  // Before the redeploy, no v3 registry: a v3 id is never read on the v2 contracts.
  assert.equal(registryOfRun(deploymentRegistries({ live: REG_V2, e1: E1, e4: E4 }), v3run), null);
});

test('wallet history: each record says its deployment; the audit reads the contracts of that deployment only', () => {
  const v2 = runRecord({ scenarioId: 'S1', account: ME, escrowIds: ['159'], events: [lockEvent('159')], now: 1_800_000_000 });
  const v3 = runRecord({ scenarioId: 'S1', account: ME, escrowIds: ['3000005'], events: [lockEvent('3000005')], now: 1_800_000_000 });
  assert.equal(v2.deployment, 'v2');
  assert.equal(v3.deployment, 'v3');
  const stacks = walletStacks(deploymentRegistries({ live: REG_V3, archivedV2: REG_V2, e1: E1, e4: E4 }));
  const contract = (audit) => audit.who.find((w) => w.label === 'Escrow contract').address;
  assert.equal(contract(walletRunAudit({ ...v2, n: 1 }, stacks)), REG_V2.daoEscrow, 'v2 run: v2 contracts');
  assert.equal(contract(walletRunAudit({ ...v3, n: 1 }, stacks)), REG_V3.daoEscrow, 'v3 run: v3 contracts');
  assert.equal(walletRunAudit({ ...v3, n: 1 }, stacks).file.data.deployment, 'v3');
  // A caller still passing { main: <live registry> } (no archive): never the contracts of another deployment.
  assert.equal(walletRunAudit({ ...v2, n: 1 }, { main: REG_V3, e1: E1, e4: E4 }), null, 'v2 run, only v3 known: no audit');
  assert.equal(contract(walletRunAudit({ ...v3, n: 1 }, { main: REG_V3, e1: E1, e4: E4 })), REG_V3.daoEscrow);
  // Today (v2 live, registry without v3): unchanged behaviour.
  assert.equal(contract(walletRunAudit({ ...v2, n: 1 }, { main: REG_V2, e1: E1, e4: E4 })), REG_V2.daoEscrow);
});

test('v3 calls: selectors from the v3 ABI (keccak of the ABI signature), payable lock value', () => {
  const abi = json('deployments', 'abi', 'v3', 'DAOEscrow.json');
  const calls = v3Calls(abi);
  // Known 4-byte selectors (cast sig), recomputed here from the ABI.
  assert.equal(calls.callbackFee(), '0x91ff7865');
  assert.equal(calls.withdrawCredit(), '0xc36f3874');
  assert.equal(calls.credits(ME), `0xfe5ff468${'0'.repeat(24)}${'e'.repeat(40)}`);
  assert.throws(() => selectorOf(json('packages', 'contracts', 'abi', 'DAOEscrow.json'), 'withdrawCredit'), /missing from the ABI/,
    'the frozen ABI (v2 events) has no withdrawCredit');
  assert.equal(lockValue('v2', null), 0n, 'v2: lock not payable');
  assert.equal(lockValue('v3', 500_000_000_000_000n), 500_000_000_000_000n);
  assert.throws(() => lockValue('v3', null), /unreadable/);
});

test('wallet engine: locks carry the fee, ids carry the deployment offset, credit read on v3 only (source)', () => {
  const src = read('apps', 'web', 'src', 'hooks', 'useWalletRun.js');
  assert.equal([...src.matchAll(/'lock', \{ value: (await lockFee\(\)|fee) \}\)/g)].length, 3, 'lock, relock, E5 one by one');
  assert.match(src, /value: toHex\(fee\)/, 'E5 batch: fee on every call');
  assert.match(src, /indexedEscrowId\(id, indexStack\)/);
  assert.match(src, /if \(deployment !== 'v3' \|\| !closed/);
  assert.match(src, /send\(ESCROW, V3_CALLS\.withdrawCredit\(\), 'withdrawCredit'\)/);
  // Addresses only from the registries.
  for (const f of [['hooks', 'useWalletRun.js'], ['hooks', 'wallet-connection.jsx'], ['hooks', 'stack-contracts.js'],
    ['logic', 'deployment-registry.js'], ['logic', 'abi-v3.js']]) {
    assert.doesNotMatch(read('apps', 'web', 'src', ...f), /0x[0-9a-fA-F]{40}/, f.join('/'));
  }
  assert.doesNotMatch(read('apps', 'web', 'src', 'hooks', 'wallet-connection.jsx'), /deployments\/testnet\.json/);
});
