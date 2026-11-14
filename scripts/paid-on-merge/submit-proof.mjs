#!/usr/bin/env node
// "Paid on merge": computes the proof of a merge commit, signs it and (with --live only) sends it to
// ProofVerifier.submitProof. No sensitive value in the code: everything comes from the environment.
//
//   node scripts/paid-on-merge/submit-proof.mjs [--dry-run|--live] [--chain-id <n>]
//
// Variables (named here, never a value in the repository):
//   PROOF_SIGNER_PRIVATE_KEY  key of the signer designated by the DAO (GitHub secret); optional with --dry-run
//   RPC_URL                   RPC endpoint of the ProofVerifier chain; --live only
//   PROOF_VERIFIER_ADDRESS    ProofVerifier address
//   ESCROW_ID                 escrow whose milestone is proven by the merge
//   MERGE_COMMIT_SHA          merge commit SHA (github.event.pull_request.merge_commit_sha)
//
// --dry-run (default): no network. Prints proofHash, digest and, if the key is provided, the signature.
//   The digest chainId comes from --chain-id (31337 by default: local anvil/forge chain, the test vector context).
// --live: reads the chainId from RPC_URL, checks that ProofVerifier.digest and signerOf match, then sends
//   submitProof. Run by the operator or by the .github/workflows/paid-on-merge.yml workflow once enabled.
import { readFileSync, realpathSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildDigest, ethers, normalizeCommitSha, proofHashFromCommit, signDigest } from './proof.mjs';

export const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
export const ABI_PATH = join(ROOT, 'packages', 'contracts', 'abi', 'ProofVerifier.json');
export const DRY_RUN_DEFAULT_CHAIN_ID = 31337;
export const VARS = Object.freeze({
  key: 'PROOF_SIGNER_PRIVATE_KEY',
  rpc: 'RPC_URL',
  verifier: 'PROOF_VERIFIER_ADDRESS',
  escrowId: 'ESCROW_ID',
  sha: 'MERGE_COMMIT_SHA',
});
export const REQUIRED = Object.freeze({
  'dry-run': Object.freeze([VARS.verifier, VARS.escrowId, VARS.sha]),
  live: Object.freeze([VARS.key, VARS.rpc, VARS.verifier, VARS.escrowId, VARS.sha]),
});

export class SubmitProofError extends Error {
  constructor(message) {
    super(message);
    this.name = 'SubmitProofError';
  }
}

const PRIVATE_KEY_RE = /^(0x)?[0-9a-fA-F]{64}$/;
const ESCROW_ID_RE = /^\d+$/;

export function parseArgs(argv) {
  const opts = { mode: 'dry-run', chainId: DRY_RUN_DEFAULT_CHAIN_ID };
  let seenMode = null;
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '--dry-run' || a === '--live') {
      const mode = a.slice(2);
      if (seenMode && seenMode !== mode) throw new SubmitProofError('--dry-run and --live are mutually exclusive');
      seenMode = mode;
      opts.mode = mode;
    } else if (a === '--chain-id') {
      const v = argv[++i];
      if (!v || !/^\d+$/.test(v) || Number(v) <= 0) throw new SubmitProofError('--chain-id requires a positive integer');
      opts.chainId = Number(v);
    } else {
      throw new SubmitProofError(`unknown argument: ${a}`);
    }
  }
  return opts;
}

function present(env, name) {
  return typeof env[name] === 'string' && env[name].trim() !== '';
}

/** Names of the required variables that are missing or empty for this mode. */
export function missingVars(env, mode) {
  return REQUIRED[mode].filter((name) => !present(env, name));
}

/** Frozen ProofVerifier ABI read from its file (single source), checking the functions used. */
export function readProofVerifierAbi(path = ABI_PATH) {
  const abi = JSON.parse(readFileSync(path, 'utf8'));
  if (!Array.isArray(abi)) throw new SubmitProofError(`${path}: ABI array expected`);
  const iface = new ethers.utils.Interface(abi);
  for (const sig of ['submitProof(uint256,bytes32,bytes)', 'digest(uint256,bytes32)', 'signerOf(uint256)']) {
    try {
      iface.getFunction(sig);
    } catch {
      throw new SubmitProofError(`frozen ABI without ${sig}`);
    }
  }
  return abi;
}

function readInputs(env) {
  const verifier = env[VARS.verifier].trim();
  if (!ethers.utils.isAddress(verifier)) throw new SubmitProofError(`invalid ${VARS.verifier}: address expected`);
  const escrowId = env[VARS.escrowId].trim();
  if (!ESCROW_ID_RE.test(escrowId)) throw new SubmitProofError(`invalid ${VARS.escrowId}: integer expected`);
  let commitSha;
  try {
    commitSha = normalizeCommitSha(env[VARS.sha]);
  } catch {
    throw new SubmitProofError(`invalid ${VARS.sha}: 40 hexadecimal characters expected`);
  }
  return { verifier: ethers.utils.getAddress(verifier), escrowId, commitSha };
}

/** Signer wallet; the key value never appears in any message. */
function signerWallet(env, provider) {
  const raw = env[VARS.key].trim();
  if (!PRIVATE_KEY_RE.test(raw)) throw new SubmitProofError(`invalid ${VARS.key} (value not shown)`);
  return provider ? new ethers.Wallet(raw, provider) : new ethers.Wallet(raw);
}

function defaultProviderFactory(url) {
  return new ethers.providers.JsonRpcProvider(url);
}

/**
 * Runs one pass. Returns the result (and writes it through log); throws SubmitProofError on failure.
 * deps.providerFactory(url) is only called with --live.
 */
export async function run(argv, env = process.env, deps = {}) {
  const log = deps.log ?? ((line) => process.stdout.write(`${line}\n`));
  const providerFactory = deps.providerFactory ?? defaultProviderFactory;
  const opts = parseArgs(argv);
  const missing = missingVars(env, opts.mode);
  if (missing.length > 0) {
    throw new SubmitProofError(`missing environment variable(s) for --${opts.mode}: ${missing.join(', ')}`);
  }
  const { verifier, escrowId, commitSha } = readInputs(env);
  const proofHash = proofHashFromCommit(commitSha);

  if (opts.mode === 'dry-run') {
    const digest = buildDigest({ chainId: opts.chainId, verifyingContract: verifier, escrowId, proofHash });
    let signer = null;
    let signature = null;
    if (present(env, VARS.key)) {
      const wallet = signerWallet(env, null);
      signer = wallet.address;
      signature = signDigest(wallet, digest);
    }
    const result = { mode: 'dry-run', network: false, chainId: opts.chainId, verifier, escrowId, commitSha, proofHash, digest, signer, signature };
    log(JSON.stringify(result, null, 2));
    if (!signature) log(`(signature not computed: ${VARS.key} missing)`);
    return result;
  }

  const abi = readProofVerifierAbi(deps.abiPath ?? ABI_PATH);
  const provider = providerFactory(env[VARS.rpc].trim());
  const wallet = signerWallet(env, provider);
  const network = await provider.getNetwork();
  const chainId = Number(network.chainId);
  const digest = buildDigest({ chainId, verifyingContract: verifier, escrowId, proofHash });
  const contract = new ethers.Contract(verifier, abi, wallet);
  const onchainDigest = await contract.digest(escrowId, proofHash);
  if (String(onchainDigest).toLowerCase() !== digest.toLowerCase()) {
    throw new SubmitProofError('local digest differs from ProofVerifier.digest: wrong chain or verifier address');
  }
  const designated = await contract.signerOf(escrowId);
  if (String(designated).toLowerCase() !== wallet.address.toLowerCase()) {
    throw new SubmitProofError(`the provided key is not the designated signer of escrow #${escrowId}`);
  }
  const signature = signDigest(wallet, digest);
  const tx = await contract.submitProof(escrowId, proofHash, signature);
  const receipt = await tx.wait();
  const result = { mode: 'live', network: true, chainId, verifier, escrowId, commitSha, proofHash, digest, signer: wallet.address, signature, txHash: tx.hash, status: receipt?.status ?? null };
  log(JSON.stringify(result, null, 2));
  return result;
}

export async function main(argv) {
  try {
    await run(argv);
    return 0;
  } catch (err) {
    process.stderr.write(`Error: ${err instanceof SubmitProofError ? err.message : err?.message ?? String(err)}\n`);
    return 1;
  }
}

function isMainModule() {
  if (!process.argv[1]) return false;
  try {
    return realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
}

if (isMainModule()) process.exitCode = await main(process.argv.slice(2));
