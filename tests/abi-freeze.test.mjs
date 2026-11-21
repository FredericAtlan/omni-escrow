// ABI drift test: deployments/abi/v3/<C>.json == abi field of out/<C>.sol/<C>.json; frozen v2 ABIs checked by content.
// `forge test` runs before `node --test` and produces the out/ artifacts.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const CONTRACTS = ['DAOEscrow', 'ProofVerifier'];

function frozenAbi(name) {
  return JSON.parse(readFileSync(join(ROOT, 'packages/contracts/abi', `${name}.json`), 'utf8'));
}

function builtAbi(name) {
  const p = join(ROOT, 'out', `${name}.sol`, `${name}.json`);
  assert.ok(existsSync(p), `missing forge artifact: ${p} (run forge test before node --test)`);
  const art = JSON.parse(readFileSync(p, 'utf8'));
  assert.ok(Array.isArray(art.abi), `abi field missing in ${p}`);
  return art.abi;
}

function canon(v) {
  if (Array.isArray(v)) return v.map(canon);
  if (v && typeof v === 'object') {
    const o = {};
    for (const k of Object.keys(v).sort()) o[k] = canon(v[k]);
    return o;
  }
  return v;
}

const canonList = (abi) => abi.map((e) => JSON.stringify(canon(e))).sort();

function sig(e) {
  const types = (e.inputs ?? []).map((i) => i.type).join(',');
  return `${e.type} ${e.name ?? ''}(${types})`;
}

const fnSigs = (abi) => abi.filter((e) => e.type === 'function').map(sig);
const mutating = (abi) =>
  abi
    .filter((e) => e.type === 'function' && e.stateMutability !== 'view' && e.stateMutability !== 'pure')
    .map((e) => e.name)
    .sort();

// Phase 2 (v3 redeploy, 20/11): the sources compile the v3 contracts. The drift check compares out/ with the ABIs of
// the v3 deployment (deployments/abi/v3, scripts/abi-v3.mjs); the frozen ABIs (packages/contracts/abi) stay the v2
// ones, read by the cockpit for the v2 runs and by the subgraph's v2 sources, and keep the content checks below.
const v3Abi = (name) => JSON.parse(readFileSync(join(ROOT, 'deployments/abi/v3', `${name}.json`), 'utf8'));
const eventKey = (e) => `${e.name}(${e.inputs.map((i) => `${i.type}${i.indexed ? ' indexed' : ''}`).join(',')})`;

for (const name of CONTRACTS) {
  test(`deployments/abi/v3/${name}.json identical to the ABI compiled in out/ (order ignored)`, () => {
    const frozen = v3Abi(name);
    const built = builtAbi(name);
    assert.ok(Array.isArray(frozen), 'frozen ABI: raw JSON array expected');
    const f = canonList(frozen);
    const b = canonList(built);
    const missing = b.filter((x) => !f.includes(x));
    const extra = f.filter((x) => !b.includes(x));
    assert.deepEqual({ missing, extra }, { missing: [], extra: [] }, `ABI drift for ${name}`);
    assert.equal(f.length, b.length);
  });
}

test('every v2 event of the frozen ABIs is still emitted, unchanged, by the v3 contracts', () => {
  for (const name of CONTRACTS) {
    const v3 = builtAbi(name).filter((e) => e.type === 'event').map(eventKey);
    for (const k of frozenAbi(name).filter((e) => e.type === 'event').map(eventKey)) assert.ok(v3.includes(k), `${name}: ${k}`);
  }
});

test('DAOEscrow.json contains the required Reactive entries', () => {
  const abi = frozenAbi('DAOEscrow');
  const fns = fnSigs(abi);
  for (const s of [
    'function pay(uint256)',
    'function coverDebt()',
    'function releaseFunds(address,uint256,bytes32)',
    'function callbackProxy()',
    'function reactiveRvmId()',
    'function withdrawGas(address,uint256)',
    'function lock(address,uint256,address,uint64)',
    'function refund(uint256)',
  ]) {
    assert.ok(fns.includes(s), `missing entry: ${s}`);
  }
  const recv = abi.find((e) => e.type === 'receive');
  assert.ok(recv, 'receive() missing');
  assert.equal(recv.stateMutability, 'payable');

  const ctor = abi.find((e) => e.type === 'constructor');
  assert.ok(ctor, 'constructor missing');
  assert.deepEqual(
    ctor.inputs.map((i) => i.name),
    ['verifier_', 'token_', 'callbackProxy_', 'reactiveContract_'],
  );
  assert.ok(ctor.inputs.every((i) => i.type === 'address'));

  for (const v of ['callbackProxy', 'reactiveRvmId']) {
    const e = abi.find((x) => x.type === 'function' && x.name === v);
    assert.equal(e.stateMutability, 'view');
    assert.deepEqual(e.outputs.map((o) => o.type), ['address']);
  }

  const events = abi.filter((e) => e.type === 'event').map((e) => e.name);
  for (const ev of ['FundsLocked', 'FundsReleased', 'FundsRefunded', 'EscrowTermsSet']) {
    assert.ok(events.includes(ev), `missing event: ${ev}`);
  }
});

test('state-changing functions: exact sets', () => {
  // v1: base surface + automatic refund, VERIFIED, fallback claim, extension, owner settings.
  assert.deepEqual(mutating(frozenAbi('DAOEscrow')), [
    'claimFallback',
    'coverDebt',
    'extendDeadline',
    'lock',
    'pay',
    'recordVerification',
    'refund',
    'refundExpired',
    'releaseFunds',
    'resyncTerms', // v2: re-announcement to the reactive contract after a missed event (parties only, minimum delay)
    'setFallbackDelay',
    'setGasAlertThreshold',
    'setMinLockAmount', // B13 (M7): owner-adjustable lock minimum within hard-coded bounds
    'withdrawGas',
  ]);
  assert.deepEqual(mutating(frozenAbi('ProofVerifier')), ['registerMilestone', 'submitProof']);
});

test('no owner-controlled signer designation function; ProofVerifier.escrow() present', () => {
  const pv = frozenAbi('ProofVerifier');
  assert.ok(fnSigs(pv).includes('function escrow()'));
  assert.ok(fnSigs(pv).includes('function registerMilestone(uint256,address)'));
  for (const name of CONTRACTS) {
    const names = frozenAbi(name).filter((e) => e.type === 'function').map((e) => e.name);
    for (const n of names) {
      assert.ok(!/^(set|change|update)Signer/i.test(n), `${name}.${n}: signer designation forbidden`);
      assert.ok(!/transferOwnership|setOwner/i.test(n), `${name}.${n}: unexpected owner transfer`);
    }
  }
  assert.ok(!pv.some((e) => e.type === 'function' && e.name === 'owner'), 'ProofVerifier must not have an owner');
});
