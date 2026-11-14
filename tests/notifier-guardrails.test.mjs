// Event names match the frozen ABI; no Push Chain package, no key, no network call.
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { ROOT, readFrozenAbi } from './abi-utils.mjs';
import { DEADLINE_SOON, ONCHAIN_NOTIFIABLE, RECIPIENT_RULES, abiEventNames, validateAgainstAbi } from '../packages/notifier/src/events.mjs';

const NOTIFIER_SRC = join(ROOT, 'packages', 'notifier', 'src');
const OTHER_PRODUCT = ['@push', 'chain'].join(''); // built: this file does not itself contain the forbidden string
const KEY_NAME = 'PUSH_CHANNEL_PRIVATE_KEY';
const PRIVATE_KEY_LIKE = /0x[0-9a-fA-F]{64}(?![0-9a-fA-F])/g;

// Paths kept out of the published tree (listed in scripts/public-export/rules.json when that file exists) are not scanned.
const EXPORT_RULES = join(ROOT, 'scripts', 'public-export', 'rules.json');
const UNPUBLISHED = existsSync(EXPORT_RULES) ? JSON.parse(readFileSync(EXPORT_RULES, 'utf8')).exclude ?? [] : [];
const unpublished = (p) => {
  const r = relative(ROOT, p).split(sep).join('/');
  return UNPUBLISHED.some((e) => (e.endsWith('/') ? `${r}/`.startsWith(e) : r === e));
};

const SKIP_DIRS = new Set(['node_modules', '.git', 'lib', 'out', 'cache', 'artifacts', 'dist', 'build', 'generated', '.vite-cache', 'broadcast']);
const TEXT_EXT = /\.(m?js|jsx|ts|json|md|sol|ya?ml|graphql|css|html|toml|txt|tmpl|example)$/;

function walk(dir) {
  if (!existsSync(dir)) return [];
  return readdirSync(dir).flatMap((name) => {
    if (SKIP_DIRS.has(name)) return [];
    const p = join(dir, name);
    if (unpublished(p)) return [];
    return statSync(p).isDirectory() ? walk(p) : [p];
  });
}

const rel = (p) => relative(ROOT, p).split(sep).join('/');

test('every notifiable on-chain event is an event of packages/contracts/abi/DAOEscrow.json', () => {
  const abi = readFrozenAbi('DAOEscrow');
  const events = new Set(abiEventNames(abi));
  assert.ok(events.size > 0);
  assert.deepEqual(validateAgainstAbi(abi), []);
  for (const name of ONCHAIN_NOTIFIABLE) assert.ok(events.has(name), `${name} missing from the ABI`);
  assert.ok(!events.has(DEADLINE_SOON), 'DeadlineSoon is an internal type, not an on-chain event');
  assert.deepEqual(Object.keys(RECIPIENT_RULES).sort(), [...ONCHAIN_NOTIFIABLE, DEADLINE_SOON].sort());
});

test('every event name cited in packages/notifier/src (name: / rule keys) exists in the ABI', () => {
  const events = new Set(abiEventNames(readFrozenAbi('DAOEscrow')));
  const cited = new Set();
  for (const file of walk(NOTIFIER_SRC)) {
    const text = readFileSync(file, 'utf8');
    for (const m of text.matchAll(/\bname(?:\s*===|\s*:)\s*'([A-Z][A-Za-z]+)'/g)) cited.add(m[1]);
    for (const m of text.matchAll(/^\s+([A-Z][A-Za-z]+):\s*['(]/gm)) cited.add(m[1]);
  }
  for (const name of ['FundsReleased', 'FallbackClaimed', 'FundsRefunded', 'EscrowVerified', 'DeadlineExtended']) {
    assert.ok(cited.has(name), `${name} expected in the notifier`);
  }
  for (const name of cited) {
    if (name === DEADLINE_SOON) continue;
    assert.ok(events.has(name), `${name} cited by the notifier but missing from the frozen ABI`);
  }
});

test('mutation: an event removed from the ABI is reported', () => {
  const abi = readFrozenAbi('DAOEscrow').filter((i) => !(i.type === 'event' && i.name === 'FundsReleased'));
  assert.deepEqual(validateAgainstAbi(abi), ['FundsReleased']);
  assert.throws(() => validateAgainstAbi({}), /raw JSON array/);
});

test('the notifier copies no event signature (no "Name(type,…)" string)', () => {
  for (const file of walk(NOTIFIER_SRC)) {
    const text = readFileSync(file, 'utf8');
    assert.doesNotMatch(text, /\b[A-Z]\w+\((?:uint|address|bytes|bool)\w*[,)]/, `${rel(file)}: signature copied`);
  }
});

test(`no file in the repository contains ${OTHER_PRODUCT.slice(0, 5)}… (Push Chain), nor a reimplementation of PushAPI`, () => {
  const files = walk(ROOT).filter((f) => TEXT_EXT.test(f) || f.endsWith('.gitignore'));
  assert.ok(files.length > 50);
  for (const file of files) {
    const text = readFileSync(file, 'utf8');
    assert.ok(!text.includes(OTHER_PRODUCT), `${rel(file)} cites ${OTHER_PRODUCT}`);
    // Reimplementation = defining a class, function or object named PushAPI (an alias of the official import is allowed).
    assert.doesNotMatch(text, /class\s+PushAPI\b|function\s+PushAPI\b|PushAPI\s*=\s*(?:\{|class\b|function\b|\()/, `${rel(file)}: reimplementation of PushAPI`);
  }
});

test('no private-key-shaped string (0x + 64 hex) under packages/notifier/src, apps/web/src, tests', () => {
  // Single explicit exception: public topics of the Reactive CRON events (tests/escrow-spec.test.mjs).
  const allowed = (file, line) => rel(file) === 'tests/escrow-spec.test.mjs' && /^const CRON\d+ = '0x[0-9a-f]{64}';$/.test(line.trim());
  const files = [NOTIFIER_SRC, join(ROOT, 'packages', 'notifier', 'scripts'), join(ROOT, 'apps', 'web', 'src'), join(ROOT, 'tests')].flatMap(walk);
  assert.ok(files.length > 30);
  for (const file of files) {
    for (const line of readFileSync(file, 'utf8').split('\n')) {
      if (PRIVATE_KEY_LIKE.test(line) && !allowed(file, line)) assert.fail(`${rel(file)}: private-key-shaped string`);
      PRIVATE_KEY_LIKE.lastIndex = 0;
    }
  }
});

test(`${KEY_NAME} appears only as a variable name (never with a literal value)`, () => {
  const files = [
    ...walk(join(ROOT, 'packages', 'notifier')), ...walk(join(ROOT, 'apps', 'web', 'src')), ...walk(join(ROOT, 'tests')),
    join(ROOT, 'config', 'env.example'), join(ROOT, 'docs', 'RUNBOOK.md'),
  ];
  const assigned = new RegExp(`${KEY_NAME}\\s*[:=]\\s*(['"\`])[^'"\`]+\\1|^${KEY_NAME}=\\S`, 'm');
  for (const file of files) {
    const text = readFileSync(file, 'utf8');
    assert.doesNotMatch(text, assigned, `${rel(file)}: literal value for ${KEY_NAME}`);
  }
  assert.match(readFileSync(join(ROOT, 'config', 'env.example'), 'utf8'), new RegExp(`^${KEY_NAME}=$`, 'm'));
  // The cockpit (browser) never reads the channel key.
  for (const file of walk(join(ROOT, 'apps', 'web', 'src'))) assert.ok(!readFileSync(file, 'utf8').includes(KEY_NAME), rel(file));
});

test('full notifier run with fetch replaced by a throwing function (no network call)', async (t) => {
  const original = globalThis.fetch;
  let attempts = 0;
  globalThis.fetch = () => { attempts += 1; throw new Error('network forbidden in tests'); };
  t.after(() => { globalThis.fetch = original; });

  const stamp = `?nofetch=${Date.now()}`;
  const { createNotifier } = await import(`../packages/notifier/src/notifier.mjs${stamp}`);
  const { createSimSender } = await import(`../packages/notifier/src/senders/sim-sender.mjs${stamp}`);
  const { createPushSender } = await import(`../packages/notifier/src/senders/push-sender.mjs${stamp}`);
  const { resolveMode } = await import(`../packages/notifier/src/mode.mjs${stamp}`);
  const { planNotifications } = await import(`../packages/notifier/src/subgraph.mjs${stamp}`);
  const { applyToastEvent, initialToastState } = await import(`../apps/web/src/logic/push-toast.js${stamp}`);

  const ben = '0x000000000000000000000000000000000000be05';
  const dao = '0x000000000000000000000000000000000000da0a';
  const escrows = [
    { id: '7', status: 'RELEASED', dao, beneficiary: ben, amount: '50000000000', deadline: '1700003600', releaseTxHash: `0x${'aa'.repeat(32)}`, releasePath: 'REACTIVE', deadlineExtensions: [] },
    { id: '9', status: 'LOCKED', dao, beneficiary: ben, amount: '1000000', deadline: '1700003600', deadlineExtensions: [] },
  ];
  const plan = planNotifications(escrows, 1700000000);
  assert.equal(resolveMode({}), 'sim');

  const toasts = [];
  const sim = createNotifier({ mode: 'sim', sender: createSimSender({ sink: toasts }) });
  const sent = [];
  const live = createNotifier({ mode: 'live', sender: createPushSender({ client: { channel: { send: async (...a) => { sent.push(a); } } } }) });
  for (const item of plan) {
    await sim.notify(item.event, item.escrow);
    await live.notify(item.event, item.escrow);
  }
  let state = initialToastState();
  state = applyToastEvent(state, { id: 'l', name: 'FundsLocked', escrowId: '7', chain: 'sepolia', txHash: null, args: { dao, beneficiary: ben, amount: '50000000000' } });
  state = applyToastEvent(state, { id: 'r', name: 'FundsReleased', escrowId: '7', chain: 'sepolia', txHash: `0x${'aa'.repeat(32)}`, args: { beneficiary: ben, amount: '50000000000' } });

  assert.equal(toasts.length, plan.length);
  assert.equal(sent.length, plan.length);
  assert.equal(state.toasts.length, 1);
  assert.equal(attempts, 0, 'no fetch call');
});

test('the notifier and toast modules call neither fetch nor http (except the live script)', () => {
  // The cockpit's Push preview lives in level 3 (ProofLevel.jsx) and as a step annotation (StepsLevel.jsx), tour included
  // (the tour replays the scenario screen).
  const files = [
    ...walk(NOTIFIER_SRC),
    join(ROOT, 'apps', 'web', 'src', 'logic', 'push-toast.js'),
    ...['ProofLevel.jsx', 'StepsLevel.jsx', 'TourScreen.jsx'].map((f) => join(ROOT, 'apps', 'web', 'src', 'components', f)),
  ];
  for (const file of files) {
    const text = readFileSync(file, 'utf8');
    assert.doesNotMatch(text, /\bfetch\s*\(|XMLHttpRequest|node:https?|from 'axios'/, `${rel(file)}: network call`);
  }
  const live = readFileSync(join(ROOT, 'packages', 'notifier', 'scripts', 'notify-live.mjs'), 'utf8');
  assert.match(live, /resolveMode\(env\) !== 'live'/, 'the live script refuses to run unless PUSH_LIVE_ENABLED is validated');
  for (const name of ['PUSH_LIVE_ENABLED', 'SUBGRAPH_URL', 'EXPLORER_BASE_URL', KEY_NAME, 'PUSH_ENV']) assert.ok(live.includes(name), `${name} not cited by notify-live.mjs`);
});
