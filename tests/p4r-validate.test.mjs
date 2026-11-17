import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { validateP4R } from '../scripts/p4r-validate.mjs';

const sample = () => JSON.parse(readFileSync(new URL('./fixtures/p4r-sample.json', import.meta.url), 'utf8'));

test('validateP4R accepts the synthetic P4R fixture (8 steps, 2 trades by the day, paid + returned = budget)', () => {
  const r = validateP4R(sample());
  assert.deepEqual(r.errors, []);
  assert.equal(r.ok, true);
  assert.equal(r.totals.budget, '1000000');
  assert.equal(BigInt(r.totals.paid) + BigInt(r.totals.returned), 1000000n);
});

test('the fixture is marked as a fixture, lives outside deployments/ and shows no address', () => {
  const raw = readFileSync(new URL('./fixtures/p4r-sample.json', import.meta.url), 'utf8');
  assert.equal(JSON.parse(raw).fixture, true);
  assert.doesNotMatch(raw, /0x[0-9a-fA-F]{40}/);
  assert.doesNotMatch(raw, /[0-9a-fA-F]{64}/);
});

test('validateP4R rejects a record with 7 steps', () => {
  const rec = sample();
  rec.stages.pop();
  const r = validateP4R(rec);
  assert.equal(r.ok, false);
  assert.ok(r.errors.some((e) => e.startsWith('stages: expected 8')));
});

test('validateP4R rejects a record without a stream paused for absence', () => {
  const rec = sample();
  for (const s of rec.streams) delete s.paused;
  const r = validateP4R(rec);
  assert.equal(r.ok, false);
  assert.ok(r.errors.some((e) => e.includes('paused by Reactive')));
});

test('validateP4R rejects a paused stream that was never stopped', () => {
  const rec = sample();
  for (const s of rec.streams) delete s.stoppedTx;
  assert.equal(validateP4R(rec).ok, false);
});

test('validateP4R rejects a balance different from the budget', () => {
  const rec = sample();
  rec.purchases[0].amount = '120001';
  const r = validateP4R(rec);
  assert.equal(r.ok, false);
  assert.ok(r.errors.some((e) => e.startsWith('balance:')));
});

test('validateP4R rejects a step by the day whose amount differs from what its streams paid', () => {
  const rec = sample();
  rec.stages[0].amount = '90000'; // the balance (counted through streams[]) stays right: only the step check catches it
  const r = validateP4R(rec);
  assert.ok(!r.errors.some((e) => e.startsWith('balance:')));
  assert.equal(r.ok, false);
  assert.ok(r.errors.some((e) => e.includes('paid by its streams')), r.errors.join('\n'));
  const b = sample();
  b.stages[7].outcome = 'RELEASED';
  assert.ok(validateP4R(b).errors.some((e) => e.includes('SETTLED or STOPPED')));
});

// The record written by scripts/live-p4.sh: its own `rec '…'` JavaScript snippets are replayed here with sample values
// (steps by the day SETTLED, tasks RELEASED), then sorted as the script does, and must pass validateP4R.
test('a record built by the snippets of scripts/live-p4.sh passes validateP4R (balance included)', () => {
  const src = readFileSync(new URL('../scripts/live-p4.sh', import.meta.url), 'utf8');
  const snippets = [...src.matchAll(/\brec '([^']+)'/g)].map((m) => m[1]);
  const pick = (needle) => {
    const s = snippets.find((x) => x.includes(needle));
    assert.ok(s, `snippet with ${needle}`);
    return new Function('r', 'a', s);
  };
  const r = { date: '', budget: '1000000', stages: [], streams: [], purchases: [] };
  pick('r.date=')(r, ['2026-11-17']);
  const buy = pick('r.purchases.push');
  const purchases = [
    ['2', 'Pool kit (panels) & fittings to seal', '120000'], ['2', 'Concrete, rebar, drainage gravel', '50000'],
    ['3', 'PVC pressure pipes & fittings', '30000'], ['5', 'Buried cable, switch box, 2 lights', '30000'],
    ['6', 'Liner', '50000'], ['7', 'Pump & sand filter', '50000'], ['7', 'Heat pump', '70000'],
    ['8', 'Coping, paving, plants', '50000'],
  ];
  purchases.forEach(([b, label, amount], i) => buy(r, [label, amount, b, `tx-buy-${i}`]));
  pick('trade:"Excavation crew"')(r, ['1', 'tx-open-1', 'tx-accept-1', 'tx-settle-1']);
  const task = pick('mode:"task"');
  const tasks = [
    ['2', 'Floor slab & walls', 'Mason', '70000'], ['3', 'Plumbing & pressure test', 'Plumber', '70000'],
    ['4', 'Backfill & coping beam', 'Mason', '50000'], ['5', 'Electrical', 'Electrician', '60000'],
    ['6', 'Liner & filling', 'Liner fitter', '50000'], ['7', 'Plant room: filtration & heat pump', 'Installer', '50000'],
  ];
  tasks.forEach(([n, stage, trade, amount], i) => task(r, [n, stage, trade, String(10 + i), amount, `tx-lock-${n}`, 'proof', `tx-proof-${n}`, `tx-rel-${n}`]));
  const kept = '65450';
  const back = '34550';
  pick('paused:{by:"reactive"')(r, ['2', kept, back, 'tx-open-8a', 'tx-checkin-8a', 'tx-pause-8a', 'tx-stop-8a']);
  pick('Second landscaper')(r, ['3', back, 'tx-open-8b', 'tx-accept-8b', 'tx-settle-8b']);
  r.stages.sort((x, y) => x.step - y.step);
  const v = validateP4R(r);
  assert.deepEqual(v.errors, []);
  assert.equal(r.stages[0].outcome, 'SETTLED');
  assert.equal(r.stages[1].outcome, 'RELEASED');
  assert.equal(BigInt(v.totals.paid) + BigInt(v.totals.returned), 1000000n);
});

test('validateP4R rejects 7 purchases, a missing role and a missing record', () => {
  const a = sample();
  a.purchases.pop();
  assert.equal(validateP4R(a).ok, false);
  const b = sample();
  b.streams = b.streams.filter((s) => s.role !== 'Excavation crew');
  assert.ok(validateP4R(b).errors.some((e) => e.includes('Excavation crew')));
  assert.equal(validateP4R(null).ok, false);
});

// Run 6 on Sepolia (17/11): cast 1.9 ignored the id filter of `cast logs <signature> <id>`, so every release and
// every settlement cited the first matching log. One callback = one transaction: a duplicated hash is refused.
test('validateP4R rejects the same Reactive transaction cited for two releases or two settlements', () => {
  const rec = sample();
  rec.stages[2].reactiveTx = rec.stages[1].reactiveTx;
  const r = validateP4R(rec);
  assert.equal(r.ok, false);
  assert.ok(r.errors.some((e) => e.includes('already cited by stages[1].reactiveTx')), r.errors.join('\n'));
  const s = sample();
  s.streams[2].callbacks[0].tx = s.streams[0].callbacks[0].tx.toUpperCase();
  assert.ok(validateP4R(s).errors.some((e) => e.includes('already cited by streams[0].callbacks[0]')));
});

// Run 7 on Sepolia (17/11): a release read before its log was served left an empty proof hash.
test('validateP4R rejects a released or refunded step without its Reactive callback transaction', () => {
  const rec = sample();
  rec.stages[1].reactiveTx = '';
  const r = validateP4R(rec);
  assert.equal(r.ok, false);
  assert.ok(r.errors.some((e) => e.includes('RELEASED needs its Reactive callback transaction')), r.errors.join('\n'));
});

test('validateP4R rejects a stream callback or event without its transaction', () => {
  const a = sample();
  a.streams[0].callbacks[0].tx = '';
  assert.ok(validateP4R(a).errors.some((e) => e.startsWith('streams[0].callbacks[0]: transaction missing')));
  const b = sample();
  b.streams[0].events[0].tx = '';
  assert.ok(validateP4R(b).errors.some((e) => e.startsWith('streams[0].events[0]: transaction missing')));
});
