// Lot 2 (18/11): the proof first. One name for the real run, the Real run opened by default where it exists, Reactive
// named on the home page, the 'Real run' buttons opening the audit window on the step Reactive settled, one audit
// window per screen behind the trio Story · Proof · Try, the 3D audit button sent to the cockpit's window.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { ROOT } from './abi-utils.mjs';
import { t } from '../apps/web/src/copy/en.js';
import { HOME, parseRoute, planRoute, routeHash, streamPlanRoute } from '../apps/web/src/logic/routes.js';
import { auditFocus, isReactiveLink } from '../apps/web/src/logic/step-cursor.js';
import { runAudit } from '../apps/web/src/logic/run-audit.js';
import { auditHref, cockpitRunHash } from '../apps/web/src/pool3d/cockpit-links.js';
import { AUDIT_LABEL } from '../apps/web/src/pool3d/plan-view.js';

const read = (...p) => readFileSync(join(ROOT, ...p), 'utf8');
const DEP = JSON.parse(read('deployments', 'testnet.json'));

test('routes: ?audit=1 opens the audit window of a Real run, alone or with a step, and nowhere else', () => {
  for (const [hash, route] of [
    ['#/scenario/P1/real-run?audit=1', { screen: 'plan', id: 'P1', mode: 'live', audit: true }],
    ['#/scenario/P1/real-run?step=4&audit=1', { screen: 'plan', id: 'P1', mode: 'live', step: 4, audit: true }],
    ['#/scenario/P4/real-run?audit=1', { screen: 'streamPlan', id: 'P4', mode: 'live', audit: true }],
  ]) {
    assert.deepEqual({ ...parseRoute(hash) }, route, hash);
    assert.equal(routeHash(parseRoute(hash)), hash);
  }
  assert.equal(routeHash(parseRoute('#/scenario/P4/real-run?audit=1&step=3')), '#/scenario/P4/real-run?step=3&audit=1', 'one way to write it');
  for (const hash of ['#/scenario/P1/simulate?audit=1', '#/scenario/P1?audit=1', '#/scenario/S1/real-run?audit=1', '#/scenario/P1/real-run?audit=0',
    '#/scenario/P1/real-run?audit=1&audit=1', '#/scenario/P1/real-run?audit=1&x=2']) {
    assert.equal(parseRoute(hash), HOME, hash);
  }
  assert.equal(planRoute('P1', 'simulate', null, true).audit, undefined, 'no audit on a simulation');
  assert.equal(streamPlanRoute('P4', 'simulate', null, true).audit, undefined);
});

test('3D → cockpit audit: the same addresses as the cockpit routes', () => {
  assert.equal(cockpitRunHash('P1', { audit: true }), routeHash(planRoute('P1', 'live', null, true)));
  assert.equal(cockpitRunHash('P4', { step: 8, audit: true }), routeHash(streamPlanRoute('P4', 'live', 8, true)));
  assert.equal(auditHref('P1', 3), `./index.html${routeHash(planRoute('P1', 'live', 3, true))}`);
  assert.equal(AUDIT_LABEL, t('audit.open'), 'one label for the audit window, cockpit and 3D');
});

test('audit focus: the step named by the 3D page, or the first step Reactive settled after the deposit', () => {
  const p1 = runAudit(DEP, 'P1');
  const p4 = runAudit(DEP, 'P4');
  const [first] = auditFocus(p1, 'P1');
  assert.notEqual(p1.steps[first].title, 'Deposit');
  assert.ok(p1.steps[first].links.some(isReactiveLink));
  assert.deepEqual(auditFocus(p1, 'P1', 4).map((i) => p1.steps[i].title), ['Filtration, pump & heating', 'Filtration, pump & heating'], 'refund and re-assigned trade');
  assert.deepEqual(auditFocus(p4, 'P4', 8).map((i) => p4.steps[i].n), [8, 8], 'both landscapers');
  assert.ok(auditFocus(p4, 'P4').length === 1);
  assert.deepEqual([...auditFocus(null, 'P1')], []);
  // Every step of both runs carries a Reactive transaction: the marks of the window are never empty.
  for (const a of [p1, p4]) for (const s of a.steps) assert.ok(s.links.some(isReactiveLink), `${a.scenario ?? ''} ${s.title}`);
  const comp = read('apps', 'web', 'src', 'components', 'RunAudit.jsx');
  assert.match(comp, /useState\(Boolean\(autoOpen\)\)/);
  assert.match(comp, /focus\.includes\(i\) \? ' is-focus' : ''/);
  // 18/11 (Fred): the window opens at its beginning; the step seen in 3D stays highlighted, one click away.
  assert.match(comp, /el\.scrollTop = 0;/, 'opened at the beginning');
  assert.doesNotMatch(comp, /f\.offsetTop - \(el\.clientHeight/, 'no centring on the step any more');
  assert.match(comp, /t\('audit\.jump3d', \{ n: focusStep \}\)/);
  assert.match(comp, /querySelector\('\.run-audit-step\.is-focus'\)\?\.scrollIntoView\(\{ block: 'center'/);
});

test('one name: Real run on every door of the recorded runs (the home cards say Check the proofs since 05/12); Reactive on the home proof lines', () => {
  assert.equal(t('home.hero.card.proofs'), 'Check the proofs');
  assert.equal(t('home.hero.proofLink'), 'Real run, with proofs');
  assert.equal(t('whatIf.action.run'), 'Real run, with proofs');
  assert.equal(t('mode.realRun'), 'Real run');
  assert.equal(t('audit.open'), 'Audit the real run');
  assert.equal(t('trio.proof'), 'Audit · real run');
  for (const k of ['home.hero.proof', 'home.hero.p4.proof']) assert.match(t(k), /Reactive Network/, k);
  const copy = read('apps', 'web', 'src', 'copy', 'en.js');
  for (const old of ['On-chain proofs', 'See our run with proofs', 'See the proofs', 'Audit this run']) {
    assert.doesNotMatch(copy, new RegExp(`: '${old}'`), old);
  }
});

test('default mode: a plan or a scenario that ran on testnet opens on its Real run, the others on Simulate', () => {
  const app = read('apps', 'web', 'src', 'App.jsx');
  assert.match(app, /const \[mode, setMode\] = useState\(null\);/);
  assert.match(app, /const defaultModeOf = \(id\) => \(hasLiveRun\(id, LIVE_SCENARIOS\) \? 'live' : 'simulate'\);/);
  assert.match(app, /initialMode=\{route\.mode \?\? mode \?\? defaultModeOf\(plan\.id\)\}/);
  assert.match(app, /initialMode=\{route\.mode \?\? mode \?\? \(scenario\.live \? defaultModeOf\(scenario\.id\) : 'simulate'\)\}/);
  assert.match(read('apps', 'web', 'src', 'components', 'TourScreen.jsx'), /mode: mode \?\? 'simulate'/);
});

test('trio: Story · Proof · Try in the cockpit, with its style; the 3D panel offers the same three', () => {
  assert.equal(t('trio.story'), 'Story · 3D');
  assert.equal(t('trio.try'), 'Try it yourself');
  const css = read('apps', 'web', 'src', 'plan.css');
  assert.match(css, /\.plan-trio \{/);
  assert.match(css, /\.plan-trio-link \{/);
  const block = css.slice(css.indexOf('/* Story · Proof · Try'), css.indexOf('@media (max-width: 600px) { .plan-trio-link'));
  assert.doesNotMatch(block, /#[0-9a-f]{3,8}\b|rgba?\(/i, 'colours from the tokens only');
});
