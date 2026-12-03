// 'What to do now' of the signed plan (logic/signed-plan-guide.js): one row per situation, the three role items,
// and every key it returns present in the copy. The module itself must hold no human text, only copy keys.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { agreementGuide, GUIDE_PHASE } from '../apps/web/src/logic/signed-plan-guide.js';
import { COPY, hasCopy } from '../apps/web/src/copy/en.js';

const H = '0x' + '11'.repeat(20);
const T = '0x' + '22'.repeat(20);
const W = '0x' + '33'.repeat(20);
const X = '0x' + '44'.repeat(20);
const plan = Object.freeze({ v: 1, chainId: 11155111, escrow: '0x' + '55'.repeat(20), name: 'Kitchen', homeowner: H, trade: T, approver: W, steps: [], revision: 1, previous: null });
const status = (homeowner, trade, approver) => {
  const s = { homeowner, trade, approver };
  const missing = ['homeowner', 'trade', 'approver'].filter((r) => s[r] !== 'valid');
  return Object.freeze({ ...s, complete: missing.length === 0 && Object.values(s).every((v) => v === 'valid'), missing });
};
const NONE = status('missing', 'missing', 'missing');
const ALL = status('valid', 'valid', 'valid');
const keysOf = (g) => [g.title.key, ...(g.use ? [g.use.key] : []), ...g.items.map((i) => i.key)];

test('locked funds: nothing is asked, the guide says so', () => {
  const g = agreementGuide({ plan, status: ALL, account: H, locked: true });
  assert.equal(g.phase, GUIDE_PHASE.LOCKED);
  assert.equal(g.title.key, 'signed.guide.title.locked');
  assert.equal(g.use, null);
});

test('a plan that does not pass validation is to be fixed first', () => {
  const g = agreementGuide({ plan, status: NONE, account: H, valid: false });
  assert.equal(g.phase, GUIDE_PHASE.DRAFT);
  assert.equal(g.title.key, 'signed.guide.title.fix');
  assert.equal(g.use, null);
});

test('a signature being sent blocks the other actions', () => {
  const g = agreementGuide({ plan, status: NONE, account: H, busy: true });
  assert.equal(g.phase, GUIDE_PHASE.SIGNING);
  assert.equal(g.title.key, 'signed.guide.title.busy');
  assert.equal(g.use, null);
});

test('everyone signed and the homeowner is connected: lock the funds', () => {
  const g = agreementGuide({ plan, status: ALL, account: H });
  assert.equal(g.phase, GUIDE_PHASE.READY);
  assert.equal(g.title.key, 'signed.guide.title.lock');
  assert.equal(g.use, null);
});

test('everyone signed and another account is connected: the homeowner account is given in full', () => {
  const g = agreementGuide({ plan, status: ALL, account: T });
  assert.equal(g.phase, GUIDE_PHASE.READY);
  assert.equal(g.title.key, 'signed.guide.title.lockOther');
  assert.equal(g.use.key, 'signed.guide.use.connect');
  assert.equal(g.use.params.address, H);
});

test('no account connected: connect the wallet of the first missing signer', () => {
  const g = agreementGuide({ plan, status: NONE, account: null });
  assert.equal(g.phase, GUIDE_PHASE.SIGNING);
  assert.equal(g.title.key, 'signed.guide.title.connect');
  assert.equal(g.use.params.address, H);
});

test('the connected account must sign: read the plan and sign it', () => {
  const g = agreementGuide({ plan, status: status('missing', 'valid', 'valid'), account: H });
  assert.equal(g.phase, GUIDE_PHASE.SIGNING);
  assert.equal(g.title.key, 'signed.guide.title.signYou');
  assert.equal(g.use, null);
  assert.equal(g.role, 'homeowner');
});

test('the connected account has already signed: send the link to the next signer', () => {
  const g = agreementGuide({ plan, status: status('missing', 'valid', 'missing'), account: T });
  assert.equal(g.phase, GUIDE_PHASE.SIGNING);
  assert.equal(g.title.key, 'signed.guide.title.sendLink');
  assert.equal(g.title.params.address, H);
  assert.equal(g.use, null);
});

test('a wallet that is not part of the plan is told to connect the right account', () => {
  const g = agreementGuide({ plan, status: status('valid', 'missing', 'missing'), account: X });
  assert.equal(g.phase, GUIDE_PHASE.SIGNING);
  assert.equal(g.title.key, 'signed.guide.title.notParty');
  assert.equal(g.role, null);
  assert.equal(g.use.key, 'signed.guide.use.connect');
  assert.equal(g.use.params.address, T);
});

test('the items: always three lines in role order, at most one now', () => {
  const cases = [NONE, ALL, status('valid', 'missing', 'invalid'), status('missing', 'valid', 'valid'), status('valid', 'missing', 'missing')];
  for (const st of cases) {
    for (const account of [H, T, W, X, null]) {
      const g = agreementGuide({ plan, status: st, account });
      assert.deepEqual(g.items.map((i) => i.key), ['signed.guide.item.homeowner', 'signed.guide.item.trade', 'signed.guide.item.approver']);
      assert.ok(g.items.filter((i) => i.state === 'now').length <= 1);
    }
  }
});

test('homeowner signed, the others not: done, now, to do', () => {
  const g = agreementGuide({ plan, status: status('valid', 'missing', 'missing'), account: null });
  assert.deepEqual(g.items.map((i) => i.state), ['done', 'now', 'todo']);
});

test('every key returned is in the copy and starts with signed.guide.', () => {
  const all = [
    agreementGuide({ plan, status: ALL, account: H, locked: true }),
    agreementGuide({ plan, status: NONE, account: H, valid: false }),
    agreementGuide({ plan, status: NONE, account: H, busy: true }),
    agreementGuide({ plan, status: ALL, account: H }),
    agreementGuide({ plan, status: ALL, account: T }),
    agreementGuide({ plan, status: NONE, account: null }),
    agreementGuide({ plan, status: status('missing', 'valid', 'valid'), account: H }),
    agreementGuide({ plan, status: status('missing', 'valid', 'missing'), account: T }),
    agreementGuide({ plan, status: status('valid', 'missing', 'missing'), account: X }),
  ];
  const keys = new Set(all.flatMap(keysOf));
  for (const key of keys) {
    assert.match(key, /^signed\.guide\./, key);
    assert.equal(hasCopy(key), true, key);
    assert.ok(COPY[key].length > 0, key);
  }
  for (const key of ['signed.guide.heading', 'signed.guide.state.done', 'signed.guide.state.now', 'signed.guide.state.todo']) {
    assert.equal(hasCopy(key), true, key);
  }
});

test('the module holds no human text: its string literals are copy keys', () => {
  const src = readFileSync(new URL('../apps/web/src/logic/signed-plan-guide.js', import.meta.url), 'utf8');
  const code = src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
  const literals = code.match(/'(?:[^'\\\n]|\\.)*'/g) ?? [];
  for (const lit of literals) assert.doesNotMatch(lit, /\s[A-Za-z]/, lit);
  assert.doesNotMatch(src, /0x[0-9a-fA-F]{40}/);
});

test('results are frozen', () => {
  const g = agreementGuide({ plan, status: NONE, account: null });
  assert.equal(Object.isFrozen(g), true);
  assert.equal(Object.isFrozen(g.title), true);
  assert.equal(Object.isFrozen(g.items), true);
});
