// Live sender with an injected fake client; official SDK resolved from node_modules, without any call.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { ROOT } from './abi-utils.mjs';
import { createNotifier } from '../packages/notifier/src/notifier.mjs';
import { createSimSender } from '../packages/notifier/src/senders/sim-sender.mjs';
import { createPushSender, pushEnvKey } from '../packages/notifier/src/senders/push-sender.mjs';

const BENEFICIARY = '0x000000000000000000000000000000000000BE05';
const EVENT = { name: 'FundsReleased', args: { escrowId: '7', beneficiary: BENEFICIARY, amount: '50000000000' }, txHash: `0x${'e3'.repeat(32)}` };
const ESCROW = { id: '7', dao: '0x000000000000000000000000000000000000da0a', beneficiary: BENEFICIARY, amount: '50000000000' };
const OPTIONS = { decimals: 6, symbol: 'USDC', explorerBaseUrl: 'https://explorer.example.test' };

function fakeClient() {
  const calls = [];
  return { calls, channel: { async send(recipients, options) { calls.push([recipients, options]); return { status: 204 }; } } };
}

test('live: channel.send called once with (recipients, { notification: { title, body }, payload: { title, body, cta } })', async () => {
  const client = fakeClient();
  const notifier = createNotifier({ mode: 'live', sender: createPushSender({ client }), fallbackSender: createSimSender(), options: OPTIONS });
  const result = await notifier.notify(EVENT, ESCROW);
  assert.equal(result.mode, 'live');
  assert.equal(client.calls.length, 1);
  const [recipients, options] = client.calls[0];
  const n = result.notification;
  assert.deepEqual(recipients, [BENEFICIARY.toLowerCase()]);
  assert.deepEqual(options, { notification: { title: n.title, body: n.body }, payload: { title: n.title, body: n.body, cta: n.cta } });
  assert.match(options.notification.title, /Grant Funds Released/);
});

test('live content strictly equal to the simulated toast for the same event', async () => {
  const client = fakeClient();
  const live = createNotifier({ mode: 'live', sender: createPushSender({ client }), options: OPTIONS });
  const toasts = [];
  const sim = createNotifier({ mode: 'sim', sender: createSimSender({ sink: toasts }), options: OPTIONS });
  const liveResult = await live.notify(EVENT, ESCROW);
  await sim.notify(EVENT, ESCROW);
  assert.deepEqual(toasts[0], liveResult.notification);
  const [recipients, options] = client.calls[0];
  assert.deepEqual(recipients, toasts[0].recipients);
  assert.deepEqual(options.payload, { title: toasts[0].title, body: toasts[0].body, cta: toasts[0].cta });
});

test('PUSH_ENV → CONSTANTS.ENV key (staging by default, prod as found in the installed SDK)', () => {
  assert.equal(pushEnvKey(undefined), 'STAGING');
  assert.equal(pushEnvKey(''), 'STAGING');
  assert.equal(pushEnvKey('staging'), 'STAGING');
  assert.equal(pushEnvKey('prod'), 'PROD');
  assert.throws(() => pushEnvKey('dev'), /invalid PUSH_ENV/);
});

test('@pushprotocol/restapi 1.7.32 and ethers 5.8.0 resolved from node_modules: PushAPI.initialize and CONSTANTS.ENV exist (no call)', async () => {
  const require = createRequire(join(ROOT, 'packages', 'notifier', 'package.json'));
  const entry = require.resolve('@pushprotocol/restapi');
  assert.ok(entry.includes(join('node_modules', '@pushprotocol', 'restapi')), entry);
  const pkg = JSON.parse(readFileSync(join(ROOT, 'node_modules', '@pushprotocol', 'restapi', 'package.json'), 'utf8'));
  assert.equal(pkg.version, '1.7.32');
  const ethersPkg = JSON.parse(readFileSync(join(ROOT, 'node_modules', 'ethers', 'package.json'), 'utf8'));
  assert.equal(ethersPkg.version, '5.8.0');

  const mod = await import('@pushprotocol/restapi');
  const PushAPI = mod.PushAPI ?? mod.default?.PushAPI;
  const CONSTANTS = mod.CONSTANTS ?? mod.default?.CONSTANTS;
  assert.equal(typeof PushAPI, 'function');
  assert.equal(typeof PushAPI.initialize, 'function');
  assert.equal(CONSTANTS.ENV.STAGING, 'staging');
  assert.equal(CONSTANTS.ENV.PROD, 'prod');

  const notifierPkg = JSON.parse(readFileSync(join(ROOT, 'packages', 'notifier', 'package.json'), 'utf8'));
  assert.deepEqual(notifierPkg.dependencies, { '@pushprotocol/restapi': '1.7.32', ethers: '5.8.0' });
});

test('the live factory imports the official SDK (PushAPI.initialize, ethers.Wallet), only in push-sender and notify-live', () => {
  const sender = readFileSync(join(ROOT, 'packages', 'notifier', 'src', 'senders', 'push-sender.mjs'), 'utf8');
  assert.match(sender, /import\('@pushprotocol\/restapi'\)/);
  assert.match(sender, /import\('ethers'\)/);
  assert.match(sender, /PushAPI\.initialize\(signer, \{ env: CONSTANTS\.ENV\[/);
  assert.match(sender, /new ethers\.Wallet\(/);
  const live = readFileSync(join(ROOT, 'packages', 'notifier', 'scripts', 'notify-live.mjs'), 'utf8');
  assert.match(live, /createPushClient\(env\)/);
  for (const rel of ['message.mjs', 'events.mjs', 'format.mjs', 'deadline.mjs', 'mode.mjs', 'notifier.mjs', 'subgraph.mjs', join('senders', 'sim-sender.mjs')]) {
    // Code only (comments stripped): a comment may name the SDK without importing it.
    const text = readFileSync(join(ROOT, 'packages', 'notifier', 'src', rel), 'utf8')
      .replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
    assert.doesNotMatch(text, /@pushprotocol|from 'ethers'|import\('ethers'\)|PushAPI/, `${rel} must stay pure`);
  }
});
