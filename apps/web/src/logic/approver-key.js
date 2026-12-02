// Who approves, for one 'Your wallet' run. On the deployed contracts (third version) `lock` refuses a Who approves equal
// to the wallet that locks (SignerIsPayer): the payer never approves its own payment. The visitor's wallet stays the
// Homeowner and the Trade; Who approves is a stand-in key made in this tab for the run:
// - the key lives only in the closure of createApproverKey, in memory: never returned, shown, stored (no localStorage,
//   sessionStorage, IndexedDB, URL) or logged; its public address is what the lock designates;
// - it signs only the milestone proof digest computed here from (verifier, escrowId, proofHash, chainId), the same
//   EIP-712 digest as ProofVerifier: no other message, no transaction; it never holds funds;
// - wipe() zero-fills it; the run wipes it when it restarts, when the account changes and when the screen closes. A run
//   whose key is gone (reload) cannot be approved any more: its deadline refunds the visitor, as for any escrow.
import { secp256k1 } from '@noble/curves/secp256k1.js';
import { keccak_256 } from '@noble/hashes/sha3.js';
import { proofDigest } from './throwaway-key.js';
import { SEPOLIA_CHAIN_ID } from './wallet.js';

function hexToBytes(hex) {
  const clean = hex.startsWith('0x') ? hex.slice(2) : hex;
  const out = new Uint8Array(clean.length / 2);
  for (let i = 0; i < out.length; i += 1) out[i] = Number.parseInt(clean.slice(i * 2, i * 2 + 2), 16);
  return out;
}

function bytesToHex(bytes) {
  return `0x${[...bytes].map((b) => b.toString(16).padStart(2, '0')).join('')}`;
}

/** Error thrown when the key of the run is gone (wiped, or another tab). */
export const APPROVER_KEY_GONE = 'APPROVER_KEY_GONE';

/**
 * A stand-in Who approves for one run: { address, signProof({ verifier, escrowId, proofHash, chainId }), wipe() }.
 * signProof returns the 65-byte signature r ‖ s ‖ v (v = 27 or 28, low s), as ProofVerifier._recover expects.
 */
export function createApproverKey() {
  let secret = secp256k1.utils.randomSecretKey();
  const address = bytesToHex(keccak_256(secp256k1.getPublicKey(secret, false).slice(1)).slice(12));
  return Object.freeze({
    address,
    signProof({ verifier, escrowId, proofHash, chainId = SEPOLIA_CHAIN_ID }) {
      if (!secret) throw Object.assign(new Error('The approval key of this run is gone'), { code: APPROVER_KEY_GONE });
      const raw = secp256k1.sign(hexToBytes(proofDigest(verifier, escrowId, proofHash, chainId)), secret, { prehash: false, format: 'recovered' });
      const signature = new Uint8Array(65);
      signature.set(raw.slice(1, 65), 0);
      signature[64] = 27 + raw[0];
      return bytesToHex(signature);
    },
    wipe() {
      if (secret) secret.fill(0);
      secret = null;
    },
  });
}

/** Address that signed a proof (ecrecover of the EIP-712 digest), lower case; null when it cannot be recovered. */
export function proofSigner({ verifier, escrowId, proofHash, signature, chainId = SEPOLIA_CHAIN_ID }) {
  try {
    const sig = hexToBytes(signature);
    if (sig.length !== 65 || (sig[64] !== 27 && sig[64] !== 28)) return null;
    const recovered = new Uint8Array(65);
    recovered[0] = sig[64] - 27;
    recovered.set(sig.slice(0, 64), 1);
    const pub = secp256k1.recoverPublicKey(recovered, hexToBytes(proofDigest(verifier, escrowId, proofHash, chainId)), { prehash: false });
    const full = secp256k1.Point.fromBytes(pub).toBytes(false);
    return bytesToHex(keccak_256(full.slice(1)).slice(12));
  } catch {
    return null;
  }
}
