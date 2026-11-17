// Home page: the hero animation follows the scenario of the clicked card (logic/hero-routes.js).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { actWindow, glowValues, heroPlan, HERO_NODES, HERO_ROUTES } from '../apps/web/src/logic/hero-routes.js';
import { SCENARIOS } from '../apps/web/src/logic/scenarios.js';

const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');

test('each scenario has its route: known nodes, short words, final tone consistent with its final state', () => {
  const TONE = { RELEASED: ['ok'], REFUNDED: ['refund'], LOCKED: ['hold', 'reject', 'lasna'] };
  for (const s of SCENARIOS) {
    const route = HERO_ROUTES[s.id];
    assert.ok(route && route.length >= 3, s.id);
    for (const st of route) {
      assert.ok(HERO_NODES[st.node], `${s.id}: ${st.node}`);
      assert.ok(st.act.length <= 9, `${s.id}: "${st.act}" fits under the node`);
    }
    assert.ok(TONE[s.endState].includes(route.at(-1).tone), `${s.id}: final tone ${route.at(-1).tone}`);
    const plan = heroPlan(s.id);
    assert.equal(plan.keyTimes.split(';').length, plan.keyPoints.split(';').length, `${s.id}: consistent animateMotion`);
    assert.equal(plan.keyTimes.split(';').at(-1), '1.0000');
  }
  assert.equal(heroPlan('E5').tokens, 3, 'E5: several tokens (25 escrows)');
  assert.equal(heroPlan('unknown').id, 'S1');
});

test('glow and label: lit on arrival, the last stop stays lit until the next loop', () => {
  const g = glowValues(0.5, true).values.split(';').map(Number);
  assert.equal(g[0], 0);
  assert.ok(g[30] > 0.5, 'last stop still lit');
  const acts = [{ at: 0.2 }, { at: 0.6 }];
  assert.deepEqual(actWindow(acts, 0), { keyTimes: '0.0000;0.2000;0.6000', values: '0.45;1;0' });
  assert.deepEqual(actWindow(acts, 1), { keyTimes: '0.0000;0.6000', values: '0;1' });
});

test('card: the body shows the route in the hero, the buttons open the modes', () => {
  const card = read('apps/web/src/components/ScenarioCard.jsx');
  assert.match(card, /className="lp-card-open"[^>]*aria-pressed=\{selected\} onClick=\{\(\) => onSelect\?\.\(scenario\.id\)\}/);
  const css = read('apps/web/src/launchpad.css');
  assert.match(css, /\.lp-card\.is-selected \.lp-card-inner \{/);
  const hero = read('apps/web/src/components/HeroLoop.jsx');
  assert.match(hero, /<svg key=\{plan\.id\}/, 'the animation restarts from the beginning when the scenario changes');
  // The animation stays visible while the cards scroll: a sticky strip outside the banner.
  const picker = read('apps/web/src/components/ScenarioPicker.jsx');
  assert.match(picker, /<div className="lp-dock">\s*<HeroLoop /);
  assert.match(css, /\.lp-dock \{\s*position: sticky;\s*top: 0;/);
});

test('"?" help: "What is Omni-Escrow?" introduction (acronyms defined, keywords in bold); the hero stays short', async () => {
  const { readFileSync } = await import('node:fs');
  const { COPY } = await import('../apps/web/src/copy/en.js');
  const help = readFileSync(new URL('../apps/web/src/components/HelpButton.jsx', import.meta.url), 'utf8');
  const picker = readFileSync(new URL('../apps/web/src/components/ScenarioPicker.jsx', import.meta.url), 'utf8');
  // The introduction opens the help, before the modes; the home page keeps none of it and no longer shows "Choose a scenario".
  assert.ok(help.indexOf("t('help.about.title')") > 0 && help.indexOf("t('help.about.title')") < help.indexOf("t('help.modes.title')"));
  assert.match(help, /const ABOUT = Object\.freeze\(\['today', 'solution', 'cases', 'tech', 'trust'\]\);/);
  assert.doesNotMatch(picker, /about/);
  assert.match(picker, /className="lp-catalog-title visually-hidden"/);
  // Told like a pitch: today, our solution, the three situations, the technology, the proof.
  // Pool vocabulary: the homeowner replaces the DAO, so the acronym is no longer used nor defined.
  assert.match(COPY['help.about.today'], /^\*\*Today\.\*\*.*\*\*homeowner\*\*/);
  assert.doesNotMatch(COPY['help.about.today'], /\bDAO\b/);
  assert.match(COPY['help.about.solution'], /^\*\*Our solution\.\*\* Omni-Escrow is an \*\*automatic safe\*\*/);
  assert.match(COPY['help.about.cases'], /It does what it promises.*Someone cheats.*The network fails/);
  assert.match(COPY['help.about.tech'], /Ethereum Improvement Proposal 712/);
  assert.match(COPY['help.about.tech'], /\*\*CRON\*\* \(a timer/);
  // Keywords in bold: complete pairs of asterisks, rendered as <strong> with no HTML in the text.
  for (const k of ['today', 'solution', 'cases', 'tech', 'trust']) {
    assert.equal(COPY[`help.about.${k}`].split('**').length % 2, 1, `${k}: paired asterisks`);
    assert.doesNotMatch(COPY[`help.about.${k}`], /</, k);
  }
  assert.match(help, /i % 2 === 1 \? <strong key=\{i\}>\{part\}<\/strong> : part/);
});
