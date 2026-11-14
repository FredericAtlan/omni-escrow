// #/try: drop-down list of public faucets (Sepolia gas and Circle test USDC).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { FAUCETS, faucetsFor } from '../apps/web/src/logic/faucets.js';

test('faucets: unique https links, one USDC (Circle) and several Sepolia ETH', () => {
  assert.ok(FAUCETS.every((f) => /^https:\/\/[a-z0-9.-]+(\/|$)/.test(f.url)));
  assert.equal(new Set(FAUCETS.map((f) => f.url)).size, FAUCETS.length);
  assert.deepEqual(faucetsFor('usdc').map((f) => f.url), ['https://faucet.circle.com']);
  assert.ok(faucetsFor('eth').length >= 3);
});

test('Your wallet mode and the "?" help show the list, with no pointer to the README for faucets', () => {
  const screen = readFileSync(new URL('../apps/web/src/components/WalletPanel.jsx', import.meta.url), 'utf8');
  const help = readFileSync(new URL('../apps/web/src/components/HelpButton.jsx', import.meta.url), 'utf8');
  assert.match(help, /<FaucetList \/>/);
  const list = readFileSync(new URL('../apps/web/src/components/FaucetList.jsx', import.meta.url), 'utf8');
  const copy = readFileSync(new URL('../apps/web/src/copy/en.js', import.meta.url), 'utf8');
  assert.match(screen, /<FaucetList \/>/);
  assert.match(list, /<details className="faucets">/);
  assert.match(list, /rel="noopener noreferrer"/);
  assert.doesNotMatch(copy, /README lists the faucets/);
});
