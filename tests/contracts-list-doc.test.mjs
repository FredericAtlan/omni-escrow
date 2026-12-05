// docs/CONTRACTS.md lists every contract stack of the deployment registries, and the README links to it.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { ROOT } from './abi-utils.mjs';

const read = (...p) => readFileSync(join(ROOT, ...p), 'utf8');
const registries = [
  ...readdirSync(join(ROOT, 'deployments')).filter((f) => f.endsWith('.json')).map((f) => join('deployments', f)),
  ...readdirSync(join(ROOT, 'deployments', 'archive')).filter((f) => f.endsWith('.json')).map((f) => join('deployments', 'archive', f)),
];

test('contracts list: every escrow, verifier and reactive contract of every registry is in docs/CONTRACTS.md', () => {
  const doc = read('docs', 'CONTRACTS.md');
  for (const file of registries) {
    const d = JSON.parse(read(file));
    for (const key of ['daoEscrow', 'proofVerifier', 'reactiveContract']) {
      assert.ok(doc.includes(d[key]), `${file}: ${key} ${d[key]} missing from docs/CONTRACTS.md`);
    }
  }
});

test('contracts list: the README links to docs/CONTRACTS.md', () => {
  assert.match(read('README.md'), /\]\(docs\/CONTRACTS\.md\)/);
});
