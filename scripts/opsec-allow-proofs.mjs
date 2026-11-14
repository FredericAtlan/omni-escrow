#!/usr/bin/env node
// Allowlists the public 64-hex values written by the replays (transaction hashes, proofHash), AFTER on-chain
// verification: the secret scanner (tests/opsec-secret-scan.test.mjs) treats any 64-hex value as a possible
// private key, and a key must never get in by mistake.
//
//   node scripts/opsec-allow-proofs.mjs                      default records (deployments/testnet*.json, config/live-scenarios.json)
//   node scripts/opsec-allow-proofs.mjs --check              writes nothing: lists what would be added or refused
//
// Rules: a transaction hash is added only if a receipt exists on Sepolia or Lasna; a proofHash, only if it appears
// in the data (calldata) of a Sepolia transaction of the same record object. Everything else is reported, never
// added. Read-only on-chain (public RPCs), no key.
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const ALLOWLIST = join(ROOT, 'config', 'opsec-allowlist.json');
const DEFAULT_FILES = ['deployments/testnet.json', 'deployments/testnet-outage.json', 'deployments/testnet-dry.json', 'config/live-scenarios.json'];
const RPC = {
  sepolia: process.env.SEPOLIA_RPC_URL || 'https://ethereum-sepolia-rpc.publicnode.com',
  lasna: process.env.LASNA_RPC_URL || 'https://lasna-rpc.rnk.dev/',
};
const EXPLORER = { sepolia: 'https://sepolia.etherscan.io/tx/', lasna: 'https://lasna.reactscan.net/tx/' };
export const HEX64 = /^0x[0-9a-fA-F]{64}$/;

/** 64-hex values of a record: { value, proofHash: bool, siblings: hashes of the same object }. Pure function. */
export function collect(json) {
  const out = [];
  const walk = (o) => {
    if (Array.isArray(o)) return o.forEach(walk);
    if (!o || typeof o !== 'object') return;
    const siblings = Object.values(o).flat().filter((v) => typeof v === 'string' && HEX64.test(v));
    for (const [k, v] of Object.entries(o)) {
      if (typeof v === 'string' && HEX64.test(v)) out.push({ value: v, proofHash: k === 'proofHash', siblings: siblings.filter((s) => s !== v) });
      else if (Array.isArray(v)) v.filter((x) => typeof x === 'string' && HEX64.test(x)).forEach((x) => out.push({ value: x, proofHash: false, siblings: [] }));
    }
    Object.values(o).forEach(walk);
  };
  walk(json);
  return out;
}

const norm = (v) => v.toLowerCase().replace(/^0x/, '');

/** Contract addresses of a deployment record, with their network (code verified on-chain before adding). Pure. */
export const DEPLOYED_ADDRESS_KEYS = Object.freeze({ daoEscrow: ['sepolia', 'DAOEscrow (Ethereum Sepolia)'], proofVerifier: ['sepolia', 'ProofVerifier (Ethereum Sepolia)'], reactiveContract: ['lasna', 'reactive contract EscrowReactiveRelay (Reactive Lasna)'] });
export function collectAddresses(json) {
  return Object.entries(DEPLOYED_ADDRESS_KEYS)
    .filter(([k]) => typeof json?.[k] === 'string' && /^0x[0-9a-fA-F]{40}$/.test(json[k]))
    .map(([k, [net, label]]) => ({ value: json[k], net, label, version: json.version ?? '' }));
}

async function rpc(net, method, params) {
  const res = await fetch(RPC[net], { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) });
  return (await res.json()).result ?? null;
}

async function main() {
  const check = process.argv.includes('--check');
  const files = process.argv.slice(2).filter((a) => !a.startsWith('--'));
  const al = JSON.parse(readFileSync(ALLOWLIST, 'utf8'));
  const have = new Set(al.entries.map((e) => norm(e.value)));
  const added = [];
  const refused = [];
  for (const f of files.length ? files : DEFAULT_FILES) {
    for (const item of collect(JSON.parse(readFileSync(join(ROOT, f), 'utf8')))) {
      if (have.has(norm(item.value))) continue;
      let entry = null;
      if (item.proofHash) {
        for (const s of item.siblings) {
          const tx = await rpc('sepolia', 'eth_getTransactionByHash', [s]);
          if (tx?.input?.toLowerCase().includes(norm(item.value))) {
            entry = { kind: 'deployment-proof', value: item.value, reason: 'public value: proofHash submitted on-chain (submitProof calldata), verified by scripts/opsec-allow-proofs.mjs', source: `${f} (proofHash); ${EXPLORER.sepolia}${s}` };
            break;
          }
        }
      } else {
        for (const net of ['sepolia', 'lasna']) {
          const r = await rpc(net, 'eth_getTransactionReceipt', [item.value]);
          if (r) {
            entry = { kind: 'deployment-proof', value: item.value, reason: `public value: ${net === 'sepolia' ? 'Ethereum Sepolia' : 'Reactive Lasna'} transaction recorded by a replay, receipt verified on-chain (status ${parseInt(r.status, 16)})`, source: `${f} (tx); ${EXPLORER[net]}${item.value}` };
            break;
          }
        }
      }
      if (entry) { al.entries.push(entry); have.add(norm(item.value)); added.push(`${f} ${item.value.slice(0, 10)}…`); }
      else refused.push(`${f} ${item.value.slice(0, 10)}…`);
    }
    // Deployed contract addresses: added only if code exists at that address on their network.
    if (!f.startsWith('deployments/')) continue;
    for (const a of collectAddresses(JSON.parse(readFileSync(join(ROOT, f), 'utf8')))) {
      if (have.has(norm(a.value))) continue;
      const code = await rpc(a.net, 'eth_getCode', [a.value, 'latest']);
      if (typeof code === 'string' && code.length > 2) {
        al.entries.push({ kind: 'deployment-proof', value: a.value, reason: `deployed public address ${a.version}: ${a.label}; code verified on-chain by scripts/opsec-allow-proofs.mjs`, source: `${f}; ${a.net === 'sepolia' ? 'https://sepolia.etherscan.io' : 'https://lasna.reactscan.net'}/address/${a.value}` });
        have.add(norm(a.value));
        added.push(`${f} ${a.value.slice(0, 10)}…`);
      } else refused.push(`${f} ${a.value.slice(0, 10)}… (no code)`);
    }
  }
  if (!check && added.length) writeFileSync(ALLOWLIST, JSON.stringify(al, null, 2) + '\n');
  console.log(`${check ? 'to add' : 'added'}: ${added.length}${refused.length ? `; NOT verified (never added, to review): ${refused.join(', ')}` : ''}`);
  process.exitCode = refused.length ? 1 : 0;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  main().catch((e) => { console.error(`Allowlist update failed: ${e.message}`); process.exitCode = 2; });
}
