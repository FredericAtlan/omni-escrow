// Control audit (trust model): "Who approves" is never the account that locks. DAOEscrow.lock reverts with
// SignerIsPayer when the signer is msg.sender, so every testnet script designates the approver's own wallet
// (ROLE_APPROVER_KEY of scripts/role-wallets.sh) and stops before any send if both addresses are the same.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');
const SCRIPTS = ['scripts/live-p4.sh', 'scripts/live-scenarios.sh', 'scripts/proof-run.sh', 'scripts/live-extended.sh'];
const LOCK_LINE = /"lock\(address,uint256,address,uint64\)(?:\(uint256\))?"/;
const APPROVER_VAR = /"\$(?:APPROVER|APPROVER_ADDR|SIGNER_ADDR)"/;

for (const file of SCRIPTS) {
  const src = read(file);

  test(`${file}: every lock designates the approver's address, never the locking account`, () => {
    const lines = src.split('\n').filter((l) => LOCK_LINE.test(l));
    assert.ok(lines.length > 0, 'at least one lock call');
    for (const l of lines) {
      assert.match(l, APPROVER_VAR, `lock without the approver as signer: ${l.trim()}`);
      assert.doesNotMatch(l, /"\$(?:DEPLOYER|HOME_ADDR)"\s+"\$(?:DEADLINE|deadline|3)/, l.trim());
    }
  });

  test(`${file}: Who approves comes from ROLE_APPROVER_KEY and the script refuses a shared address`, () => {
    assert.match(src, /ROLE_APPROVER_KEY/);
    assert.match(src, /SignerIsPayer/);
    assert.match(src, /share an address/);
  });
}

test('live-p4.sh: the approver key is never the deployer key', () => {
  const src = read('scripts/live-p4.sh');
  assert.doesNotMatch(src, /key_load\s+"\$OMNI_ESCROW_ENV_FILE"\s+DEPLOYER_PRIVATE_KEY\s+approver/);
  assert.doesNotMatch(src, /APPROVED_BY="the homeowner"/);
});

test('live-scenarios.sh: proofs are always signed with the approver key, never the deployer alias', () => {
  const src = read('scripts/live-scenarios.sh');
  assert.doesNotMatch(src, /SIGNER_KEY=deployer/);
  assert.doesNotMatch(src, /sign_digest\s+"[^"]+"\s+"[^"]+"\s+deployer/);
});

test('role-wallets.sh still declares a distinct "Who approves" role that signs', () => {
  assert.match(read('scripts/role-wallets.sh'), /"APPROVER\|Who approves[^|]*\|1"/);
});
