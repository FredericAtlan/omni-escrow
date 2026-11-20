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

// B10: CapReached appended last (cap reached by time is not a reception).
const STATES = ['Active', 'Paused', 'Stopped', 'Completed', 'Settled', 'CapReached'];
// B10: RetentionClaimed and RetentionFallbackDelaySet added to the 9 events of B9;
// B10 weak fixes (1C): PaymentCredited and CreditWithdrawn. B13 (M1): TacitlyAccepted and RetentionHeld.
const EVENT_COUNT = 17; // audit M2 (B12): PayerPauseExpired; plan v2 1.2 (M9): GasToppedUp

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
  // B13 (M1): pro-rata retention on what is earned; rounding in favour of the retention.
  assert.match(md, /earned\s+= min\(deposit \+ ratePerSecond \* activeSeconds, cap\)/);
  assert.match(md, /withdrawable\s+= floor\(earned \* \(10000 - retentionBps\) \/ 10000\) - withdrawn/);
  assert.match(md, /retained\s+= earned - floor\(earned \* \(10000 - retentionBps\) \/ 10000\)/);
  assert.match(md, /favours the retention, never the withdrawal/);
  assert.match(md, /`refunded = cap - earned`/);
  assert.match(md, /lastCheckInAt \+ checkInWindow/);
  assert.match(md, /paid to the artisan \+ refunded to the payer \+ held = locked/);
  // Audit M3 (B12): the retention is a deferred payment to the artisan, no longer described as a payer guarantee.
  assert.match(md, /deferred until the end of the warranty/);
  for (const c of ['MIN_CAP', 'MIN_CHECKIN_WINDOW', 'MAX_WARRANTY', 'TACIT_ACCEPTANCE_DELAY']) assert.ok(md.includes(`\`${c}\``), `bound ${c} not documented`);
  // Same formulas in the library.
  const lib = read(SRC, 'StreamTypes.sol');
  assert.match(lib, /function retentionOf\(uint256 cap, uint16 retentionBps\)/);
  assert.match(lib, /function withdrawableOf\(uint256 earned, uint16 retentionBps\)/);
  assert.match(lib, /function owed\(/);
  assert.match(lib, /MAX_RETENTION_BPS = 2_000/);
});

test('STREAM-SPEC: state table matches StreamTypes.canTransition exactly', () => {
  const md = read(SPEC);
  const code = transitionsFromCode();
  assert.equal(code.length, 12, `12 allowed transitions expected in the code, got ${code.length}`);
  // B10 security fix: CapReached is left only by accept (Completed), stop or extend (Active); never Settled.
  // B13 (M1): a stopped stream holding an earned retention is settled after the warranty.
  const key0 = (p) => p.join('->');
  for (const t of ['Active->CapReached', 'CapReached->Completed', 'CapReached->Stopped', 'CapReached->Active', 'Stopped->Settled']) {
    assert.ok(code.map(key0).includes(t), `transition missing: ${t}`);
  }
  assert.ok(!code.map(key0).includes('CapReached->Settled'));
  const rows = [...md.matchAll(/^\|\s*(\w+)\s*\|\s*(\w+)\s*\|\s*`/gm)].map((m) => [m[1], m[2]]).filter(([f, t]) => STATES.includes(f) && STATES.includes(t));
  const key = (p) => p.join('->');
  assert.deepEqual(rows.map(key).sort(), code.map(key).sort());
  // Enum order documented as in the code.
  const enumBody = read(SRC, 'StreamTypes.sol').match(/enum StreamState\s*\{([^}]*)\}/)[1];
  assert.deepEqual(enumBody.split(',').map((s) => s.trim()).filter(Boolean), STATES);
  assert.match(md, /0 Active, 1 Paused, 2 Stopped, 3 Completed, 4 Settled, 5 CapReached/);
});

test('STREAM-SPEC: B10 fixes documented — cap reached, retention recourse, amendment after the cap, pause and check-in, relay', () => {
  const md = read(SPEC);
  assert.match(md, /\*\*Cap reached is not a reception/);
  assert.match(md, /Only `accept\(\)` by the payer, or the bounded tacit acceptance below, moves the stream to Completed and starts the warranty/);
  assert.match(md, /\*\*Tacit acceptance \(M1\)\.\*\*[^\n]*`completeByTacitAcceptance\(streamId\)`[^\n]*`TacitAcceptanceNotReady\(readyAt\)`/);
  assert.match(md, /\| CapReached \| Completed \|[^\n]*`completeByTacitAcceptance`/);
  assert.match(md, /\*\*Recourse on the retention\.\*\*[^\n]*`claimRetention\(streamId\)`/);
  assert.match(md, /retentionFallbackDelay/);
  assert.match(md, /whichever of `settleRetention` and `claimRetention` comes second reverts/);
  assert.match(md, /\*\*Amendment after the cap\.\*\*[^\n]*`extend\(\)` is allowed in Active, Paused and CapReached/);
  assert.match(md, /\*\*Pause and check-in\.\*\*[^\n]*`checkIn` is refused while the payer paused the stream \(`PausedByPayer/);
  assert.ok(md.includes('## 9. Reactive relay (StreamReactiveRelay)'), 'relay section missing');
  for (const w of ['StreamOpened', 'CheckedIn', 'StreamStopped', 'CRON', 'pauseForAbsence(rvmId, streamId)', 'settleRetention(rvmId, streamId)', 'MAX_ATTEMPTS', 'Deduplication']) {
    assert.ok(md.slice(md.indexOf('## 9.')).includes(w), `relay section lacks ${w}`);
  }
});

test('STREAM-SPEC and IStreamEscrow: B10 weak fixes documented — 1C push-or-credit, 2B frozen delay, 3B minimum extend', () => {
  const md = read(SPEC);
  const iface = read(SRC, 'interfaces', 'IStreamEscrow.sol');
  assert.match(md, /\*\*Push first, credit as fallback \(1C\)\.\*\*/);
  assert.match(md, /\*\*Retention delay frozen at open \(2B\)\.\*\*[^\n]*`retentionDelayOf\(streamId\)`/);
  assert.match(md, /\*\*Minimum amendment \(3B\)\.\*\*[^\n]*`MIN_EXTEND_SECONDS`[^\n]*`ExtendTooSmall\(minimum\)`/);
  for (const w of ['withdrawCredit', 'NoCredit', 'Σ credits']) assert.ok(md.includes(w), `STREAM-SPEC lacks ${w}`);
  for (const sig of [
    /event PaymentCredited\(uint256 indexed streamId, address indexed to, uint256 amount\);/,
    /event CreditWithdrawn\(address indexed to, uint256 amount\);/,
    /error ExtendTooSmall\(uint256 minimum\);/,
    /function credits\(address account\) external view returns \(uint256\);/,
    /function withdrawCredit\(\) external;/,
    /function retentionDelayOf\(uint256 streamId\) external view returns \(uint64\);/,
    /function MIN_EXTEND_SECONDS\(\) external view returns \(uint64\);/,
  ]) assert.match(iface, sig);
  const src = read(SRC, 'StreamEscrow.sol');
  assert.match(src, /uint64 public constant MIN_EXTEND_SECONDS = 60;/);
  assert.match(src, /function _pushOrCredit\(uint256 streamId, address to, uint256 amount\) internal returns \(bool sent\)/);
  assert.match(src, /function withdrawCredit\(\) external nonReentrant/);
  // Every outgoing payment goes through _pushOrCredit: the strict _push is used by withdrawCredit only.
  // Audit M10 (B12): withdrawCreditTo also withdraws a credit through the strict _push.
  assert.equal([...src.matchAll(/\b_push\(/g)].length, 3, 'one definition of _push + its calls in withdrawCredit and withdrawCreditTo');
  const t = read('packages', 'contracts', 'test', 'StreamWeakFixes.t.sol');
  for (const c of ['test_C1_', 'test_C2_', 'test_C4_', 'test_C5_', 'test_C6_']) assert.ok(t.includes(c), `forge test lacks ${c}`);
});

test('STREAM-SPEC: every event of IStreamEscrow is documented', () => {
  const md = read(SPEC);
  const iface = read(SRC, 'interfaces', 'IStreamEscrow.sol');
  const events = [...iface.matchAll(/^\s*event (\w+)\(/gm)].map((m) => m[1]);
  assert.equal(events.length, EVENT_COUNT);
  for (const e of events) assert.ok(md.includes(`\`${e}(`), `event ${e} not documented`);
});

test('STREAM-SPEC: worked P4 example with the numbers checked by the forge test', () => {
  const md = read(SPEC);
  for (const n of ['3,600 USDC', '360 USDC', '0.01 USDC per second', '180 USDC', '1,584', '1,504.80 USDC', '79.20 USDC', '2,016 USDC', '3,420 USDC', '324,000 seconds', '30 days', '24 h']) {
    assert.ok(md.includes(n), `P4 number missing: ${n}`);
  }
  const t = read('packages', 'contracts', 'test', 'StreamEscrow.t.sol');
  assert.match(t, /function test_P4Example_NumbersFromSpec\(\)/);
  // Same figures in base units in the forge test (1,504.80 = 1_504_800_000, 79.20 = 79_200_000).
  for (const n of ['1_584e6', '1_504_800_000', '79_200_000', '2_016e6', '3_420e6', '3_600e6']) assert.ok(t.includes(n), `forge test lacks ${n}`);
  // The base constant used by the forge tests matches the documented time to the cap.
  assert.match(read('packages', 'contracts', 'test', 'utils', 'StreamTestBase.sol'), /FULL_SECONDS = 324_000;/);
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
  assert.equal(events.length, EVENT_COUNT);
  assert.ok(functions.includes('pauseForAbsence') && functions.includes('settleRetention'));
  assert.ok(functions.includes('claimRetention'));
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
