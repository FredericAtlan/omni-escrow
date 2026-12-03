// EIP-712 signatures of the signed plan: Homeowner, Trade and Who approves each sign the same typed data, which binds
// the plan hash. Pure logic: no React, no window, no network, no key handling (signing is done by the wallet).
// Same construction as proofDigest in throwaway-key.js, for another type.
import { secp256k1 } from '@noble/curves/secp256k1.js';
import { keccak_256 } from '@noble/hashes/sha3.js';
import { encodeAddress, encodeBytes32, encodeUint } from './wallet.js';

const enc = new TextEncoder();

function hexToBytes(hex) {
  const clean = hex.startsWith('0x') ? hex.slice(2) : hex;
  const out = new Uint8Array(clean.length / 2);
  for (let i = 0; i < out.length; i += 1) out[i] = Number.parseInt(clean.slice(i * 2, i * 2 + 2), 16);
  return out;
}

function bytesToHex(bytes) {
  return `0x${[...bytes].map((b) => b.toString(16).padStart(2, '0')).join('')}`;
}

const keccakText = (text) => bytesToHex(keccak_256(enc.encode(text)));
const keccakWords = (words) => keccak_256(hexToBytes(words.join('')));

const DOMAIN_TYPE = 'EIP712Domain(string name,string version,uint256 chainId,address verifyingContract)';
const AGREEMENT_TYPE = 'PlanAgreement(string name,address homeowner,address trade,address approver,uint256 steps,uint256 revision,bytes32 planHash)';
const DOMAIN_NAME = 'Omni-Escrow Signed Plan';
const DOMAIN_VERSION = '1';

export const ROLES = Object.freeze(['homeowner', 'trade', 'approver']);

const sameAddress = (a, b) => typeof a === 'string' && typeof b === 'string' && a.toLowerCase() === b.toLowerCase();

/** Role of this account in the plan ('homeowner' | 'trade' | 'approver'), or null. Case-insensitive. */
export function roleOf(plan, account) {
  if (!plan || typeof account !== 'string' || !account) return null;
  return ROLES.find((role) => sameAddress(plan[role], account)) ?? null;
}

/** Object passed as is to eth_signTypedData_v4 (after JSON.stringify). */
export function agreementTypedData(plan, hash) {
  return Object.freeze({
    types: Object.freeze({
      EIP712Domain: Object.freeze([
        Object.freeze({ name: 'name', type: 'string' }),
        Object.freeze({ name: 'version', type: 'string' }),
        Object.freeze({ name: 'chainId', type: 'uint256' }),
        Object.freeze({ name: 'verifyingContract', type: 'address' }),
      ]),
      PlanAgreement: Object.freeze([
        Object.freeze({ name: 'name', type: 'string' }),
        Object.freeze({ name: 'homeowner', type: 'address' }),
        Object.freeze({ name: 'trade', type: 'address' }),
        Object.freeze({ name: 'approver', type: 'address' }),
        Object.freeze({ name: 'steps', type: 'uint256' }),
        Object.freeze({ name: 'revision', type: 'uint256' }),
        Object.freeze({ name: 'planHash', type: 'bytes32' }),
      ]),
    }),
    primaryType: 'PlanAgreement',
    domain: Object.freeze({ name: DOMAIN_NAME, version: DOMAIN_VERSION, chainId: plan.chainId, verifyingContract: plan.escrow }),
    message: Object.freeze({
      name: plan.name,
      homeowner: plan.homeowner,
      trade: plan.trade,
      approver: plan.approver,
      steps: plan.steps.length,
      revision: plan.revision,
      planHash: hash,
    }),
  });
}

/** EIP-712 digest of agreementTypedData(plan, hash): '0x' + 64 hex. */
export function agreementDigest(plan, hash) {
  const { domain, message } = agreementTypedData(plan, hash);
  const domainSeparator = keccakWords([
    encodeBytes32(keccakText(DOMAIN_TYPE)), encodeBytes32(keccakText(domain.name)), encodeBytes32(keccakText(domain.version)),
    encodeUint(domain.chainId), encodeAddress(domain.verifyingContract),
  ]);
  const structHash = keccakWords([
    encodeBytes32(keccakText(AGREEMENT_TYPE)), encodeBytes32(keccakText(message.name)),
    encodeAddress(message.homeowner), encodeAddress(message.trade), encodeAddress(message.approver),
    encodeUint(message.steps), encodeUint(message.revision), encodeBytes32(message.planHash),
  ]);
  const packed = new Uint8Array(66);
  packed.set([0x19, 0x01], 0);
  packed.set(domainSeparator, 2);
  packed.set(structHash, 34);
  return bytesToHex(keccak_256(packed));
}

/** Lower-case address that produced this 65-byte signature on this digest; null if malformed or unrecoverable. */
export function recoverSigner(digest, signature) {
  try {
    if (typeof signature !== 'string' || !/^0x[0-9a-fA-F]{130}$/.test(signature)) return null;
    if (typeof digest !== 'string' || !/^0x[0-9a-fA-F]{64}$/.test(digest)) return null;
    const sig = hexToBytes(signature);
    const v = sig[64];
    if (v !== 0 && v !== 1 && v !== 27 && v !== 28) return null;
    const recovered = new Uint8Array(65);
    recovered[0] = v >= 27 ? v - 27 : v;
    recovered.set(sig.slice(0, 64), 1);
    const pub = secp256k1.recoverPublicKey(recovered, hexToBytes(digest), { prehash: false });
    const full = secp256k1.Point.fromBytes(pub).toBytes(false);
    return bytesToHex(keccak_256(full.slice(1)).slice(12));
  } catch {
    return null;
  }
}

/** Status of each role's signature on this plan and hash. */
export function signatureStatus(plan, hash, signatures) {
  const digest = agreementDigest(plan, hash);
  const status = {};
  for (const role of ROLES) {
    const signature = signatures?.[role];
    if (signature === undefined || signature === null || signature === '') status[role] = 'missing';
    else status[role] = sameAddress(recoverSigner(digest, signature), plan[role]) ? 'valid' : 'invalid';
  }
  const missing = ROLES.filter((role) => status[role] !== 'valid');
  return Object.freeze({ ...status, complete: missing.length === 0, missing: Object.freeze(missing) });
}
