// Publication airlock, final pass — 90-second shooting plan of docs/VIDEO.md.
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { ROOT } from '../scripts/check-repo.mjs';
import { REQUIRED_PAGES } from '../scripts/opsec/build-pages-check.mjs';

const DOC = readFileSync(join(ROOT, 'docs', 'VIDEO.md'), 'utf8');

/** Rows of the "Shots" table: { id, seconds, screen }. */
function shots(text) {
  const out = [];
  for (const line of text.split('\n')) {
    const m = /^\| (\d+) \| `([A-Za-z0-9]+)` \| (\d+) \| `([^`]+)` \|/.exec(line);
    if (m) out.push({ n: Number(m[1]), id: m[2], seconds: Number(m[3]), screen: m[4] });
  }
  return out;
}

test('video plan — sum of shot durations ≤ 90 s, shots numbered in order', () => {
  const s = shots(DOC);
  assert.ok(s.length >= 6, `${s.length} shots`);
  assert.deepEqual(s.map((x) => x.n), s.map((_, i) => i + 1));
  const total = s.reduce((a, x) => a + x.seconds, 0);
  assert.ok(total <= 90, `total ${total} s`);
  assert.match(DOC, new RegExp(`= ${total} s`), 'stated total matches the table');
});

test('video plan — Pool project with the imposed labels, four stages paid and stage 4 refunded by the CRON', () => {
  for (const label of ['Pool project', 'Deposit', 'Excavation', 'Pool shell & liner', 'Filtration, pump & heating', 'Handover', 'Excavation crew', 'Pool builder', 'Heating installer', 'You', 'Homeowner']) {
    assert.ok(DOC.includes(label), label);
  }
  assert.match(DOC, /Four stages are approved and paid/);
  assert.match(DOC, /"Filtration, pump & heating" is not delivered by its\s+deadline and the Reactive CRON refunds it/);
  assert.doesNotMatch(DOC, /\bDAO\b/, 'no "DAO" in the story');
  assert.doesNotMatch(DOC, /[éèêàçù]/, 'English only');
});

test('video plan — only screens present in the build: index.html routes and pool-3d.html', () => {
  const allowedRoutes = [/^#\/$/, /^#\/scenario\/P1\/(?:real-run|simulate)$/, /^#\/plan\/new(?:\?preset=P1)?$/];
  for (const { id, screen } of shots(DOC)) {
    if (screen.startsWith('#/')) {
      assert.ok(allowedRoutes.some((re) => re.test(screen)), `${id}: ${screen}`);
    } else {
      const page = screen.split('?')[0];
      assert.ok(REQUIRED_PAGES.includes(page), `${id}: ${page} is not a built page`);
      assert.ok(existsSync(join(ROOT, 'apps', 'web', page)), page);
    }
  }
  // The routes exist in the cockpit router.
  const routes = readFileSync(join(ROOT, 'apps', 'web', 'src', 'logic', 'routes.js'), 'utf8');
  assert.match(routes, /real-run/);
  assert.match(routes, /#\/plan\/new\?preset=/);
  assert.ok(shots(DOC).some((s) => s.screen.startsWith('pool-3d.html')), 'the 3D page is shown');
});
