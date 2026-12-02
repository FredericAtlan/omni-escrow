// Demo pre-flight (scripts/demo-preflight.mjs): each stack in the state its scenario expects, no network.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { ROOT } from './abi-utils.mjs';
import { assess, LEVELS, THRESHOLDS } from '../scripts/demo-preflight.mjs';

const TICK = 70_000_000_000_000_000n;
const ok = { escrow: true, verifier: true, reactive: true };
const cb = { debt: 0n, reserve: 20_000_000_000_000_000n };
const healthy = () => ({
  tickCost: TICK,
  stacks: [
    { key: 'main', label: 'main', expect: 'funded', codes: ok, lasna: { debt: 0n, reserve: 20n * TICK, balance: 0n }, callback: cb },
    { key: 'e1', label: 'E1', expect: 'unfunded', codes: ok, lasna: { debt: 0n, reserve: 0n, balance: 0n }, callback: cb },
    { key: 'e4', label: 'E4', expect: 'dry', codes: ok, lasna: { debt: 1n, reserve: 0n, balance: 0n }, callback: cb },
  ],
  subgraph: { block: 1000, errors: false, head: 1010 },
});
const levelOf = (findings, stack, itemPart) => findings.find((f) => f.stack === stack && f.item.includes(itemPart))?.level;

test('pre-flight: three stacks in their expected state → no BLOCK, no WARN', () => {
  const f = assess(healthy());
  assert.deepEqual(f.filter((x) => x.level !== LEVELS.OK), []);
  assert.equal(f.filter((x) => x.item.startsWith('contract ')).length, 9, '3 contracts × 3 stacks');
});

test('pre-flight: main stack under-funded or unfunded, or in debt', () => {
  const r = healthy();
  r.stacks[0].lasna.reserve = 5n * TICK;
  assert.equal(levelOf(assess(r), 'main', 'funded'), LEVELS.WARN);
  r.stacks[0].lasna.reserve = TICK;
  assert.equal(levelOf(assess(r), 'main', 'funded'), LEVELS.BLOCK);
  r.stacks[0].lasna = { debt: 1n, reserve: 50n * TICK, balance: 0n };
  assert.equal(levelOf(assess(r), 'main', 'funded'), LEVELS.BLOCK, 'a debt blocks even with a reserve');
  assert.ok(THRESHOLDS.mainTicksMin < THRESHOLDS.mainTicksOk);
});

test('pre-flight: funded E1 (it would react) is BLOCK; topped-up E4 is only a WARN', () => {
  const r = healthy();
  r.stacks[1].lasna.balance = 2n * TICK;
  assert.equal(levelOf(assess(r), 'E1', 'silent'), LEVELS.BLOCK);
  r.stacks[2].lasna = { debt: 0n, reserve: 3n * TICK, balance: 0n };
  assert.equal(levelOf(assess(r), 'E4', 'dry'), LEVELS.WARN);
});

test('pre-flight: missing contract, callback deposit in debt or low, subgraph lagging or failing', () => {
  const r = healthy();
  r.stacks[0].codes = { ...ok, escrow: false };
  r.stacks[1].callback = { debt: 1n, reserve: 0n };
  r.stacks[2].callback = { debt: 0n, reserve: 1n };
  r.subgraph = { block: 0, errors: false, head: THRESHOLDS.subgraphLagMax + 1 };
  const f = assess(r);
  assert.equal(levelOf(f, 'main', 'contract escrow'), LEVELS.BLOCK);
  assert.equal(levelOf(f, 'E1', 'callback'), LEVELS.BLOCK);
  assert.equal(levelOf(f, 'E4', 'callback'), LEVELS.WARN);
  const low = healthy();
  low.stacks[1].callback = { debt: 0n, reserve: 1n };
  assert.equal(levelOf(assess(low), 'E1', 'callback'), LEVELS.OK, 'E1: no callback, low deposit has no effect');
  assert.equal(levelOf(f, 'subgraph', 'indexing'), LEVELS.BLOCK);
  assert.equal(levelOf(assess({ ...healthy(), subgraph: { block: 1, errors: true, head: 1 } }), 'subgraph', 'indexing'), LEVELS.BLOCK);
  assert.equal(levelOf(assess({ ...healthy(), subgraph: { failure: 'timeout' } }), 'subgraph', 'query'), LEVELS.BLOCK);
});

test('pre-flight: read-only — no key, no secrets file, no transaction', () => {
  const src = readFileSync(join(ROOT, 'scripts', 'demo-preflight.mjs'), 'utf8');
  assert.doesNotMatch(src, /PRIVATE_KEY|testnet\.env|eth_sendTransaction|eth_sendRawTransaction|\.config\/omni-escrow/);
  for (const m of src.matchAll(/rpc\([^,]+, '([a-zA-Z_]+)'/g)) assert.match(m[1], /^eth_(call|getCode|getBalance|blockNumber)$/, m[1]);
});

test('pre-flight: callback gas held by the escrow itself counts (no proxy deposit), and a debt still blocks', () => {
  const r = healthy();
  r.stacks[0].callback = { debt: 0n, reserve: 0n, balance: THRESHOLDS.callbackOkWei };
  assert.equal(levelOf(assess(r), 'main', 'callback'), LEVELS.OK, 'escrow balance alone is enough');
  r.stacks[0].callback = { debt: 0n, reserve: 0n, balance: THRESHOLDS.callbackOkWei - 1n };
  assert.equal(levelOf(assess(r), 'main', 'callback'), LEVELS.WARN);
  r.stacks[0].callback = { debt: 1n, reserve: 0n, balance: 10n * THRESHOLDS.callbackOkWei };
  assert.equal(levelOf(assess(r), 'main', 'callback'), LEVELS.BLOCK);
});
