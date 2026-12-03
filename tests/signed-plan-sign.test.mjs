import test from 'node:test';
import assert from 'node:assert/strict';
import { secp256k1 } from '@noble/curves/secp256k1.js';
import { keccak_256 } from '@noble/hashes/sha3.js';
import {
  ROLES, roleOf, agreementTypedData, agreementDigest, recoverSigner, signatureStatus,
} from '../apps/web/src/logic/signed-plan-sign.js';

const hex = (b) => `0x${[...b].map((x) => x.toString(16).padStart(2, '0')).join('')}`;
const unhex = (h) => Uint8Array.from(h.slice(2).match(/../g).map((x) => parseInt(x, 16)));
function makeKey() {
  const secret = secp256k1.utils.randomSecretKey();
  return { secret, address: hex(keccak_256(secp256k1.getPublicKey(secret, false).slice(1)).slice(12)) };
}
function sign(digest, key, vBase = 27) {
  const raw = secp256k1.sign(unhex(digest), key.secret, { prehash: false, format: 'recovered' });
  const out = new Uint8Array(65);
  out.set(raw.slice(1, 65), 0);
  out[64] = vBase + raw[0];
  return hex(out);
}

const keys = { homeowner: makeKey(), trade: makeKey(), approver: makeKey() };
const plan = {
  v: 1,
  chainId: 11155111,
  escrow: '0x' + '22'.repeat(20),
  name: 'Kitchen',
  homeowner: keys.homeowner.address,
  trade: keys.trade.address,
  approver: keys.approver.address,
  steps: [{ label: 'Cabinet', amount: '0.50', plannedMinutes: 30, finalMinutes: 60 }],
  penalty: { tranches: 2, percent: 5, everyMinutes: 10 },
  revision: 1,
  previous: null,
};
const HASH = '0x' + 'ab'.repeat(32);
const sigsFor = (hash) => {
  const d = agreementDigest(plan, hash);
  return { homeowner: sign(d, keys.homeowner), trade: sign(d, keys.trade), approver: sign(d, keys.approver) };
};

test('agreementTypedData has the imposed shape', () => {
  const td = agreementTypedData(plan, HASH);
  assert.equal(td.primaryType, 'PlanAgreement');
  assert.deepEqual(td.types.PlanAgreement.map((f) => f.name), ['name', 'homeowner', 'trade', 'approver', 'steps', 'revision', 'planHash']);
  assert.equal(td.types.PlanAgreement.length, 7);
  assert.equal(td.domain.verifyingContract, plan.escrow);
  assert.equal(td.domain.name, 'Omni-Escrow Signed Plan');
  assert.equal(td.message.planHash, HASH);
  assert.equal(td.message.steps, 1);
  assert.equal(td.message.revision, 1);
  assert.doesNotThrow(() => JSON.stringify(td));
});

test('agreementDigest is 32 bytes and sensitive to each bound field', () => {
  const d = agreementDigest(plan, HASH);
  assert.match(d, /^0x[0-9a-f]{64}$/);
  assert.notEqual(agreementDigest(plan, '0x' + 'cd'.repeat(32)), d);
  assert.notEqual(agreementDigest({ ...plan, name: 'Bath' }, HASH), d);
  assert.notEqual(agreementDigest({ ...plan, revision: 2 }, HASH), d);
  assert.notEqual(agreementDigest({ ...plan, chainId: 1 }, HASH), d);
  assert.notEqual(agreementDigest({ ...plan, escrow: '0x' + '33'.repeat(20) }, HASH), d);
});

test('recoverSigner finds the signer for v 27/28 and 0/1, and rejects bad input', () => {
  const d = agreementDigest(plan, HASH);
  const s27 = sign(d, keys.trade, 27);
  const s0 = sign(d, keys.trade, 0);
  assert.equal(recoverSigner(d, s27), keys.trade.address);
  assert.equal(recoverSigner(d, s0), keys.trade.address);
  assert.equal(recoverSigner(d, ''), null);
  assert.equal(recoverSigner(d, '0x12'), null);
  assert.equal(recoverSigner(d, s27.slice(0, 130) + '05'), null);
  assert.equal(recoverSigner('0x12', s27), null);
});

test('signatureStatus: all three valid', () => {
  const st = signatureStatus(plan, HASH, sigsFor(HASH));
  assert.deepEqual([st.homeowner, st.trade, st.approver], ['valid', 'valid', 'valid']);
  assert.equal(st.complete, true);
  assert.deepEqual([...st.missing], []);
});

test('signatureStatus: a signature under the wrong role is invalid', () => {
  const s = sigsFor(HASH);
  const st = signatureStatus(plan, HASH, { ...s, homeowner: s.trade });
  assert.equal(st.homeowner, 'invalid');
  assert.equal(st.trade, 'valid');
  assert.equal(st.complete, false);
  assert.deepEqual([...st.missing], ['homeowner']);
});

test('signatureStatus: signatures on another hash are invalid everywhere', () => {
  const st = signatureStatus(plan, HASH, sigsFor('0x' + 'cd'.repeat(32)));
  assert.deepEqual([st.homeowner, st.trade, st.approver], ['invalid', 'invalid', 'invalid']);
  assert.equal(st.complete, false);
});

test('signatureStatus: no signature at all', () => {
  for (const sigs of [{}, null, undefined]) {
    const st = signatureStatus(plan, HASH, sigs);
    assert.deepEqual([st.homeowner, st.trade, st.approver], ['missing', 'missing', 'missing']);
    assert.equal(st.complete, false);
    assert.deepEqual([...st.missing], [...ROLES]);
  }
});

test('roleOf recognises each role, case-insensitively', () => {
  for (const role of ROLES) {
    assert.equal(roleOf(plan, plan[role]), role);
    assert.equal(roleOf(plan, plan[role].toUpperCase().replace('0X', '0x')), role);
  }
  assert.equal(roleOf(plan, '0x' + '99'.repeat(20)), null);
  assert.equal(roleOf(plan, null), null);
});
