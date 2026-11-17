// Continuous payment stream: STREAM-SPEC and ADR present with their mandatory sections, formulas, state table and
// worked P4 example; the stream stays separate from the milestone escrow (DAOEscrow.sol, EscrowTypes.sol and the
// frozen ABI never mention it). Names are read from the Solidity sources, never copied by hand.
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { ROOT } from '../scripts/check-repo.mjs';

const read = (...p) => readFileSync(join(ROOT, ...p), 'utf8');
const SPEC = join('docs', 'STREAM-SPEC.md');
const ADR = join('docs', 'adr', '0001-continuous-payment-alongside-milestone-escrow.md');
const SRC = join('packages', 'contracts', 'src');

const STATES = ['Active', 'Paused', 'Stopped', 'Completed', 'Settled'];

/** Allowed transitions read from StreamTypes.canTransition: [[from, to], ...]. */
function transitionsFromCode() {
  const src = read(SRC, 'StreamTypes.sol');
  const body = src.slice(src.indexOf('function canTransition'), src.indexOf('function isTerminal'));
  const pairs = [];
  for (const m of body.matchAll(/if \(from == StreamState\.(\w+)\)\s*\{?\s*return ([^;]+);/g)) {
    for (const t of m[2].matchAll(/to == StreamState\.(\w+)/g)) pairs.push([m[1], t[1]]);
  }
  return pairs;
}

test('STREAM-SPEC: present, with every mandatory section', () => {
  assert.ok(existsSync(join(ROOT, SPEC)), `${SPEC} missing`);
  const md = read(SPEC);
  for (const h of ['## 1. Model', '## 2. Parameters', '## 3. Formulas', '## 4. States and transitions', '## 5. Events', '## 6. Roles and guards', '## 7. Worked example (P4)', '## 8. Conservation of funds']) {
    assert.ok(md.includes(h), `section missing: ${h}`);
  }
});

test('STREAM-SPEC: exact formulas with payer-side rounding', () => {
  const md = read(SPEC);
  assert.match(md, /retention\s+= ceil\(cap \* retentionBps \/ 10000\)/);
  assert.match(md, /owed\s+= min\(deposit \+ ratePerSecond \* activeSeconds, cap - retention\)/);
  assert.match(md, /lastCheckInAt \+ checkInWindow/);
  assert.match(md, /paid to the artisan \+ refunded to the payer \+ held = locked/);
  assert.match(md, /favour the payer/);
  // Same formulas in the library.
  const lib = read(SRC, 'StreamTypes.sol');
  assert.match(lib, /function retentionOf\(uint256 cap, uint16 retentionBps\)/);
  assert.match(lib, /function owed\(/);
  assert.match(lib, /MAX_RETENTION_BPS = 2_000/);
});

test('STREAM-SPEC: state table matches StreamTypes.canTransition exactly', () => {
  const md = read(SPEC);
  const code = transitionsFromCode();
  assert.equal(code.length, 7, `7 allowed transitions expected in the code, got ${code.length}`);
  const rows = [...md.matchAll(/^\|\s*(\w+)\s*\|\s*(\w+)\s*\|\s*`/gm)].map((m) => [m[1], m[2]]).filter(([f, t]) => STATES.includes(f) && STATES.includes(t));
  const key = (p) => p.join('->');
  assert.deepEqual(rows.map(key).sort(), code.map(key).sort());
  // Enum order documented as in the code.
  const enumBody = read(SRC, 'StreamTypes.sol').match(/enum StreamState\s*\{([^}]*)\}/)[1];
  assert.deepEqual(enumBody.split(',').map((s) => s.trim()).filter(Boolean), STATES);
  assert.match(md, /0 Active, 1 Paused, 2 Stopped, 3 Completed, 4 Settled/);
});

test('STREAM-SPEC: every event of IStreamEscrow is documented', () => {
  const md = read(SPEC);
  const iface = read(SRC, 'interfaces', 'IStreamEscrow.sol');
  const events = [...iface.matchAll(/^\s*event (\w+)\(/gm)].map((m) => m[1]);
  assert.equal(events.length, 9);
  for (const e of events) assert.ok(md.includes(`\`${e}(`), `event ${e} not documented`);
});

test('STREAM-SPEC: worked P4 example with the numbers checked by the forge test', () => {
  const md = read(SPEC);
  for (const n of ['3,600 USDC', '360 USDC', '0.01 USDC per second', '180 USDC', '1,584', '2,016 USDC', '3,420 USDC', '306,000 seconds', '30 days', '24 h']) {
    assert.ok(md.includes(n), `P4 number missing: ${n}`);
  }
  const t = read('packages', 'contracts', 'test', 'StreamEscrow.t.sol');
  assert.match(t, /function test_P4Example_NumbersFromSpec\(\)/);
  for (const n of ['1_584e6', '2_016e6', '3_420e6', '3_600e6']) assert.ok(t.includes(n), `forge test lacks ${n}`);
});

test('ADR: continuous payment alongside the milestone escrow — context, decision, alternatives, consequences', () => {
  assert.ok(existsSync(join(ROOT, ADR)), `${ADR} missing`);
  const md = read(ADR);
  for (const h of ['## Context', '## Decision', '## Alternatives considered', '## Consequences']) assert.ok(md.includes(h), `section missing: ${h}`);
  assert.match(md, /separate contract/i);
  assert.match(md, /EscrowState/);
  assert.match(md, /frozen ABI/i);
  assert.match(md, /Subgraph:/);
  assert.match(md, /Relay:/);
});

/** Stream-specific names read from IStreamEscrow.sol (events, functions) and StreamTypes.sol (types). */
function streamNames() {
  const iface = read(SRC, 'interfaces', 'IStreamEscrow.sol');
  const events = [...iface.matchAll(/^\s*event (\w+)\(/gm)].map((m) => m[1]);
  // `token` is a generic accessor shared with the milestone escrow by design; every other function is stream-only.
  const functions = [...iface.matchAll(/^\s*function (\w+)\(/gm)].map((m) => m[1]).filter((n) => n !== 'token');
  const types = ['IStreamEscrow', 'StreamEscrow', 'StreamTypes', 'StreamState', 'PauseReason'];
  return { events, functions, types };
}

test('separation: DAOEscrow.sol, EscrowTypes.sol and the frozen ABI never import nor name the stream module', () => {
  const { events, functions, types } = streamNames();
  assert.equal(events.length, 9);
  assert.ok(functions.includes('pauseForAbsence') && functions.includes('settleRetention'));
  for (const f of ['DAOEscrow.sol', 'EscrowTypes.sol']) {
    const src = read(SRC, f);
    for (const m of src.matchAll(/^\s*import\b[^;]*;/gm)) assert.doesNotMatch(m[0], /Stream/, `${f} imports the stream module: ${m[0]}`);
    for (const id of [...types, ...events]) assert.doesNotMatch(src, new RegExp(`\\b${id}\\b`), `${f} names ${id}`);
  }
  const abiDir = join(ROOT, 'packages', 'contracts', 'abi');
  const files = readdirSync(abiDir).filter((n) => n.endsWith('.json'));
  assert.deepEqual(files.sort(), ['DAOEscrow.json', 'ProofVerifier.json']);
  const forbidden = new Set([...events, ...functions, ...types]);
  for (const f of files) {
    const raw = JSON.parse(readFileSync(join(abiDir, f), 'utf8'));
    const abi = Array.isArray(raw) ? raw : raw.abi;
    const names = abi.map((e) => e.name).filter(Boolean);
    assert.ok(names.length > 0, `${f}: no ABI entry read`);
    assert.deepEqual(names.filter((n) => forbidden.has(n)), [], `${f} exposes stream names`);
  }
  // The stream contract uses the official Reactive base, imported through the remapping.
  const s = read(SRC, 'StreamEscrow.sol');
  assert.match(s, /import \{AbstractCallback\} from "@reactive\/src\/base\/AbstractCallback\.sol";/);
  assert.match(s, /onlyServiceProvider\s+onlyCallbackSender\(rvmId\)/);
  assert.doesNotMatch(s, /hackathon|buildathon/i);
});
