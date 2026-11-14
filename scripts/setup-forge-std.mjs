#!/usr/bin/env node
// forge-std diagnostic: checks that lib/forge-std/src/Test.sol is present (dependency installed by the project setup),
// the remapping line in remappings.txt and libs = ["lib"] in foundry.toml.
// This script installs nothing and makes no network call.
// CLI: node scripts/setup-forge-std.mjs [--cwd <dir>]; exit code 0 if ready, 1 otherwise.
import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
export const FORGE_STD_TEST_SOL = 'lib/forge-std/src/Test.sol';
export const REMAPPING = 'forge-std/=lib/forge-std/src/';

export function readRemappings(root) {
  const p = join(root, 'remappings.txt');
  if (!existsSync(p)) return [];
  return readFileSync(p, 'utf8').split(/\r?\n/).map((l) => l.trim()).filter((l) => l.length > 0 && !l.startsWith('#'));
}

/** Values of `libs = [...]` in a foundry.toml (default profile, single-line form). */
export function foundryLibs(text) {
  const m = /^\s*libs\s*=\s*\[([^\]]*)\]/m.exec(String(text));
  if (!m) return [];
  return m[1].split(',').map((s) => s.trim().replace(/^["']|["']$/g, '')).filter((s) => s.length > 0);
}

/** Gaps preventing forge from resolving forge-std/Test.sol (empty array = ready). */
export function checkForgeStd(root) {
  const problems = [];
  if (!existsSync(join(root, FORGE_STD_TEST_SOL))) problems.push(`${FORGE_STD_TEST_SOL} missing`);
  if (!readRemappings(root).includes(REMAPPING)) problems.push(`remappings.txt must contain ${REMAPPING}`);
  const toml = join(root, 'foundry.toml');
  if (!existsSync(toml) || !foundryLibs(readFileSync(toml, 'utf8')).includes('lib')) {
    problems.push('foundry.toml must declare libs = ["lib"]');
  }
  return problems;
}

export function main(argv) {
  let cwd = process.cwd();
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--cwd' && argv[i + 1] && !argv[i + 1].startsWith('--')) {
      cwd = resolve(argv[++i]);
    } else {
      process.stderr.write(`Error: invalid argument: ${argv[i]}\n`);
      return 1;
    }
  }
  const problems = checkForgeStd(cwd);
  if (problems.length > 0) {
    process.stderr.write('forge-std not ready (installation: see README):\n');
    for (const p of problems) process.stderr.write(`  - ${p}\n`);
    return 1;
  }
  process.stdout.write(`forge-std ready: ${FORGE_STD_TEST_SOL} present, remapping ${REMAPPING} aligned.\n`);
  return 0;
}

function isMainModule() {
  if (!process.argv[1]) return false;
  try {
    return realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
}

if (isMainModule()) process.exitCode = main(process.argv.slice(2));
