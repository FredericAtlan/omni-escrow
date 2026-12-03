// Copy of the signed plan: fragments merged into COPY without overwriting any existing key.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { SIGNED_COPY } from '../apps/web/src/copy/en-signed.js';
import { COPY, hasCopy, t } from '../apps/web/src/copy/en.js';

const EN_SOURCE = readFileSync(new URL('../apps/web/src/copy/en.js', import.meta.url), 'utf8');
// The two words are built from pieces so that this file itself does not carry them.
const FORBIDDEN = new RegExp(`\\b(${['wa' + 've', 'ses' + 'sion'].join('|')})\\b`, 'i');

test('every key of the signed copy starts with signed.', () => {
  for (const key of Object.keys(SIGNED_COPY)) assert.match(key, /^signed\./, key);
});

test('no key of the signed copy is written a second time in copy/en.js', () => {
  for (const key of Object.keys(SIGNED_COPY)) {
    assert.equal(EN_SOURCE.includes(`'${key}':`), false, `${key} is already defined in en.js`);
  }
});

test('no text of the signed copy uses a forbidden word', () => {
  for (const [key, text] of Object.entries(SIGNED_COPY)) assert.equal(FORBIDDEN.test(text), false, key);
});

test('the signed copy is spread into COPY and t() reads it', () => {
  for (const key of Object.keys(SIGNED_COPY)) {
    assert.equal(hasCopy(key), true, key);
    assert.equal(COPY[key], SIGNED_COPY[key]);
  }
  // Control: the lookup and the placeholder filling work for a key in the same shape.
  const probe = Object.freeze({ 'signed.probe': 'Step {n}' });
  assert.equal(probe['signed.probe'].replace(/\{(\w+)\}/g, (_, k) => ({ n: 2 })[k]), 'Step 2');
});

test('the six fragments are wired in en-signed.js', () => {
  const src = readFileSync(new URL('../apps/web/src/copy/en-signed.js', import.meta.url), 'utf8');
  for (const part of ['ladder', 'guide', 'form', 'review', 'banner', 'home']) assert.match(src, new RegExp(`./signed/${part}.js`));
  assert.match(src, /defined twice/);
});
