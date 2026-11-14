// "Paid on merge": pure proof functions (no network, no key in the code).
// ethers 5.8.0 is imported from node_modules (installed by `npm install`).
//
// Conventions (also documented in docs/DEMO.md):
// - proofHash = keccak256 of the UTF-8 bytes of the merge commit SHA string (40 lowercase hex characters).
// - digest = EIP-712 digest of ProofVerifier.sol, as read in the contract:
//     domain EIP712Domain(string name,string version,uint256 chainId,address verifyingContract)
//       with name = "OmniEscrowProofVerifier", version = "1";
//     type Milestone(uint256 escrowId,bytes32 proofHash).
//   The vector tests/fixtures/proof-digest-vector.json (computed by forge from ProofVerifier.digest) is the reference.
// - signature = raw ECDSA signature of the digest (r ‖ s ‖ v, 65 bytes, v ∈ {27, 28}, low s), the format expected
//   by ProofVerifier.submitProof.
import ethersModule from 'ethers';

// ethers 5 is a CommonJS module: the default import yields module.exports ({ ethers, utils, ... }).
export const ethers = ethersModule.ethers ?? ethersModule;
const { utils } = ethers;

export const EIP712_DOMAIN_NAME = 'OmniEscrowProofVerifier';
export const EIP712_DOMAIN_VERSION = '1';
export const MILESTONE_TYPES = Object.freeze({
  Milestone: Object.freeze([
    Object.freeze({ name: 'escrowId', type: 'uint256' }),
    Object.freeze({ name: 'proofHash', type: 'bytes32' }),
  ]),
});

const COMMIT_SHA_RE = /^[0-9a-f]{40}$/;
const BYTES32_RE = /^0x[0-9a-fA-F]{64}$/;

/** Normalizes a git commit SHA (40 hex) to lowercase; throws an explicit error otherwise. */
export function normalizeCommitSha(sha) {
  const value = typeof sha === 'string' ? sha.trim().toLowerCase() : '';
  if (!COMMIT_SHA_RE.test(value)) throw new TypeError('invalid commit SHA: 40 hexadecimal characters expected');
  return value;
}

/** proofHash (bytes32 hex) = keccak256 of the UTF-8 bytes of the merge commit SHA. */
export function proofHashFromCommit(sha) {
  return utils.keccak256(utils.toUtf8Bytes(normalizeCommitSha(sha)));
}

/** ProofVerifier EIP-712 domain for a given chain and verifier address. */
export function proofDomain({ chainId, verifyingContract }) {
  const id = Number(chainId);
  if (!Number.isSafeInteger(id) || id <= 0) throw new TypeError('invalid chainId');
  if (!utils.isAddress(String(verifyingContract ?? ''))) throw new TypeError('invalid verifyingContract');
  return {
    name: EIP712_DOMAIN_NAME,
    version: EIP712_DOMAIN_VERSION,
    chainId: id,
    verifyingContract: utils.getAddress(verifyingContract),
  };
}

/** EIP-712 digest (bytes32 hex), identical to ProofVerifier.digest(escrowId, proofHash). */
export function buildDigest({ chainId, verifyingContract, escrowId, proofHash }) {
  if (!BYTES32_RE.test(String(proofHash ?? ''))) throw new TypeError('invalid proofHash: bytes32 hex expected');
  let id;
  try {
    id = ethers.BigNumber.from(String(escrowId));
  } catch {
    throw new TypeError('invalid escrowId');
  }
  if (id.isNegative()) throw new TypeError('invalid escrowId');
  return utils._TypedDataEncoder.hash(proofDomain({ chainId, verifyingContract }), MILESTONE_TYPES, {
    escrowId: id,
    proofHash,
  });
}

/** 65-byte hex signature of the raw digest (no EIP-191 prefix) by the given ethers wallet. */
export function signDigest(wallet, digest) {
  if (!wallet || typeof wallet._signingKey !== 'function') throw new TypeError('ethers wallet (Wallet) expected');
  if (!BYTES32_RE.test(String(digest ?? ''))) throw new TypeError('invalid digest: bytes32 hex expected');
  return utils.joinSignature(wallet._signingKey().signDigest(digest));
}

/** Address that signed the digest (offline check). */
export function recoverSigner(digest, signature) {
  return utils.recoverAddress(digest, signature);
}
