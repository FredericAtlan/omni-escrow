#!/usr/bin/env node
// Generates packages/subgraph/networks.json (sepolia key) from environment variables.
// Run by the operator after the Sepolia deployment (docs/RUNBOOK.md, subgraph section).
// Variables (declared in config/sponsors.json, listed empty in config/env.example):
//   ESCROW_ADDR, ESCROW_START_BLOCK, PROOF_VERIFIER_ADDR, PROOF_VERIFIER_START_BLOCK
// Usage: node scripts/subgraph-networks.mjs [--out <file>]
// Output: exit code 0 and file written; exit code 1 and a message naming the missing or invalid variable.
import { readFileSync, writeFileSync, mkdirSync, realpathSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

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

export const REQUIRED_VARS = Object.freeze(
  Object.values(DATA_SOURCES).flatMap((d) => [d.address, d.startBlock]),
);

export class NetworksError extends Error {}

/** Builds the networks.json object from an environment; throws NetworksError naming the faulty variable. */
export function buildNetworks(env) {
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
  return { [NETWORK]: { ...out, ...buildStackSources() } };
}

function parseArgs(argv) {
  let out = DEFAULT_OUT;
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === '--out') {
      if (!argv[i + 1]) throw new NetworksError('--out expects a file path');
      out = resolve(argv[i + 1]);
      i += 1;
    } else {
      throw new NetworksError(`unknown option: ${argv[i]}`);
    }
  }
  return { out };
}

export function main(argv, env = process.env) {
  try {
    const { out } = parseArgs(argv);
    const networks = buildNetworks(env);
    mkdirSync(dirname(out), { recursive: true });
    writeFileSync(out, `${JSON.stringify(networks, null, 2)}\n`, 'utf8');
    process.stdout.write(`written: ${out}\n`);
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
