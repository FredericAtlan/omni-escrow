// The cockpit says the honest delay of the Reactive CRON wherever it promises an automatic refund: help, guided tour,
// the page that follows a 'Your wallet' plan after a deadline, and the wallet panel of S2 and S5.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { COPY, t } from '../apps/web/src/copy/en.js';
import { TOUR_CHAPTERS } from '../apps/web/src/logic/tour.js';
import { WALLET_SCRIPTS } from '../apps/web/src/logic/wallet-scripts.js';
import { planCronNoteKey } from '../apps/web/src/logic/deadline-wait.js';

const SENTENCE = 'The cron refunds it within a few minutes after the deadline, sometimes up to 30 on testnet.';
const src = (name) => readFileSync(new URL(`../apps/web/src/components/${name}`, import.meta.url), 'utf8');

test('the exact sentence is in copy/en.js, once', () => {
  assert.equal(COPY['cron.delay'], SENTENCE);
  assert.equal(Object.values(COPY).filter((v) => v === SENTENCE).length, 1);
});

test('help: the sentence is rendered in the wallet section', () => {
  const help = src('HelpButton.jsx');
  assert.match(help, /<p className="help-cron-delay">\{t\('cron\.delay'\)\}<\/p>/);
  const wallet = help.slice(help.indexOf("t('help.wallet.title')"), help.indexOf("t('help.verify.title')"));
  assert.match(wallet, /t\('cron\.delay'\)/);
});

test('tour: the refund chapter carries the sentence, shown next to the chapter title', () => {
  const refund = TOUR_CHAPTERS.find((c) => c.phase === 'refund');
  assert.equal(t(refund.noteKey), SENTENCE);
  assert.equal(TOUR_CHAPTERS.find((c) => c.phase === 'success').noteKey, undefined);
  assert.match(src('ScenarioScreen.jsx'), /\{tour\.chapter\.noteKey && <span className="tour-note">\{t\(tour\.chapter\.noteKey\)\}<\/span>\}/);
});

test('S2 and S5 in wallet mode: the panel shows the sentence; other scenarios do not', () => {
  assert.equal(t(WALLET_SCRIPTS.S2.cronNoteKey), SENTENCE);
  assert.equal(t(WALLET_SCRIPTS.S5.cronNoteKey), SENTENCE);
  assert.equal(WALLET_SCRIPTS.S1.cronNoteKey, null);
  assert.match(src('WalletPanel.jsx'), /\{script\.cronNoteKey && <p className="wallet-note wallet-cron-delay">\{t\(script\.cronNoteKey\)\}<\/p>\}/);
});

test('page of a "Your wallet" plan: the sentence appears once a step is past its deadline, not refunded', () => {
  const late = [{ status: 'DEADLINE_PASSED', state: 1, deadline: 1000 }, { status: 'PAID', state: 2, deadline: 900 }];
  assert.equal(t(planCronNoteKey(late, 1300)), SENTENCE);
  assert.equal(planCronNoteKey(late, 999), null);
  assert.equal(planCronNoteKey([{ status: 'REFUNDED', state: 3, deadline: 1000 }], 5000), null);
  const screen = src('PlanScreen.jsx');
  assert.match(screen, /const cronNoteKey = planCronNoteKey\(steps, nowSec\);/);
  assert.match(screen, /\{cronNoteKey && <p className="story-note plan-cron-delay">/);
});
