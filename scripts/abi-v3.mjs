#!/usr/bin/env node
// ABIs of the v3 deployment, for the subgraph's v3 sources and the cockpit: deployments/abi/v3/<Contract>.json, the
// `abi` field of the forge artifacts (out/<Contract>.sol/<Contract>.json, written by `forge build` or `forge test`).
// packages/contracts/abi/ (frozen ABIs, v2 events) is not touched: it changes only with the project owner's go-ahead.
// Run it again on the commit actually deployed in phase 2, before `graph codegen`.
// Usage: node scripts/abi-v3.mjs [--check]
//   --check: writes nothing; exit 1 if a file differs from the forge artifact (or is missing).
import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const SCRIPT_PATH = fileURLToPath(import.meta.url);
export const ROOT = resolve(dirname(SCRIPT_PATH), '..');
export const ABI_V3_DIR = join(ROOT, 'deployments', 'abi', 'v3');
/** Contracts whose v3 ABI the subgraph or the cockpit reads. */
export const CONTRACTS = Object.freeze(['DAOEscrow', 'ProofVerifier', 'StreamEscrow']);

export function artifactAbi(name, root = ROOT) {
  const p = join(root, 'out', `${name}.sol`, `${name}.json`);
  if (!existsSync(p)) throw new Error(`missing forge artifact: out/${name}.sol/${name}.json (run forge build first)`);
  const abi = JSON.parse(readFileSync(p, 'utf8')).abi;
  if (!Array.isArray(abi)) throw new Error(`abi field missing in out/${name}.sol/${name}.json`);
  return abi;
}

export const render = (abi) => `${JSON.stringify(abi, null, 2)}\n`;

export function main(argv) {
  const check = argv.includes('--check');
  const unknown = argv.filter((a) => a !== '--check');
  if (unknown.length) {
    process.stderr.write(`Error: unknown option: ${unknown[0]}\n`);
    return 1;
  }
  let drift = 0;
  try {
    for (const name of CONTRACTS) {
      const want = render(artifactAbi(name));
      const file = join(ABI_V3_DIR, `${name}.json`);
      const have = existsSync(file) ? readFileSync(file, 'utf8') : null;
      if (check) {
        if (have !== want) {
          drift += 1;
          process.stderr.write(`drift: deployments/abi/v3/${name}.json\n`);
        }
      } else if (have !== want) {
        mkdirSync(ABI_V3_DIR, { recursive: true });
        writeFileSync(file, want, 'utf8');
        process.stdout.write(`written: deployments/abi/v3/${name}.json\n`);
      }
    }
  } catch (err) {
    process.stderr.write(`Error: ${err.message}\n`);
    return 1;
  }
  if (check && drift === 0) process.stdout.write('deployments/abi/v3: identical to the forge artifacts\n');
  return drift ? 1 : 0;
}

function invokedDirectly() {
  if (!process.argv[1]) return false;
  try {
    return realpathSync(resolve(process.argv[1])) === realpathSync(SCRIPT_PATH);
  } catch {
    return false;
  }
}

if (invokedDirectly()) process.exitCode = main(process.argv.slice(2));
