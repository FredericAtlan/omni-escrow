// Forged proof of scenarios S3 and E6 in mode 'Your wallet': a throwaway key, created in the browser for ONE
// signature, signs the milestone proof (same EIP-712 domain and type as ProofVerifier._digest and proofTypedData).
// Same behaviour as do_forged in scripts/live-scenarios.sh (`cast wallet new`, then third=""):
// - the key lives only in a local variable of forgeProofSignature, in memory: never returned, shown, stored (no
//   localStorage, sessionStorage, IndexedDB, URL) or logged, and wiped (zero-filled) once the signature is made;
// - it signs only the proof digest computed here from (verifier, escrowId, proofHash, chainId): no other message, no
//   transaction; it never holds funds. The visitor sends the forged proof from their own wallet, and ProofVerifier
//   must reject it (InvalidSignature: the signer is not the one the DAO designated).
// Libraries: @noble/curves (secp256k1) and @noble/hashes (keccak-256), only the two modules needed.
import { secp256k1 } from '@noble/curves/secp256k1.js';
import { keccak_256 } from '@noble/hashes/sha3.js';
import { encodeAddress, encodeBytes32, encodeUint, SEPOLIA_CHAIN_ID } from './wallet.js';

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

const DOMAIN_TYPEHASH = keccakText('EIP712Domain(string name,string version,uint256 chainId,address verifyingContract)');
const NAME_HASH = keccakText('OmniEscrowProofVerifier');
const VERSION_HASH = keccakText('1');
const MILESTONE_TYPEHASH = keccakText('Milestone(uint256 escrowId,bytes32 proofHash)');

/** EIP-712 digest of the milestone proof, exactly ProofVerifier._digest (and ProofVerifier.digest on chain). */
export function proofDigest(verifier, escrowId, proofHash, chainId = SEPOLIA_CHAIN_ID) {
  const domain = keccakWords([
    encodeBytes32(DOMAIN_TYPEHASH), encodeBytes32(NAME_HASH), encodeBytes32(VERSION_HASH), encodeUint(chainId), encodeAddress(verifier),
  ]);
  const struct = keccakWords([encodeBytes32(MILESTONE_TYPEHASH), encodeUint(escrowId), encodeBytes32(proofHash)]);
  const packed = new Uint8Array(66);
  packed.set([0x19, 0x01], 0);
  packed.set(domain, 2);
  packed.set(struct, 34);
  return bytesToHex(keccak_256(packed));
}

/** Ethereum address of an uncompressed public key (65 bytes, 0x04 prefix). */
function addressOf(publicKey) {
  return bytesToHex(keccak_256(publicKey.slice(1)).slice(12));
}

/**
 * Signs the proof of (verifier, escrowId, proofHash) with a throwaway key made for this call only, then wipes it.
 * Returns the 65-byte signature r ‖ s ‖ v (v = 27 or 28, low s, as ProofVerifier._recover expects) and the public
 * address of the throwaway signer (not a secret: it shows the proof was not signed by the designated signer).
 * @returns {{ signature: string, address: string }}
 */
export function forgeProofSignature({ verifier, escrowId, proofHash, chainId = SEPOLIA_CHAIN_ID }) {
  const digest = hexToBytes(proofDigest(verifier, escrowId, proofHash, chainId));
  let key = secp256k1.utils.randomSecretKey();
  try {
    // 'recovered' = recovery byte ‖ r ‖ s (low s by default).
    const raw = secp256k1.sign(digest, key, { prehash: false, format: 'recovered' });
    const signature = new Uint8Array(65);
    signature.set(raw.slice(1, 65), 0);
    signature[64] = 27 + raw[0];
    return Object.freeze({ signature: bytesToHex(signature), address: addressOf(secp256k1.getPublicKey(key, false)) });
  } finally {
    key.fill(0);
    key = null;
  }
}
