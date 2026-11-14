// Scenario catalog: public table config/scenario-tests.json: every scenario of
// the scenario definitions maps to Foundry tests that really exist under packages/contracts/test (test/security
// included); the level 3 'Prove' line shows their names instead of 'Test mapping not supplied yet'.
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { t } from '../apps/web/src/copy/en.js';
import { isTestRef, PROVE_KIND, proveLine } from '../apps/web/src/logic/prove-map.js';
import { SCENARIO_IDS } from '../apps/web/src/logic/scenarios.js';
import { ROOT } from './abi-utils.mjs';
import { read } from './cockpit-scenario-helpers.mjs';

const MAP = JSON.parse(read('config', 'scenario-tests.json'));
const UNMAPPED = t('mode.prove.unmapped');
const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Scenario ids of the catalog, as listed in the scenario definitions ('Single' and 'Chained' scenarios). */
function catalogIds() {
  return ['S1', 'S2', 'S3', 'S4', 'S5', 'E1', 'E2', 'E3', 'E4', 'E5', 'E6'];
}

/** Does `file` declare `contract <contract>` and, in it, `function <test>(`? (comments stripped). */
function declares(file, contract, fn) {
  const src = readFileSync(join(ROOT, file), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
  const start = src.search(new RegExp(`\\bcontract\\s+${escapeRe(contract)}\\b`));
  if (start < 0) return { contract: false, fn: false };
  const next = src.slice(start + 1).search(/\n(abstract\s+)?contract\s+\w+/);
  const body = next < 0 ? src.slice(start) : src.slice(start, start + 1 + next);
  return { contract: true, fn: new RegExp(`\\bfunction\\s+${escapeRe(fn)}\\s*\\(`).test(body) };
}

test('config/scenario-tests.json covers every scenario of the catalog, and nothing else', () => {
  const ids = catalogIds();
  assert.equal(ids.length, 11, 'S1 to S5 and E1 to E6');
  assert.deepEqual([...ids].sort(), [...SCENARIO_IDS].sort(), 'cockpit catalog = scenario definitions');
  assert.deepEqual(Object.keys(MAP).sort(), [...ids].sort());
  for (const [id, list] of Object.entries(MAP)) {
    assert.ok(Array.isArray(list), `${id}: array expected`);
    for (const ref of list) {
      assert.deepEqual(Object.keys(ref).sort(), ['contract', 'file', 'test'], `${id}: keys file, contract, test`);
      assert.ok(isTestRef(ref), `${id}: malformed entry ${JSON.stringify(ref)}`);
    }
  }
});

test('every cited test exists: file under packages/contracts/test, contract and function <name>( declared', () => {
  let count = 0;
  const files = new Set();
  for (const [id, list] of Object.entries(MAP)) {
    for (const { file, contract, test: fn } of list) {
      assert.ok(file.startsWith('packages/contracts/test/'), `${id}: ${file}`);
      assert.ok(existsSync(join(ROOT, file)), `${id}: missing file ${file}`);
      const found = declares(file, contract, fn);
      assert.ok(found.contract, `${id}: contract ${contract} missing from ${file}`);
      assert.ok(found.fn, `${id}: function ${fn}( missing from ${contract} (${file})`);
      assert.match(fn, /^test(Fuzz)?_/, `${id}: ${fn} is a forge test function`);
      count += 1;
      files.add(file);
    }
  }
  assert.ok(count >= SCENARIO_IDS.length);
  assert.ok([...files].some((f) => f.startsWith('packages/contracts/test/security/')), 'test/security is cited');
});

const stripComments = (s) => s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
/** Body of `function <fn>(` in `src`, up to the next function declaration ('' if absent). */
function bodyIn(src, fn) {
  const start = src.search(new RegExp(`\\bfunction\\s+${escapeRe(fn)}\\s*\\(`));
  if (start < 0) return '';
  const next = src.slice(start + 1).search(/\bfunction\s+\w+\s*\(/);
  return next < 0 ? src.slice(start) : src.slice(start, start + 1 + next);
}
/**
 * Body of the test `fn` of `file`, plus the bodies of the internal helpers it calls (`_lock(`, `_submit(`…), declared
 * in the same file or in the shared base packages/contracts/test/utils/EscrowTestBase.sol (two levels).
 */
function testBody(file, fn) {
  const srcs = [file, 'packages/contracts/test/utils/EscrowTestBase.sol']
    .filter((f) => existsSync(join(ROOT, f))).map((f) => stripComments(readFileSync(join(ROOT, f), 'utf8')));
  const own = bodyIn(srcs[0], fn);
  let text = own;
  let frontier = [own];
  const seen = new Set([fn]);
  for (let depth = 0; depth < 2; depth += 1) {
    const found = [];
    for (const b of frontier) {
      for (const [, helper] of b.matchAll(/\b(_\w+)\s*\(/g)) {
        if (seen.has(helper)) continue;
        seen.add(helper);
        const hb = srcs.map((s) => bodyIn(s, helper)).find(Boolean);
        if (hb) found.push(hb);
      }
    }
    text += `\n${found.join('\n')}`;
    frontier = found;
  }
  return own ? text : '';
}

// Relevance: what each scenario exercises on-chain (functions and events of the frozen ABI, or the
// bounded CRON tick of E5). Every test cited for a scenario must call or check at least one of them.
const RELEVANT = Object.freeze({
  S1: /\b(releaseFunds|FundsReleased|submitProof)\b/,
  S2: /\b(refundExpired|FundsRefunded)\b/,
  S3: /\bsubmitProof\b/,
  S4: /\b(extendDeadline|DeadlineExtended|refundExpired)\b/,
  S5: /\b(refund|FundsRefunded)\b/,
  E1: /\b(claimFallback|FallbackClaimed)\b/,
  E2: /\b(refundExpired|CallbackSkipped|releaseFunds)\b/,
  E3: /\b(extendDeadline|DeadlineExtended|recordVerification)\b/,
  E4: /\b(coverDebt|pay)\b/,
  E5: /(tick|batch)/i, // bounded CRON tick (maxPerTick)
  E6: /\bsubmitProof\b/,
});

test('each cited test is relevant to its scenario (it exercises the function or the event of the scenario)', () => {
  assert.deepEqual(Object.keys(RELEVANT).sort(), Object.keys(MAP).sort());
  for (const [id, list] of Object.entries(MAP)) {
    // Every scenario of the catalog: either real tests, or an empty list shown honestly at level 3.
    if (list.length === 0) {
      assert.equal(proveLine(id, MAP).text, t('mode.prove.none'), `${id}: empty list shown honestly`);
      continue;
    }
    for (const { file, test: fn } of list) {
      const body = testBody(file, fn);
      assert.ok(body, `${id}: body of ${fn} not found`);
      assert.match(body, RELEVANT[id], `${id}: ${fn} (${file}) does not exercise ${RELEVANT[id]}`);
    }
  }
  // Scenario-specific tests: dedicated and targeted.
  const named = (id) => MAP[id].map((r) => r.test).join(' ');
  assert.match(named('S4'), /ExtendDeadline|ExtendedDeadline/, 'S4: extension test');
  assert.match(named('S5'), /Refund/, 'S5: manual refund test');
  assert.match(named('E2'), /RefundExpiredThenProof|LateCallbackSkipped/, 'E2b: refund then late proof ignored');
  assert.match(named('E2'), /M1_ProofAfterDeadline/, 'E2: security finding M-1 is proven by its test');
  assert.match(named('E3'), /ExtendDeadline|ExtendedDeadline/, 'E3: extension');
  assert.match(named('E5'), /Tick_IsBounded/, 'E5: bounded CRON tick');
  assert.doesNotMatch('function test_x() public { escrow.lock(a, 1, s, d); }', RELEVANT.S4, 'safeguard: a test without an extension is rejected for S4');
});

test('the check fails for a missing test (safeguard)', () => {
  assert.deepEqual(declares('packages/contracts/test/DAOEscrow.t.sol', 'DAOEscrowTest', 'test_DoesNotExist'), { contract: true, fn: false });
  assert.equal(declares('packages/contracts/test/DAOEscrow.t.sol', 'NoSuchContract', 'test_Refund_TwiceReverts').contract, false);
  // A function declared in another contract of the same file does not count.
  assert.equal(declares('packages/contracts/test/ReactiveBridge.t.sol', 'BridgeProxyStub', 'test_FullLoopReleases').fn, false);
});

test('level 3: each mapped scenario shows the name of its tests, never "Test mapping not supplied yet"', () => {
  for (const id of SCENARIO_IDS) {
    const line = proveLine(id, MAP);
    assert.ok(MAP[id].length > 0, `${id} has at least one test`);
    assert.equal(line.kind, PROVE_KIND.MAPPED, id);
    assert.notEqual(line.text, UNMAPPED, id);
    assert.ok(!line.text.includes(UNMAPPED), id);
    assert.deepEqual(line.tests.map((x) => x.test), MAP[id].map((r) => r.test));
    for (const x of line.tests) {
      assert.equal(x.label, `${x.contract}.${x.test}`);
      assert.ok(line.text.includes(x.label));
    }
  }
  // Honest cases: empty list → "No dedicated Foundry test yet"; missing scenario → fallback text.
  assert.equal(proveLine('S1', { S1: [] }).kind, PROVE_KIND.NONE);
  assert.equal(proveLine('S1', { S1: [] }).text, t('mode.prove.none'));
  assert.equal(proveLine('S1', {}).text, UNMAPPED);
  assert.equal(proveLine('S1', null).kind, PROVE_KIND.UNMAPPED);
  // An entry outside packages/contracts/test is never shown.
  assert.equal(proveLine('S1', { S1: [{ file: '../x.t.sol', contract: 'A', test: 'test_a' }] }).kind, PROVE_KIND.NONE);
});

test('ProofLevel renders the Prove line from proveLine; App passes config/scenario-tests.json', () => {
  const proof = read('apps', 'web', 'src', 'components', 'ProofLevel.jsx');
  assert.match(proof, /prove\.tests\.map/);
  assert.match(proof, /PROVE_KIND\.MAPPED/);
  assert.match(read('apps', 'web', 'src', 'components', 'ScenarioScreen.jsx'), /proveLine\(scenario\.id, scenarioTests\)/);
  assert.match(read('apps', 'web', 'src', 'App.jsx'), /import SCENARIO_TESTS from '\.\.\/\.\.\/\.\.\/config\/scenario-tests\.json'/);
});
