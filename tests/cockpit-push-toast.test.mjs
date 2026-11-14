// The cockpit toast receives exactly the notifier content; mounting and runbook.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { ROOT } from './abi-utils.mjs';
import { buildNotification } from '../packages/notifier/src/message.mjs';
import { createNotifier } from '../packages/notifier/src/notifier.mjs';
import { createSimSender } from '../packages/notifier/src/senders/sim-sender.mjs';
import { createPushSender } from '../packages/notifier/src/senders/push-sender.mjs';
import { fixtureToEvents } from '../apps/web/src/logic/sources/sim-source.js';
import { EXPLORERS } from '../apps/web/src/logic/explorers.js';
import {
  applyToastEvent, explorerBaseFor, initialToastState, pushToastReducer, toastsFromEvents,
} from '../apps/web/src/logic/push-toast.js';

const fixture = JSON.parse(readFileSync(join(ROOT, 'packages', 'subgraph', 'mock', 'fixtures', 'local-sim.json'), 'utf8'));
const EVENTS = fixtureToEvents(fixture);
const read = (...p) => readFileSync(join(ROOT, ...p), 'utf8');

function lockedEscrow(id) {
  const lock = EVENTS.find((e) => e.name === 'FundsLocked' && e.escrowId === id);
  return { id, dao: lock.args.dao, beneficiary: lock.args.beneficiary, amount: lock.args.amount };
}

test('the cockpit imports buildNotification from packages/notifier/src/message.mjs (same module)', () => {
  const logic = read('apps', 'web', 'src', 'logic', 'push-toast.js');
  assert.match(logic, /import \{ buildNotification \} from '..\/..\/..\/..\/packages\/notifier\/src\/message\.mjs';/);
  assert.doesNotMatch(logic, /function buildNotification/);
  // No more phone overlay: step annotation (level 2) and preview (level 3).
  // The tour replays the scenario screen (S1 then S2): same step annotations as the scenario screens.
  const tour = read('apps', 'web', 'src', 'components', 'TourScreen.jsx');
  assert.match(tour, /<ScenarioScreen\b/);
  const screen = read('apps', 'web', 'src', 'components', 'ScenarioScreen.jsx');
  assert.match(screen, /notificationsByStep\(/);
  assert.doesNotMatch(read('apps', 'web', 'src', 'App.jsx'), /PushToast/);
});

test('notificationsByStep: per-step preview with the notifier content; no link in Simulate', async () => {
  const { notificationsByStep } = await import('../apps/web/src/logic/push-toast.js');
  const { scenarioById } = await import('../apps/web/src/logic/scenarios.js');
  const { replayScenario } = await import('../apps/web/src/logic/fixtures.js');
  const s1 = scenarioById('S1');
  const { observations } = replayScenario(s1, { 'local-sim.json': fixture });
  const sim = notificationsByStep(s1.steps, observations, { simulated: true });
  assert.deepEqual(Object.keys(sim), ['S1.release'], 'only the release notifies in S1');
  assert.match(sim['S1.release'].title, /Grant Funds Released — escrow #1/);
  assert.match(sim['S1.release'].body, /released for escrow #1/);
  assert.equal(sim['S1.release'].cta, null, 'Simulate: no explorer link');
  const live = notificationsByStep(s1.steps, observations);
  assert.equal(live['S1.release'].cta, `${EXPLORERS.sepolia}/tx/${observations['S1.release'].txHash}`);
});

test('FundsReleased from the simulated source: toast content identical to the notifier (sim and live)', async () => {
  const released = EVENTS.find((e) => e.name === 'FundsReleased' && e.escrowId === '1');
  assert.ok(released, 'FundsReleased of escrow 1 in the fixture');
  const state = toastsFromEvents(EVENTS.slice(0, EVENTS.indexOf(released) + 1));
  const toast = state.toasts.find((t) => t.id === released.id);
  assert.ok(toast, 'toast produced');

  const options = { explorerBaseUrl: EXPLORERS.sepolia };
  const expected = buildNotification({ name: released.name, args: released.args, txHash: released.txHash }, lockedEscrow('1'), options);
  assert.deepEqual(toast.notification, expected);
  assert.match(toast.notification.title, /Grant Funds Released/);
  assert.match(toast.notification.body, /50000 USDC/);
  assert.match(toast.notification.body, /#1/);
  assert.equal(toast.notification.cta, `${EXPLORERS.sepolia}/tx/${released.txHash}`);
  assert.deepEqual(toast.notification.recipients, [released.args.beneficiary.toLowerCase()]);

  const simSink = [];
  await createNotifier({ mode: 'sim', sender: createSimSender({ sink: simSink }), options })
    .notify({ name: released.name, args: released.args, txHash: released.txHash }, lockedEscrow('1'));
  assert.deepEqual(simSink[0], toast.notification);

  const calls = [];
  const client = { channel: { send: async (r, o) => { calls.push([r, o]); } } };
  await createNotifier({ mode: 'live', sender: createPushSender({ client }), options })
    .notify({ name: released.name, args: released.args, txHash: released.txHash }, lockedEscrow('1'));
  const n = toast.notification;
  assert.deepEqual(calls[0], [n.recipients, { notification: { title: n.title, body: n.body }, payload: { title: n.title, body: n.body, cta: n.cta } }]);
});

test('full replay of the simulated demo: one alert per release (fallback merged), refunds to the DAO', () => {
  let state = initialToastState();
  // Same actions as the cockpit: reset, then one event per step of the fixture replay.
  for (const action of [{ type: 'reset' }, ...EVENTS.map((event) => ({ type: 'event', event }))]) state = pushToastReducer(state, action);
  const all = toastsFromEvents(EVENTS, { max: 100 }).toasts;
  const kinds = all.map((t) => `${t.notification.kind}#${t.notification.escrowId}`);
  assert.ok(kinds.includes('released#1'));
  assert.ok(kinds.includes('released#5'));
  assert.ok(kinds.includes('released-fallback#6'));
  assert.ok(!kinds.includes('released#6'), 'FundsReleased of claimFallback replaced by FallbackClaimed');
  assert.ok(kinds.includes('refunded#2') && kinds.includes('refunded#8'));
  assert.ok(kinds.includes('verified#5') && kinds.includes('deadline-extended#7'));
  for (const t of all.filter((x) => x.notification.kind === 'refunded')) {
    assert.deepEqual(t.notification.recipients, [lockedEscrow(t.notification.escrowId).dao.toLowerCase()]);
  }
  assert.ok(state.toasts.length > 0 && state.toasts.length <= 4, 'bounded queue');
  assert.deepEqual(pushToastReducer(state, { type: 'reset' }).toasts, []);
  assert.deepEqual(pushToastReducer(state, { type: 'mode', mode: 'live' }).toasts, []);
  const first = state.toasts[0].id;
  assert.ok(!pushToastReducer(state, { type: 'dismiss', id: first }).toasts.some((t) => t.id === first));
});

test('event with no known escrow nor recipient: no toast, no exception', () => {
  const state = applyToastEvent(initialToastState(), { id: 'x', name: 'EscrowVerified', escrowId: '99', chain: 'sepolia', txHash: null, args: {} });
  assert.deepEqual(state.toasts, []);
  assert.equal(explorerBaseFor('unknown'), undefined);
  assert.equal(explorerBaseFor('sepolia'), EXPLORERS.sepolia);
});

test('level 3 Push preview (ProofLevel): title, body, amount, escrow, explorer link; no more overlay', () => {
  const jsx = read('apps', 'web', 'src', 'components', 'ProofLevel.jsx');
  for (const field of ['notification.title', 'notification.body', 'notification.amount', 'notification.escrowId', 'notification.cta']) {
    assert.ok(jsx.includes(field), `${field} not shown`);
  }
  const css = read('apps', 'web', 'src', 'styles.css');
  assert.match(css, /\.push-preview\s*\{/);
  assert.doesNotMatch(css, /\.push-pip|\.push-phone/, 'phone overlay removed');
});

test('RUNBOOK: Push section with named variables without values, command, channel prerequisite, reception check', () => {
  const md = read('docs', 'RUNBOOK.md');
  const start = md.search(/^## Push notifications\b/m);
  assert.ok(start >= 0, 'section ## Push notifications missing');
  const rest = md.slice(start + 3);
  const next = rest.search(/^## /m);
  const section = md.slice(start, next < 0 ? md.length : start + 3 + next);
  for (const name of ['PUSH_CHANNEL_PRIVATE_KEY', 'PUSH_ENV', 'PUSH_LIVE_ENABLED', 'SUBGRAPH_URL', 'EXPLORER_BASE_URL']) {
    assert.ok(section.includes(name), `${name} missing from the Push section`);
    assert.doesNotMatch(section, new RegExp(`^\\s*(export\\s+)?${name}=\\S`, 'm'), `${name} with a value`);
  }
  assert.ok(section.includes('node packages/notifier/scripts/notify-live.mjs'));
  assert.match(section, /[Cc]hannel created on the target environment/);
  assert.match(section, /[Rr]eception check/);
  assert.match(section, /receives the notification/);
  const sponsors = JSON.parse(read('config', 'sponsors.json'));
  const declared = new Set(sponsors.sponsors.flatMap((s) => s.keys.map((k) => k.env)));
  const env = read('config', 'env.example');
  for (const name of ['PUSH_CHANNEL_PRIVATE_KEY', 'PUSH_ENV', 'PUSH_LIVE_ENABLED', 'SUBGRAPH_URL', 'EXPLORER_BASE_URL']) {
    assert.ok(declared.has(name), `${name} not declared in sponsors.json`);
    assert.match(env, new RegExp(`^${name}=$`, 'm'));
  }
});

test('Push preview in English: no raw {…} field left (extended and upcoming deadlines included)', async () => {
  const { pushPreview } = await import('../apps/web/src/logic/push-toast.js');
  const escrow = { id: '1', dao: '0x000000000000000000000000000000000000da0a', beneficiary: '0x000000000000000000000000000000000000be01', amount: '50000000000', deadline: '1794510600' };
  const extended = buildNotification({ name: 'DeadlineExtended', args: { escrowId: '1', oldDeadline: '1794510600', newDeadline: '1794514200' } }, escrow);
  const body = pushPreview(extended).body;
  assert.doesNotMatch(body, /\{\w+\}/, body);
  assert.match(body, /extended from 2026-11-12 \d\d:\d\d UTC to 2026-11-12 \d\d:\d\d UTC/);
  for (const n of toastsFromEvents(EVENTS, { max: 100 }).toasts.map((x) => x.notification)) {
    const p = pushPreview(n);
    assert.doesNotMatch(`${p.title} ${p.body}`, /\{\w+\}/, `${n.kind}: ${p.body}`);
  }
});
