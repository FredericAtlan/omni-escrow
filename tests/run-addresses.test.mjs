// Addresses of the real runs (logic/run-addresses.js): read from deployments/testnet.json, shown in the plan view.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runAddresses, shortAddress } from '../apps/web/src/logic/run-addresses.js';
import { renderPlanView } from '../apps/web/src/pool3d/plan-view.js';
import { recordedRegistryOf } from '../apps/web/src/data/recorded-registry.js';

// Phase 2 (v3 redeploy, 20/11): the recorded runs P1R and P4R were made on v2; once testnet.json is v3 they are read on the
// archived v2 registry (data/recorded-registry.js), so the expected addresses come from the same registry.
const DEP = recordedRegistryOf('P1');
assert.equal(recordedRegistryOf('P4'), DEP, 'P1R and P4R share their deployment (v2)');

test('P1: contracts of the main stack and one wallet per role (lot R, 18/11), each under its own name', () => {
  const a = runAddresses(DEP, 'P1');
  const contracts = a.filter((x) => x.group === 'contract').map((x) => x.address);
  // 3.4 (20/11): the callback proxy, the only sender of payments and refunds, is listed so that its address can be matched.
  assert.deepEqual(contracts, [DEP.daoEscrow, DEP.proofVerifier, DEP.usdc, DEP.reactiveContract, DEP.callbackProxy]);
  const wallets = a.filter((x) => x.group === 'wallet');
  const roles = DEP.liveScenarios.P1R.wallets.roles;
  assert.deepEqual(wallets.map((w) => w.label), Object.keys(roles));
  assert.equal(new Set(wallets.map((w) => w.address.toLowerCase())).size, wallets.length, 'six distinct addresses');
  assert.equal(wallets[0].label, 'Homeowner');
  assert.equal(wallets[0].url, `https://sepolia.etherscan.io/address/${DEP.liveScenarios.P1R.wallets.homeowner}`);
  assert.equal(wallets[1].label, 'Who approves');
  assert.notEqual(wallets[1].address, wallets[0].address, 'the approvals do not come from the homeowner');
  // Every beneficiary of the record is one of the listed trade wallets.
  for (const s of DEP.liveScenarios.P1R.stages) assert.ok(wallets.slice(2).some((w) => w.address === s.beneficiary), s.stage);
  // An older record (one wallet for every role) keeps its merged label.
  const old = structuredClone(DEP);
  old.liveScenarios.P1R.wallets = { homeowner: wallets[0].address, trades: [wallets[0].address] };
  old.liveScenarios.P1R.stages = old.liveScenarios.P1R.stages.map((s) => ({ ...s, beneficiary: wallets[0].address }));
  const merged = runAddresses(old, 'P1').filter((x) => x.group === 'wallet');
  assert.deepEqual(merged.map((w) => w.label), ['Homeowner, Trades wallet']);
  assert.ok(a.find((x) => x.address === DEP.reactiveContract).url.startsWith('https://lasna.reactscan.net/address/'));
});

test('P4: stream escrow and relay added; one wallet per role (lot R, 18/11): homeowner, Who approves, seven trades, supplier', () => {
  const a = runAddresses(DEP, 'P4');
  assert.ok(a.some((x) => x.address === DEP.streams.streamEscrow && x.chain === 'sepolia'));
  assert.ok(a.some((x) => x.address === DEP.streams.streamReactiveRelay && x.chain === 'lasna'));
  const w = a.filter((x) => x.group === 'wallet');
  assert.deepEqual(w.map((x) => x.label), ['Homeowner', 'Who approves', 'Excavation crew', 'Mason', 'Plumber', 'Electrician',
    'Liner fitter', 'Installer', 'Landscaper', 'Second landscaper', 'Supplier']);
  assert.equal(new Set(w.map((x) => x.address.toLowerCase())).size, w.length, 'eleven distinct addresses');
  assert.equal(w.at(-1).address, DEP.liveScenarios.P4R.wallets.supplier);
});

test('no run recorded: no address; a malformed address is never linked', () => {
  assert.deepEqual(runAddresses({ liveScenarios: {} }, 'P4'), []);
  const a = runAddresses({ daoEscrow: '0x12', liveScenarios: { P1R: { stages: [{ beneficiary: 'nope' }] } } }, 'P1');
  assert.deepEqual(a, []);
  assert.equal(shortAddress('0x911f2f7457cA964C3903332539B44D6734C468b2'), '0x911f…68b2');
});

test('plan view: the Addresses block lists the explorer links of both runs', () => {
  for (const id of ['P1', 'P4']) {
    const html = renderPlanView(id);
    assert.match(html, /<h3>Addresses<\/h3><table class="addresses" id="plan-addresses">/);
    for (const x of runAddresses(DEP, id)) assert.ok(html.includes(`href="${x.url}"`), `${id} ${x.label}`);
  }
  assert.match(renderPlanView('P1'), /one test wallet per role, all controlled by us/);
  assert.match(renderPlanView('P1'), /Our real testnet run of 18 Nov 2026: .*paid when Who approves \(a wallet apart from the homeowner\) approved it/);
});
