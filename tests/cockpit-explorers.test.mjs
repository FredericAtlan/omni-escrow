// Explorer links (sepolia.etherscan.io, lasna.reactscan.net) and rejections.
import test from 'node:test';
import assert from 'node:assert/strict';
import { addressUrl, isAddress, isTxHash, shortHex, txUrl } from '../apps/web/src/logic/explorers.js';

const HASH = `0x${'ab'.repeat(32)}`;
const ADDR = `0x${'cd'.repeat(20)}`;

test('txUrl: sepolia.etherscan.io and lasna.reactscan.net for a valid hash', () => {
  assert.ok(txUrl('sepolia', HASH).startsWith('https://sepolia.etherscan.io/'));
  assert.ok(txUrl('lasna', HASH).startsWith('https://lasna.reactscan.net/'));
  assert.equal(txUrl('sepolia', HASH), `https://sepolia.etherscan.io/tx/${HASH}`);
  assert.equal(txUrl('lasna', HASH), `https://lasna.reactscan.net/tx/${HASH}`);
});

test('txUrl: null for a malformed hash or an unknown chain', () => {
  for (const bad of [null, undefined, '', '0x', HASH.slice(0, 65), `${HASH}00`, HASH.replace('0x', ''), `0x${'zz'.repeat(32)}`, ADDR, 42]) {
    assert.equal(txUrl('sepolia', bad), null, String(bad));
    assert.equal(txUrl('lasna', bad), null, String(bad));
  }
  assert.equal(txUrl('mainnet', HASH), null);
  assert.equal(txUrl('__proto__', HASH), null);
});

test('addressUrl: 0x + 40 hex address, null otherwise', () => {
  assert.equal(addressUrl('sepolia', ADDR), `https://sepolia.etherscan.io/address/${ADDR}`);
  assert.equal(addressUrl('lasna', ADDR), `https://lasna.reactscan.net/address/${ADDR}`);
  assert.equal(addressUrl('sepolia', HASH), null);
  assert.equal(addressUrl('sepolia', ADDR.slice(0, 41)), null);
  assert.equal(addressUrl('ropsten', ADDR), null);
  assert.ok(isTxHash(HASH) && !isTxHash(ADDR));
  assert.ok(isAddress(ADDR) && !isAddress(HASH));
  assert.equal(shortHex(HASH), '0xabab…abab');
});
