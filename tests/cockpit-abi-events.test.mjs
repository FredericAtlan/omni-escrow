// The animated events of the cockpit exist in the frozen ABI, read from its files.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { ROOT } from './abi-utils.mjs';
import { eventIndex, eventNames, eventSignature, validateEventTable } from '../apps/web/src/logic/abi-events.js';
import {
  ANIMATED_EVENTS, EDGES, EVENT_CONTRACT, EVENT_HERE, EVENT_RANK, EVENT_TO_EDGES, EVENT_TO_STATE, READ_EVENT_CONTRACT,
} from '../apps/web/src/logic/graph-model.js';

const readAbi = (name) => JSON.parse(readFileSync(join(ROOT, 'packages', 'contracts', 'abi', `${name}.json`), 'utf8'));
const ABIS = { DAOEscrow: readAbi('DAOEscrow'), ProofVerifier: readAbi('ProofVerifier') };

// Required list, compared with the ABI read from disk.
const REQUIRED = ['FundsLocked', 'MilestoneVerified', 'EscrowVerified', 'FundsReleased', 'FundsRefunded', 'FallbackClaimed', 'DeadlineExtended'];

test('eventNames() finds each animated event in packages/contracts/abi/*.json', () => {
  const all = new Set([...eventNames(ABIS.DAOEscrow), ...eventNames(ABIS.ProofVerifier)]);
  for (const name of REQUIRED) assert.ok(all.has(name), `${name} missing from the frozen ABI`);
  assert.deepEqual([...ANIMATED_EVENTS].sort(), [...REQUIRED].sort());
});

// EscrowVerified is the only event without an edge: it comes from DAOEscrow.recordVerification, a direct call by an
// account (E1: the visitor), never a Reactive callback (audit, M14); its halo lands on DAOEscrow.
const NO_EDGE = Object.freeze({ EscrowVerified: 'escrow' });

test('each animated event has at least one existing edge in EVENT_TO_EDGES (EscrowVerified: none, halo on DAOEscrow)', () => {
  const edgeIds = new Set(EDGES.map((e) => e.id));
  for (const name of REQUIRED) {
    assert.ok(Array.isArray(EVENT_TO_EDGES[name]), `${name} missing from EVENT_TO_EDGES`);
    if (NO_EDGE[name]) {
      assert.deepEqual([...EVENT_TO_EDGES[name]], [], `${name}: no edge`);
      assert.equal(EVENT_HERE[name], NO_EDGE[name], `${name}: halo on ${NO_EDGE[name]}`);
      continue;
    }
    assert.ok(EVENT_TO_EDGES[name].length > 0, `${name} has no edge`);
    for (const id of EVENT_TO_EDGES[name]) assert.ok(edgeIds.has(id), `${name} → unknown edge ${id}`);
  }
});

test('no table entry refers to a name missing from the ABI; exact emitting contract', () => {
  const { index, conflicts } = eventIndex(ABIS);
  assert.deepEqual(conflicts, []);
  for (const table of [EVENT_TO_EDGES, EVENT_CONTRACT, EVENT_TO_STATE, EVENT_RANK]) {
    for (const name of Object.keys(table)) assert.ok(index.has(name), `${name} missing from the ABI`);
  }
  assert.deepEqual(validateEventTable(EVENT_CONTRACT, ABIS), []);
  assert.deepEqual(Object.keys(EVENT_CONTRACT).sort(), Object.keys(EVENT_TO_EDGES).sort());
  // Events read but never animated (CallbackSkipped): same ABI check, and never in the animated tables.
  assert.deepEqual(validateEventTable(READ_EVENT_CONTRACT, ABIS), []);
  assert.deepEqual(Object.keys(READ_EVENT_CONTRACT), ['CallbackSkipped']);
  for (const name of Object.keys(READ_EVENT_CONTRACT)) assert.ok(!(name in EVENT_TO_EDGES) && !(name in EVENT_CONTRACT));
});

test('validateEventTable detects an invented name or a wrong contract (mutation)', () => {
  // Messages from the copy table (copy keys error.abi.missing, error.abi.wrongContract).
  assert.deepEqual(validateEventTable({ FundsUnlocked: 'DAOEscrow' }, ABIS), ['FundsUnlocked is missing from the ABIs']);
  assert.deepEqual(validateEventTable({ MilestoneVerified: 'DAOEscrow' }, ABIS), ['MilestoneVerified is emitted by ProofVerifier, not DAOEscrow']);
});

test('eventSignature() reuses the signatures of the frozen ABI', () => {
  assert.equal(eventSignature(ABIS.DAOEscrow, 'FundsLocked'), 'FundsLocked(uint256,address,address,uint256)');
  assert.equal(eventSignature(ABIS.DAOEscrow, 'FundsReleased'), 'FundsReleased(uint256,address,uint256,bytes32)');
  assert.equal(eventSignature(ABIS.DAOEscrow, 'DeadlineExtended'), 'DeadlineExtended(uint256,uint64,uint64)');
  assert.equal(eventSignature(ABIS.ProofVerifier, 'MilestoneVerified'), 'MilestoneVerified(uint256,bytes32,address,address)');
  assert.equal(eventSignature(ABIS.ProofVerifier, 'FundsLocked'), null);
  assert.throws(() => eventNames({ abi: [] }), TypeError);
});

test('logic/abi.js imports the frozen files (no copied list of events)', () => {
  const src = readFileSync(join(ROOT, 'apps', 'web', 'src', 'logic', 'abi.js'), 'utf8');
  assert.match(src, /packages\/contracts\/abi\/DAOEscrow\.json/);
  assert.match(src, /packages\/contracts\/abi\/ProofVerifier\.json/);
  const helpers = readFileSync(join(ROOT, 'apps', 'web', 'src', 'logic', 'abi-events.js'), 'utf8');
  for (const name of REQUIRED) assert.ok(!helpers.includes(name), `${name} copied into abi-events.js`);
});
