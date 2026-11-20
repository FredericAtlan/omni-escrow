// "Your wallet" mode of the scenario screen, routes with a mode segment, steps panel (edge tab, opening
// depending on the screen), top bar (wallet button, help) and computer density / touch targets.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  durationLabel, hasWalletScript, walletChecklist, walletRunPlan, walletScriptFor, WALLET_SCRIPTS,
} from '../apps/web/src/logic/wallet-scripts.js';
import { REFUND_DEADLINE_S, RELEASE_DEADLINE_S } from '../apps/web/src/logic/wallet.js';
import { HOME, parseRoute, routeHash, scenarioRoute, TRY } from '../apps/web/src/logic/routes.js';
import {
  dataModeOf, initialView, LEVELS, openingLevel, viewReducer, VIEW_MODES,
} from '../apps/web/src/logic/scenario-view.js';
import { SCENARIOS } from '../apps/web/src/logic/scenarios.js';
import { COPY } from '../apps/web/src/copy/en.js';

const read = (rel) => readFileSync(new URL(`../${rel}`, import.meta.url), 'utf8');
const src = (name) => read(`apps/web/src/${name}`);

test('wallet-scripts: every scenario (S1 to S5, E1 to E6), honest durations, deadlines 3600 s / 60 s (S3: cockpit-wallet-forged; S4, E3: cockpit-wallet-extend; S5, E2: cockpit-wallet-race)', () => {
  assert.deepEqual(SCENARIOS.filter((s) => hasWalletScript(s)).map((s) => s.id), ['S1', 'S2', 'S3', 'S4', 'S5', 'E1', 'E2', 'E3', 'E4', 'E5', 'E6']);
  assert.equal(walletScriptFor('Z9'), null);
  assert.equal(walletScriptFor(null), null);
  assert.equal(walletScriptFor('toString'), null, 'no inherited key');
  assert.equal(REFUND_DEADLINE_S, 60);
  assert.equal(WALLET_SCRIPTS.S1.deadlineS, RELEASE_DEADLINE_S);
  assert.equal(WALLET_SCRIPTS.S2.deadlineS, 60);
  assert.deepEqual([...WALLET_SCRIPTS.S1.actions], ['approve', 'lock', 'sign', 'submit', 'watch']);
  assert.deepEqual([...WALLET_SCRIPTS.S2.actions], ['approve', 'lock', 'watch']);
  assert.equal(durationLabel(WALLET_SCRIPTS.S1), '~2 min');
  assert.equal(durationLabel(WALLET_SCRIPTS.S2), '~2–4 min');
  for (const s of Object.values(WALLET_SCRIPTS)) {
    assert.ok(COPY[s.introKey], s.introKey);
    assert.ok(COPY[s.waitKey], s.waitKey);
  }
});

test('wallet-scripts: checklist (done / in progress / upcoming) and Live plan of the visitor escrow', () => {
  const S1 = WALLET_SCRIPTS.S1;
  const base = { connected: true, chainOk: true, allowanceOk: false, escrowId: null, signature: null, submitted: false };
  assert.deepEqual(walletChecklist(S1, base).map((c) => c.status), ['current', 'next', 'next', 'next', 'next']);
  assert.deepEqual(walletChecklist(S1, { ...base, escrowId: '7' }).map((c) => c.status), ['done', 'done', 'current', 'next', 'next']);
  const watching = { ...base, escrowId: '7', signature: '0x1', submitted: true };
  assert.deepEqual(walletChecklist(S1, watching).map((c) => c.status), ['done', 'done', 'done', 'done', 'current']);
  assert.deepEqual(walletChecklist(S1, watching, { closed: true }).map((c) => c.status), ['done', 'done', 'done', 'done', 'done']);
  // Not connected: nothing is "in progress".
  assert.ok(walletChecklist(S1, { connected: false }).every((c) => c.status === 'next'));
  assert.deepEqual(walletRunPlan('12'), { status: 'mapped', escrowId: '12', escrowIds: ['12'], until: null });
  assert.equal(walletRunPlan(null).status, 'not-run');
  assert.equal(walletRunPlan('abc').status, 'not-run');
});

test('routes: mode segment (simulate, real-run, wallet), #/try → S1 in Your wallet, unknown segment → home', () => {
  assert.deepEqual(parseRoute('#/scenario/S1/wallet'), { screen: 'scenario', id: 'S1', mode: 'wallet' });
  assert.deepEqual(parseRoute('#/scenario/s2/real-run'), { screen: 'scenario', id: 'S2', mode: 'live' });
  assert.deepEqual(parseRoute('#/scenario/E6/simulate'), { screen: 'scenario', id: 'E6', mode: 'simulate' });
  assert.deepEqual(parseRoute('#/scenario/E6'), { screen: 'scenario', id: 'E6' });
  assert.equal(parseRoute('#/scenario/S1/live'), HOME, 'the segment is real-run, not live');
  assert.equal(parseRoute('#/scenario/S1/bogus'), HOME);
  assert.equal(parseRoute('#/try'), TRY);
  assert.deepEqual(TRY, { screen: 'scenario', id: 'S1', mode: 'wallet' });
  assert.equal(routeHash(TRY), '#/scenario/S1/wallet');
  assert.equal(routeHash(scenarioRoute('S3', 'live')), '#/scenario/S3/real-run');
  assert.equal(routeHash(scenarioRoute('S3', 'nope')), '#/scenario/S3');
  for (const mode of VIEW_MODES) assert.deepEqual(parseRoute(routeHash(scenarioRoute('S4', mode))), scenarioRoute('S4', mode));
  // App.jsx rewrites #/try into the canonical address.
  assert.match(src('App.jsx'), /#\/scenario\/S1\/wallet/);
});

test('scenario-view: three modes, Your wallet reads the chain like Real run, steps panel depending on the screen', () => {
  assert.deepEqual([...VIEW_MODES], ['simulate', 'live', 'wallet']);
  assert.equal(dataModeOf('wallet'), 'live');
  assert.equal(dataModeOf('live'), 'live');
  assert.equal(dataModeOf('simulate'), 'simulate');
  // Open by default on a computer, closed on a phone (threshold of the vertical chain).
  assert.equal(openingLevel(1280), LEVELS.STEPS);
  assert.equal(openingLevel(1440), LEVELS.STEPS);
  assert.equal(openingLevel(390), LEVELS.STORY);
  assert.equal(initialView('S1', 'simulate').level, LEVELS.STEPS);
  assert.equal(initialView('S1', 'simulate', { level: LEVELS.STORY }).level, LEVELS.STORY);
  assert.equal(initialView('S1', 'wallet').mode, 'wallet');
  assert.equal(initialView('S1', 'nope').mode, 'simulate');
  // Switching to Your wallet opens the steps; a single button toggles the panel.
  const story = initialView('S1', 'simulate', { level: LEVELS.STORY });
  assert.equal(viewReducer(story, { type: 'setMode', mode: 'wallet' }).level, LEVELS.STEPS);
  const open = viewReducer(story, { type: 'toggleSteps' });
  assert.equal(open.level, LEVELS.STEPS);
  assert.equal(viewReducer(open, { type: 'toggleSteps' }).level, LEVELS.STORY);
  // A Real run outage does not carry over to Your wallet (another escrow).
  const failed = viewReducer(initialView('S1', 'live'), { type: 'liveUnavailable', reason: 'network' });
  assert.equal(viewReducer(failed, { type: 'setMode', mode: 'wallet' }).liveIssue, null);
});

test('scenario screen: single edge tab (aria), no more Show/Hide steps button in the footer, Your wallet mode wired', () => {
  const screen = src('components/ScenarioScreen.jsx');
  assert.equal(screen.match(/className=\{`steps-tab/g)?.length, 1, 'a single tab');
  assert.doesNotMatch(screen, /level-toggle/);
  const tab = /<button[^>]*className=\{`steps-tab[\s\S]*?<\/button>/.exec(screen)?.[0] ?? '';
  assert.match(tab, /aria-expanded=\{showSteps\}/);
  assert.match(tab, /aria-controls="steps-panel"/);
  assert.match(tab, /aria-label=\{t\(showSteps \? 'level\.hideSteps' : 'level\.showSteps'\)\}/);
  assert.match(tab, /type: 'toggleSteps'/);
  assert.match(src('components/StepsLevel.jsx'), /id="steps-panel"/);
  assert.match(screen, /tour \? LEVELS\.STORY : openingLevel\(/, 'the tour keeps its own behaviour');
  assert.match(screen, /startLive\(true, walletPlan\)/);
  assert.match(screen, /showWallet=\{walletScript !== null\}/);
  assert.doesNotMatch(read('apps/web/src/hud.css') + src('styles.css'), /\.level-toggle/);
  const mode = src('components/ModeSwitch.jsx');
  assert.match(mode, /option\('simulate'/);
  assert.match(mode, /option\('live', 'mode\.realRun'/);
  assert.match(mode, /showWallet && option\('wallet'/);
  assert.equal(COPY['mode.realRun'], 'Real run');
  assert.equal(COPY['mode.wallet'], 'Your wallet');
  for (const [k, v] of Object.entries(COPY)) assert.doesNotMatch(v, /Run live/i, `${k}: "Real run" everywhere`);
});

test('top bar: shared wallet (context), keyboard menu, help in a modal <dialog> with verifiable links', () => {
  assert.match(src('App.jsx'), /<WalletProvider>[\s\S]*<\/WalletProvider>/);
  assert.match(src('hooks/wallet-connection.jsx'), /throw new Error/, 'useWalletConnection outside the provider: clear error');
  const button = src('components/WalletButton.jsx');
  assert.match(button, /useWalletConnection\(\)/);
  assert.match(button, /e\.key === 'Escape'/);
  assert.match(button, /aria-expanded=\{open\}/);
  assert.match(button, /conn\.disconnect\(\)/);
  assert.match(button, /t\('wallet\.switchAccount'\)/);
  assert.match(button, /t\('wallet\.switchWallet'\)/);
  assert.match(src('components/WalletChooser.jsx'), /WALLET_INSTALL\.url/);
  assert.match(src('hooks/useWalletRun.js'), /useWalletConnection\(\)/, 'Your wallet reuses the top bar account');
  const help = src('components/HelpButton.jsx');
  assert.match(help, /showModal\(\)/);
  assert.match(help, /onCancel=/);
  assert.match(help, /aria-label=\{t\('help\.open'\)\}/);
  assert.match(help, /trigger\.current\?\.focus\(\)/, 'focus goes back to the button');
  assert.match(help, /sourcifyUrl\(/);
  assert.match(help, /deployments\/testnet\.json/);
  assert.doesNotMatch(help, /0x[0-9a-fA-F]{40}/, 'no address written in the code');
});

test('density: tight scale on a computer, full scale on a phone, 32 px targets with a mouse and 44 px with a finger', () => {
  const css = src('styles.css');
  const root = /:root \{([\s\S]*?)\n\}/.exec(css)?.[1] ?? '';
  const px = (block, name) => Number(new RegExp(`--oe-${name}:\\s*(\\d+)px`).exec(block)?.[1]);
  // Dense scale for laptop screens, never under the charter floors (audit v3, M23): body text 13 px, labels 12 px;
  // still tighter than the phone scale (checked below).
  assert.equal(px(root, 'fs-md'), 13, 'body text 13 px on a computer');
  assert.ok(px(root, 'fs-xs') >= 12 && px(root, 'fs-sm') >= 13, 'floors 12 / 13 px');
  const target = px(root, 'target');
  assert.ok(target >= 24 && target <= 36, `mouse target ${target} px (WCAG 2.5.8: ≥ 24 px)`);
  const touch = /@media \(pointer: coarse\), \(max-width: 480px\) \{\s*:root \{ --oe-target: (\d+)px; \}/.exec(css);
  assert.ok(touch && Number(touch[1]) >= 44, '44 px target with a finger and on a phone');
  // Steps tab: 24 px wide with a mouse (≤ graph framing margin, never over a node), 44 px with a finger.
  const tab = Number(/\n\.steps-tab \{[^}]*\n  width: (\d+)px;/.exec(css)?.[1]);
  assert.ok(tab >= 24 && tab <= 24, `tab ${tab} px`);
  assert.match(css, /@media \(pointer: coarse\), \(max-width: 480px\) \{[^@]*\.steps-tab \{ width: 44px; \}/);
  // Full scale reserved for touch phones: a narrowed computer window keeps the tight scale (text
  // never grows when the window shrinks).
  const phone = /@media \(max-width: 480px\) and \(pointer: coarse\) \{\s*:root \{([^}]*)\}/.exec(css)?.[1] ?? '';
  assert.equal(px(phone, 'fs-md'), 15, 'phone: scale unchanged');
  assert.ok(px(root, 'fs-md') < px(phone, 'fs-md'), 'the computer scale stays tighter than the phone one');
  assert.equal(px(phone, 'fs-xs'), 12);
  // Interactive targets go through the token, no more fixed 44 px outside phones.
  for (const sel of ['.wallet-button-trigger', '.help-trigger', '.help-close', '.wallet-menu button', '.wallet-choice', '.faucets summary']) {
    const rule = new RegExp(`${sel.replace(/[.]/g, '\\.')} \\{[^}]*min-height: var\\(--oe-target\\)`);
    assert.match(css, rule, sel);
  }
  assert.match(read('apps/web/src/hud.css'), /\.hud-topbar \.back \{ min-height: var\(--oe-target\); \}/);
  assert.match(read('apps/web/src/launchpad.css'), /\.lp-card-actions button \{[^}]*min-height: var\(--oe-target\)/);
  // Floor of mono labels: 10 px.
  for (const f of ['styles.css', 'hud.css', 'launchpad.css']) {
    const text = read(`apps/web/src/${f}`).replace(/\/\*[\s\S]*?\*\//g, '');
    for (const m of text.matchAll(/([^{}]*)\{([^}]*font-family: var\(--oe-font-mono\)[^}]*)\}/g)) {
      const size = /font-size:\s*(\d+)px/.exec(m[2]);
      if (size) assert.ok(Number(size[1]) >= 10, `${f} ${m[1].trim()}: ${size[1]} px`);
    }
  }
});
