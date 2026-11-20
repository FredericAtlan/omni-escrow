// Accessibility pass (plan 3.13, 20/11): what axe-core 4.11 (WCAG 2.1 A/AA and best practices) flagged on the cockpit and
// the 3D page, fixed, and kept fixed. Run on 12 cockpit screens, the 3D entry and the 3D plan panel: 0 violation.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { renderPlanPanel } from '../apps/web/src/pool3d/plan-panel.js';

const SRC = (p) => readFileSync(new URL(`../apps/web/${p}`, import.meta.url), 'utf8');

test('home: the scenario list is a group of toggle buttons, not a listbox holding sections and links', () => {
  const what = SRC('src/components/WhatIfSection.jsx');
  assert.doesNotMatch(what, /role="listbox"|role="option"|aria-activedescendant/);
  assert.match(what, /className="what-if-list" role="group"/);
  assert.match(what, /aria-pressed=\{on\}/);
  assert.doesNotMatch(what, /<aside/, 'the side panel sits inside the page, not as a nested complementary landmark');
  assert.doesNotMatch(SRC('src/components/JuryPath.jsx'), /<aside/);
  assert.doesNotMatch(SRC('src/components/HomeHero.jsx'), /<article[^>]*role="listitem"/);
});

test('scenario screen: the run bars and live notes are in a named region; the grid is unchanged', () => {
  assert.match(SRC('src/components/ScenarioScreen.jsx'), /<section className="run-bars" aria-label=\{t\('run\.region\.aria'\)\}>/);
  assert.match(SRC('src/styles.css'), /\.run-bars \{ display: contents; \}/);
});

test('contrast: the dimmed plan summary and the graph attribution stay readable (4.5:1)', () => {
  const opacity = Number(/\.plan-summary \{[^}]*opacity: ([\d.]+)/.exec(SRC('src/plan.css'))[1]);
  assert.ok(opacity >= 0.82, `muted text at opacity ${opacity} measured below 4.5:1`);
  assert.match(SRC('src/styles.css'), /\n\.react-flow__attribution a \{ color: var\(--oe-text-muted\); \}/);
});

test('3D: the top bar is a header; each plan row is a list item holding a button, its proof links beside it', () => {
  assert.match(SRC('pool-3d.html'), /<header class="hud">[\s\S]*?<\/header>/);
  const html = renderPlanPanel('P1', { mode: { open: true, readOnly: false, activeIndex: null } });
  assert.doesNotMatch(html, /<li[^>]*role="button"/);
  const rows = html.split('<li class="pp-row').slice(1);
  assert.ok(rows.length > 0);
  for (const r of rows) {
    assert.match(r, /<button class="pp-pick" type="button" aria-pressed="(true|false)">/);
    const button = r.slice(r.indexOf('<button'), r.indexOf('</button>'));
    assert.doesNotMatch(button, /<a /, 'no link inside the button');
  }
  assert.ok(rows.some((r) => /<\/button><span class="pp-links">/.test(r)), 'proof links follow the button');
});
