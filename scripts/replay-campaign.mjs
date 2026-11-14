#!/usr/bin/env node
// Testnet replay campaign: plays the cockpit's 11 scenarios, in catalog order or shuffled, one pass per call, and
// keeps the summary. Used to prove that every scenario replays reliably (and to measure the loop).
//
//   node scripts/replay-campaign.mjs                     one pass in order (S1S2 S3 S4 S5 E1 E2 E3 E4 E5 E6)
//   node scripts/replay-campaign.mjs --order=shuffle     one shuffled pass (random seed, recorded in the summary)
//   node scripts/replay-campaign.mjs --order=shuffle --seed=42 --only=S3,E6 --retry=1 --dry-run
//
// Each unit calls the script that plays it (proof-run.sh for S1 and S2, live-scenarios.sh, live-extended.sh), on
// TESTNET only (Sepolia, Lasna), with "y" confirmations fed through standard input. The scripts read their key
// from the file outside the repository and never print it; this program reads no key.
// A failure is replayed once after 60 s (--retry=N): most come from the public RPC nodes (nonce, lag).
// Units run one after the other (a single signing account: never two transactions in parallel).
//
// Output (ignored by git): reports/campaign/<timestamp>-<order>/<unit>.log, summary.json, and one line per pass
// in reports/campaign/history.jsonl. Exit code 1 if a unit still fails after its retries.
import { spawn } from 'node:child_process';
import { appendFileSync, createWriteStream, mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

/** Replay units, in catalog order: script and arguments. S1 and S2 are proven together by proof-run. */
export const UNITS = Object.freeze([
  { id: 'S1S2', script: 'scripts/proof-run.sh', args: [] },
  { id: 'S3', script: 'scripts/live-scenarios.sh', args: ['S3'] },
  { id: 'S4', script: 'scripts/live-scenarios.sh', args: ['S4'] },
  { id: 'S5', script: 'scripts/live-scenarios.sh', args: ['S5'] },
  { id: 'E1', script: 'scripts/live-extended.sh', args: ['E1'] },
  { id: 'E2', script: 'scripts/live-scenarios.sh', args: ['E2'] },
  { id: 'E3', script: 'scripts/live-scenarios.sh', args: ['E3'] },
  { id: 'E4', script: 'scripts/live-extended.sh', args: ['E4'] },
  { id: 'E5', script: 'scripts/live-extended.sh', args: ['E5'] },
  { id: 'E6', script: 'scripts/live-scenarios.sh', args: ['E6'] },
]);

/** Reproducible pseudo-random generator (mulberry32): a recorded seed is enough to replay the same order. */
export function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Order of a pass: catalog, or Fisher-Yates shuffle with the given seed. */
export function planOrder(units, order, seed) {
  const list = [...units];
  if (order !== 'shuffle') return list;
  const r = rng(seed);
  for (let i = list.length - 1; i > 0; i--) {
    const j = Math.floor(r() * (i + 1));
    [list[i], list[j]] = [list[j], list[i]];
  }
  return list;
}

/** Command-line arguments. */
export function parseArgs(argv) {
  const opt = { order: 'seq', seed: null, only: null, retry: 1, dryRun: false };
  for (const a of argv) {
    if (a === '--dry-run') opt.dryRun = true;
    else if (a.startsWith('--order=')) opt.order = a.slice(8) === 'shuffle' ? 'shuffle' : 'seq';
    else if (a.startsWith('--seed=')) opt.seed = Number(a.slice(7)) >>> 0;
    else if (a.startsWith('--only=')) opt.only = a.slice(7).split(',').map((s) => s.trim().toUpperCase()).filter(Boolean);
    else if (a.startsWith('--retry=')) opt.retry = Math.max(0, Math.min(3, Number(a.slice(8)) | 0));
    else throw new Error(`unknown argument: ${a}`);
  }
  if (opt.seed === null) opt.seed = (Date.now() ^ (process.pid << 8)) >>> 0;
  return opt;
}

/** Summary of a pass (pure function): successes, failures, total duration. */
export function summarize(results) {
  const failed = results.filter((r) => !r.ok).map((r) => r.id);
  return {
    units: results.length,
    passed: results.length - failed.length,
    failed,
    retried: results.filter((r) => r.attempts > 1).map((r) => r.id),
    durationS: results.reduce((s, r) => s + r.durationS, 0),
  };
}

function runOnce(unit, dryRun, logPath) {
  return new Promise((resolve) => {
    const log = createWriteStream(logPath, { flags: 'a' });
    const args = dryRun ? ['--dry-run', ...unit.args] : unit.args;
    log.write(`\n### ${new Date().toISOString()} · ${unit.script} ${args.join(' ')}\n`);
    const child = spawn('bash', [join(ROOT, unit.script), ...args], { cwd: ROOT, stdio: ['pipe', 'pipe', 'pipe'] });
    // "y" confirmations on demand (equivalent of "yes y |"); EPIPE ignored at the end of the script.
    child.stdin.on('error', () => {});
    const feed = setInterval(() => { if (child.stdin.writable) child.stdin.write('y\n'); }, 200);
    let tail = '';
    const onData = (d) => { log.write(d); tail = (tail + d.toString()).slice(-4000); };
    child.stdout.on('data', onData);
    child.stderr.on('data', onData);
    child.on('close', (code) => {
      clearInterval(feed);
      log.end();
      resolve({ code: code ?? 1, tail });
    });
  });
}

const lastLines = (text, n = 6) => text.split('\n').map((l) => l.trim()).filter(Boolean).slice(-n);

async function main() {
  const opt = parseArgs(process.argv.slice(2));
  const units = planOrder(opt.only ? UNITS.filter((u) => opt.only.includes(u.id)) : UNITS, opt.order, opt.seed);
  const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
  const dir = join(ROOT, 'reports', 'campaign', `${stamp}-${opt.order}${opt.dryRun ? '-dry' : ''}`);
  mkdirSync(dir, { recursive: true });
  console.log(`Pass ${opt.order}${opt.order === 'shuffle' ? ` (seed ${opt.seed})` : ''}: ${units.map((u) => u.id).join(' → ')}`);
  const results = [];
  for (const unit of units) {
    const logPath = join(dir, `${unit.id}.log`);
    const t0 = Date.now();
    let attempts = 0;
    let res;
    for (;;) {
      attempts++;
      res = await runOnce(unit, opt.dryRun, logPath);
      if (res.code === 0 || attempts > opt.retry) break;
      console.log(`  ${unit.id}: failed (code ${res.code}), retrying in 60 s…`);
      await new Promise((r) => setTimeout(r, 60_000));
    }
    const r = { id: unit.id, ok: res.code === 0, code: res.code, attempts, durationS: Math.round((Date.now() - t0) / 1000), last: lastLines(res.tail) };
    results.push(r);
    console.log(`  ${r.ok ? 'OK    ' : 'FAIL  '} ${unit.id.padEnd(5)} ${String(r.durationS).padStart(5)} s${attempts > 1 ? ` (${attempts} attempts)` : ''}${r.ok ? '' : ` · ${r.last.at(-1) ?? ''}`}`);
    // Lets the RPC nodes see the last transaction before the next unit.
    if (!opt.dryRun) await new Promise((r2) => setTimeout(r2, 20_000));
  }
  const summary = { at: new Date().toISOString(), order: opt.order, seed: opt.seed, dryRun: opt.dryRun, sequence: units.map((u) => u.id), ...summarize(results), results };
  writeFileSync(join(dir, 'summary.json'), JSON.stringify(summary, null, 2) + '\n');
  appendFileSync(join(ROOT, 'reports', 'campaign', 'history.jsonl'), JSON.stringify({ ...summary, results: undefined, dir: dir.slice(ROOT.length + 1) }) + '\n');
  console.log(`\nSummary: ${summary.passed}/${summary.units} passed${summary.failed.length ? ` · failed: ${summary.failed.join(', ')}` : ''} · ${Math.round(summary.durationS / 60)} min · ${dir.slice(ROOT.length + 1)}`);
  process.exitCode = summary.failed.length ? 1 : 0;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  main().catch((e) => { console.error(`Campaign failed: ${e.message}`); process.exitCode = 2; });
}

