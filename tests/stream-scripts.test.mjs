import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, mkdtempSync, writeFileSync, chmodSync, existsSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';

const SCRIPTS = ['scripts/stream-deploy-testnet.sh', 'scripts/live-p4.sh'];
const read = (f) => readFileSync(new URL(`../${f}`, import.meta.url), 'utf8');
const root = new URL('..', import.meta.url).pathname;

for (const f of SCRIPTS) {
  test(`${f}: bash -n passes`, () => {
    const r = spawnSync('bash', ['-n', f], { cwd: root, encoding: 'utf8' });
    assert.equal(r.status, 0, r.stderr);
  });

  test(`${f}: --dry runs without network nor key and writes nothing`, () => {
    const before = read('deployments/testnet.json');
    const env = { PATH: '/usr/bin:/bin', HOME: process.env.TMPDIR || '/tmp' };
    const r = spawnSync('bash', [f, '--dry'], { cwd: root, encoding: 'utf8', env, timeout: 20000 });
    assert.equal(r.status, 0, r.stderr + r.stdout);
    assert.match(r.stdout, /Dry run complete/);
    assert.equal(read('deployments/testnet.json'), before, 'record untouched');
    // The dry path ends before any cast / forge call and before the key file is read (B13: the key is read alone,
    // into a throwaway keystore, by key_load of scripts/common.sh, itself sourced after the dry path).
    const src = read(f);
    const dryEnd = src.indexOf('exit 0');
    const keyRead = src.indexOf('key_load "$OMNI_ESCROW_ENV_FILE"');
    assert.ok(dryEnd > 0 && keyRead > 0 && dryEnd < keyRead);
    assert.ok(dryEnd < src.indexOf('source scripts/common.sh'));
    assert.doesNotMatch(src, /source "\$OMNI_ESCROW_ENV_FILE"|set -a/, 'the key file is never sourced nor exported');
    const code = src
      .slice(0, dryEnd)
      .split('\n')
      .filter((l) => !/^\s*(#|echo\b)/.test(l))
      .join('\n');
    assert.ok(!/\bcast |forge script/.test(code), 'no network tool before the end of the dry path');
  });

  test(`${f}: no key in the script and no key value printed`, () => {
    const src = read(f);
    assert.doesNotMatch(src, /[0-9a-fA-F]{64}/, 'no 64-hex value');
    for (const line of src.split('\n')) {
      if (/\b(echo|printf)\b/.test(line)) {
        assert.doesNotMatch(line, /\$\{?(DEPLOYER_PRIVATE_KEY|TRADE_PRIVATE_KEY|TRADE2_PRIVATE_KEY)/, line);
      }
    }
    assert.match(src, /OMNI_ESCROW_ENV_FILE/, 'key file named by its variable');
  });
}

test('live-p4.sh: strictly sequential sends with safe retries on the four node errors', () => {
  const src = read('scripts/live-p4.sh');
  for (const e of ['nonce too low', 'in-flight', 'replacement transaction underpriced', 'gapped-nonce']) {
    assert.ok(src.includes(e), e);
  }
  assert.doesNotMatch(src, /&\s*$/m, 'no background send');
  assert.doesNotMatch(src, /\bwait\b\s*$/m);
  assert.match(src, /liveScenarios\.P4R/);
  assert.match(src, /validateP4R/);
});

for (const f of SCRIPTS) {
  test(`${f}: --dry executes no cast / forge and never reads OMNI_ESCROW_ENV_FILE (bash -x trace + stub tools)`, () => {
    const dir = mkdtempSync(join(process.env.TMPDIR || tmpdir(), 'dry-'));
    const marker = join(dir, 'called');
    for (const tool of ['cast', 'forge']) {
      const p = join(dir, tool);
      writeFileSync(p, `#!/bin/sh\necho ${tool} >> "${marker}"\nexit 1\n`);
      chmodSync(p, 0o755);
    }
    const env = {
      PATH: `${dir}:/usr/bin:/bin`, HOME: dir,
      OMNI_ESCROW_ENV_FILE: join(dir, 'does-not-exist.env'),
      SEPOLIA_RPC_URL: 'http://127.0.0.1:9', LASNA_RPC_URL: 'http://127.0.0.1:9',
    };
    const r = spawnSync('bash', ['-x', f, '--dry'], { cwd: root, encoding: 'utf8', env, timeout: 20000 });
    try {
      assert.equal(r.status, 0, r.stderr + r.stdout);
      assert.match(r.stdout, /Dry run complete/);
      assert.ok(!existsSync(marker), 'no cast / forge executed');
      const trace = r.stderr.split('\n').filter((l) => /^\++ /.test(l));
      assert.ok(trace.length > 0, 'bash -x trace present');
      assert.ok(!trace.some((l) => /^\++ (cast|forge)\b/.test(l)), 'no cast / forge in the trace');
      assert.ok(!trace.some((l) => /^\++ (source|\.) /.test(l)), 'key file never sourced');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
}

/** Shell code without comments nor quoted strings (labels such as 'Floor slab & walls' are text, not commands). */
function shellCode(src) {
  return src
    .split('\n')
    .filter((l) => !/^\s*#/.test(l))
    .join('\n')
    .replace(/'[^']*'/g, "''")
    .replace(/"(?:[^"\\]|\\.)*"/g, '""')
    .replace(/\s#\s.*$/gm, '');
}

test('live-p4.sh: no background job (&) and no wait outside redirections and &&', () => {
  const code = shellCode(read('scripts/live-p4.sh'));
  const stripped = code.replace(/&&/g, ' ').replace(/[0-9]?>&[0-9]/g, ' ').replace(/&>/g, ' ');
  const bad = stripped.split('\n').filter((l) => l.includes('&'));
  assert.deepEqual(bad, [], 'a lone & would send in the background');
  assert.doesNotMatch(code, /(^|[;|&(]\s*|\bthen\s+|\bdo\s+)wait(\s|$|;)/m, 'no wait on background sends');
});

test('live-p4.sh: escrow release re-read on every poll; check-in only while the stream is Active', () => {
  const src = read('scripts/live-p4.sh');
  assert.match(src, /escrow_released\(\) \{ \[\[ "\$\(escrow_status "\$1"\)" == 2 \]\]; \}/);
  assert.match(src, /wait_until "release of escrow \$id" escrow_released "\$id"/);
  assert.doesNotMatch(src, /wait_until [^\n]*\btest "\$\(/, 'no argument expanded once before the loop');
  const fn = src.slice(src.indexOf('finish_stream() {'), src.indexOf('\n}\n', src.indexOf('finish_stream() {')));
  const lines = fn.split('\n');
  lines.forEach((l, i) => {
    if (/\bcheck_in "\$id"/.test(l)) {
      assert.match(lines[i - 1], /if state_is "\$id" 0; then/, 'state read right before the check-in');
      // Lot R (18/11): the stream must still be Active on three reads 10 s apart (a lagging RPC node stopped a run).
      assert.match(l, /\|\| ! still_active "\$id" \|\| fail/, 'refused check-in tolerated once the stream left Active');
    }
  });
  assert.ok(lines.some((l) => /check_in "\$id"/.test(l)));
  assert.match(src, /still_active\(\) \{ local i; for i in 1 2 3; do state_is "\$1" 0 \|\| return 1; sleep 10; done; return 0; \}/);
});

test('runbook: resume after a partial failure (on-chain check, no redeploy)', () => {
  const runbook = read('docs/RUNBOOK.md');
  assert.match(runbook, /Resume after a partial failure/);
  assert.match(runbook, /never redeployed/);
  assert.match(runbook, /Read the state on-chain/);
});

test('stream-deploy-testnet.sh: resumes without redeploying and broadcasts one transaction at a time', () => {
  const src = read('scripts/stream-deploy-testnet.sh');
  assert.match(src, /already deployed with code: kept/);
  assert.match(src, /--slow/);
  assert.match(src, /deployments\/testnet\.json/);
});

test('runbook cites every variable of both scripts by its name', () => {
  const runbook = read('docs/RUNBOOK.md');
  const names = [
    'SEPOLIA_RPC_URL', 'LASNA_RPC_URL', 'OMNI_ESCROW_ENV_FILE', 'DEPLOYER_PRIVATE_KEY', 'TRADE_PRIVATE_KEY',
    'TRADE2_PRIVATE_KEY', 'USDC_ADDRESS', 'CALLBACK_PROXY_ADDR', 'STREAM_RETENTION_FALLBACK_DELAY', 'REACTIVE_CRON',
    'REACTIVE_MAX_PER_TICK', 'CALLBACK_GAS_LIMIT', 'REACTIVE_FUNDING_WEI', 'SUPPLIER_ADDRESS', 'P4_DAY_S',
    'P4_WARRANTY_S', 'P4_TASK_DEADLINE_S', 'P4_WAIT_S',
  ];
  for (const n of names) assert.ok(runbook.includes(n), n);
  assert.match(runbook, /stream-deploy-testnet\.sh --dry/);
  assert.match(runbook, /live-p4\.sh --dry/);
});

// Run 6 on Sepolia (17/11): two bugs caught by validateP4R before anything was recorded.
test('live-p4.sh: buy() keeps its variables local (the task amount survives the purchases)', () => {
  const src = read('scripts/live-p4.sh');
  const fn = src.slice(src.indexOf('buy() {'), src.indexOf('\n}\n', src.indexOf('buy() {')));
  assert.match(fn, /^\s*local [^\n]*\bamount\b/m, 'local amount in buy()');
  assert.match(fn, /^\s*local [^\n]*\blabel\b/m);
});

test('live-p4.sh: log_tx matches the id on topic 1 itself (cast 1.9 ignores an indexed filter after a signature)', () => {
  const src = read('scripts/live-p4.sh');
  const fn = src.slice(src.indexOf('log_tx() {'), src.indexOf('\n}\n', src.indexOf('log_tx() {')));
  assert.doesNotMatch(fn, /to-uint256/);
  assert.match(fn, /BigInt\(x\.topics\[1\]\)===id/);
});

test('live-p4.sh: every send waits for its block on the RPC; log_tx retries and never returns an empty hash', () => {
  const src = read('scripts/live-p4.sh');
  const csend = src.slice(src.indexOf('csend() {'), src.indexOf('\n}\n', src.indexOf('csend() {')));
  assert.match(csend, /sync_block "\$\(echo "\$out" \| json_get blockNumber\)"/);
  const fn = src.slice(src.indexOf('log_tx() {'), src.indexOf('\n}\n', src.indexOf('log_tx() {')));
  assert.match(fn, /for i in \$\(seq 1 12\)/);
  assert.match(fn, /\n\s*fail "/);
});

// Run 8 on Sepolia (17/11): the public RPC accepted a transaction it never propagated (unknown, nonce unused).
test('live-p4.sh: a dropped transaction is sent again only when it is unknown and its nonce is still unused', () => {
  const src = read('scripts/live-p4.sh');
  const wr = src.slice(src.indexOf('wait_receipt() {'), src.indexOf('\n}\n', src.indexOf('wait_receipt() {')));
  assert.match(wr, /eth_getTransactionByHash "\$h"[^\n]*\n?[^\n]*== "null"/);
  assert.match(wr, /cast nonce "\$from" --block pending[^\n]*\)" == "\$n"/);
  assert.match(wr, /return 2/);
  const cs = src.slice(src.indexOf('csend() {'), src.indexOf('\n}\n', src.indexOf('csend() {')));
  assert.match(cs, /rc -eq 2[\s\S]*continue/);
  assert.match(src, /^sync_block\(\) \{/m);
});
