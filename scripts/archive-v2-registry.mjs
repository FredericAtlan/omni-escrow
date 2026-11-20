#!/usr/bin/env node
// Archives the v2 registry before the v3 redeploy (phase 2 redeploy runbook, steps 0.1 and 0.2):
//   deployments/testnet.json            → deployments/archive/testnet-v2.json (whole file: proofs, liveScenarios…)
//   packages/contracts/abi/<C>.json @ref → deployments/archive/abi-v2/<C>.json (ABI of the commit proven deployed)
// The live registry is never moved nor changed: deploy-testnet.sh rewrites it afterwards. Read by the subgraph
// networks script (v2 sources) and by the cockpit (runs of the v2 deployment).
// Dry run by default (prints the plan). Usage:
//   node scripts/archive-v2-registry.mjs [--abi-ref <git ref>] [--write]
// Exit 1, nothing written, if the live registry is not v2, if an archive already exists with other content, or if
// the ABI ref cannot be read.
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { registryVersion } from '../packages/subgraph/shared/stacks.mjs';

const SCRIPT_PATH = fileURLToPath(import.meta.url);
export const ROOT = resolve(dirname(SCRIPT_PATH), '..');
export const LIVE = 'deployments/testnet.json';
export const ARCHIVE = 'deployments/archive/testnet-v2.json';
export const ABI_DIR = 'deployments/archive/abi-v2';
export const ABI_CONTRACTS = Object.freeze(['DAOEscrow', 'ProofVerifier']);

export class ArchiveError extends Error {}

/** Files to write ({ path, content }), from the live registry and the ABIs at `abiRef` (null: no ABI). */
export function archivePlan({ root = ROOT, abiRef = null, gitShow = defaultGitShow } = {}) {
  const live = readFileSync(join(root, LIVE), 'utf8');
  let dep;
  try {
    dep = JSON.parse(live);
  } catch {
    throw new ArchiveError(`${LIVE}: invalid JSON`);
  }
  if (registryVersion(dep) !== 'v2') throw new ArchiveError(`${LIVE} says "version": "${dep.version}", not v2: nothing to archive`);
  const files = [{ path: ARCHIVE, content: live }];
  if (abiRef) {
    for (const c of ABI_CONTRACTS) {
      const content = gitShow(root, `${abiRef}:packages/contracts/abi/${c}.json`);
      if (!Array.isArray(JSON.parse(content))) throw new ArchiveError(`${c}.json at ${abiRef}: ABI array expected`);
      files.push({ path: `${ABI_DIR}/${c}.json`, content });
    }
  }
  for (const f of files) {
    const p = join(root, f.path);
    if (existsSync(p) && readFileSync(p, 'utf8') !== f.content) throw new ArchiveError(`${f.path} exists with other content: not overwritten`);
  }
  return files;
}

function defaultGitShow(root, spec) {
  try {
    return execFileSync('git', ['show', spec], { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  } catch {
    throw new ArchiveError(`git show ${spec}: unreadable`);
  }
}

export function main(argv, { root = ROOT, out = process.stdout, err = process.stderr } = {}) {
  let abiRef = null;
  let write = false;
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === '--write') write = true;
    else if (argv[i] === '--abi-ref' && argv[i + 1]) { abiRef = argv[i + 1]; i += 1; }
    else { err.write(`Error: unknown option: ${argv[i]}\n`); return 1; }
  }
  try {
    const files = archivePlan({ root, abiRef });
    for (const f of files) {
      const p = join(root, f.path);
      if (!write) { out.write(`would write: ${f.path}\n`); continue; }
      if (existsSync(p)) { out.write(`unchanged: ${f.path}\n`); continue; }
      mkdirSync(dirname(p), { recursive: true });
      writeFileSync(p, f.content, 'utf8');
      out.write(`written: ${f.path}\n`);
    }
    if (!abiRef) out.write('no --abi-ref: the v2 ABIs are not archived (give the commit proven deployed, §0.4)\n');
    if (!write) out.write('dry run: nothing written (--write to write)\n');
    return 0;
  } catch (e) {
    err.write(`Error: ${e.message}\n`);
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

if (invokedDirectly()) process.exitCode = main(process.argv.slice(2));
