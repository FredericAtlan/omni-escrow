// Shell of the signed plan flow (components/flow/FlowScreen.jsx, FlowStepNav.jsx, FlowWalletPill.jsx, FlowActionBar.jsx,
// flow-screen.css, copy/signed/flowscreen.js). JSX is not rendered here: the sources are read and checked for the points
// that matter, and the rules the screen relies on (flow state texts with the role name) are checked by value.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { flowState } from '../apps/web/src/logic/flow-state.js';
import { SIGNED_COPY } from '../apps/web/src/copy/en-signed.js';
import { hasCopy, t } from '../apps/web/src/copy/en.js';
import flowscreen from '../apps/web/src/copy/signed/flowscreen.js';

const read = (path) => readFileSync(new URL(path, import.meta.url), 'utf8');
const DIR = '../apps/web/src/components/flow/';
const SCREEN = read(`${DIR}FlowScreen.jsx`);
const NAV = read(`${DIR}FlowStepNav.jsx`);
const PILL = read(`${DIR}FlowWalletPill.jsx`);
const BAR = read(`${DIR}FlowActionBar.jsx`);
const CSS = read(`${DIR}flow-screen.css`);
const COPY_SOURCE = read('../apps/web/src/copy/signed/flowscreen.js');
const STATE_SOURCE = read('../apps/web/src/logic/flow-state.js');
const APP = read('../apps/web/src/App.jsx');
const SOURCES = { SCREEN, NAV, PILL, BAR, CSS, COPY_SOURCE };
const COMPONENTS = { SCREEN, NAV, PILL, BAR };

// Words the public files must not carry, built from pieces so that this file does not carry them either.
const FORBIDDEN = new RegExp(
  [
    '\\bwa' + 've\\b', '\\bsess' + 'ion\\b', '\\bsign' + 'er\\b', '\\bD' + 'AO\\b', '\\bbenefi' + 'ciary\\b',
    'at' + 'elier', 'work' + 'shop', 'company' + 'os', 'clau' + 'de', 'gemi' + 'ni',
  ].join('|'),
  'i',
);
const ICON_NAMES = Object.freeze(['lock', 'unlock', 'check', 'shield', 'undo', 'lifebuoy', 'clock', 'bolt', 'help', 'play', 'replay', 'pending', 'dot', 'external', 'bell', 'cross', 'back', 'next', 'stop', 'board', 'wallet']);

const H = '0x' + '11'.repeat(20);
const T = '0x' + '22'.repeat(20);
const W = '0x' + '33'.repeat(20);
const plan = Object.freeze({ v: 1, chainId: 11155111, escrow: '0x' + '55'.repeat(20), name: 'Kitchen', homeowner: H, trade: T, approver: W, steps: [], revision: 1, previous: null });
const status = (homeowner, trade, approver) => {
  const s = { homeowner, trade, approver };
  const missing = ['homeowner', 'trade', 'approver'].filter((r) => s[r] !== 'valid');
  return Object.freeze({ ...s, complete: missing.length === 0, missing });
};
const NONE = status('missing', 'missing', 'missing');
const ALL = status('valid', 'valid', 'valid');

// The screen resolves the role of a flow state text the way this helper does (kept in step by the source check below).
const withRoleName = (params) => (params && params.role ? { ...params, roleName: t(`signed.actions.role.${params.role}`) } : params);
const textOf = (item) => t(item.labelKey, withRoleName(item.params));

test('the fragment is wired into the signed copy and every key has the prefix', () => {
  const keys = Object.keys(flowscreen);
  assert.ok(keys.length >= 15);
  for (const key of keys) {
    assert.match(key, /^signed\.flowscreen\./, key);
    assert.equal(SIGNED_COPY[key], flowscreen[key], key);
    assert.equal(hasCopy(key), true, key);
    assert.ok(flowscreen[key].length > 0, key);
  }
  assert.match(COPY_SOURCE, /Object\.freeze/);
});

test('every copy key a component reads exists (literal keys, step names)', () => {
  let count = 0;
  for (const [name, src] of Object.entries(COMPONENTS)) {
    for (const m of src.matchAll(/t\('([^']+)'/g)) {
      count += 1;
      assert.equal(hasCopy(m[1]), true, `${name}: ${m[1]}`);
    }
  }
  assert.ok(count >= 15);
  for (const n of [1, 2, 3, 4, 5]) assert.equal(hasCopy(`signed.flowscreen.step.${n}`), true, `step ${n}`);
  for (const s of ['valid', 'missing', 'invalid']) assert.equal(hasCopy(`signed.flowscreen.sign.state.${s}`), true, s);
  for (const r of ['homeowner', 'trade', 'approver']) assert.equal(hasCopy(`signed.actions.role.${r}`), true, r);
  assert.match(NAV, /t\(`signed\.flowscreen\.step\.\$\{n\}`\)/);
  assert.match(SCREEN, /t\(`signed\.flowscreen\.sign\.state\.\$\{s\}`\)/);
});

test('no text in a component is a literal: the visible words come from the copy', () => {
  for (const [name, src] of Object.entries(COMPONENTS)) {
    const text = src.replace(/\/\/.*$/gm, '').replace(/\/\*[\s\S]*?\*\//g, '');
    assert.doesNotMatch(text, />\s*[A-Za-z][A-Za-z ]{3,}\s*</, `${name}: text between tags`);
  }
});

test('the files keep the public rules: vocabulary, no address, no URL, no colour literal, signed- classes, known icons', () => {
  for (const [name, src] of Object.entries(SOURCES)) {
    assert.doesNotMatch(src, FORBIDDEN, name);
    assert.doesNotMatch(src, /https?:\/\//, name);
  }
  for (const [name, src] of Object.entries({ SCREEN, NAV, PILL, BAR, COPY_SOURCE })) {
    assert.doesNotMatch(src, /0x[0-9a-fA-F]{40}/, name);
  }
  for (const [key, text] of Object.entries(flowscreen)) {
    assert.doesNotMatch(text, FORBIDDEN, key);
    assert.doesNotMatch(text, /\b(?:signer|DAO|beneficiary)\b/i, key);
  }
  assert.doesNotMatch(CSS, /#[0-9a-fA-F]{3,8}\b|\brgba?\(|\bhsla?\(/);
  const rules = CSS.replace(/\/\*[\s\S]*?\*\//g, '');
  for (const m of rules.matchAll(/\.([a-z][a-z0-9-]*)/g)) {
    if (/^(icon|ghost)$/.test(m[1]) || /^is-/.test(m[1]) || /^\d/.test(m[1])) continue;
    assert.match(m[1], /^signed-/, `class ${m[1]}`);
  }
  const icons = [...SCREEN.matchAll(/Icon name="([a-z]+)"/g), ...NAV.matchAll(/Icon name="([a-z]+)"/g)].map((m) => m[1]);
  const maps = [...SCREEN.matchAll(/Object\.freeze\(\{ valid: '([a-z]+)', missing: '([a-z]+)', invalid: '([a-z]+)' \}\)/g)].flatMap((m) => m.slice(1));
  const pill = [...PILL.matchAll(/'([a-z]+)'/g)].map((m) => m[1]).filter((n) => ICON_NAMES.includes(n));
  for (const name of [...icons, ...maps, ...pill]) assert.ok(ICON_NAMES.includes(name), name);
});

test('the route #/plan/flow shows this screen and the old page is still wired', () => {
  assert.match(APP, /import FlowScreen from '\.\/components\/flow\/FlowScreen\.jsx'/);
  assert.match(APP, /route\.screen === 'planFlow'/);
  assert.match(APP, /<FlowScreen /);
  assert.match(APP, /<SignedPlanScreen /);
});

test('the shell: header, step bar, step on screen, panel, one main button', () => {
  assert.match(SCREEN, /<TopBar [^>]*crumbs=\{crumbs\}/);
  assert.match(SCREEN, /<SignedPlanHowTo \/>/);
  assert.match(SCREEN, /<FlowWalletPill /);
  assert.match(SCREEN, /<FlowStepNav /);
  assert.match(SCREEN, /<FlowPlanStep /);
  assert.match(SCREEN, /<FlowWalletsStep /);
  assert.match(SCREEN, /<FlowGlance /);
  assert.match(SCREEN, /shown === 1/);
  assert.match(SCREEN, /shown === 2/);
  assert.match(SCREEN, /shown === 3/);
  assert.match(SCREEN, /shown === 4/);
  // One main button on the page, the one of the flow state.
  assert.equal(SCREEN.match(/<FlowActionBar/g).length, 1);
  assert.match(SCREEN, /<FlowActionBar id=\{flow\.primary\.id\} label=\{textOf\(flow\.primary\)\} disabled=\{flow\.primary\.disabled\}/);
  assert.equal(BAR.match(/<button/g).length, 1);
  assert.match(BAR, /disabled=\{disabled\}/);
});

test('every button the flow state can return has a handler', () => {
  const primaryIds = [...STATE_SOURCE.matchAll(/button\('([A-Za-z]+)'/g)].map((m) => m[1]);
  assert.deepEqual([...new Set(primaryIds)].sort(), ['connect', 'continue', 'follow', 'lock', 'review', 'sign', 'switchAccount', 'switchChain']);
  const primary = /const PRIMARY = \{([\s\S]*?)\n  \};/.exec(SCREEN)[1];
  for (const id of new Set(primaryIds)) assert.match(primary, new RegExp(`\\b${id}:`), `primary ${id}`);
  const linkIds = [...STATE_SOURCE.matchAll(/link\('([a-z]+)'/g)].map((m) => m[1]);
  assert.deepEqual([...new Set(linkIds)].sort(), ['back', 'copy', 'help']);
  const secondary = /const SECONDARY = \{([^}]*)\}/.exec(SCREEN)[1];
  for (const id of new Set(linkIds)) assert.match(secondary, new RegExp(`\\b${id}:`), `secondary ${id}`);
});

test('the pill only shows the state (never a button): connecting is the main button of the action bar', () => {
  assert.doesNotMatch(PILL, /<button/);
  assert.doesNotMatch(PILL.replace(/^\/\/.*$/gm, ''), /onClick|\baction\b/);
  assert.match(PILL, /<p className=\{`signed-flowpill is-\$\{state\}`\} role="status">/);
  for (const state of ['none', 'wrongNetwork', 'ok', 'notInPlan']) assert.match(PILL, new RegExp(`\\b${state}:`), state);
  assert.match(SCREEN, /<FlowWalletPill state=\{flow\.pill\.state\} label=\{textOf\(flow\.pill\)\} \/>/);
  assert.doesNotMatch(SCREEN, /pillClick/);
  assert.doesNotMatch(CSS, /\.signed-flowpill\.is-action/);
  // The one Connect button is the primary button of the action bar.
  assert.match(SCREEN, /connect: onConnect/);
  assert.match(SCREEN, /<FlowActionBar id=\{flow\.primary\.id\}/);
});

test('the step bar: a step reached is a button, the shown one is marked, a done step says so in words', () => {
  // The step on screen says 'Current', never 'Done': 'Done' is for the finished steps other than the one shown.
  assert.match(NAV, /const isDone = done\.includes\(n\) && !isShown;/);
  assert.match(NAV, /\{isShown && <span className="signed-flownav-now">\{t\('signed\.flowscreen\.nav\.current'\)\}<\/span>\}/);
  assert.equal(t('signed.flowscreen.nav.current'), 'Current');
  assert.match(NAV, /aria-current=\{isShown \? 'step' : undefined\}/);
  assert.match(NAV, /reachable && !isShown/);
  assert.match(NAV, /n <= current/);
  assert.match(NAV, /onClick=\{\(\) => onGo\(n\)\}/);
  assert.match(NAV, /<Icon name="check"/);
  assert.match(NAV, /t\('signed\.flowscreen\.nav\.done'\)/);
  assert.match(NAV, /\[1, 2, 3, 4, 5\]/);
  assert.match(SCREEN, /<FlowStepNav current=\{reached\.current\} shown=\{shown\} done=\{reached\.done\}/);
  assert.match(SCREEN, /Math\.min\(view, reached\.current\)/);
});

test('the layout: panel sticky on wide screens, one column and a fixed bar under 900 px', () => {
  assert.match(CSS, /@media \(min-width: 900px\)/);
  const wide = CSS.slice(CSS.indexOf('@media (min-width: 900px)'));
  assert.match(wide, /\.signed-flowscreen-side \{[^}]*position: sticky/);
  assert.match(wide, /grid-template-columns: minmax\(0, 1fr\) minmax\(280px, 360px\)/);
  assert.match(wide, /\.signed-flowbar \{[^}]*position: sticky[^}]*margin-top: auto/);
  const narrow = CSS.slice(0, CSS.indexOf('@media (min-width: 900px)'));
  assert.match(narrow, /\.signed-flowbar \{[^}]*position: fixed[^}]*bottom: 0/);
  assert.match(narrow, /\.signed-flowscreen-layout \{[^}]*grid-template-columns: minmax\(0, 1fr\)/);
  // Nothing may push the page wider than the screen.
  assert.match(CSS, /\.signed-flowpill \{[^}]*max-width: 100%/);
  assert.match(CSS, /\.signed-flowsign-address \{[^}]*overflow-wrap: anywhere/);
  // The panel comes after the step in the page, so it falls under it on a narrow screen.
  assert.ok(SCREEN.indexOf('signed-flowscreen-main') < SCREEN.indexOf('signed-flowscreen-side'));
});

test('the agreement logic is that of the signing page: same hooks, same rules, the old page untouched', () => {
  for (const name of ['useSignedPlan', 'usePlanWallet', 'useWalletBalances']) assert.match(SCREEN, new RegExp(`\\b${name}\\(`), name);
  for (const name of ['actionsModel', 'fundsReport', 'fundsNeeds', 'ladderToBuilderPlan', 'withAgreement', 'reviseSignedPlan', 'lockRefusal']) {
    assert.match(SCREEN, new RegExp(`\\b${name}\\b`), name);
  }
  assert.match(SCREEN, /FALLBACK_CALLBACK_FEE_WEI = 500_000_000_000_000n/);
  const old = read('../apps/web/src/components/SignedPlanScreen.jsx');
  assert.match(old, /const FALLBACK_CALLBACK_FEE_WEI = 500_000_000_000_000n/);
  assert.match(old, /export default function SignedPlanScreen/);
  // The wallet is asked for something only from a click: the handlers, never an effect.
  assert.doesNotMatch(SCREEN, /useEffect\(\(\) => \{[^}]*(?:lockPlan|state\.sign|conn\.connect)\(/);
});

test('the agreement is made at "Review and sign", renewed when the plan changed, and its address is the flow route', () => {
  assert.match(SCREEN, /const onReview = \(\) => \{/);
  assert.match(SCREEN, /propose\(settled\);\s*setStarted\(true\)/);
  assert.match(SCREEN, /window\.confirm\(t\('signed\.review\.confirm\.propose'\)\)/);
  assert.match(SCREEN, /reviseSignedPlan\(made\.plan, changes\)/);
  assert.match(SCREEN, /replace\('#\/plan\/sign\?', '#\/plan\/flow\?'\)/);
  assert.match(SCREEN, /window\.history\.replaceState\(null, '', flowHash\)/);
  // Signatures count only while the plan on screen is the agreement.
  assert.match(SCREEN, /const status = inSync \? state\.status : null/);
  assert.match(SCREEN, /contentKey\(made\.plan\) === contentKey\(settled\)/);
  // The Homeowner of a new plan is the connected account; an agreement keeps its own.
  assert.match(SCREEN, /if \(started\) return;/);
  assert.match(SCREEN, /homeowner: me/);
});

test('the lock follows the signing page, then the follow button opens the tracking page like onLocked', () => {
  assert.match(SCREEN, /lockPlan\(ladderToBuilderPlan\(made\.plan, decimals\)\)/);
  assert.match(SCREEN, /onLocked\?\.\(withAgreement\(trackingHash, made\)\)/);
  assert.match(SCREEN, /const onFollow = \(\) => \{/);
  assert.match(SCREEN, /follow: onFollow/);
  assert.match(SCREEN, /if \(n === 5\) onFollow\(\)/);
  assert.match(SCREEN, /walletHistory\.save\(runRecord\(/);
  assert.match(SCREEN, /locked: Boolean\(lockedHash\)/);
});

test('the signature table shows a mark, the word and the address for each wallet, and the link can be copied', () => {
  assert.match(SCREEN, /SIGNATURE_ICON = Object\.freeze\(\{ valid: 'check', missing: 'pending', invalid: 'cross' \}\)/);
  assert.match(SCREEN, /<code className="signed-flowsign-address">/);
  assert.match(SCREEN, /navigator\.clipboard\.writeText\(link\)/);
  assert.match(SCREEN, /t\('signed\.flowscreen\.sign\.copied'\)/);
});

test('the texts of the flow state resolve with the role name, in every state of the main button', () => {
  assert.match(SCREEN, /const withRoleName = \(params\) => \(params && params\.role \? \{ \.\.\.params, roleName: t\(`signed\.actions\.role\.\$\{params\.role\}`\) \} : params\);/);
  const base = {
    plan, planValid: true, partiesValid: true, status: NONE, locked: false, account: H, connected: true, chainOk: true, busy: false,
    expected: { n: 1, role: 'homeowner', address: H },
  };
  const states = [
    { ...base, planValid: false, partiesValid: false, status: null },
    { ...base, partiesValid: false, status: null },
    { ...base, partiesValid: false, status: null, connected: false, account: null },
    { ...base, status: null },
    base,
    { ...base, status: status('valid', 'missing', 'missing'), account: T, expected: { n: 2, role: 'trade', address: T } },
    { ...base, status: status('valid', 'missing', 'missing'), expected: { n: 2, role: 'trade', address: T } },
    { ...base, status: ALL },
    { ...base, status: ALL, locked: true },
    { ...base, chainOk: false },
  ];
  for (const input of states) {
    const flow = flowState(input);
    const items = [flow.primary, ...flow.secondary, flow.pill, { labelKey: flow.next.key, params: flow.next.params }];
    for (const item of items) {
      const text = textOf(item);
      assert.ok(text.length > 0, item.labelKey);
      assert.doesNotMatch(text, /[{}]/, `${item.labelKey}: ${text}`);
    }
  }
  assert.equal(textOf(flowState({ ...base, status: status('valid', 'missing', 'missing'), account: T, expected: { n: 2, role: 'trade', address: T } }).primary), 'Sign as wallet 2 of 3: Trade');
  assert.equal(textOf(flowState(base).pill), 'You are: Homeowner (wallet 1 of 3)');
});

test('the pill texts: no wallet, the role of the wallet, the network to switch to (no "Connect" word: that is the main button)', () => {
  const base = {
    plan, planValid: true, partiesValid: true, status: NONE, locked: false, account: H, connected: true, chainOk: true, busy: false,
    expected: { n: 1, role: 'homeowner', address: H },
  };
  assert.equal(textOf(flowState({ ...base, connected: false, account: null }).pill), 'No wallet connected');
  assert.equal(textOf(flowState({ ...base, account: T }).pill), 'You are: Trade (wallet 2 of 3)');
  assert.equal(textOf(flowState({ ...base, chainOk: false }).pill), 'Switch to Sepolia');
  for (const key of ['none', 'wrongNetwork', 'role', 'connected', 'notInPlan']) assert.doesNotMatch(t(`signed.flowshell.pill.${key}`, { roleName: 'Trade', n: 2 }), /connect a wallet/i);
  assert.equal(textOf(flowState({ ...base, connected: false, account: null, partiesValid: false, status: null }).primary), 'Connect wallet');
});
