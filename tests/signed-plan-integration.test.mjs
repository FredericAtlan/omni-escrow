// Signed plan, assembled: routes (#/plan/sign, #/plan/sign?d=…), the lock calls built from the penalty ladder, the
// tracking link carrying the agreement, the proof anchored at each approval, the chained approval of a step (a late
// tranche never blocks the principal), the history (fingerprint kept, never a signature) and the home page with
// three cards. The wallet is simulated (EIP-1193 request), as in the other tests of logic/plan-wallet.js.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { secp256k1 } from '@noble/curves/secp256k1.js';
import { keccak_256 } from '@noble/hashes/sha3.js';

import { COPY } from '../apps/web/src/copy/en.js';
import { HOME, parseRoute, PLAN_FLOW, PLAN_QUICK, PLAN_SIGN, routeHash, trackingBase } from '../apps/web/src/logic/routes.js';
import { emptySignedPlan, normalizeSignedPlan, planHash, reviseSignedPlan, validateSignedPlan } from '../apps/web/src/logic/signed-plan.js';
import { agreementDigest, agreementTypedData, recoverSigner, signatureStatus } from '../apps/web/src/logic/signed-plan-sign.js';
import { ladderEscrows, ladderToBuilderPlan, stepProofHash } from '../apps/web/src/logic/signed-plan-ladder.js';
import { agreementFromTracking, decodeAgreement, encodeAgreement, signHash, withAgreement } from '../apps/web/src/logic/signed-plan-link.js';
import { buildLockCalls, PLAN_CAP_BASE_UNITS, planFromHash, planToHash } from '../apps/web/src/logic/plan-builder.js';
import {
  approveLadderStep, approveStep, escrowTermsCall, signerOfCall,
} from '../apps/web/src/logic/plan-wallet.js';
import { calls, PROOF_ERRORS, SELECTORS, walletProofHash } from '../apps/web/src/logic/wallet.js';
import { parseHistory, runRecord } from '../apps/web/src/logic/wallet-history.js';
import { HOME_CARD_IDS, heroCards, P1_3D_HREF, P1_PLAN_HREF, P4_3D_HREF, P4_PLAN_HREF, SIGNED_PLAN_HREF, signedRealRunHref, signedRealRuns } from '../apps/web/src/logic/hero-routes.js';

const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');
const ESCROW = '0x' + '11'.repeat(20);
const TOKEN = '0x' + '22'.repeat(20);
const VERIFIER = '0x' + '33'.repeat(20);
const DEC = 6;
const NOW = 1_800_000_000;
const sleep = async () => {};
const hex = (bytes) => `0x${[...bytes].map((b) => b.toString(16).padStart(2, '0')).join('')}`;
const unhex = (h) => Uint8Array.from(h.slice(2).match(/../g).map((b) => Number.parseInt(b, 16)));

/** A test-only party: a random secret held in memory for this file, its address, and an EIP-712 signature. */
function party() {
  const secret = secp256k1.utils.randomSecretKey();
  const pub = secp256k1.getPublicKey(secret, false);
  const address = hex(keccak_256(pub.slice(1)).slice(12));
  const sign = (digest) => {
    const raw = secp256k1.sign(unhex(digest), secret, { prehash: false, format: 'recovered' });
    // recovered format: recovery byte first, then r ‖ s; the wallet form is r ‖ s ‖ v (27/28).
    return hex(Uint8Array.from([...raw.slice(1), raw[0] + 27]));
  };
  return { address, sign };
}

const HOMEOWNER = party();
const TRADE = party();
const APPROVER = party();

/** The plan as the screen builds it: emptySignedPlan, then the form's edits, then normalizeSignedPlan. */
function screenPlan() {
  const draft = emptySignedPlan({ escrow: ESCROW, chainId: 11155111, homeowner: HOMEOWNER.address });
  return normalizeSignedPlan({
    ...draft,
    name: 'Kitchen',
    trade: TRADE.address,
    approver: APPROVER.address,
    steps: [
      { label: 'Cabinet', amount: '0.40', plannedMinutes: 30, finalMinutes: 60 },
      { label: 'Worktop', amount: '0.20', plannedMinutes: 40, finalMinutes: 80 },
    ],
  });
}

function signedAgreement(plan) {
  const digest = agreementDigest(plan, planHash(plan));
  return { plan, signatures: { homeowner: HOMEOWNER.sign(digest), trade: TRADE.sign(digest), approver: APPROVER.sign(digest) } };
}

test('EIP-712 cross-check on the plan of the assembled screen: draft → link → review keeps the same digest and signers', () => {
  const plan = screenPlan();
  assert.equal(validateSignedPlan(plan, { decimals: DEC, capBaseUnits: PLAN_CAP_BASE_UNITS }).ok, true);
  const agreement = signedAgreement(plan);
  // The link the screen writes (signHash), read back by the route, is the same plan with the same signatures.
  const route = parseRoute(signHash(agreement));
  assert.equal(route.screen, 'planSign');
  const back = route.agreement;
  assert.equal(planHash(back.plan), planHash(plan));
  assert.equal(agreementDigest(back.plan, planHash(back.plan)), agreementDigest(plan, planHash(plan)));
  const digest = agreementDigest(back.plan, planHash(back.plan));
  assert.equal(recoverSigner(digest, back.signatures.homeowner), HOMEOWNER.address);
  assert.equal(recoverSigner(digest, back.signatures.trade), TRADE.address);
  assert.equal(recoverSigner(digest, back.signatures.approver), APPROVER.address);
  assert.equal(signatureStatus(back.plan, planHash(back.plan), back.signatures).complete, true);
  // The typed data sent to eth_signTypedData_v4 binds the same fingerprint.
  assert.equal(agreementTypedData(back.plan, planHash(back.plan)).message.planHash, planHash(plan));
  // A proposal is a new version: the old signatures no longer count.
  const next = reviseSignedPlan(back.plan, { name: 'Kitchen v2' });
  assert.equal(signatureStatus(next, planHash(next), back.signatures).complete, false);
});

test('routes: #/plan/sign and #/plan/sign?d=… go and come back; a bad d opens the home page', () => {
  assert.deepEqual({ ...parseRoute('#/plan/sign') }, { screen: 'planSign' });
  assert.equal(parseRoute('#/plan/sign'), PLAN_SIGN);
  assert.equal(routeHash(PLAN_SIGN), '#/plan/sign');
  const agreement = signedAgreement(screenPlan());
  const hash = signHash(agreement);
  const route = parseRoute(hash);
  assert.equal(route.screen, 'planSign');
  assert.equal(route.d, encodeAgreement(agreement));
  assert.equal(routeHash(route), hash);
  assert.deepEqual(parseRoute(routeHash(route)).agreement, decodeAgreement(route.d));
  for (const bad of ['#/plan/sign?d=', '#/plan/sign?d=nope', '#/plan/sign?d=1.2.3', `${hash}%`, '#/plan/sign?x=1']) {
    assert.equal(parseRoute(bad), HOME, bad);
  }
  // 'Quick test (one wallet)': the older form, on the form even when projects are listed.
  assert.equal(parseRoute('#/plan/quick'), PLAN_QUICK);
  assert.equal(routeHash(PLAN_QUICK), '#/plan/quick');
});

test('lock: buildLockCalls(ladderToBuilderPlan(plan)) → approve of the total, then one lock per escrow of the ladder', () => {
  const plan = screenPlan();
  const ladder = ladderEscrows(plan, DEC);
  assert.equal(ladder.length, 6, '2 steps × (1 principal + 2 tranches)');
  const builder = ladderToBuilderPlan(plan, DEC);
  const list = buildLockCalls(builder, { escrowAddress: ESCROW, tokenAddress: TOKEN, decimals: DEC, nowSec: NOW, payer: HOMEOWNER.address });
  assert.equal(list.length, 1 + ladder.length);
  assert.equal(list[0].data, calls.approve(ESCROW, 600_000n), 'approve of the plan total');
  ladder.forEach((e, i) => {
    assert.equal(list[i + 1].to, ESCROW);
    // trade = the plan's trade, signer = the plan's approver, deadline = lock time + the ladder's minutes.
    assert.equal(list[i + 1].data, calls.lock(plan.trade, e.amountBaseUnits, plan.approver, NOW + e.deadlineMinutes * 60), `escrow ${i}`);
  });
  // Amounts and deadlines of the first step: principal 0.36 at the final date, tranches 0.02 at 30 and 40 min.
  assert.deepEqual(ladder.slice(0, 3).map((e) => [e.kind, e.amountBaseUnits, e.deadlineMinutes]), [
    ['main', 360_000n, 60], ['tranche', 20_000n, 30], ['tranche', 20_000n, 40],
  ]);
});

test('tracking link with the agreement: still read by planFromHash; the history keeps it without the agreement', () => {
  const agreement = signedAgreement(screenPlan());
  const builder = ladderToBuilderPlan(agreement.plan, DEC);
  const ids = builder.steps.map((_, i) => 3000 + i);
  const tracking = planToHash(builder, ids);
  const linked = withAgreement(tracking, agreement);
  assert.deepEqual(planFromHash(linked), planFromHash(tracking));
  const route = parseRoute(linked);
  assert.equal(route.screen, 'planYours');
  assert.equal(routeHash(route), linked, 'the a parameter is kept in the address');
  assert.equal(planHash(agreementFromTracking(linked).plan), planHash(agreement.plan));
  assert.equal(trackingBase(linked), tracking);
  // History: the fingerprint is kept (public); no signature, no agreement in the stored record.
  const rec = runRecord({
    scenarioId: 'PLAN', account: HOMEOWNER.address, escrowIds: ids, track: trackingBase(linked), now: NOW, extra: { planHash: planHash(agreement.plan) },
  });
  assert.equal(rec.extra.planHash, planHash(agreement.plan));
  assert.equal(rec.track, tracking);
  const stored = JSON.stringify([{ ...rec, n: 1 }]);
  for (const sig of Object.values(agreement.signatures)) assert.equal(stored.includes(sig.slice(2, 40)), false);
  assert.equal(stored.includes('&a='), false);
  assert.equal(parseHistory(stored)[0].extra.planHash, planHash(agreement.plan), 'read back from storage');
  assert.equal('planHash' in runRecord({ scenarioId: 'PLAN', escrowIds: ['1'], now: NOW }).extra, false, 'absent without a signed plan');
  // The screens strip the agreement before saving.
  assert.match(read('apps/web/src/components/PlanScreen.jsx'), /track: kept\?\.track \?\? trackingBase\(pageHash\)/);
  assert.match(read('apps/web/src/components/SignedPlanScreen.jsx'), /track: trackingBase\(hash\)/);
});

/**
 * Simulated wallet of Who approves: network, signerOf, getEscrowTerms (deadlines), the block clock, EIP-712 proof
 * signature, the eth_call replay (ProofAfterDeadline for the escrows listed in `expired`, another error for those in
 * `broken`) and submitProof. Records every proof hash signed and every escrow approved.
 */
function simApprover({ account, deadlines, blockTime, expired = [], broken = [] }) {
  const log = [];
  const signedProofs = {};
  const sent = [];
  const word = (n) => BigInt(n).toString(16).padStart(64, '0');
  const idOf = (data) => Number(BigInt(`0x${data.slice(10, 74)}`));
  const request = async ({ method, params }) => {
    log.push(method);
    if (method === 'eth_chainId') return '0xaa36a7';
    if (method === 'eth_getBlockByNumber') return { timestamp: `0x${blockTime.toString(16)}` };
    if (method === 'eth_call') {
      const { data } = params[0];
      if (data.startsWith(signerOfCall(0).slice(0, 10))) return `0x${'0'.repeat(24)}${account.slice(2)}`;
      if (data.startsWith(escrowTermsCall(0).slice(0, 10))) return `0x${'0'.repeat(24)}${account.slice(2)}${word(deadlines[idOf(data)])}`;
      if (data.startsWith(`0x${SELECTORS['submitProof(uint256,bytes32,bytes)']}`)) {
        const id = idOf(data);
        if (expired.includes(id)) {
          const selector = Object.entries(PROOF_ERRORS).find(([, name]) => name === 'ProofAfterDeadline')[0];
          throw Object.assign(new Error('execution reverted'), { data: `0x${selector}${word(deadlines[id])}` });
        }
        if (broken.includes(id)) {
          const selector = Object.entries(PROOF_ERRORS).find(([, name]) => name === 'InvalidSignature')[0];
          throw Object.assign(new Error('execution reverted'), { data: `0x${selector}` });
        }
        return '0x';
      }
      throw new Error(`unexpected eth_call ${data.slice(0, 10)}`);
    }
    if (method === 'eth_signTypedData_v4') {
      const typed = JSON.parse(params[1]);
      signedProofs[String(typed.message.escrowId)] = typed.message.proofHash;
      return `0x${'ab'.repeat(64)}1b`;
    }
    if (method === 'eth_sendTransaction') {
      const id = idOf(params[0].data);
      sent.push(id);
      return `0x${word(id)}`;
    }
    if (method === 'eth_getTransactionReceipt') return { status: '0x1', transactionHash: params[0] };
    throw new Error(`unexpected ${method}`);
  };
  return { request, log, signedProofs, sent };
}

test('approveStep: the proofHash given is the one signed; without it, the proof of the wallet scenarios', async () => {
  const hashOfPlan = planHash(screenPlan());
  const sim = simApprover({ account: APPROVER.address, deadlines: { 7: NOW + 3600 }, blockTime: NOW });
  const anchored = stepProofHash(hashOfPlan, 7);
  await approveStep({ request: sim.request, account: APPROVER.address, verifier: VERIFIER, escrowId: 7, proofHash: anchored, sleep });
  assert.equal(sim.signedProofs['7'], anchored);
  const plain = simApprover({ account: APPROVER.address, deadlines: { 7: NOW + 3600 }, blockTime: NOW });
  await approveStep({ request: plain.request, account: APPROVER.address, verifier: VERIFIER, escrowId: 7, sleep });
  assert.equal(plain.signedProofs['7'], await walletProofHash(APPROVER.address, 7));
});

test('chained approval: tranches first, principal last; a ProofAfterDeadline on a tranche does not stop the principal', async () => {
  const hashOfPlan = planHash(screenPlan());
  // Step 1 of the plan: principal #10 (final date), tranches #11 and #12. The block clock says #11 expired meanwhile.
  const deadlines = { 10: NOW + 3600, 11: NOW + 600, 12: NOW + 1200 };
  const sim = simApprover({ account: APPROVER.address, deadlines, blockTime: NOW, expired: [11] });
  const entries = [
    { escrowId: 10, kind: 'main', status: 'LOCKED' },
    { escrowId: 11, kind: 'tranche', status: 'LOCKED' },
    { escrowId: 12, kind: 'tranche', status: 'LOCKED' },
  ];
  const out = await approveLadderStep({
    request: sim.request, account: APPROVER.address, verifier: VERIFIER, escrow: ESCROW, planHash: hashOfPlan, entries, sleep,
  });
  assert.deepEqual(sim.sent, [12, 10], 'the late tranche is noted, the next tranche and the principal are sent');
  assert.deepEqual(out.done.map((d) => d.escrowId), [12, 10]);
  assert.deepEqual(out.late.map((e) => e.escrowId), [11]);
  assert.deepEqual(out.skipped, []);
  for (const id of [10, 12]) assert.equal(sim.signedProofs[String(id)], stepProofHash(hashOfPlan, id), `#${id} anchored`);
  assert.ok(sim.log.includes('eth_getBlockByNumber'), 'the reference time is the latest block');
});

test('chained approval: a tranche too close to its deadline is skipped; any other refusal stops the sequence', async () => {
  const hashOfPlan = planHash(screenPlan());
  const deadlines = { 20: NOW + 3600, 21: NOW + 10, 22: NOW + 1200 };
  const entries = [
    { escrowId: 20, kind: 'main', status: 'LOCKED' },
    { escrowId: 21, kind: 'tranche', status: 'LOCKED' },
    { escrowId: 22, kind: 'tranche', status: 'LOCKED' },
  ];
  const near = simApprover({ account: APPROVER.address, deadlines, blockTime: NOW });
  const out = await approveLadderStep({
    request: near.request, account: APPROVER.address, verifier: VERIFIER, escrow: ESCROW, planHash: hashOfPlan, entries, sleep,
  });
  assert.deepEqual(out.skipped.map((e) => e.escrowId), [21], 'not tried: it goes back to the homeowner');
  assert.deepEqual(near.sent, [22, 20]);
  const stop = simApprover({ account: APPROVER.address, deadlines, blockTime: NOW, broken: [22] });
  await assert.rejects(
    approveLadderStep({ request: stop.request, account: APPROVER.address, verifier: VERIFIER, escrow: ESCROW, planHash: hashOfPlan, entries, sleep }),
    (err) => Array.isArray(err.done) && err.done.length === 0 && err.skipped.length === 1,
  );
  assert.deepEqual(stop.sent, [], 'the principal is not sent after another refusal');
  assert.ok(COPY['plan.sign.approve.skipped'].includes('too close to its deadline'));
});

test('signed-plan screen: draft from the deployment, lock refused unless complete and homeowner, crumbs, no literal text', () => {
  const src = read('apps/web/src/components/SignedPlanScreen.jsx');
  // The lock is refused before any wallet request: invalid plan, missing signature, not the homeowner, other contract.
  assert.match(src, /if \(!valid\) return 'plan\.sign\.lock\.invalid';\s*if \(!complete\) return 'plan\.sign\.lock\.incomplete';\s*if \(role !== 'homeowner'\) return 'plan\.sign\.lock\.notHomeowner';\s*if \(!sameContract\) return 'plan\.sign\.otherContract';/);
  assert.match(src, /if \(blocked\) \{ setRefusal\(blocked\); return; \}\s*const hash = await lockPlan\(/);
  assert.match(src, /lockRefusal\(\{ valid: check\.ok, complete: status\.complete, role, sameContract \}\)/);
  assert.match(src, /contractsFor\(null\)/);
  assert.match(src, /lockedFields=\{\['homeowner'\]\}/);
  assert.match(src, /lockPlan\(ladderToBuilderPlan\(plan, decimals\)\)/);
  assert.match(src, /onLocked\?\.\(withAgreement\(hash, agreement\)\)/);
  assert.match(src, /window\.history\.replaceState\(null, '', shareHash\)/);
  assert.match(src, /reviseSignedPlan\(plan, changes\)/);
  assert.match(src, /t\('app\.back'\)[\s\S]*t\('crumbs\.projects'\)[\s\S]*t\('plan\.sign\.title'\)/, 'Home › Your projects › Signed plan');
  assert.doesNotMatch(src, />\s*[A-Za-z][\w ,.'-]*\s*</, 'every text through t()');
  assert.doesNotMatch(src, /0x[0-9a-fA-F]{40}|https?:\/\//);
  for (const [, key] of src.matchAll(/t\('([\w.]+)'/g)) assert.ok(COPY[key], key);
  // App: the route opens the screen; 'Your projects' → New project opens #/plan/sign, the quick form stays linked.
  const app = read('apps/web/src/App.jsx');
  assert.match(app, /route\.screen === 'planSign'[\s\S]*<SignedPlanScreen /);
  const builder = read('apps/web/src/components/PlanBuilder.jsx');
  assert.match(builder, /onNew=\{\(\) => \{ window\.location\.hash = routeHash\(PLAN_FLOW\); \}\}/);
  assert.match(builder, /href=\{routeHash\(PLAN_QUICK\)\}>\{t\('plan\.sign\.quick'\)\}/);
  // Tracking page: the banner above the cards.
  const screen = read('apps/web/src/components/PlanScreen.jsx');
  assert.match(screen, /<SignedPlanBanner view=\{signedView\}/);
  assert.ok(screen.indexOf('<SignedPlanBanner') < screen.indexOf('className="plan-cards is-yours"'));
});

test('home: three cards in the order P1, P4, SP; the 3D links of P1 and P4 unchanged; no proofs menu on SP without a recorded run', () => {
  const config = JSON.parse(read('config/live-scenarios.json'));
  assert.deepEqual([...HOME_CARD_IDS], ['P1', 'P4', 'SP']);
  const [p1, p4] = heroCards(config);
  assert.deepEqual([p1.id, p4.id], HOME_CARD_IDS.slice(0, 2));
  assert.equal(p1.links.find((l) => l.key === 'see3d').href, P1_3D_HREF);
  assert.equal(p4.links.find((l) => l.key === 'see3d').href, P4_3D_HREF);
  assert.equal(p1.links.find((l) => l.key === 'plan')?.href ?? P1_PLAN_HREF, P1_PLAN_HREF);
  assert.equal(p4.links.find((l) => l.key === 'plan').href, P4_PLAN_HREF);
  const hero = read('apps/web/src/components/HomeHero.jsx').replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
  // SP is rendered after the two scenario cards, inside the same group.
  const group = hero.indexOf('className="home-hero-cards"');
  const map = hero.indexOf('cards.map(', group);
  const sp = hero.indexOf('<SignedPlanCard', group);
  const why = hero.indexOf('<SignedPlanWhy', group);
  assert.ok(group > 0 && map > group && sp > map && why > sp, 'P1, P4, then SP in the cards group, then the Why rectangle');
  assert.ok(hero.indexOf('<JuryPath') > why, 'the path without a wallet under the Why rectangle');
  assert.equal(signedRealRunHref({}), null, 'no Real run recorded: no button');
  assert.equal(signedRealRunHref({ liveScenarios: { SP1: { trackingHash: 'https://elsewhere' } } }), null, 'only a tracking address counts');
  assert.equal(SIGNED_PLAN_HREF, '#/plan/flow', 'Plan your own opens the one-step-at-a-time page');
  assert.match(read('apps/web/src/components/SignedPlanCard.jsx'), /runs\.length > 0 && <ProofsMenu runs=\{runs\} \/>/);
  // Layout: three on a row from 1100 px, two columns from 900 px, one below; the Budget schema on the row above them,
  // next to the three promises (05/12: it was under the cards).
  const css = read('apps/web/src/launchpad.css');
  assert.match(css, /@media \(min-width: 1100px\) \{\s*\.home-hero-cards \{ grid-template-columns: repeat\(3, minmax\(0, 1fr\)\); \}/);
  assert.match(css, /\.home-hero-cards \{ display: grid; grid-template-columns: repeat\(2, minmax\(0, 1fr\)\)/);
  assert.match(css, /@media \(max-width: 899px\) \{\s*\.home-hero-cards \{ grid-template-columns: minmax\(0, 1fr\); \}/);
  assert.ok(hero.indexOf('className="home-anim"') > hero.indexOf('className="home-hero-row"') && hero.indexOf('className="home-anim"') < group, 'the Budget schema above the cards');
  assert.ok(hero.indexOf('HERO_STEPS.map') > hero.indexOf('className="home-anim"') && hero.indexOf('HERO_STEPS.map') < group, 'the three promises beside it');
});

test('the recorded signed-plan runs open as tracking pages and carry a complete agreement', () => {
  const live = JSON.parse(readFileSync(new URL('../deployments/testnet.json', import.meta.url), 'utf8'));
  for (const key of ['SP1', 'SP2']) {
    const run = live.liveScenarios[key];
    assert.ok(run, key + ' is recorded');
    const route = parseRoute(run.trackingHash);
    assert.equal(route.screen, 'planYours', key);
    assert.equal(route.plan.steps.length, run.escrowIds.length, key);
    const agreement = agreementFromTracking(run.trackingHash);
    assert.ok(agreement, key + ' tracking address carries its agreement');
    const hash = planHash(agreement.plan);
    assert.equal(signatureStatus(agreement.plan, hash, agreement.signatures).complete, true, key + ' signed by the three');
  }
  assert.equal(signedRealRunHref(live), live.liveScenarios.SP1.trackingHash);
});

test('Real run of the signed-plan card offers one entry per recorded run, each opening its own tracking page', () => {
  const live = JSON.parse(readFileSync(new URL('../deployments/testnet.json', import.meta.url), 'utf8'));
  const runs = signedRealRuns(live);
  assert.deepEqual(runs.map((r) => r.key), ['SP1', 'SP2']);
  for (const r of runs) {
    assert.equal(parseRoute(r.href).screen, 'planYours', r.key);
    assert.equal(r.href, live.liveScenarios[r.key].trackingHash);
    assert.ok(COPY[`signed.home.run.${r.key}`], `${r.key} has its label`);
  }
  assert.notEqual(runs[0].href, runs[1].href);
  assert.deepEqual([...signedRealRuns({})], []);
  assert.deepEqual([...signedRealRuns({ liveScenarios: { SP1: { trackingHash: 'https://elsewhere' } } })], []);
});

test('a new screen opens at its top: the app scrolls to the top when the screen changes', () => {
  const app = readFileSync(new URL('../apps/web/src/App.jsx', import.meta.url), 'utf8');
  assert.match(app, /window\.scrollTo\(0, 0\);\s*\}, \[route\.screen, route\.id, route\.d, route\.preset\]\)/);
});

test('prefill: a new plan starts from the last recorded run, with the next project name and no parties', async () => {
  const { lastRecordedPlan, nextProjectName, prefillPlan } = await import('../apps/web/src/logic/flow-prefill.js');
  const live = JSON.parse(readFileSync(new URL('../deployments/testnet.json', import.meta.url), 'utf8'));
  const last = lastRecordedPlan(live);
  assert.equal(last.name, 'Kitchen', 'the last recorded run is SP2');
  assert.equal(nextProjectName('Kitchen', []), 'Kitchen 2');
  assert.equal(nextProjectName('Kitchen', ['Kitchen 2']), 'Kitchen 3');
  assert.equal(nextProjectName('Kitchen 2', ['Kitchen', 'Kitchen 4', 'Bathroom 9']), 'Kitchen 5');
  assert.equal(nextProjectName('', []), 'Plan 2');
  const draft = prefillPlan({ registry: live, existingNames: ['Kitchen 2'], escrow: '0xabc', chainId: 11155111, homeowner: '0xme' });
  assert.equal(draft.name, 'Kitchen 3');
  assert.deepEqual([draft.homeowner, draft.trade, draft.approver], ['0xme', '', '']);
  assert.deepEqual(draft.steps, last.steps.map((s) => ({ label: s.label, amount: s.amount, plannedMinutes: s.plannedMinutes, finalMinutes: s.finalMinutes })));
  assert.deepEqual(draft.penalty, last.penalty);
  assert.equal(draft.revision, 1);
  assert.equal(draft.previous, null);
  assert.equal(prefillPlan({ registry: {}, escrow: '', chainId: 1 }), null, 'no recorded run: the form starts empty');
  const screen = readFileSync(new URL('../apps/web/src/components/flow/FlowScreen.jsx', import.meta.url), 'utf8');
  assert.match(screen, /prefillPlan\(\{\s*registry: DEPLOYMENTS\.main/);
});
