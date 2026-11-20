// Calls added by the v3 contracts, encoded from the v3 ABI passed in (deployments/abi/v3/DAOEscrow.json): the
// selector is the keccak-256 of the signature derived from the ABI entry, never a constant copied by hand.
// Pure module (node --test); the app injects the ABI through logic/abi.js.
//   callbackFee()      lock() is payable in v3 and requires exactly this fee as value (CallbackFeeMismatch otherwise);
//   credits(address)   payment the token refused to push, credited instead (EscrowPaymentCredited);
//   withdrawCredit()   sends the caller's whole credit to the caller (EscrowCreditWithdrawn).
import { keccak_256 } from '@noble/hashes/sha3.js';
import { encodeAddress } from './wallet.js';

const hex = (bytes) => [...bytes].map((b) => b.toString(16).padStart(2, '0')).join('');

/** 'name(type,…)' of a function of the ABI, or null when absent. */
export function functionSignature(abi, name) {
  if (!Array.isArray(abi)) throw new TypeError('ABI expected: raw JSON array');
  const entry = abi.find((e) => e && e.type === 'function' && e.name === name);
  return entry ? `${entry.name}(${(entry.inputs || []).map((i) => i.type).join(',')})` : null;
}

/** 4-byte selector (8 hex, no 0x) of a function of the ABI; throws when the ABI does not have it. */
export function selectorOf(abi, name) {
  const sig = functionSignature(abi, name);
  if (!sig) throw new Error(`function missing from the ABI: ${name}`);
  return hex(keccak_256(new TextEncoder().encode(sig))).slice(0, 8);
}

/** Calldata builders of the v3 additions, from the v3 DAOEscrow ABI. */
export function v3Calls(abi) {
  const fee = `0x${selectorOf(abi, 'callbackFee')}`;
  const credits = selectorOf(abi, 'credits');
  const withdraw = `0x${selectorOf(abi, 'withdrawCredit')}`;
  return Object.freeze({
    callbackFee: () => fee,
    credits: (account) => `0x${credits}${encodeAddress(account)}`,
    withdrawCredit: () => withdraw,
  });
}

/**
 * Value a lock sends: the callback fee on v3 (read from the contract), 0 on v2 (lock not payable). A v3 fee that could
 * not be read stops the lock rather than sending one that reverts.
 */
export function lockValue(deployment, fee) {
  if (deployment !== 'v3') return 0n;
  if (typeof fee !== 'bigint' || fee < 0n) throw new Error('callbackFee() unreadable: lock not sent');
  return fee;
}
