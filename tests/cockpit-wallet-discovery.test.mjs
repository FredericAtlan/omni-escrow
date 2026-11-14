// #/try: choice of wallet (EIP-6963) and of the account shared with the page.
import test from 'node:test';
import assert from 'node:assert/strict';
import { discoverWallets, pickAccount } from '../apps/web/src/logic/wallet-discovery.js';

function fakeWindow(announcers, ethereum) {
  const listeners = new Map();
  class Ev { constructor(type) { this.type = type; } }
  return {
    Event: Ev,
    ethereum,
    addEventListener: (type, fn) => listeners.set(type, fn),
    removeEventListener: (type) => listeners.delete(type),
    dispatchEvent: (ev) => {
      if (ev.type !== 'eip6963:requestProvider') return;
      const on = listeners.get('eip6963:announceProvider');
      for (const detail of announcers) on?.({ detail });
    },
  };
}
const prov = (accounts) => ({ request: async ({ method }) => (method === 'eth_accounts' || method === 'eth_requestAccounts' ? accounts : null) });

test('discovery: each announced wallet once, with its name; icon only as data:image', async () => {
  const a = { info: { uuid: 'u1', name: 'MetaMask', icon: 'data:image/svg+xml;base64,AA' }, provider: prov(['0xa']) };
  const b = { info: { uuid: 'u2', name: 'Brave Wallet', icon: 'https://x.test/i.png' }, provider: prov(['0xb']) };
  const list = await discoverWallets(fakeWindow([a, b, a]), { waitMs: 5 });
  assert.deepEqual(list.map((w) => [w.name, w.icon !== null]), [['MetaMask', true], ['Brave Wallet', false]]);
});

test('discovery: without an announcement, fall back to window.ethereum; nothing otherwise', async () => {
  assert.deepEqual((await discoverWallets(fakeWindow([], prov(['0xc'])), { waitMs: 5 })).map((w) => w.name), ['Browser wallet']);
  assert.deepEqual(await discoverWallets(fakeWindow([], undefined), { waitMs: 5 }), []);
  assert.deepEqual(await discoverWallets(undefined), []);
});

test('pickAccount: opens the account picker, falls back if unsupported, rejection propagated', async () => {
  const calls = [];
  const mm = { request: async ({ method }) => { calls.push(method); return method === 'eth_accounts' ? ['0xpicked'] : null; } };
  assert.equal(await pickAccount(mm), '0xpicked');
  assert.deepEqual(calls, ['wallet_requestPermissions', 'eth_accounts']);
  const old = { request: async ({ method }) => { if (method === 'wallet_requestPermissions') throw Object.assign(new Error('no'), { code: 4200 }); return ['0xold']; } };
  assert.equal(await pickAccount(old), '0xold');
  const refuse = { request: async () => { throw Object.assign(new Error('rejected'), { code: 4001 }); } };
  await assert.rejects(pickAccount(refuse), /rejected/);
});
