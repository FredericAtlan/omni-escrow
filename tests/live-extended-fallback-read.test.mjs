// scripts/live-extended.sh, E1: the fallback delay and claimableAt are read with read_uint, which asks again when a
// public RPC answers empty and stops the script rather than act on a 0 (E1 replay of 20/11: an empty answer read as a
// 0 delay, claimFallback then failed in simulation). Checked on the function itself, with a stand-in for cast.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync, chmodSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { ROOT } from './abi-utils.mjs';

const SRC = readFileSync(join(ROOT, 'scripts', 'live-extended.sh'), 'utf8');

function fnBody(name) {
  const start = SRC.indexOf(`${name}() {`);
  assert.ok(start >= 0, name);
  const end = SRC.indexOf('\n}\n', start);
  return SRC.slice(start, end + 3);
}

function runReadUint(answers) {
  const dir = mkdtempSync(join(tmpdir(), 'read-uint-'));
  try {
    const counter = join(dir, 'n');
    writeFileSync(counter, '0');
    // Stand-in for cast: prints the answers one call after the other (the last one repeats).
    const list = answers.map((a) => `'${a}'`).join(' ');
    writeFileSync(join(dir, 'cast'), `#!/usr/bin/env bash\nn=$(cat "${counter}"); a=(${list}); i=$(( n < ${answers.length} ? n : ${answers.length - 1} ))\necho $((n+1)) > "${counter}"\nprintf '%s\\n' "\${a[$i]}"\n`);
    chmodSync(join(dir, 'cast'), 0o755);
    const script = [
      'set -euo pipefail',
      "fail() { printf 'Stopped: %s\\n' \"$*\" >&2; exit 1; }",
      "num() { awk '{print $1}'; }",
      'sleep() { :; }',
      fnBody('read_uint'),
      'v=$(read_uint claimableAt 0xescrow "claimableAt(uint256)(uint64)" 6)',
      'echo "value=$v"',
    ].join('\n');
    const r = spawnSync('bash', ['-c', script], { env: { ...process.env, PATH: `${dir}:${process.env.PATH}`, SEPOLIA_RPC_URL: 'stub' }, encoding: 'utf8' });
    return { ...r, calls: Number(readFileSync(counter, 'utf8')) };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test('read_uint: an empty or zero answer is asked again, the first positive number is returned', () => {
  const r = runReadUint(['', '0', '1795033908 [1.795e9]']);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /value=1795033908/);
  assert.equal(r.calls, 3);
});

test('read_uint: five unusable answers stop the script, nothing is returned', () => {
  const r = runReadUint(['0']);
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /claimableAt: no usable answer from the RPC .*nothing sent/);
  assert.doesNotMatch(r.stdout, /value=/);
  assert.equal(r.calls, 5);
});

test('E1 reads fallbackDelay and claimableAt through read_uint, and checks claimableAt against the delay', () => {
  const e1 = SRC.slice(SRC.indexOf('play_E1() {'), SRC.indexOf('\n}\n', SRC.indexOf('play_E1() {')));
  assert.match(e1, /delay=\$\(read_uint fallbackDelay "\$ESCROW" "fallbackDelay\(\)\(uint64\)"\)/);
  assert.match(e1, /at=\$\(read_uint claimableAt "\$ESCROW" "claimableAt\(uint256\)\(uint64\)" "\$id"\)/);
  assert.match(e1, /\(\( at >= verified_at \+ delay \)\) \|\| fail/);
  assert.doesNotMatch(e1, /cast call "\$ESCROW" "(fallbackDelay|claimableAt)/);
});
