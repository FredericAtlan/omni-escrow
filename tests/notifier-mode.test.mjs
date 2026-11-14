// Mode selection (PUSH_LIVE_ENABLED flag + key presence) and fallback to the simulated toast.
import test from 'node:test';
import assert from 'node:assert/strict';
import { resolveMode } from '../packages/notifier/src/mode.mjs';
import { createNotifier } from '../packages/notifier/src/notifier.mjs';
import { createSimSender } from '../packages/notifier/src/senders/sim-sender.mjs';
import { createPushSender } from '../packages/notifier/src/senders/push-sender.mjs';

// Dummy value: not a key (resolveMode only checks presence).
const FAKE = 'dummy-value-not-a-key';
const GATE = 'validated';

const BENEFICIARY = '0x000000000000000000000000000000000000be05';
const EVENT = { name: 'FundsReleased', args: { escrowId: '7', beneficiary: BENEFICIARY, amount: '50000000000' }, txHash: `0x${'d2'.repeat(32)}` };
const ESCROW = { id: '7', dao: '0x000000000000000000000000000000000000da0a', beneficiary: BENEFICIARY, amount: '50000000000' };

test('sim when PUSH_LIVE_ENABLED is missing or not equal to validated', () => {
  assert.equal(resolveMode({}), 'sim');
  assert.equal(resolveMode({ PUSH_CHANNEL_PRIVATE_KEY: FAKE }), 'sim');
  for (const gate of ['', 'open', 'VALIDATED', 'true', '1', 'validated ']) {
    assert.equal(resolveMode({ PUSH_LIVE_ENABLED: gate, PUSH_CHANNEL_PRIVATE_KEY: FAKE }), 'sim', `flag ${JSON.stringify(gate)}`);
  }
});

test('sim when the key is missing or empty', () => {
  assert.equal(resolveMode({ PUSH_LIVE_ENABLED: GATE }), 'sim');
  assert.equal(resolveMode({ PUSH_LIVE_ENABLED: GATE, PUSH_CHANNEL_PRIVATE_KEY: '' }), 'sim');
  const blank = '   ';
  assert.equal(resolveMode({ PUSH_LIVE_ENABLED: GATE, PUSH_CHANNEL_PRIVATE_KEY: blank }), 'sim');
  assert.equal(resolveMode({ PUSH_LIVE_ENABLED: GATE, PUSH_CHANNEL_PRIVATE_KEY: undefined }), 'sim');
});

test('sim when forceSim is set, even with the flag validated and the key present', () => {
  assert.equal(resolveMode({ PUSH_LIVE_ENABLED: GATE, PUSH_CHANNEL_PRIVATE_KEY: FAKE }, { forceSim: true }), 'sim');
});

test('live only if the flag is validated and the key is present', () => {
  assert.equal(resolveMode({ PUSH_LIVE_ENABLED: GATE, PUSH_CHANNEL_PRIVATE_KEY: FAKE }), 'live');
  assert.equal(resolveMode({ PUSH_LIVE_ENABLED: GATE, PUSH_CHANNEL_PRIVATE_KEY: FAKE }, { forceSim: false }), 'live');
  assert.equal(resolveMode(undefined), 'sim');
});

test('sim mode: the simulated toast receives the notification', async () => {
  const toasts = [];
  const notifier = createNotifier({ mode: 'sim', sender: createSimSender({ sink: toasts }) });
  const result = await notifier.notify(EVENT, ESCROW);
  assert.equal(result.mode, 'sim');
  assert.equal(toasts.length, 1);
  assert.deepEqual(toasts[0], result.notification);
});

test('live: a throwing fake client → fallback mode, the simulated toast receives the notification', async () => {
  const calls = [];
  const client = { channel: { async send(...args) { calls.push(args); throw new Error('channel does not exist (fake client)'); } } };
  const toasts = [];
  const errors = [];
  const notifier = createNotifier({
    mode: 'live',
    sender: createPushSender({ client }),
    fallbackSender: createSimSender({ sink: toasts }),
    onError: (e) => errors.push(e.message),
  });
  const result = await notifier.notify(EVENT, ESCROW);
  assert.equal(result.mode, 'fallback');
  assert.equal(calls.length, 1);
  assert.equal(toasts.length, 1);
  assert.deepEqual(toasts[0], result.notification);
  assert.deepEqual(errors, ['channel does not exist (fake client)']);
});

test('live without fallbackSender: the error propagates', async () => {
  const client = { channel: { async send() { throw new Error('failure'); } } };
  const notifier = createNotifier({ mode: 'live', sender: createPushSender({ client }) });
  await assert.rejects(notifier.notify(EVENT, ESCROW), /failure/);
});

test('createNotifier validates its configuration', () => {
  assert.throws(() => createNotifier({ mode: 'push', sender: createSimSender() }), /invalid mode/);
  assert.throws(() => createNotifier({ mode: 'sim' }), /sender\.send required/);
  assert.throws(() => createPushSender({ client: {} }), /invalid Push client/);
});
