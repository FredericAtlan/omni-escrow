#!/usr/bin/env node
// Generates packages/subgraph/networks.json (sepolia key): one subgraph version indexes the v2 and v3 deployments.
// Run by the operator after the Sepolia deployment (docs/RUNBOOK.md, subgraph section; phase 2:
// phase 2 redeploy runbook, step F).
// - v2 main stack (DAOEscrow, ProofVerifier): the four variables below when set (all four), otherwise the v2 registry:
//   deployments/archive/testnet-v2.json once archived (scripts/archive-v2-registry.mjs), else deployments/testnet.json
//   while it still describes v2. Variables (declared in config/sponsors.json, listed empty in config/env.example):
//   ESCROW_ADDR, ESCROW_START_BLOCK, PROOF_VERIFIER_ADDR, PROOF_VERIFIER_START_BLOCK
// - v2 dedicated stacks E1, E4: their own registries (STACKS).
// - v3 (DAOEscrowV3, ProofVerifierV3, StreamEscrowV3): deployments/testnet.json once it says "version": "v3".
//   Until then the v3 sources are PENDING: zero address, start block of the v2 main escrow (the index never scans
//   from block 0), and a warning on stderr. --require-v3 turns pending into an error (use it for the phase 2 deploy).
// Usage: node scripts/subgraph-networks.mjs [--out <file>] [--require-v3]
// Output: exit code 0 and file written; exit code 1 and a message naming the missing or invalid variable or field.
import { readFileSync, writeFileSync, mkdirSync, realpathSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { registryVersion } from '../packages/subgraph/shared/stacks.mjs';

const SCRIPT_PATH = fileURLToPath(import.meta.url);
export const ROOT = resolve(dirname(SCRIPT_PATH), '..');
export const DEFAULT_OUT = join(ROOT, 'packages', 'subgraph', 'networks.json');
export const NETWORK = 'sepolia';

/** Manifest data source → environment variables (address, start block). */
export const DATA_SOURCES = Object.freeze({
  DAOEscrow: Object.freeze({ address: 'ESCROW_ADDR', startBlock: 'ESCROW_START_BLOCK' }),
  ProofVerifier: Object.freeze({ address: 'PROOF_VERIFIER_ADDR', startBlock: 'PROOF_VERIFIER_START_BLOCK' }),
});

/**
 * Dedicated stacks (scenarios E1 and E4): same contracts, other addresses, read from their public deployment file
 * (deployments/*.json, written by scripts/deploy-testnet.sh). The manifest declares their <Contract><Stack> sources.
 */
export const STACKS = Object.freeze({
  E1: 'deployments/testnet-outage.json',
  E4: 'deployments/testnet-dry.json',
});

/** Sources of the dedicated stacks, from their deployment files; throws NetworksError naming the faulty file. */
export function buildStackSources(root = ROOT) {
  const out = {};
  for (const [stack, file] of Object.entries(STACKS)) {
    let dep;
    try {
      dep = JSON.parse(readFileSync(join(root, file), 'utf8'));
    } catch {
      throw new NetworksError(`unreadable stack file: ${file}`);
    }
    for (const [name, addrKey, blockKey] of [['DAOEscrow', 'daoEscrow', 'escrowStartBlock'], ['ProofVerifier', 'proofVerifier', 'proofVerifierStartBlock']]) {
      const address = String(dep[addrKey] ?? '');
      const startBlock = Number(dep[blockKey]);
      if (!/^0x[0-9a-fA-F]{40}$/.test(address)) throw new NetworksError(`${file}: invalid ${addrKey}`);
      if (!Number.isSafeInteger(startBlock) || startBlock < 0) throw new NetworksError(`${file}: invalid ${blockKey}`);
      out[`${name}${stack}`] = { address, startBlock };
    }
  }
  return out;
}

/** Registry of the live deployment (v2 today, v3 after phase 2) and archived copy of the v2 one. */
export const REGISTRY = 'deployments/testnet.json';
export const V2_ARCHIVE = 'deployments/archive/testnet-v2.json';
export const ZERO_ADDRESS = `0x${'0'.repeat(40)}`;
const ADDRESS = /^0x[0-9a-fA-F]{40}$/;

function readJson(root, file) {
  try {
    return JSON.parse(readFileSync(join(root, file), 'utf8'));
  } catch {
    return null;
  }
}

function source(dep, file, addrKey, blockKey) {
  const address = String(dep?.[addrKey] ?? '');
  const startBlock = Number(dep?.[blockKey]);
  if (!ADDRESS.test(address)) throw new NetworksError(`${file}: invalid ${addrKey}`);
  if (!Number.isSafeInteger(startBlock) || startBlock < 0) throw new NetworksError(`${file}: invalid ${blockKey}`);
  return { address, startBlock };
}

/** The v2 main registry and its file: the archive once written, else the live registry while it is still v2. */
export function v2Registry(root = ROOT) {
  const archived = readJson(root, V2_ARCHIVE);
  if (archived) {
    if (registryVersion(archived) !== 'v2') throw new NetworksError(`${V2_ARCHIVE}: "version" must be v2`);
    return { file: V2_ARCHIVE, dep: archived };
  }
  const live = readJson(root, REGISTRY);
  if (!live) throw new NetworksError(`unreadable registry: ${REGISTRY}`);
  if (registryVersion(live) !== 'v2') {
    throw new NetworksError(`${REGISTRY} is not v2 any more and ${V2_ARCHIVE} is missing: archive the v2 registry first`);
  }
  return { file: REGISTRY, dep: live };
}

/** v2 main sources from the v2 registry (no environment variable). */
export function buildV2MainSources(root = ROOT) {
  const { file, dep } = v2Registry(root);
  return {
    DAOEscrow: source(dep, file, 'daoEscrow', 'escrowStartBlock'),
    ProofVerifier: source(dep, file, 'proofVerifier', 'proofVerifierStartBlock'),
  };
}

/** Names of the v3 sources of the manifest. */
export const V3_SOURCES = Object.freeze(['DAOEscrowV3', 'ProofVerifierV3', 'StreamEscrowV3']);

/**
 * v3 sources from the live registry: { pending, sources }. Ready when deployments/testnet.json says "version": "v3"
 * (written by hand after deploy-testnet.sh, which does not write it): daoEscrow / escrowStartBlock, proofVerifier /
 * proofVerifierStartBlock, streams.streamEscrow / streams.streamEscrowStartBlock (or escrowStartBlock, a lower bound:
 * the stream stack is deployed after the main one). Pending otherwise: zero addresses, start block of the v2 main
 * escrow (pendingStartBlock).
 */
export function buildV3Sources(root = ROOT, { pendingStartBlock = 0 } = {}) {
  const dep = readJson(root, REGISTRY);
  if (!dep) throw new NetworksError(`unreadable registry: ${REGISTRY}`);
  if (registryVersion(dep) !== 'v3') {
    const placeholder = { address: ZERO_ADDRESS, startBlock: pendingStartBlock };
    return { pending: true, sources: Object.fromEntries(V3_SOURCES.map((n) => [n, { ...placeholder }])) };
  }
  const escrow = source(dep, REGISTRY, 'daoEscrow', 'escrowStartBlock');
  const streams = dep.streams ?? {};
  const streamBlock = streams.streamEscrowStartBlock ?? dep.escrowStartBlock;
  return {
    pending: false,
    sources: {
      DAOEscrowV3: escrow,
      ProofVerifierV3: source(dep, REGISTRY, 'proofVerifier', 'proofVerifierStartBlock'),
      StreamEscrowV3: source({ 'streams.streamEscrow': streams.streamEscrow, 'streams.streamEscrowStartBlock': streamBlock },
        REGISTRY, 'streams.streamEscrow', 'streams.streamEscrowStartBlock'),
    },
  };
}

export const REQUIRED_VARS = Object.freeze(
  Object.values(DATA_SOURCES).flatMap((d) => [d.address, d.startBlock]),
);

export class NetworksError extends Error {}

/** v2 main sources from the four environment variables; throws NetworksError naming the faulty variable. */
export function buildEnvSources(env) {
  const out = {};
  for (const [name, vars] of Object.entries(DATA_SOURCES)) {
    const address = (env[vars.address] ?? '').trim();
    if (address === '') throw new NetworksError(`missing environment variable: ${vars.address}`);
    if (!/^0x[0-9a-fA-F]{40}$/.test(address)) {
      throw new NetworksError(`invalid ${vars.address}: 0x address followed by 40 hexadecimal characters expected`);
    }
    const rawBlock = (env[vars.startBlock] ?? '').trim();
    if (rawBlock === '') throw new NetworksError(`missing environment variable: ${vars.startBlock}`);
    if (!/^(0|[1-9][0-9]*)$/.test(rawBlock) || !Number.isSafeInteger(Number(rawBlock))) {
      throw new NetworksError(`invalid ${vars.startBlock}: non-negative integer block number expected`);
    }
    out[name] = { address, startBlock: Number(rawBlock) };
  }
  return out;
}

/** True when none of the four variables is set: the v2 main stack is then read from the v2 registry. */
const noEnvSource = (env) => REQUIRED_VARS.every((v) => (env[v] ?? '').trim() === '');

/**
 * networks.json object: v2 main (variables, or the v2 registry when none is set), E1/E4, then v3 (registry or
 * pending). Returns { networks, pending }; throws NetworksError naming the faulty variable or field.
 */
export function buildAllNetworks(env, { root = ROOT, requireV3 = false } = {}) {
  const main = noEnvSource(env) ? buildV2MainSources(root) : buildEnvSources(env);
  const v3 = buildV3Sources(root, { pendingStartBlock: main.DAOEscrow.startBlock });
  if (v3.pending && requireV3) throw new NetworksError(`v3 sources pending: ${REGISTRY} does not say "version": "v3"`);
  return { networks: { [NETWORK]: { ...main, ...buildStackSources(root), ...v3.sources } }, pending: v3.pending };
}

/** Builds the networks.json object from an environment; throws NetworksError naming the faulty variable. */
export function buildNetworks(env, options = {}) {
  return buildAllNetworks(env, options).networks;
}

function parseArgs(argv) {
  let out = DEFAULT_OUT;
  let requireV3 = false;
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === '--require-v3') {
      requireV3 = true;
    } else if (argv[i] === '--out') {
      if (!argv[i + 1]) throw new NetworksError('--out expects a file path');
      out = resolve(argv[i + 1]);
      i += 1;
    } else {
      throw new NetworksError(`unknown option: ${argv[i]}`);
    }
  }
  return { out, requireV3 };
}

export function main(argv, env = process.env) {
  try {
    const { out, requireV3 } = parseArgs(argv);
    const { networks, pending } = buildAllNetworks(env, { requireV3 });
    mkdirSync(dirname(out), { recursive: true });
    writeFileSync(out, `${JSON.stringify(networks, null, 2)}\n`, 'utf8');
    process.stdout.write(`written: ${out}\n`);
    if (pending) process.stderr.write(`v3 sources pending (${V3_SOURCES.join(', ')}): zero address until ${REGISTRY} says "version": "v3"\n`);
    return 0;
  } catch (err) {
    process.stderr.write(`Error: ${err.message}\n`);
    return 1;
  }
}

function invokedDirectly() {
  if (!process.argv[1]) return false;
  try {
    return realpathSync(resolve(process.argv[1])) === realpathSync(SCRIPT_PATH);
  } catch {
    return false;
  }
}

if (invokedDirectly()) {
  process.exitCode = main(process.argv.slice(2));
}
