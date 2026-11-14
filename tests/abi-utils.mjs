// Utilities shared by tests/abi-freeze.test.mjs and tests/zz-abi-drift-report.test.mjs.
// Not a test file: node --test does not load it (name outside the *.test.mjs pattern).
import { readFileSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
export const CONTRACTS = ['DAOEscrow', 'ProofVerifier'];

export function frozenPath(name) {
  return join(ROOT, 'packages', 'contracts', 'abi', `${name}.json`);
}

export function outPath(name) {
  return join(ROOT, 'out', `${name}.sol`, `${name}.json`);
}

export function readFrozenAbi(name) {
  const abi = JSON.parse(readFileSync(frozenPath(name), 'utf8'));
  if (!Array.isArray(abi)) throw new Error(`${frozenPath(name)}: a raw ABI JSON array is expected`);
  return abi;
}

/** ABI compiled by forge (abi field of out/<C>.sol/<C>.json), or null if the artifact is missing. */
export function readBuiltAbi(name) {
  const p = outPath(name);
  if (!existsSync(p)) return null;
  const art = JSON.parse(readFileSync(p, 'utf8'));
  if (!Array.isArray(art.abi)) throw new Error(`${p}: abi field missing`);
  return art.abi;
}

/** Canonical serialization: object keys sorted, array order preserved. */
export function canonical(v) {
  if (Array.isArray(v)) return '[' + v.map(canonical).join(',') + ']';
  if (v !== null && typeof v === 'object') {
    return '{' + Object.keys(v).sort().map((k) => JSON.stringify(k) + ':' + canonical(v[k])).join(',') + '}';
  }
  return JSON.stringify(v);
}

function typeOf(p) {
  if (typeof p.type === 'string' && p.type.startsWith('tuple')) {
    return '(' + (p.components || []).map(typeOf).join(',') + ')' + p.type.slice('tuple'.length);
  }
  return p.type;
}

/** Readable signature of an ABI entry: "function f(uint256)", "event E(...)", "receive", ... */
export function signature(e) {
  const args = (e.inputs || []).map(typeOf).join(',');
  if (e.type === 'constructor') return `constructor(${args})`;
  if (e.type === 'receive' || e.type === 'fallback') return e.type;
  return `${e.type} ${e.name}(${args})`;
}

/** Multiset difference: missing = in out/ but not frozen; extra = frozen but absent from out/. */
export function diffAbi(frozen, built) {
  const pool = new Map();
  for (const e of frozen) {
    const k = canonical(e);
    const slot = pool.get(k) || { count: 0, entry: e };
    slot.count += 1;
    pool.set(k, slot);
  }
  const missing = [];
  for (const e of built) {
    const k = canonical(e);
    const slot = pool.get(k);
    if (slot && slot.count > 0) slot.count -= 1;
    else missing.push(e);
  }
  const extra = [];
  for (const slot of pool.values()) for (let i = 0; i < slot.count; i++) extra.push(slot.entry);
  return { missing, extra };
}

export function formatDiff(name, d) {
  const lines = [`Frozen ABI drift for ${name} (packages/contracts/abi/${name}.json vs out/${name}.sol/${name}.json)`];
  for (const e of d.missing) lines.push(`  + present in out/, absent from the frozen ABI: ${signature(e)} ${JSON.stringify(e)}`);
  for (const e of d.extra) lines.push(`  - present in the frozen ABI, absent from out/: ${signature(e)} ${JSON.stringify(e)}`);
  return lines.join('\n');
}

export function functionsOf(abi) {
  return abi.filter((e) => e.type === 'function');
}

export function hasFunction(abi, sig) {
  return functionsOf(abi).some((e) => `${e.name}(${(e.inputs || []).map(typeOf).join(',')})` === sig);
}
