// Simulated GraphQL endpoint (simulation mode), typed by packages/subgraph/schema.graphql
// and fed by the LOCAL_SIM fixture. No external network access: 127.0.0.1 only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { ROOT, readFrozenAbi } from './abi-utils.mjs';
import { buildStore, ESCROW_FIELDS, HANDLED_EVENTS } from '../packages/subgraph/mock/store.mjs';
import {
  handleGraphQLRequest, startMockServer, createRequestListener, parseSchema, loadFixtureEvents, loadFixture,
  FIXTURE_PATH, SCHEMA_PATH, HOST,
} from '../packages/subgraph/mock/server.mjs';

const SUBGRAPH = join(ROOT, 'packages', 'subgraph');
const SCHEMA = parseSchema(readFileSync(join(SUBGRAPH, 'schema.graphql'), 'utf8'));
const SCHEMA_FIELDS = [...SCHEMA.types.get('Escrow').keys()];
/** Selection of every field of a type; entity fields: sub-selection of their scalars. */
function selectionOf(typeName) {
  return [...SCHEMA.types.get(typeName)].map(([name, def]) => {
    if (!SCHEMA.types.has(def.type)) return name;
    const sub = [...SCHEMA.types.get(def.type)].filter(([, d]) => !SCHEMA.types.has(d.type)).map(([n]) => n);
    return `${name} { ${sub.join(' ')} }`;
  }).join(' ');
}
const ALL_FIELDS = selectionOf('Escrow');
const STATES = ['LOCKED', 'VERIFIED', 'RELEASED', 'REFUNDED'];
const TX = /^0x[0-9a-f]{64}$/;

// ------------------------------------------------------------------ fixture

test('local-sim.json fixture: events and arguments named as in the frozen ABI', () => {
  const fx = JSON.parse(readFileSync(FIXTURE_PATH, 'utf8'));
  assert.equal(fx.source, 'packages/contracts/test/LocalSim.t.sol');
  const abis = {
    DAOEscrow: readFrozenAbi('DAOEscrow').filter((e) => e.type === 'event'),
    ProofVerifier: readFrozenAbi('ProofVerifier').filter((e) => e.type === 'event'),
  };
  assert.ok(fx.events.length > 0);
  let prev = [0, -1];
  for (const ev of fx.events) {
    assert.equal(HANDLED_EVENTS[ev.event], ev.contract, `${ev.event}: contract`);
    const entry = abis[ev.contract].find((e) => e.name === ev.event);
    assert.ok(entry, `${ev.contract}.${ev.event} missing from the frozen ABI`);
    assert.deepEqual(Object.keys(ev.args).sort(), entry.inputs.map((i) => i.name).sort(), `${ev.event}: arguments`);
    assert.match(ev.txHash, /^0x[0-9a-fA-F]{64}$/);
    // Chronological order (block, logIndex) like graph-node.
    assert.ok(ev.blockNumber > prev[0] || (ev.blockNumber === prev[0] && ev.logIndex > prev[1]), 'event order');
    prev = [ev.blockNumber, ev.logIndex];
  }
});

test('store: the fixture yields at least one escrow per state, with the mapping semantics', () => {
  const warnings = [];
  const store = buildStore(loadFixtureEvents(), { warnings });
  assert.deepEqual(warnings, []);
  const byState = Object.fromEntries(STATES.map((s) => [s, [...store.values()].filter((e) => e.status === s)]));
  for (const s of STATES) assert.ok(byState[s].length >= 1, `no ${s} escrow`);
  for (const e of store.values()) {
    assert.deepEqual(Object.keys(e).sort(), [...ESCROW_FIELDS].sort());
    assert.deepEqual([...ESCROW_FIELDS].sort(), [...SCHEMA_FIELDS].sort(), 'store fields = schema fields');
    assert.equal(e.id, e.escrowId);
    assert.match(e.lockTxHash, TX);
    assert.ok(e.signer && e.deadline && e.dao && e.beneficiary && e.amount);
  }
});

test('store: EscrowTermsSet / MilestoneRegistered never create an escrow or change its state (only FundsLocked does NONE -> LOCKED)', () => {
  const base = { txHash: `0x${'1'.repeat(64)}`, blockNumber: 1, timestamp: 10 };
  const signer = `0x${'b'.repeat(40)}`;
  const warnings = [];
  const ignored = [];
  const pre = buildStore([
    { ...base, event: 'MilestoneRegistered', args: { escrowId: '3', signer } },
    { ...base, event: 'EscrowTermsSet', args: { escrowId: '3', signer, deadline: '99' } },
  ], { warnings, ignored });
  assert.equal(pre.has('3'), false, 'no escrow created without FundsLocked');
  assert.deepEqual(ignored.map((w) => `${w.escrowId}:${w.event}`), ['3:MilestoneRegistered', '3:EscrowTermsSet']);
  assert.deepEqual(warnings, []);
  // Actual lock() order: MilestoneRegistered, FundsLocked, EscrowTermsSet.
  const s = buildStore([
    { ...base, event: 'MilestoneRegistered', args: { escrowId: '4', signer } },
    { ...base, event: 'FundsLocked', args: { escrowId: '4', dao: `0x${'d'.repeat(40)}`, beneficiary: `0x${'e'.repeat(40)}`, amount: '5' } },
    { ...base, event: 'EscrowTermsSet', args: { escrowId: '4', signer, deadline: '99' } },
    { ...base, blockNumber: 2, event: 'MilestoneVerified', args: { escrowId: '4', proofHash: `0x${'a'.repeat(64)}`, signer, submitter: `0x${'c'.repeat(40)}` } },
    { ...base, blockNumber: 3, event: 'MilestoneRegistered', args: { escrowId: '4', signer: `0x${'f'.repeat(40)}` } },
    { ...base, blockNumber: 3, event: 'EscrowTermsSet', args: { escrowId: '4', signer, deadline: '100' } },
  ]);
  const e4 = s.get('4');
  assert.equal(e4.status, 'VERIFIED', 'EscrowTermsSet / MilestoneRegistered leave the state unchanged');
  assert.equal(e4.signer, signer);
  assert.equal(e4.deadline, '100');
});

test('store: forbidden transitions ignored with a warning (no exception)', () => {
  const base = { txHash: `0x${'1'.repeat(64)}`, blockNumber: 1, timestamp: 10 };
  const warnings = [];
  const store = buildStore([
    { ...base, event: 'MilestoneVerified', args: { escrowId: '9', proofHash: `0x${'a'.repeat(64)}`, signer: `0x${'b'.repeat(40)}`, submitter: `0x${'c'.repeat(40)}` } },
    { ...base, event: 'MilestoneRegistered', args: { escrowId: '7', signer: `0x${'b'.repeat(40)}` } },
    { ...base, event: 'FundsLocked', args: { escrowId: '7', dao: `0x${'d'.repeat(40)}`, beneficiary: `0x${'e'.repeat(40)}`, amount: '5' } },
    { ...base, event: 'FundsLocked', args: { escrowId: '7', dao: `0x${'0'.repeat(40)}`, beneficiary: `0x${'0'.repeat(40)}`, amount: '1' } },
    { ...base, blockNumber: 2, event: 'FundsRefunded', args: { escrowId: '7', dao: `0x${'d'.repeat(40)}`, amount: '5' } },
    { ...base, blockNumber: 3, event: 'FundsReleased', args: { escrowId: '7', beneficiary: `0x${'e'.repeat(40)}`, amount: '5', proofHash: `0x${'a'.repeat(64)}` } },
    { ...base, blockNumber: 3, logIndex: 1, event: 'MilestoneVerified', args: { escrowId: '7', proofHash: `0x${'a'.repeat(64)}`, signer: `0x${'b'.repeat(40)}`, submitter: `0x${'c'.repeat(40)}` } },
  ], { warnings });
  assert.equal(store.has('9'), false, 'NONE -> VERIFIED rejected: no escrow created');
  const e = store.get('7');
  assert.equal(e.status, 'REFUNDED');
  assert.equal(e.amount, '5', 'LOCKED -> LOCKED: no-op, fields unchanged');
  assert.equal(e.releaseTxHash, null, 'REFUNDED -> RELEASED rejected');
  assert.equal(e.proofTxHash, null, 'REFUNDED -> VERIFIED rejected');
  assert.deepEqual(warnings.map((w) => `${w.escrowId}:${w.event}`), ['9:MilestoneVerified', '7:FundsReleased', '7:MilestoneVerified']);
});

test('store: direct LOCKED -> RELEASED (reactive callback without EscrowVerified) allowed, REACTIVE path', () => {
  const base = { txHash: `0x${'1'.repeat(64)}`, blockNumber: 1, timestamp: 10 };
  const warnings = [];
  const store = buildStore([
    { ...base, event: 'FundsLocked', args: { escrowId: '7', dao: `0x${'d'.repeat(40)}`, beneficiary: `0x${'e'.repeat(40)}`, amount: '5' } },
    { ...base, txHash: `0x${'2'.repeat(64)}`, blockNumber: 2, event: 'FundsReleased', args: { escrowId: '7', beneficiary: `0x${'e'.repeat(40)}`, amount: '5', proofHash: `0x${'a'.repeat(64)}` } },
    { ...base, txHash: `0x${'3'.repeat(64)}`, blockNumber: 3, event: 'FundsRefunded', args: { escrowId: '7', dao: `0x${'d'.repeat(40)}`, amount: '5' } },
  ], { warnings });
  const e = store.get('7');
  assert.equal(e.status, 'RELEASED');
  assert.equal(e.releasePath, 'REACTIVE');
  assert.equal(e.releaseTxHash, `0x${'2'.repeat(64)}`);
  assert.equal(e.refundTxHash, null, 'RELEASED -> REFUNDED rejected');
  assert.deepEqual(warnings.map((w) => `${w.escrowId}:${w.event}`), ['7:FundsRefunded']);
});

// ------------------------------------------------------------------ GraphQL queries

test('escrows: each of the four states, schema fields only, tx hashes according to the step', async () => {
  const res = await handleGraphQLRequest({ query: `{ escrows(first: 100) { ${ALL_FIELDS} } }` });
  assert.equal(res.errors, undefined, JSON.stringify(res.errors));
  const rows = res.data.escrows;
  for (const s of STATES) assert.ok(rows.some((r) => r.status === s), `no ${s} escrow`);
  for (const r of rows) {
    assert.deepEqual(Object.keys(r).sort(), [...SCHEMA_FIELDS].sort());
    for (const k of Object.keys(r)) assert.ok(SCHEMA_FIELDS.includes(k), k);
    assert.ok(SCHEMA.enums.get('EscrowStatus').includes(r.status));
    assert.match(r.id, /^\d+$/);
    assert.match(r.amount, /^\d+$/, 'BigInt serialized as a string like The Graph');
    assert.match(r.lockTxHash, TX);
    if (r.status === 'REFUNDED') {
      assert.match(r.refundTxHash, TX);
      assert.equal(r.releaseTxHash, null);
      assert.ok(r.closedAt);
    }
    if (r.status === 'RELEASED') {
      assert.match(r.releaseTxHash, TX);
      assert.match(r.proofTxHash, TX);
      assert.equal(r.refundTxHash, null);
      assert.equal(r.proofHash.length, 66);
      assert.ok(r.closedAt && r.verifiedAt);
    }
    if (r.status === 'VERIFIED') {
      assert.match(r.proofTxHash, TX);
      assert.equal(r.releaseTxHash, null);
      assert.equal(r.closedAt, null);
    }
    if (r.status === 'LOCKED') {
      assert.equal(r.proofTxHash, null);
      assert.equal(r.releaseTxHash, null);
      assert.equal(r.refundTxHash, null);
    }
  }
});

test('escrows(where:{status: REFUNDED}) filters correctly (literal and variable)', async () => {
  const all = (await handleGraphQLRequest({ query: '{ escrows { id status } }' })).data.escrows;
  const expected = all.filter((r) => r.status === 'REFUNDED').map((r) => r.id);
  assert.ok(expected.length >= 1);
  const lit = await handleGraphQLRequest({ query: '{ escrows(where: { status: REFUNDED }) { id status refundTxHash } }' });
  assert.equal(lit.errors, undefined);
  assert.deepEqual(lit.data.escrows.map((r) => r.id), expected);
  for (const r of lit.data.escrows) assert.equal(r.status, 'REFUNDED');
  const viaVar = await handleGraphQLRequest({
    query: 'query Refunded($s: EscrowStatus!) { escrows(where: { status: $s }) { id } }',
    variables: { s: 'REFUNDED' },
  });
  assert.deepEqual(viaVar.data.escrows.map((r) => r.id), expected);
  const bad = await handleGraphQLRequest({ query: '{ escrows(where: { status: PENDING }) { id } }' });
  assert.ok(bad.errors?.length >= 1);
  assert.equal(bad.data, undefined);
});

test('escrow(id), pagination, sorting, dao/beneficiary filters', async () => {
  const one = await handleGraphQLRequest({ query: 'query One($id: ID!) { escrow(id: $id) { id status __typename } }', variables: { id: '1' } });
  assert.deepEqual(one, { data: { escrow: { id: '1', status: 'RELEASED', __typename: 'Escrow' } } });
  const missing = await handleGraphQLRequest({ query: '{ escrow(id: "999") { id } }' });
  assert.deepEqual(missing, { data: { escrow: null } });
  const page = await handleGraphQLRequest({ query: '{ a: escrows(first: 2, skip: 1, orderBy: lockedAt, orderDirection: desc) { id lockedAt } }' });
  const lockedAt = page.data.a.map((r) => BigInt(r.lockedAt));
  assert.equal(page.data.a.length, 2);
  assert.ok(lockedAt[0] >= lockedAt[1]);
  const byDao = await handleGraphQLRequest({ query: '{ escrows(where: { dao: "0x000000000000000000000000000000000000DA0B" }) { id dao } }' });
  assert.deepEqual(byDao.data.escrows, [{ id: '3', dao: '0x000000000000000000000000000000000000da0b' }]);
  const badFirst = await handleGraphQLRequest({ query: '{ escrows(first: 5000) { id } }' });
  assert.ok(badFirst.errors?.length >= 1);
});

test('unknown field: { errors: [...] } in The Graph format, without data', async () => {
  for (const query of [
    '{ escrows { id notAField } }',
    '{ escrow(id: "1") { id foo } }',
    '{ unknownRoot { id } }',
    '{ escrows(where: { amount_gt: "1" }) { id } }',
    '{ escrows(orderBy: nope) { id } }',
    'mutation { escrows { id } }',
    '{ escrows { id ',
  ]) {
    const res = await handleGraphQLRequest({ query });
    assert.equal(res.data, undefined, query);
    assert.ok(Array.isArray(res.errors) && res.errors.length >= 1, query);
    for (const e of res.errors) {
      assert.deepEqual(Object.keys(e), ['message']);
      assert.equal(typeof e.message, 'string');
    }
  }
  const res = await handleGraphQLRequest({ query: '{ escrows { id notAField } }' });
  assert.match(res.errors[0].message, /notAField/);
  assert.deepEqual(await handleGraphQLRequest({}), { errors: [{ message: 'Field `query` (string) is required' }] });
});

test('the mock reads schema.graphql: a schema without the field makes the query invalid', async () => {
  const s = parseSchema('enum EscrowStatus { LOCKED }\ntype Escrow @entity(immutable: false) {\n  "doc"\n  id: ID!\n  tags: [String!]!\n}\n');
  assert.deepEqual([...s.types.get('Escrow').keys()], ['id', 'tags']);
  assert.deepEqual(s.types.get('Escrow').get('tags'), { type: 'String', list: true, nonNull: true });
  assert.deepEqual(s.enums.get('EscrowStatus'), ['LOCKED']);
});

// ------------------------------------------------------------------ HTTP server

/** Calls the mock's HTTP listener with a simulated request (no socket). */
function callListener(listener, { method, url, body }) {
  return new Promise((resolvePromise) => {
    const req = Readable.from(body === undefined ? [] : [Buffer.from(body)]);
    req.method = method;
    req.url = url;
    const res = {
      writableEnded: false,
      status: null,
      headers: null,
      writeHead(status, headers) { this.status = status; this.headers = headers; },
      end(text) {
        this.writableEnded = true;
        resolvePromise({ status: this.status, headers: this.headers, json: text ? JSON.parse(text) : null });
      },
    };
    listener(req, res);
  });
}

test('mock HTTP listener (no socket): POST /graphql → 200 and the same response as handleGraphQLRequest', async () => {
  const listener = createRequestListener();
  const body = { query: '{ escrows(where: { status: REFUNDED }) { id status refundTxHash } }' };
  const ok = await callListener(listener, { method: 'POST', url: '/graphql', body: JSON.stringify(body) });
  assert.equal(ok.status, 200);
  assert.match(ok.headers['content-type'], /application\/json/);
  assert.deepEqual(ok.json, await handleGraphQLRequest(body));
  const errBody = { query: '{ escrows { nope } }' };
  const err = await callListener(listener, { method: 'POST', url: '/graphql?x=1', body: JSON.stringify(errBody) });
  assert.equal(err.status, 200);
  assert.deepEqual(err.json, await handleGraphQLRequest(errBody));
  assert.equal((await callListener(listener, { method: 'GET', url: '/graphql' })).status, 405);
  assert.equal((await callListener(listener, { method: 'POST', url: '/other', body: '{}' })).status, 404);
  const bad = await callListener(listener, { method: 'POST', url: '/graphql', body: '{not json' });
  assert.equal(bad.status, 400);
  assert.ok(Array.isArray(bad.json.errors));
});

test('startMockServer: listens on 127.0.0.1 only', () => {
  const src = readFileSync(join(SUBGRAPH, 'mock', 'server.mjs'), 'utf8');
  assert.equal(HOST, '127.0.0.1');
  assert.match(src, /server\.listen\(port, HOST,/);
  assert.equal((src.match(/\.listen\(/g) || []).length, 1, 'a single listen call, bound to HOST');
});

test('startMockServer({port:0}) on 127.0.0.1: POST /graphql → 200, same response as handleGraphQLRequest', async (t) => {
  let srv;
  try {
    srv = await startMockServer({ port: 0 });
  } catch (err) {
    if (err.code === 'EPERM') {
      // Environment without permission to listen locally (sandbox): the listener is covered without a socket above.
      t.skip('local listening forbidden by the environment (listen EPERM)');
      return;
    }
    throw err;
  }
  try {
    const url = new URL(srv.url);
    assert.equal(url.hostname, HOST);
    assert.equal(HOST, '127.0.0.1');
    assert.equal(url.pathname, '/graphql');
    const body = { query: '{ escrows(where: { status: REFUNDED }) { id status refundTxHash } }' };
    const res = await fetch(srv.url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
    assert.equal(res.status, 200);
    assert.match(res.headers.get('content-type'), /application\/json/);
    assert.deepEqual(await res.json(), await handleGraphQLRequest(body));

    const errBody = { query: '{ escrows { nope } }' };
    const errRes = await fetch(srv.url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(errBody) });
    assert.equal(errRes.status, 200);
    assert.deepEqual(await errRes.json(), await handleGraphQLRequest(errBody));

    const get = await fetch(srv.url);
    assert.equal(get.status, 405);
    await get.arrayBuffer();
    const other = await fetch(`http://${HOST}:${url.port}/other`, { method: 'POST', body: '{}' });
    assert.equal(other.status, 404);
    await other.arrayBuffer();
    const badJson = await fetch(srv.url, { method: 'POST', body: '{not json' });
    assert.equal(badJson.status, 400);
    assert.ok(Array.isArray((await badJson.json()).errors));
  } finally {
    await srv.close();
  }
});

// ------------------------------------------------------------------ scenarios (verification, fallback, extensions, skipped callbacks)

/** Reference GraphQL query (identical in live and mock mode). */
const REFERENCE_QUERY = `{ escrows { id dao beneficiary amount signer deadline status proofHash verifiedAt claimableAt
  releasePath lockTxHash verifyTxHash releaseTxHash refundTxHash callbackSkippedCount
  deadlineExtensions { oldDeadline newDeadline txHash } callbackSkips { action stateCode txHash } } }`;

const FIXTURE = loadFixture();
const fixtureEvent = (escrowId, event) => FIXTURE.events.filter((e) => e.args.escrowId === escrowId && e.event === event);

async function referenceRows() {
  const res = await handleGraphQLRequest({ query: REFERENCE_QUERY });
  assert.equal(res.errors, undefined, JSON.stringify(res.errors));
  return new Map(res.data.escrows.map((r) => [r.id, r]));
}

test('fixture: verification, fallback, extension and skipped-callback scenarios present, simulated data flagged, fallbackDelay = the contract\'s DEFAULT_FALLBACK_DELAY', () => {
  assert.equal(FIXTURE.simulated, true);
  assert.match(FIXTURE.description, /SIMULATED/);
  assert.equal(FIXTURE.v1Source, 'packages/contracts/test/DAOEscrowV1.t.sol');
  const sol = readFileSync(join(ROOT, 'packages', 'contracts', 'src', 'DAOEscrow.sol'), 'utf8');
  assert.match(sol, /DEFAULT_FALLBACK_DELAY = 1 days;/);
  assert.equal(FIXTURE.fallbackDelay, String(24 * 60 * 60));
  for (const ev of ['EscrowVerified', 'DeadlineExtended', 'FallbackClaimed', 'CallbackSkipped']) {
    assert.ok(FIXTURE.events.some((e) => e.event === ev), `${ev} missing from the fixture`);
  }
  // claimFallback emits FundsReleased then FallbackClaimed in the same transaction (DAOEscrow.sol).
  const [claim] = fixtureEvent('6', 'FallbackClaimed');
  const [rel] = fixtureEvent('6', 'FundsReleased');
  assert.equal(claim.txHash, rel.txHash);
  assert.ok(claim.logIndex > rel.logIndex);
  assert.ok(BigInt(claim.timestamp) >= BigInt(fixtureEvent('6', 'EscrowVerified')[0].args.verifiedAt) + BigInt(FIXTURE.fallbackDelay),
    'fallback claim after verifiedAt + fallbackDelay');
});

test('bytes4 callback selectors of the fixture = methodIdentifiers of the forge artifact (if present)', () => {
  const fns = readFrozenAbi('DAOEscrow').filter((e) => e.type === 'function').map((e) => e.name);
  assert.ok(fns.includes('releaseFunds') && fns.includes('refundExpired'));
  const art = join(ROOT, 'out', 'DAOEscrow.sol', 'DAOEscrow.json');
  const actions = new Set(FIXTURE.events.filter((e) => e.event === 'CallbackSkipped').map((e) => e.args.action));
  assert.deepEqual([...actions].sort(), ['0x1395b624', '0x67e6bdf1']);
  if (!existsSync(art)) return; // forge artifact missing: the cross-check is not possible here
  const ids = JSON.parse(readFileSync(art, 'utf8')).methodIdentifiers ?? {};
  assert.equal(`0x${ids['releaseFunds(address,uint256,bytes32)']}`, '0x1395b624');
  assert.equal(`0x${ids['refundExpired(address,uint256)']}`, '0x67e6bdf1');
});

test('reference query: reactive release scenario (RELEASED, REACTIVE, verifiedAt, claimableAt, hashes)', async () => {
  const rows = await referenceRows();
  const r = rows.get('5');
  const [verified] = fixtureEvent('5', 'EscrowVerified');
  assert.equal(r.status, 'RELEASED');
  assert.equal(r.releasePath, 'REACTIVE');
  assert.equal(r.verifiedAt, verified.args.verifiedAt);
  assert.equal(r.claimableAt, (BigInt(verified.args.verifiedAt) + BigInt(FIXTURE.fallbackDelay)).toString());
  assert.equal(r.lockTxHash, fixtureEvent('5', 'FundsLocked')[0].txHash);
  assert.equal(r.verifyTxHash, verified.txHash);
  assert.equal(r.releaseTxHash, fixtureEvent('5', 'FundsReleased')[0].txHash);
  for (const k of ['lockTxHash', 'verifyTxHash', 'releaseTxHash']) assert.match(r[k], TX, k);
  assert.equal(r.refundTxHash, null);
  assert.equal(r.proofHash, verified.args.proofHash);
});

test('VERIFIED escrow (without EscrowVerified): verifyTxHash = proof transaction, claimableAt null', async () => {
  const rows = await referenceRows();
  const r = rows.get('3');
  assert.equal(r.status, 'VERIFIED');
  assert.equal(r.verifyTxHash, fixtureEvent('3', 'MilestoneVerified')[0].txHash);
  assert.equal(r.claimableAt, null);
  assert.equal(r.releasePath, null);
});

test('fallback scenario: RELEASED, FALLBACK, releaseTxHash = FallbackClaimed transaction', async () => {
  const rows = await referenceRows();
  const r = rows.get('6');
  const [claim] = fixtureEvent('6', 'FallbackClaimed');
  assert.equal(r.status, 'RELEASED');
  assert.equal(r.releasePath, 'FALLBACK');
  assert.equal(r.releaseTxHash, claim.txHash);
  assert.equal(r.proofHash, claim.args.proofHash);
  assert.equal(r.claimableAt, (BigInt(fixtureEvent('6', 'EscrowVerified')[0].args.verifiedAt) + BigInt(FIXTURE.fallbackDelay)).toString());
  const one = await handleGraphQLRequest({ query: '{ escrow(id: "6") { releasedAmount closedAt } }' });
  assert.equal(one.data.escrow.releasedAmount, claim.args.amount);
  assert.equal(one.data.escrow.closedAt, String(claim.timestamp));
});

test('refund scenario: REFUNDED and refundTxHash set, no release path', async () => {
  const rows = await referenceRows();
  for (const id of ['2', '8']) {
    const r = rows.get(id);
    assert.equal(r.status, 'REFUNDED', id);
    assert.equal(r.refundTxHash, fixtureEvent(id, 'FundsRefunded')[0].txHash, id);
    assert.equal(r.releasePath, null, id);
    assert.equal(r.releaseTxHash, null, id);
  }
});

test('FallbackClaimed replayed on a REFUNDED escrow: status stays REFUNDED, nothing is written', () => {
  const warnings = [];
  const replay = {
    contract: 'DAOEscrow', event: 'FallbackClaimed', txHash: `0x${'9'.repeat(64)}`, blockNumber: 999, logIndex: 0, timestamp: 1800000000,
    args: { escrowId: '8', beneficiary: '0x000000000000000000000000000000000000be06', amount: '50000000000', proofHash: `0x${'a'.repeat(64)}` },
  };
  const store = buildStore([...FIXTURE.events, replay], { warnings, fallbackDelay: FIXTURE.fallbackDelay });
  const e = store.get('8');
  assert.equal(e.status, 'REFUNDED');
  assert.equal(e.releasePath, null);
  assert.equal(e.releaseTxHash, null);
  assert.equal(e.proofHash, null);
  assert.deepEqual(warnings.map((w) => `${w.escrowId}:${w.event}`), ['8:FallbackClaimed']);
  assert.match(warnings[0].reason, /REFUNDED -> RELEASED/);
});

test('release path: FundsReleased then FallbackClaimed (same tx) → FALLBACK; FallbackClaimed from another tx ignored', () => {
  const lock = { event: 'FundsLocked', txHash: `0x${'1'.repeat(64)}`, blockNumber: 1, logIndex: 0, timestamp: 1, args: { escrowId: '1', dao: `0x${'d'.repeat(40)}`, beneficiary: `0x${'e'.repeat(40)}`, amount: '5' } };
  const rel = (tx, block) => ({ event: 'FundsReleased', txHash: tx, blockNumber: block, logIndex: 0, timestamp: block, args: { escrowId: '1', beneficiary: `0x${'e'.repeat(40)}`, amount: '5', proofHash: `0x${'a'.repeat(64)}` } });
  const claim = (tx, block) => ({ event: 'FallbackClaimed', txHash: tx, blockNumber: block, logIndex: 1, timestamp: block, args: { escrowId: '1', beneficiary: `0x${'e'.repeat(40)}`, amount: '5', proofHash: `0x${'a'.repeat(64)}` } });
  const txA = `0x${'a'.repeat(64)}`;
  const txB = `0x${'b'.repeat(64)}`;
  const same = buildStore([lock, rel(txA, 2), claim(txA, 2)]).get('1');
  assert.equal(same.releasePath, 'FALLBACK');
  assert.equal(same.releaseTxHash, txA);
  const warnings = [];
  const other = buildStore([lock, rel(txA, 2), claim(txB, 3)], { warnings }).get('1');
  assert.equal(other.releasePath, 'REACTIVE', 'reactive release kept');
  assert.equal(other.releaseTxHash, txA);
  assert.deepEqual(warnings.map((w) => w.event), ['FallbackClaimed']);
  // FallbackClaimed alone (LOCKED -> RELEASED): FALLBACK path, transition applied.
  const alone = buildStore([lock, claim(txB, 3)]).get('1');
  assert.equal(alone.status, 'RELEASED');
  assert.equal(alone.releasePath, 'FALLBACK');
});

test('extension scenario: deadline = last newDeadline, ordered history, counter', async () => {
  const rows = await referenceRows();
  const r = rows.get('7');
  const ext = fixtureEvent('7', 'DeadlineExtended');
  assert.equal(ext.length, 2);
  assert.equal(r.status, 'LOCKED', 'an extension does not change the state');
  assert.equal(r.deadline, ext.at(-1).args.newDeadline);
  assert.deepEqual(r.deadlineExtensions, ext.map((e) => ({ oldDeadline: e.args.oldDeadline, newDeadline: e.args.newDeadline, txHash: e.txHash })));
  for (let i = 1; i < r.deadlineExtensions.length; i += 1) {
    assert.equal(r.deadlineExtensions[i].oldDeadline, r.deadlineExtensions[i - 1].newDeadline, 'extensions are chained');
  }
  const one = await handleGraphQLRequest({ query: '{ escrow(id: "7") { deadlineExtensionCount deadlineExtensions { id logIndex blockNumber escrow { id status } } } }' });
  assert.equal(one.errors, undefined, JSON.stringify(one.errors));
  assert.equal(one.data.escrow.deadlineExtensionCount, '2');
  for (const [i, d] of one.data.escrow.deadlineExtensions.entries()) {
    assert.equal(d.id, `${ext[i].txHash}-${ext[i].logIndex}`);
    assert.deepEqual(d.escrow, { id: '7', status: 'LOCKED' });
  }
});

test('skipped callback scenario: callbackSkippedCount = number of entries, action as hexadecimal bytes4', async () => {
  const rows = await referenceRows();
  for (const r of rows.values()) {
    assert.equal(r.callbackSkippedCount, String(r.callbackSkips.length), `escrow ${r.id}`);
    for (const s of r.callbackSkips) {
      assert.match(s.action, /^0x[0-9a-f]{8}$/);
      assert.ok(Number.isInteger(s.stateCode) && s.stateCode >= 0 && s.stateCode <= 4);
      assert.match(s.txHash, TX);
    }
  }
  assert.deepEqual(rows.get('5').callbackSkips, [{ action: '0x1395b624', stateCode: 2, txHash: fixtureEvent('5', 'CallbackSkipped')[0].txHash }]);
  assert.equal(rows.get('5').status, 'RELEASED', 'skipped callback: state unchanged');
  assert.deepEqual(rows.get('8').callbackSkips, [{ action: '0x67e6bdf1', stateCode: 1, txHash: fixtureEvent('8', 'CallbackSkipped')[0].txHash }]);
  assert.equal(rows.get('8').status, 'REFUNDED');
  assert.equal(rows.get('1').callbackSkippedCount, '0');
  assert.deepEqual(rows.get('1').deadlineExtensions, []);
});

test('store: non-bytes4 action rejected; log of an unknown escrow ignored without exception', () => {
  const ev = { event: 'CallbackSkipped', txHash: `0x${'1'.repeat(64)}`, blockNumber: 1, logIndex: 0, timestamp: 1, args: { escrowId: '1', action: '0x1395b6', state: 2 } };
  assert.throws(() => buildStore([ev]), /4 bytes/);
  const ignored = [];
  const s = buildStore([{ ...ev, args: { ...ev.args, action: '0x1395b624' } }], { ignored });
  assert.equal(s.size, 0);
  assert.deepEqual(ignored, [{ escrowId: '1', event: 'CallbackSkipped' }]);
});

test('introspection: fields and entities of the schema read from schema.graphql', async () => {
  assert.equal(SCHEMA_PATH, join(SUBGRAPH, 'schema.graphql'));
  const src = readFileSync(join(SUBGRAPH, 'mock', 'server.mjs'), 'utf8');
  assert.doesNotMatch(src, /type Escrow|enum ReleasePath|callbackSkippedCount/, 'schema not copied into the mock');
  const res = await handleGraphQLRequest({ query: `{
    escrow: __type(name: "Escrow") { name kind fields { name type { kind name ofType { kind name ofType { kind name ofType { kind name } } } } } }
    ext: __type(name: "DeadlineExtension") { name kind fields { name } }
    skip: __type(name: "CallbackSkip") { name fields { name } }
    path: __type(name: "ReleasePath") { kind enumValues { name } }
    none: __type(name: "Nope") { name } }` });
  assert.equal(res.errors, undefined, JSON.stringify(res.errors));
  const fields = new Map(res.data.escrow.fields.map((f) => [f.name, f.type]));
  for (const f of ['verifiedAt', 'claimableAt', 'releasePath', 'callbackSkippedCount', 'deadlineExtensionCount',
    'verifyTxHash', 'releaseTxHash', 'deadlineExtensions', 'callbackSkips']) {
    assert.ok(fields.has(f), `Escrow.${f} not introspectable`);
  }
  assert.deepEqual(fields.get('releasePath'), { kind: 'ENUM', name: 'ReleasePath', ofType: null });
  assert.equal(fields.get('callbackSkippedCount').kind, 'NON_NULL');
  assert.equal(fields.get('deadlineExtensions').ofType.kind, 'LIST');
  assert.equal(fields.get('deadlineExtensions').ofType.ofType.ofType.name, 'DeadlineExtension');
  assert.deepEqual(res.data.ext.fields.map((f) => f.name),
    ['id', 'escrow', 'oldDeadline', 'newDeadline', 'txHash', 'logIndex', 'blockNumber', 'timestamp']);
  assert.ok(res.data.skip.fields.some((f) => f.name === 'action') && res.data.skip.fields.some((f) => f.name === 'stateCode'));
  assert.deepEqual(res.data.path, { kind: 'ENUM', enumValues: [{ name: 'REACTIVE' }, { name: 'FALLBACK' }] });
  assert.equal(res.data.none, null);
  const bad = await handleGraphQLRequest({ query: '{ __type(name: "Escrow") { nope } }' });
  assert.ok(bad.errors?.length >= 1);
});

test('log fields require a sub-selection; releasePath filter is typed', async () => {
  const noSub = await handleGraphQLRequest({ query: '{ escrows { id callbackSkips } }' });
  assert.ok(noSub.errors?.length >= 1 && noSub.data === undefined);
  const badSub = await handleGraphQLRequest({ query: '{ escrows { id callbackSkips { nope } } }' });
  assert.match(badSub.errors[0].message, /CallbackSkip.*nope/);
  const fb = await handleGraphQLRequest({ query: '{ escrows(where: { releasePath: FALLBACK }) { id releasePath } }' });
  assert.deepEqual(fb.data.escrows, [{ id: '6', releasePath: 'FALLBACK' }]);
  const bad = await handleGraphQLRequest({ query: '{ escrows(where: { releasePath: MANUAL }) { id } }' });
  assert.ok(bad.errors?.length >= 1);
});

test('RUNBOOK: subgraph section (codegen, build, deploy with a version label, GRAPH_DEPLOY_KEY by name, check queries)', () => {
  const md = readFileSync(join(ROOT, 'docs', 'RUNBOOK.md'), 'utf8');
  // The level-2 section that documents graph codegen (whatever its title).
  const section = md.split(/^## /m).find((s) => s.includes('graph codegen'));
  assert.ok(section, 'RUNBOOK section with graph codegen missing');
  assert.match(section, /graph build --network sepolia --network-file networks\.json/);
  assert.match(section, /graph deploy "\$GRAPH_STUDIO_SUBGRAPH_SLUG" --deploy-key "\$GRAPH_DEPLOY_KEY"[^\n]*--version-label/);
  for (const f of ['releasePath', 'claimableAt', 'deadlineExtensions', 'callbackSkips', 'verifyTxHash']) assert.match(section, new RegExp(f));
  assert.doesNotMatch(md, /GRAPH_DEPLOY_KEY\s*=\s*\S/);
});
