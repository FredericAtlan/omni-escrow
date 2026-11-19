// Audit fix M14: the flow graphs hold explorer links, so they are exposed as a named group (role="group" with an
// aria-label), never as role="img" (an image hides its links from assistive technologies).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { t } from '../apps/web/src/copy/en.js';

const SRC = (p) => readFileSync(new URL(`../apps/web/src/${p}`, import.meta.url), 'utf8');

test('M14: CockpitGraph and PlanGraph are named groups, not images', () => {
  for (const file of ['components/CockpitGraph.jsx', 'components/PlanGraph.jsx']) {
    const src = SRC(file);
    assert.doesNotMatch(src, /role="img"/, `${file}: no role="img" around links`);
    assert.match(src, /role="group" aria-label=\{/, `${file}: role="group" with an accessible name`);
  }
  // The explorer links of the nodes stay plain anchors (reachable with Tab).
  assert.match(SRC('components/EscrowNode.jsx'), /<a className="nodrag nopan" href=\{r\.href\}/);
});

test('M14: the group name uses the project vocabulary (no "DAO")', () => {
  for (const key of ['graph.aria', 'plan.graph.aria', 'plan.P4.graph.aria']) {
    assert.ok(t(key) && t(key) !== key);
    assert.doesNotMatch(t(key), /DAO|beneficiary|signer/i);
  }
});
