// Addresses of the real runs (logic/run-addresses.js): read from deployments/testnet.json, shown in the plan view.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runAddresses, shortAddress } from '../apps/web/src/logic/run-addresses.js';
import { renderPlanView } from '../apps/web/src/pool3d/plan-view.js';

const DEP = JSON.parse(readFileSync(new URL('../deployments/testnet.json', import.meta.url), 'utf8'));

test('P1: contracts of the main stack and one wallet for the homeowner and every trade', () => {
  const a = runAddresses(DEP, 'P1');
  const contracts = a.filter((x) => x.group === 'contract').map((x) => x.address);
  assert.deepEqual(contracts, [DEP.daoEscrow, DEP.proofVerifier, DEP.usdc, DEP.reactiveContract]);
  const wallets = a.filter((x) => x.group === 'wallet');
  assert.equal(wallets.length, 1);
  assert.equal(wallets[0].label, 'Homeowner, Trades wallet');
  assert.equal(wallets[0].url, `https://sepolia.etherscan.io/address/${DEP.liveScenarios.P1R.wallets.homeowner}`);
  assert.ok(a.find((x) => x.address === DEP.reactiveContract).url.startsWith('https://lasna.reactscan.net/address/'));
});

test('P4: stream escrow and relay added; homeowner wallet and trade wallet apart', () => {
  const a = runAddresses(DEP, 'P4');
  assert.ok(a.some((x) => x.address === DEP.streams.streamEscrow && x.chain === 'sepolia'));
  assert.ok(a.some((x) => x.address === DEP.streams.streamReactiveRelay && x.chain === 'lasna'));
  const w = a.filter((x) => x.group === 'wallet');
  assert.deepEqual(w.map((x) => x.label), ['Homeowner wallet', 'Trades, Supplier wallet']);
  assert.equal(w[1].address, DEP.liveScenarios.P4R.wallets.trades[0]);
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
  assert.match(renderPlanView('P1'), /one wallet plays the homeowner and every trade/);
});
