// 'Plan your own' on the wrong network: a wallet answering eth_chainId = 0x1 (Ethereum mainnet) is stopped before any
// signature or transaction, with code WRONG_CHAIN and an English message; on Sepolia the guard lets the flow go on.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { approveStep, assertSepolia, lockPlanFlow } from '../apps/web/src/logic/plan-wallet.js';
import { SEPOLIA_CHAIN_HEX } from '../apps/web/src/logic/wallet.js';

const FORBIDDEN = /^(eth_sendTransaction|eth_sign.*|personal_sign|eth_signTypedData.*|wallet_sendCalls)$/;
const FRENCH = /[éèêàçùûôî]|\b(réseau|aucun|envoyé|signé)\b/i;
const sleep = async () => {};

function chainWallet(chainId) {
  const log = [];
  return {
    log,
    async request({ method }) {
      log.push(method);
      if (method === 'eth_chainId') return chainId;
      throw new Error(`unexpected ${method}`);
    },
  };
}

const PLAN = Object.freeze({
  name: 'Garden', approver: '0x000000000000000000000000000000000000da0a',
  steps: [{ label: 'Fence', amount: '1', beneficiary: '0x000000000000000000000000000000000000be01', deadlineDays: 7 }],
});

test('lockPlanFlow on chain 0x1: WRONG_CHAIN, English message, nothing sent nor signed', async () => {
  const w = chainWallet('0x1');
  await assert.rejects(
    lockPlanFlow({ request: w.request, account: PLAN.approver, plan: PLAN, escrowAddress: PLAN.approver, tokenAddress: PLAN.approver, decimals: 6, nowSec: 1800000000, sleep }),
    (err) => err.code === 'WRONG_CHAIN' && /Sepolia/.test(err.message) && !FRENCH.test(err.message),
  );
  assert.deepEqual(w.log, ['eth_chainId'], 'the chain is read first, then nothing else');
  assert.ok(!w.log.some((m) => FORBIDDEN.test(m)));
});

test('approveStep on chain 0x1: WRONG_CHAIN, no eth_call, no signature, no transaction', async () => {
  const w = chainWallet('0x1');
  await assert.rejects(
    approveStep({ request: w.request, account: PLAN.approver, verifier: PLAN.approver, escrowId: 7, sleep }),
    (err) => err.code === 'WRONG_CHAIN' && /Sepolia/.test(err.message),
  );
  assert.deepEqual(w.log, ['eth_chainId']);
});

test('assertSepolia: Sepolia passes (any hex case), any other or unreadable chain is refused', async () => {
  await assertSepolia(chainWallet(SEPOLIA_CHAIN_HEX).request);
  await assertSepolia(chainWallet(SEPOLIA_CHAIN_HEX.toUpperCase().replace('0X', '0x')).request);
  for (const bad of ['0x1', '0x5', null, 'nope']) {
    await assert.rejects(assertSepolia(chainWallet(bad).request), (err) => err.code === 'WRONG_CHAIN', String(bad));
  }
  const throwing = { request: async () => { throw new Error('no chain'); } };
  await assert.rejects(assertSepolia(throwing.request), (err) => err.code === 'WRONG_CHAIN');
});

test('usePlanWallet exposes chainOk and switchToSepolia; the Lock and Approve buttons wait for Sepolia', () => {
  const hook = readFileSync(new URL('../apps/web/src/hooks/usePlanWallet.js', import.meta.url), 'utf8');
  assert.match(hook, /switchToSepolia/);
  assert.match(hook, /wallet_switchEthereumChain|switchChain/);
  assert.match(hook, /chainOk/);
  const builder = readFileSync(new URL('../apps/web/src/components/PlanBuilder.jsx', import.meta.url), 'utf8');
  assert.match(builder, /plan\.yours\.switch/);
  assert.match(builder, /!chainOk/);
});
