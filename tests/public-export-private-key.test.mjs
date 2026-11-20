// Publication export (scripts/public-export): private-key rule (audit B14). Any 64-hex value, with or without 0x, is
// refused at publication unless it is an exact value of the verified allowlist (config/opsec-allowlist.json:
// transaction hashes, proofHash and topics checked on-chain by scripts/opsec-allow-proofs.mjs). Keys are generated at
// run time: no 64-hex literal in this file.
import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { ROOT } from './abi-utils.mjs';
import { scanText } from '../scripts/public-export/export.mjs';
import { CONTENT_RULES } from '../scripts/opsec/patterns.mjs';

const RULES = JSON.parse(readFileSync(join(ROOT, 'scripts', 'public-export', 'rules.json'), 'utf8'));
const ALLOWLIST = JSON.parse(readFileSync(join(ROOT, 'config', 'opsec-allowlist.json'), 'utf8'));
const key = () => randomBytes(32).toString('hex');
const pk = (findings) => findings.filter((f) => f.id === 'private-key');
const proofHash = ALLOWLIST.entries.find((e) => e.kind === 'deployment-proof' && /^0x[0-9a-fA-F]{64}$/.test(e.value)).value;

test('rules.json: a private-key deny rule, case-sensitive, tied to the verified allowlist, without per-file exception', () => {
  const rule = RULES.deny.find((d) => d.id === 'private-key');
  assert.ok(rule, 'private-key rule present');
  assert.equal(rule.allowlist, 'config/opsec-allowlist.json');
  assert.equal(rule.case, true);
  for (const [file, ids] of Object.entries(RULES.allow)) assert.ok(!ids.includes('private-key'), `no file exception: ${file}`);
  // Same shape as PRIVATE_KEY_HEX64 of the secret scanner (behaviour compared on generated values).
  const scanner = CONTENT_RULES.find((r) => r.id === 'PRIVATE_KEY_HEX64').regex;
  const ours = new RegExp(rule.re, 'g');
  for (const v of [`0x${key()}`, key(), `a${key()}`, `0x${key().slice(1)}`, `x_${key()}`, `${key()}0`, `"${key()}",`]) {
    scanner.lastIndex = 0;
    ours.lastIndex = 0;
    assert.equal(ours.test(v), scanner.test(v), v.slice(0, 8));
  }
});

test('scanText: a generated key is refused, with 0x or bare, and never copied whole into the finding', () => {
  for (const k of [`0x${key()}`, key(), `0x${key().toUpperCase()}`]) {
    const f = pk(scanText('config/app.json', `{ "signer": "${k}" }\n`));
    assert.equal(f.length, 1, k.slice(0, 8));
    assert.ok(!f[0].match.includes(k.replace(/^0x/, '').slice(6)), 'match masked');
    assert.ok(!f[0].text.includes(k.replace(/^0x/, '').slice(6)), 'line masked');
  }
});

test('scanText: an allowlisted transaction hash passes (any case, with or without 0x); a key next to it does not', () => {
  for (const v of [proofHash, proofHash.toUpperCase().replace(/^0X/, '0x'), proofHash.slice(2)]) {
    assert.deepEqual(pk(scanText('deployments/testnet.json', `"lockTx": "${v}"`)), [], v.slice(0, 10));
  }
  const k = key();
  const f = pk(scanText('deployments/testnet.json', `"lockTx": "${proofHash}", "x": "0x${k}"`));
  assert.equal(f.length, 1);
  assert.ok(f[0].match.startsWith(`0x${k.slice(0, 4)}`));
});

test('scanText: addresses, 63 and 65 hex digits and longer words are not private keys', () => {
  const k = key();
  for (const v of [`0x${k.slice(0, 40)}`, `0x${k.slice(1)}`, `0x${k}a`, `sha_${k}`, `${k}_suffix`]) {
    assert.deepEqual(pk(scanText('a.txt', v)), [], v.slice(0, 10));
  }
});

test('the published records pass the rule: their 64-hex values are all in the verified allowlist', () => {
  for (const f of ['deployments/testnet.json', 'deployments/testnet-outage.json', 'deployments/testnet-dry.json', 'config/live-scenarios.json']) {
    assert.deepEqual(pk(scanText(f, readFileSync(join(ROOT, f), 'utf8'))), [], f);
  }
});
