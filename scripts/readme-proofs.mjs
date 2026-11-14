#!/usr/bin/env node
// Fills the "Proofs" table of the root README from deployments/testnet.json (single source, values verified
// on-chain by the replays): addresses of the current deployment and transactions of the latest proof run.
//
//   node scripts/readme-proofs.mjs                 rewrites README.md
//   node scripts/readme-proofs.mjs --check         writes nothing; exit code 1 if the README is out of date
//   node scripts/readme-proofs.mjs --video=URL     also fills DEMO_VIDEO_URL (once the video is published)
//
// A value missing from the record leaves the slot empty: nothing is ever made up.
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { EMPTY_SLOT, PROOF_SLOTS } from './opsec/readme-check.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const SEPOLIA = 'https://sepolia.etherscan.io';
const LASNA = 'https://lasna.reactscan.net';
const ADDRESS = /^0x[0-9a-fA-F]{40}$/;
const TX = /^0x[0-9a-fA-F]{64}$/;

/** Value of each slot (Markdown link) from the record; EMPTY_SLOT when the value is missing. Pure function. */
export function proofCells(dep, { video = null } = {}) {
  const p = dep.proofs ?? {};
  const link = (value, base, kind, re) => (typeof value === 'string' && re.test(value) ? `[\`${value}\`](${base}/${kind}/${value})` : EMPTY_SLOT);
  return {
    SEPOLIA_DAO_ESCROW_ADDRESS: link(dep.daoEscrow, SEPOLIA, 'address', ADDRESS),
    SEPOLIA_PROOF_VERIFIER_ADDRESS: link(dep.proofVerifier, SEPOLIA, 'address', ADDRESS),
    LASNA_REACTIVE_CONTRACT_ADDRESS: link(dep.reactiveContract, LASNA, 'address', ADDRESS),
    TX_SOURCE_MILESTONE_VERIFIED: link(p.success?.originSubmitProofTx, SEPOLIA, 'tx', TX),
    TX_REACTIVE_LASNA: link(p.success?.reactiveReleaseRequestedTx, LASNA, 'tx', TX),
    TX_CALLBACK_RELEASE_FUNDS: link(p.success?.callbackFundsReleasedTx, SEPOLIA, 'tx', TX),
    TX_CRON_REFUND_EXPIRED: link(p.cronRefund?.callbackFundsRefundedTx, SEPOLIA, 'tx', TX),
    DEMO_VIDEO_URL: video && /^https:\/\/\S+$/.test(video) ? video : EMPTY_SLOT,
  };
}

/** README with the last cell of each slot row replaced, and the dated source sentence. Pure. */
export function fillReadme(text, dep, opts = {}) {
  const cells = proofCells(dep, opts);
  const keepVideo = !opts.video;
  let out = text.replace(/^(\| `([A-Z_]+)` \|[^\n]*\| )([^|\n]*)( \|)$/gm, (line, head, slot, value, tail) => {
    if (!PROOF_SLOTS.includes(slot)) return line;
    if (slot === 'DEMO_VIDEO_URL' && keepVideo) return line;
    return `${head}${cells[slot]}${tail}`;
  });
  const ids = [dep.proofs?.success?.escrowId, dep.proofs?.cronRefund?.escrowId];
  const when = dep.proofs?.date ?? '';
  out = out.replace(
    /^The values below are filled in[^\n]*$/m,
    `The values below are filled in by \`scripts/readme-proofs.mjs\` from \`deployments/testnet.json\` (${dep.version ?? 'v2'}, ` +
      `latest proof run on ${when}, escrows ${ids.filter((x) => x !== undefined).join(' and ')}).`,
  );
  out = out.replace(/^from `deployments\/testnet\.json` \(values verified on-chain\)\.$/m, 'Each transaction was verified on-chain before entering the allowlist of the secret scanner.');
  return out;
}

function main() {
  const args = process.argv.slice(2);
  const check = args.includes('--check');
  const video = args.find((a) => a.startsWith('--video='))?.slice(8) ?? null;
  const dep = JSON.parse(readFileSync(join(ROOT, 'deployments', 'testnet.json'), 'utf8'));
  const path = join(ROOT, 'README.md');
  const before = readFileSync(path, 'utf8');
  const after = fillReadme(before, dep, { video });
  if (check) {
    console.log(before === after ? 'README up to date.' : 'README behind deployments/testnet.json: run node scripts/readme-proofs.mjs');
    process.exitCode = before === after ? 0 : 1;
    return;
  }
  if (before !== after) writeFileSync(path, after);
  console.log(before === after ? 'README already up to date.' : 'README: "Proofs" table rewritten from deployments/testnet.json.');
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) main();
