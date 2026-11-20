// Phase-2 scripts made safe for v3 (plan 1.6, audit B13, B15, B16, M4, M9, ZeroRate; per-task proofHash, step 8 amount of P4R). No network, no real key:
// keys are generated at run time and cast / forge are replaced by stubs reading a scenario file.
import test from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';
import { ethers } from 'ethers';

const root = new URL('..', import.meta.url).pathname;
const read = (f) => readFileSync(join(root, f), 'utf8');
const PHASE2 = [
  'scripts/proof-run.sh', 'scripts/live-scenarios.sh', 'scripts/live-extended.sh', 'scripts/live-p4.sh',
  'scripts/role-wallets.sh', 'scripts/deploy-testnet.sh', 'scripts/stream-deploy-testnet.sh', 'scripts/reactive-topup.sh',
];
const code = (src) => src.split('\n').filter((l) => !/^\s*#/.test(l)).join('\n');
// Commands only: comments and echo lines (the dry plans name what is never used) are left out.
const commands = (src) => src.split('\n').filter((l) => !/^\s*(#|echo\b)/.test(l)).join('\n');
const NODE_DIR = process.execPath.slice(0, process.execPath.lastIndexOf('/'));
const tmp = () => mkdtempSync(join(process.env.TMPDIR || tmpdir(), 'phase2-'));
const keyFile = (dir, vars) => {
  const p = join(dir, 'keys.env');
  writeFileSync(p, Object.entries(vars).map(([k, v]) => `${k}=${v}`).join('\n') + '\n', { mode: 0o600 });
  return p;
};
const bash = (script, args, opts = {}) => spawnSync('bash', ['-c', script, 'test', ...args], { cwd: root, encoding: 'utf8', timeout: 60000, ...opts });

test('B13: no phase-2 script passes --private-key, exports a key file (set -a) or sources one', () => {
  for (const f of PHASE2) {
    const c = commands(read(f));
    assert.doesNotMatch(c, /--private-key/, `${f}: --private-key`);
    assert.doesNotMatch(c, /\bset -a\b/, `${f}: set -a`);
    assert.doesNotMatch(c, /(source|\.) "\$(SECRETS_FILE|OMNI_ESCROW_ENV_FILE|ROLES_FILE|TESTBED_SECRETS_FILE)"/, `${f}: key file sourced`);
    assert.match(c, /source scripts\/common\.sh/, `${f}: helpers of scripts/common.sh`);
  }
});

test('B13: key_load keeps the key out of the environment, the arguments and the trace; keystore private, deleted on exit', () => {
  const dir = tmp();
  try {
    const w = ethers.Wallet.createRandom();
    const env = keyFile(dir, { OTHER: 'x', DEPLOYER_PRIVATE_KEY: w.privateKey });
    const out = join(dir, 'out');
    const r = bash(`set -euo pipefail; set -x
      source scripts/common.sh
      key_load "$1" DEPLOYER_PRIVATE_KEY deployer
      key_use deployer
      { echo "ADDR=$(key_addr deployer)"; echo "ARGS=\${KEY_ARGS[*]}"; echo "DIR=$KEYS_DIR"
        stat -f '%Lp' "$KEYS_DIR" 2>/dev/null || stat -c '%a' "$KEYS_DIR"
        stat -f '%Lp' "$KEYS_DIR/deployer.json" 2>/dev/null || stat -c '%a' "$KEYS_DIR/deployer.json"
        env; } > "$2"`, [env, out]);
    assert.equal(r.status, 0, r.stderr);
    const o = readFileSync(out, 'utf8');
    const hex = w.privateKey.slice(2);
    assert.match(o, new RegExp(`ADDR=${w.address}`));
    assert.ok(!o.includes(hex), 'no key in the environment of a child, nor in KEY_ARGS');
    assert.ok(!r.stderr.includes(hex) && !r.stdout.includes(hex), 'no key in the bash -x trace');
    assert.doesNotMatch(o, /^OTHER=/m, 'nothing of the key file is exported');
    assert.match(o, /ARGS=--keystore \S+\/deployer\.json --password-file \S+\/password/);
    const [, , , dirMode, fileMode] = o.split('\n');
    assert.equal(dirMode.trim(), '700');
    assert.equal(fileMode.trim(), '600');
    const kdir = /DIR=(\S+)/.exec(o)[1];
    assert.ok(!existsSync(kdir), 'keystore folder removed on exit');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('B13: an empty or malformed key stops the script without printing it; key_defined never reads it into the shell', () => {
  const dir = tmp();
  try {
    const env = keyFile(dir, { DEPLOYER_PRIVATE_KEY: '', BAD_KEY: '0x1234zz' });
    for (const name of ['DEPLOYER_PRIVATE_KEY', 'BAD_KEY', 'MISSING_KEY']) {
      const r = bash('set -euo pipefail; source scripts/common.sh; key_load "$1" "$2" a; echo loaded', [env, name]);
      assert.notEqual(r.status, 0, name);
      assert.doesNotMatch(r.stdout, /loaded/);
      assert.ok(!r.stderr.includes('1234zz'), 'value never printed');
      assert.match(r.stderr, /never printed/);
    }
    const d = bash('source scripts/common.sh; key_defined "$1" BAD_KEY && echo yes; key_defined "$1" DEPLOYER_PRIVATE_KEY || echo empty', [env]);
    assert.equal(d.stdout.trim(), 'yes\nempty');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('B13: the keystore signs like the key (cast wallet sign through --keystore / --password-file)', { skip: !existsSync(join(process.env.HOME, '.foundry/bin/cast')) && 'cast not installed' }, () => {
  const dir = tmp();
  try {
    const w = ethers.Wallet.createRandom();
    const env = keyFile(dir, { DEPLOYER_PRIVATE_KEY: w.privateKey });
    const digest = ethers.utils.keccak256(ethers.utils.toUtf8Bytes('phase2'));
    const r = bash('set -euo pipefail; export PATH="$HOME/.foundry/bin:$PATH"; source scripts/common.sh; key_load "$1" DEPLOYER_PRIVATE_KEY d; key_use d; cast wallet sign --no-hash "$2" "${KEY_ARGS[@]}"', [env, digest]);
    assert.equal(r.status, 0, r.stderr);
    assert.equal(ethers.utils.recoverAddress(digest, r.stdout.trim()), w.address);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('v3 (M4): every lock() of the phase-2 scripts, sent or simulated, carries --value read from callbackFee()', () => {
  let locks = 0;
  for (const f of PHASE2) {
    const lines = read(f).split('\n');
    lines.forEach((l, i) => {
      if (/^\s*#/.test(l) || !/"lock\(address,uint256,address,uint64\)/.test(l)) return;
      let stmt = l;
      for (let j = i; lines[j].trimEnd().endsWith('\\'); j++) stmt += lines[j + 1];
      assert.match(stmt, /--value "\$(FEE|fee)"/, `${f}:${i + 1}`);
      locks++;
    });
    if (/"lock\(address/.test(read(f))) assert.match(read(f), /(FEE|fee)=\$\(callback_fee "\$ESCROW"/, `${f}: fee read on-chain`);
  }
  assert.ok(locks >= 7, `locks found: ${locks}`);
});

function stubCast(dir, body) {
  const bin = join(dir, 'bin');
  mkdirSync(bin, { recursive: true });
  writeFileSync(join(bin, 'cast'), `#!/bin/bash\n${body}\n`);
  chmodSync(join(bin, 'cast'), 0o755);
  return bin;
}

test('v3 (M4): callback_fee reads the fee; 0 only on a v2 record; unreadable on v3 stops', () => {
  const dir = tmp();
  try {
    const v2 = join(dir, 'v2.json'); writeFileSync(v2, '{"version":"v2"}');
    const v3 = join(dir, 'v3.json'); writeFileSync(v3, '{"version":"v3"}');
    const ok = stubCast(join(dir, 'ok'), 'echo "500000000000000 [5e14]"');
    const ko = stubCast(join(dir, 'ko'), 'exit 1');
    const run = (bin, rec) => bash('set -euo pipefail; source scripts/common.sh; callback_fee 0xE http://rpc "$1"', [rec], { env: { PATH: `${bin}:${NODE_DIR}:/usr/bin:/bin`, HOME: dir } });
    assert.equal(run(ok, v3).stdout.trim(), '500000000000000');
    assert.equal(run(ok, v2).stdout.trim(), '500000000000000', 'a readable fee wins');
    assert.equal(run(ko, v2).stdout.trim(), '0');
    const r = run(ko, v3);
    assert.notEqual(r.status, 0);
    assert.match(r.stderr, /callbackFee\(\) unreadable/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('v3 (ZeroRate): check_stream_open refuses rate 0 with deposit < cap, accepts deposit == cap or a rate', () => {
  const run = (d, r, c) => bash('source scripts/common.sh; check_stream_open "$1" "$2" "$3" && echo ok', [d, r, c]);
  assert.match(run('0', '0', '100000').stderr, /ZeroRate/);
  assert.equal(run('99999', '0', '100000').status, 1);
  assert.equal(run('100000', '0', '100000').stdout.trim(), 'ok');
  assert.equal(run('0', '834', '100000').stdout.trim(), 'ok');
  const p4 = read('scripts/live-p4.sh');
  assert.match(p4, /check_stream_open 0 "\$RATE_EXCAVATION" "\$CAP_STREAM"; check_stream_open 0 "\$RATE_LANDSCAPER" "\$CAP_STREAM"/);
  assert.match(p4, /open_stream\(\) \{[^}]*check_stream_open 0 "\$2" "\$3"/);
});

test('P4R proofs: live-p4.sh derives one proofHash per task (step, stage, escrow), inside the task loop', () => {
  const src = read('scripts/live-p4.sh');
  const loop = src.slice(src.indexOf('for t in "${TASKS[@]}"; do\n  IFS'), src.indexOf('\ndone\n', src.indexOf('for t in "${TASKS[@]}"; do\n  IFS')));
  assert.match(loop, /PROOF_HASH=\$\(cast keccak "P4R step \$n · \$stage · escrow \$id ·/);
  assert.ok(loop.indexOf('PROOF_HASH=') > loop.indexOf('id=$(echo "$r" | topic1'), 'hash derived after the escrow id is known');
  assert.equal(code(src.slice(0, src.indexOf('for t in "${TASKS[@]}"; do\n  IFS'))).match(/PROOF_HASH=/g), null, 'no shared hash before the loop');
});

test('P4R step 8: cites its first stream (cap 100000) and both stream ids; its amount is what they paid', () => {
  const src = read('scripts/live-p4.sh');
  const snippets = [...src.matchAll(/\brec '([^']+)'/g)].map((m) => m[1]);
  const pick = (needle) => new Function('r', 'a', snippets.find((x) => x.includes(needle)));
  const r = { stages: [], streams: [], purchases: [] };
  pick('paused:{by:"reactive"')(r, ['6', '66000', '34000', 't1', 't2', 't3', 't4']);
  pick('Second landscaper')(r, ['7', '34000', 't5', 't6', 't7']);
  const st = r.stages.find((s) => s.step === 8);
  assert.equal(st.streamId, 6);
  assert.deepEqual(st.streamIds, [6, 7]);
  assert.equal(st.amount, '100000');
  const cited = r.streams.find((s) => s.streamId === st.streamId);
  assert.ok(BigInt(cited.cap) >= BigInt(st.amount), 'the cited stream can hold the step amount');
});

test('B16: faucet read from config/reactive-lasna.json, code checked and request simulated before any ETH is sent', () => {
  const lasna = JSON.parse(read('config/reactive-lasna.json'));
  for (const f of ['scripts/reactive-topup.sh', 'scripts/deploy-testnet.sh']) {
    const src = read(f);
    assert.ok(!src.includes(lasna.faucet.address), `${f}: no faucet address written`);
    assert.match(src, /REACTIVE_FAUCET=\$\(lasna_config faucet\.address\)/);
    const send = src.indexOf('csend "$REACTIVE_FAUCET"');
    const check = src.indexOf('check_faucet "$REACTIVE_FAUCET"');
    assert.ok(check > 0 && check < send, `${f}: faucet checked before the send`);
  }
  const topup = read('scripts/reactive-topup.sh');
  assert.ok(topup.indexOf('cast call "$REACTIVE_FAUCET" "request(address)"') < topup.indexOf('csend "$REACTIVE_FAUCET"'), 'request simulated first');
  const dir = tmp();
  try {
    const bin = stubCast(dir, 'case "$1" in chain-id) echo 11155111;; codesize) echo 0;; esac');
    const r = bash('source scripts/common.sh; check_faucet 0x9b9BB25f1A81078C544C829c5EB7822d747Cf434 http://rpc 11155111 && echo sent', [], { env: { PATH: `${bin}:/usr/bin:/bin`, HOME: dir } });
    assert.notEqual(r.status, 0);
    assert.match(r.stderr, /has no code/);
    assert.doesNotMatch(r.stdout, /sent/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('M9: escrow gas top-ups go through depositGas(), never a plain transfer', () => {
  const topup = read('scripts/reactive-topup.sh');
  assert.match(topup, /daoEscrow\|streams\.streamEscrow\)/);
  assert.match(topup, /csend "\$ESCROW_T" "depositGas\(\)" --value "\$GAS_WEI"/);
  const deploy = read('scripts/stream-deploy-testnet.sh');
  assert.match(deploy, /cast send "\$ESCROW" "depositGas\(\)" --value "\$GAS_WEI"/);
  assert.doesNotMatch(code(deploy), /cast send "\$ESCROW" --value/, 'no plain transfer to StreamEscrow');
});

test('M9: deploy-testnet step 6 funds DAOEscrow with depositGas(), not depositTo on the Callback Proxy', () => {
  const deploy = commands(read('scripts/deploy-testnet.sh'));
  assert.match(deploy, /csend "\$DEPLOYED_ESCROW" "depositGas\(\)" --value "\$CALLBACK_DEPOSIT"/);
  assert.doesNotMatch(deploy, /"\$CALLBACK_PROXY" "depositTo\(address\)"/, 'no depositTo on the Callback Proxy');
  assert.match(deploy, /method: "depositGas"/, 'the record says how the reserve was funded');
});

test('M15: every proof digest is recomputed locally and checked against the chain before it is signed', () => {
  for (const f of ['scripts/proof-run.sh', 'scripts/live-scenarios.sh', 'scripts/live-p4.sh', 'scripts/live-extended.sh']) {
    const src = commands(read(f));
    assert.doesNotMatch(src, /cast call "\$VERIFIER" "digest\(/, `${f}: no digest taken from the RPC as is`);
    const calls = src.split('\n').filter((l) => l.includes('proof_digest '));
    assert.ok(calls.length > 0, `${f}: uses proof_digest`);
    for (const l of calls) assert.match(l, /\|\| fail /, `${f}: a failed check stops the script (${l.trim()})`);
    for (const l of src.split('\n').filter((x) => x.includes('sign_digest "'))) assert.match(l, /\|\| fail /, `${f}: ${l.trim()}`);
  }
});

test('M15: proof_digest prints the local EIP-712 digest when the chain agrees, stops without it otherwise', async () => {
  const { buildDigest } = await import(join(root, 'scripts/paid-on-merge/proof.mjs'));
  const verifier = '0x5FbDB2315678afecb367f032d93F642f64180aa3';
  const proofHash = `0x${'ab'.repeat(32)}`;
  const good = buildDigest({ chainId: 11155111, verifyingContract: verifier, escrowId: 7, proofHash });
  const evil = `0x${'66'.repeat(32)}`; // e.g. the hash of a transaction chosen by a malicious RPC
  const dir = tmp();
  try {
    const run = (answer, chainId = '11155111') => {
      const bin = stubCast(join(dir, answer.slice(2, 6) + chainId), `echo "${answer}"`);
      return bash(`source scripts/common.sh; d=$(proof_digest ${verifier} 7 ${proofHash} http://rpc ${chainId}) || exit 1; echo "SIGN $d"`, [],
        { env: { PATH: `${bin}:${NODE_DIR}:/usr/bin:/bin`, HOME: dir } });
    };
    const ok = run(good);
    assert.equal(ok.status, 0, ok.stderr);
    assert.equal(ok.stdout.trim(), `SIGN ${good}`);
    const ko = run(evil);
    assert.notEqual(ko.status, 0);
    assert.match(ko.stderr, /differs from the local EIP-712 digest.*nothing signed/);
    assert.doesNotMatch(ko.stdout, /SIGN/);
    const otherChain = run(good, '1');
    assert.notEqual(otherChain.status, 0, 'a digest of another chain is refused');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// ——— B15: resume of stream-deploy-testnet.sh against a stubbed chain (cast reads a scenario; forge never runs) ———
function b15Sandbox(record, chain) {
  const dir = tmp();
  for (const p of ['scripts', 'config']) cpSync(join(root, p), join(dir, p), { recursive: true });
  mkdirSync(join(dir, 'deployments'));
  writeFileSync(join(dir, 'deployments/testnet.json'), JSON.stringify(record, null, 2));
  symlinkSync(join(root, 'node_modules'), join(dir, 'node_modules'));
  writeFileSync(join(dir, 'chain.json'), JSON.stringify(chain));
  const bin = join(dir, 'bin');
  mkdirSync(bin);
  writeFileSync(join(bin, 'cast'), `#!/usr/bin/env node
const c = JSON.parse(require('fs').readFileSync(${JSON.stringify(join(dir, 'chain.json'))}, 'utf8'));
const a = process.argv.slice(2); const low = (x) => String(x).toLowerCase(); const out = (x) => { console.log(x); process.exit(0); };
const rpc = a[a.indexOf('--rpc-url') + 1] || '';
if (a[0] === 'wallet') process.exit(1);
if (a[0] === 'chain-id') out(rpc.includes('sepolia') ? 11155111 : 5318007);
if (a[0] === 'codesize') out((c.code || []).map(low).includes(low(a[1])) ? 100 : 0);
if (a[0] === 'nonce') out(c.nonce);
if (a[0] === 'compute-address') out('Computed Address: ' + c.next);
if (a[0] === 'balance') out('100000000000000000000');
if (a[0] === 'from-wei') out('100');
if (a[0] === 'call' && a[2] === 'reactiveRvmId()(address)') out(c.trusts[low(a[1])]);
if (a[0] === 'call' && a[2] === 'streamEscrow()(address)') { const w = c.watches[low(a[1])]; if (!w) process.exit(1); out(w); }
console.error('unexpected cast ' + a.join(' ')); process.exit(3);
`);
  chmodSync(join(bin, 'cast'), 0o755);
  writeFileSync(join(bin, 'forge'), '#!/bin/sh\necho forge >&2\nexit 9\n');
  chmodSync(join(bin, 'forge'), 0o755);
  const env = keyFile(dir, { DEPLOYER_PRIVATE_KEY: ethers.Wallet.createRandom().privateKey });
  const run = (answer) => spawnSync('bash', ['scripts/stream-deploy-testnet.sh'], {
    cwd: dir, encoding: 'utf8', timeout: 60000, input: `${answer}\n`,
    env: { PATH: `${bin}:${process.env.PATH}`, HOME: dir, TMPDIR: dir, OMNI_ESCROW_ENV_FILE: env, SEPOLIA_RPC_URL: 'http://sepolia', LASNA_RPC_URL: 'http://lasna' },
  });
  return { dir, run, record: () => JSON.parse(readFileSync(join(dir, 'deployments/testnet.json'), 'utf8')) };
}
const A = (c) => `0x${c.repeat(40)}`;
const base = { usdc: A('1'), callbackProxy: A('2') };

test('B15: relay off the prediction and nonce moved → both set aside (streams.orphans), the rerun redeploys the pair', () => {
  const E = A('e'), R = A('b'), P = A('c'), N = A('d');
  const s = b15Sandbox(
    { ...base, streams: { streamEscrow: E, streamEscrowTx: '0x01', predictedRelay: P, streamReactiveRelay: R, streamReactiveRelayTx: '0x02' } },
    { code: [E, R], trusts: { [E]: P }, watches: { [R]: E }, nonce: 9, next: N },
  );
  try {
    const r = s.run('n'); // declines the redeployment: stops at the first broadcast, nothing sent
    assert.notEqual(r.status, 0);
    assert.match(r.stdout, /streamReactiveRelay moved to streams\.orphans/);
    assert.match(r.stdout, /streamEscrow moved to streams\.orphans/);
    assert.match(r.stdout, /Predicted StreamReactiveRelay: 0xd{40}/i);
    assert.match(r.stderr, /cancelled by the operator/);
    assert.doesNotMatch(r.stderr, /forge/, 'forge never ran');
    const st = s.record().streams;
    assert.equal(st.streamEscrow, undefined);
    assert.equal(st.streamReactiveRelay, undefined);
    assert.deepEqual(st.orphans.map((o) => [o.kind, o.address]), [['streamReactiveRelay', R], ['streamEscrow', E]]);
    assert.equal(st.orphans[1].trustedRelay, P);
    assert.ok(st.orphans.every((o) => o.reason && o.date));
  } finally {
    rmSync(s.dir, { recursive: true, force: true });
  }
});

test('B15: a relay at the trusted address that watches the escrow (unrecorded) is adopted; no redeploy', () => {
  const E = A('e'), P = A('c');
  const s = b15Sandbox(
    { ...base, streams: { streamEscrow: E, predictedRelay: P } },
    { code: [E, P], trusts: { [E]: P }, watches: { [P]: E }, nonce: 10, next: A('f') },
  );
  try {
    const r = s.run('n');
    assert.equal(r.status, 0, r.stderr + r.stdout);
    assert.match(r.stdout, /adopted/);
    assert.match(r.stdout, /nothing to send/);
    assert.equal(s.record().streams.streamReactiveRelay, P);
    assert.equal(s.record().streams.orphans, undefined);
  } finally {
    rmSync(s.dir, { recursive: true, force: true });
  }
});

test('B15: escrow deployed, relay missing, nonce still on the prediction → only the relay is deployed (no orphan)', () => {
  const E = A('e'), P = A('c');
  const s = b15Sandbox({ ...base, streams: { streamEscrow: E, predictedRelay: P } }, { code: [E], trusts: { [E]: P }, watches: {}, nonce: 4, next: P });
  try {
    const r = s.run('n');
    assert.notEqual(r.status, 0);
    assert.match(r.stdout, /4\. StreamReactiveRelay on Lasna/);
    assert.doesNotMatch(r.stdout, /orphans/);
    assert.equal(s.record().streams.streamEscrow, E);
  } finally {
    rmSync(s.dir, { recursive: true, force: true });
  }
});

test('keystore helper: owner-only files, no key in its source or output', () => {
  const src = read('scripts/keys/keystore.mjs');
  assert.doesNotMatch(src, /process\.argv\[[0-9]\][^\n]*key|console\.log\([^)]*key/i);
  assert.match(src, /mode: 0o600/);
  assert.ok(statSync(join(root, 'scripts/keys/keystore.mjs')).isFile());
});
