// Pure escrow state transition function (packages/subgraph/shared/transitions.mjs).
// ABI codes (0 NONE, 1 LOCKED, 2 RELEASED, 3 REFUNDED, 4 VERIFIED), LOCKED -> RELEASED allowed
// (direct reactive release), parity with the AssemblyScript table of src/state.ts.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { ROOT, readFrozenAbi } from './abi-utils.mjs';
import {
  STATUSES, TRANSITIONS, NONE, STATUS_CODES, STATUS_BY_CODE, ALLOWED as ALLOWED_CODES,
  canTransition, nextStatus, transition,
} from '../packages/subgraph/shared/transitions.mjs';

const STATE_TS = readFileSync(join(ROOT, 'packages', 'subgraph', 'src', 'state.ts'), 'utf8');

const ALLOWED = [
  [null, 'LOCKED'],
  ['NONE', 'LOCKED'],
  ['LOCKED', 'VERIFIED'],
  ['LOCKED', 'RELEASED'],
  ['LOCKED', 'REFUNDED'],
  ['VERIFIED', 'RELEASED'],
];

const FORBIDDEN = [
  ['VERIFIED', 'REFUNDED'],
  ['RELEASED', 'REFUNDED'],
  ['REFUNDED', 'RELEASED'],
  ['RELEASED', 'LOCKED'],
  ['REFUNDED', 'VERIFIED'],
  ['NONE', 'VERIFIED'],
  [null, 'VERIFIED'],
  ['VERIFIED', 'LOCKED'],
  ['RELEASED', 'VERIFIED'],
  ['REFUNDED', 'LOCKED'],
  ['NONE', 'RELEASED'],
  ['NONE', 'REFUNDED'],
];

test('exported states and table match the contract', () => {
  assert.deepEqual([...STATUSES], ['LOCKED', 'VERIFIED', 'RELEASED', 'REFUNDED']);
  assert.equal(NONE, 'NONE');
  assert.deepEqual(JSON.parse(JSON.stringify(TRANSITIONS)), {
    NONE: ['LOCKED'],
    LOCKED: ['VERIFIED', 'RELEASED', 'REFUNDED'],
    VERIFIED: ['RELEASED'],
    RELEASED: [],
    REFUNDED: [],
  });
  assert.ok(Object.isFrozen(TRANSITIONS) && Object.isFrozen(TRANSITIONS.LOCKED), 'immutable table');
});

test('allowed transitions: applied:true and new state', () => {
  for (const [from, to] of ALLOWED) {
    assert.equal(canTransition(from, to), true, `${from} -> ${to}`);
    assert.deepEqual(nextStatus(from, to), { status: to, applied: true }, `${from} -> ${to}`);
  }
});

test('forbidden transitions: applied:false, state unchanged, reason, no exception', () => {
  for (const [from, to] of FORBIDDEN) {
    assert.equal(canTransition(from, to), false, `${from} -> ${to}`);
    const r = nextStatus(from, to);
    assert.equal(r.applied, false, `${from} -> ${to}`);
    assert.equal(r.status, from ?? 'NONE', `${from} -> ${to} must leave the state unchanged`);
    assert.equal(typeof r.reason, 'string');
    assert.match(r.reason, new RegExp(`${from ?? 'NONE'} -> ${to}`));
  }
});

test('idempotence: X -> X changes nothing and is not a transition', () => {
  for (const s of STATUSES) {
    assert.deepEqual(nextStatus(s, s), { status: s, applied: false });
    assert.equal(canTransition(s, s), false);
  }
  const once = nextStatus('LOCKED', 'VERIFIED');
  assert.deepEqual(nextStatus(once.status, 'VERIFIED'), { status: 'VERIFIED', applied: false });
});

test('exhaustive: only the 5 transitions of the contract are allowed', () => {
  const allowed = [];
  for (const from of [NONE, ...STATUSES]) {
    for (const to of STATUSES) if (canTransition(from, to)) allowed.push(`${from}->${to}`);
  }
  assert.deepEqual(allowed.sort(), ['LOCKED->REFUNDED', 'LOCKED->RELEASED', 'LOCKED->VERIFIED', 'NONE->LOCKED', 'VERIFIED->RELEASED']);
});

test('unknown inputs: rejected without exception (no prototype pollution)', () => {
  for (const [from, to] of [['toString', 'LOCKED'], ['__proto__', 'LOCKED'], ['LOCKED', 'PENDING'], ['UNKNOWN', 'LOCKED']]) {
    assert.equal(canTransition(from, to), false);
    const r = nextStatus(from, to);
    assert.equal(r.applied, false);
    assert.equal(r.status, from);
  }
});

test('pure function: same inputs, same result; the table is not modified', () => {
  const before = JSON.stringify(TRANSITIONS);
  for (let i = 0; i < 3; i += 1) {
    assert.deepEqual(nextStatus('LOCKED', 'REFUNDED'), { status: 'REFUNDED', applied: true });
    assert.deepEqual(transition(1, 3), { ok: true, next: 3 });
  }
  assert.throws(() => { TRANSITIONS.RELEASED.push('LOCKED'); }, TypeError);
  assert.throws(() => { ALLOWED_CODES.push([2, 3]); }, TypeError);
  assert.equal(JSON.stringify(TRANSITIONS), before);
});

// ------------------------------------------------------------------ ABI codes

test('ABI codes: 0 NONE, 1 LOCKED, 2 RELEASED, 3 REFUNDED, 4 VERIFIED', () => {
  assert.deepEqual({ ...STATUS_CODES }, { NONE: 0, LOCKED: 1, RELEASED: 2, REFUNDED: 3, VERIFIED: 4 });
  assert.deepEqual([...STATUS_BY_CODE], ['NONE', 'LOCKED', 'RELEASED', 'REFUNDED', 'VERIFIED']);
  for (const [name, code] of Object.entries(STATUS_CODES)) assert.equal(STATUS_BY_CODE[code], name);
  assert.ok(Object.isFrozen(STATUS_CODES) && Object.isFrozen(STATUS_BY_CODE));
});

test('ABI codes confirmed by the contract: STATUS_* constants of DAOEscrow / EscrowTypes', () => {
  const src = ['DAOEscrow.sol', 'EscrowTypes.sol']
    .map((f) => readFileSync(join(ROOT, 'packages', 'contracts', 'src', f), 'utf8')).join('\n');
  for (const [name, code] of Object.entries(STATUS_CODES)) {
    if (name === 'NONE') continue;
    assert.match(src, new RegExp(`STATUS_${name}\\s*=\\s*${code}\\b`), `STATUS_${name} = ${code} expected in the contract`);
  }
  // CallbackSkipped.state is a uint8: same codes.
  const ev = readFrozenAbi('DAOEscrow').find((e) => e.type === 'event' && e.name === 'CallbackSkipped');
  assert.equal(ev.inputs.find((i) => i.name === 'state').type, 'uint8');
});

test('ALLOWED: exactly the 5 allowed pairs, as codes', () => {
  const pairs = ALLOWED_CODES.map(([a, b]) => `${a}->${b}`).sort();
  assert.deepEqual(pairs, ['0->1', '1->2', '1->3', '1->4', '4->2']);
});

test('transition(): the 5 allowed transitions return { ok: true, next: to }', () => {
  for (const [from, to] of [[0, 1], [1, 4], [1, 2], [4, 2], [1, 3]]) {
    assert.deepEqual(transition(from, to), { ok: true, next: to }, `${from} -> ${to}`);
  }
});

test('transition(): the 20 other pairs of {0..4}×{0..4} are rejected, next = from', () => {
  const allowed = new Set(['0->1', '1->4', '1->2', '4->2', '1->3']);
  let refused = 0;
  for (let from = 0; from <= 4; from += 1) {
    for (let to = 0; to <= 4; to += 1) {
      if (allowed.has(`${from}->${to}`)) continue;
      const r = transition(from, to);
      assert.equal(r.ok, false, `${from} -> ${to}`);
      assert.equal(r.next, from, `${from} -> ${to}: state unchanged`);
      assert.equal(typeof r.reason, 'string');
      refused += 1;
    }
  }
  assert.equal(refused, 20);
});

test('explicit forbidden pairs: VERIFIED→REFUNDED, RELEASED→REFUNDED, REFUNDED→RELEASED, RELEASED→VERIFIED', () => {
  const { LOCKED, RELEASED, REFUNDED, VERIFIED } = STATUS_CODES;
  for (const [from, to] of [[VERIFIED, REFUNDED], [RELEASED, REFUNDED], [REFUNDED, RELEASED], [RELEASED, VERIFIED]]) {
    const r = transition(from, to);
    assert.equal(r.ok, false);
    assert.equal(r.next, from);
    assert.match(r.reason, new RegExp(`${STATUS_BY_CODE[from]} -> ${STATUS_BY_CODE[to]}`));
  }
  assert.equal(transition(LOCKED, RELEASED).ok, true, 'LOCKED -> RELEASED allowed');
});

test('same state: ok=false, reason=noop, next=from (VERIFIED→VERIFIED and every code)', () => {
  assert.deepEqual(transition(STATUS_CODES.VERIFIED, STATUS_CODES.VERIFIED), { ok: false, next: 4, reason: 'noop' });
  for (let c = 0; c <= 4; c += 1) assert.deepEqual(transition(c, c), { ok: false, next: c, reason: 'noop' });
});

test('unknown codes: rejected without exception', () => {
  for (const [from, to] of [[5, 1], [1, 5], [-1, 1], [1.5, 2], ['1', 2], [null, 1], [undefined, 1]]) {
    const r = transition(from, to);
    assert.equal(r.ok, false);
    assert.equal(r.next, from);
    assert.notEqual(r.reason, 'noop');
  }
});

test('transition() and nextStatus() agree on every pair', () => {
  for (let from = 0; from <= 4; from += 1) {
    for (let to = 1; to <= 4; to += 1) {
      const byCode = transition(from, to);
      const byName = nextStatus(STATUS_BY_CODE[from], STATUS_BY_CODE[to]);
      assert.equal(byCode.ok, byName.applied, `${from} -> ${to}`);
      assert.equal(STATUS_BY_CODE[byCode.next], byName.status, `${from} -> ${to}`);
    }
  }
});

// ------------------------------------------------------------------ parity with src/state.ts

/** Literal table of src/state.ts (lines `const TRANSITIONS_<STATE>: Array<string> = [...]`). */
function stateTable(src) {
  const block = src.slice(src.indexOf('// transitions:begin'), src.indexOf('// transitions:end'));
  const table = {};
  for (const m of block.matchAll(/^const TRANSITIONS_([A-Z]+): Array<string> = \[([^\]]*)\];$/gm)) {
    table[m[1]] = m[2].split(',').map((s) => s.trim()).filter(Boolean).map((s) => s.replace(/^'|'$/g, ''));
  }
  return table;
}

/** Literal codes of src/state.ts (lines `export const CODE_<STATE>: i32 = n;`). */
function stateCodes(src) {
  const begin = src.indexOf('// codes:begin');
  const end = src.indexOf('// codes:end');
  assert.ok(begin >= 0 && end > begin, 'codes:begin/end markers missing from state.ts');
  const codes = {};
  for (const m of src.slice(begin, end).matchAll(/^export const CODE_([A-Z]+): i32 = (\d+);$/gm)) codes[m[1]] = Number(m[2]);
  return codes;
}

test('parity: transition table of src/state.ts identical to shared/transitions.mjs', () => {
  assert.deepEqual(stateTable(STATE_TS), JSON.parse(JSON.stringify(TRANSITIONS)));
});

test('parity: ABI codes of src/state.ts identical to STATUS_CODES', () => {
  assert.deepEqual(stateCodes(STATE_TS), { ...STATUS_CODES });
  // statusName(code) in state.ts covers every non-zero code with the right name.
  for (const [name, code] of Object.entries(STATUS_CODES)) {
    if (name === 'NONE') continue;
    assert.match(STATE_TS, new RegExp(`if \\(code == CODE_${name}\\) return STATUS_${name};`));
    assert.match(STATE_TS, new RegExp(`export const STATUS_${name} = '${name}';`));
  }
});

test('parity (mutation): a code or transition changed in state.ts is detected', () => {
  const badCode = STATE_TS.replace('export const CODE_VERIFIED: i32 = 4;', 'export const CODE_VERIFIED: i32 = 2;');
  assert.notEqual(badCode, STATE_TS);
  assert.notDeepEqual(stateCodes(badCode), { ...STATUS_CODES });
  const badTable = STATE_TS.replace("TRANSITIONS_VERIFIED: Array<string> = ['RELEASED'];", "TRANSITIONS_VERIFIED: Array<string> = ['RELEASED', 'REFUNDED'];");
  assert.notEqual(badTable, STATE_TS);
  assert.notDeepEqual(stateTable(badTable), JSON.parse(JSON.stringify(TRANSITIONS)));
});

test('state.ts: applyTransition(escrow, to: i32, event) writes status only if allowed, log.warning otherwise', () => {
  assert.match(STATE_TS, /export function applyTransition\(escrow: Escrow, to: i32, event: string\): bool \{/);
  const body = STATE_TS.slice(STATE_TS.indexOf('export function applyTransition'));
  const write = body.indexOf('escrow.status = next;');
  assert.ok(write > 0, 'status write missing');
  assert.ok(body.indexOf('nextStatus(from, target)') < write, 'nextStatus before the write');
  assert.match(body, /if \(next != target\) \{\s*log\.warning\([\s\S]*?\);\s*return false;\s*\}/);
  assert.match(body, /if \(from == target\) \{\s*log\.info\([\s\S]*?\);\s*return false;\s*\}/);
  assert.doesNotMatch(STATE_TS, /\bthrow\b|abort\(|log\.critical/);
  assert.equal((STATE_TS.match(/\.status\s*=(?!=)/g) || []).length, 1, 'a single status write in state.ts');
});
