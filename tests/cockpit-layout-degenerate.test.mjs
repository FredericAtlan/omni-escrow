// layout.js rejects a node width that is ≤ 0 or not finite (RangeError), never a
// degenerate layout; the result is unchanged for a positive width.
import test from 'node:test';
import assert from 'node:assert/strict';
import { NODE_IDS } from '../apps/web/src/logic/graph-model.js';
import { computeFit } from '../apps/web/src/logic/graph-fit.js';
import {
  layoutGraph, layoutVertical, MOBILE_LANE_WIDTH, MOBILE_NODE_WIDTH, MOBILE_SIDE_MARGIN_PX,
} from '../apps/web/src/logic/layout.js';

const DEGENERATE = [0, -1, NaN, Infinity, -Infinity];

test('node width 0, -1, NaN (and ±Infinity): RangeError, vertical as well as horizontal', () => {
  for (const nodeWidth of DEGENERATE) {
    assert.throws(() => layoutVertical(NODE_IDS, { width: 390, nodeWidth }), RangeError, `vertical ${nodeWidth}`);
    assert.throws(() => layoutGraph(NODE_IDS, { width: 390, nodeWidth }), RangeError, `graph 390 ${nodeWidth}`);
    assert.throws(() => layoutGraph(NODE_IDS, { width: 1280, height: 720, nodeWidth }), RangeError, `graph 1280 ${nodeWidth}`);
  }
  assert.throws(() => layoutVertical(NODE_IDS, { width: 390, nodeWidth: '200' }), RangeError, 'not a number');
});

test('area too narrow for the margin and the lane: RangeError instead of a node of width 0', () => {
  // 2 × 16 + 32 = 64 px: at 64 px the computed width is 0; at 50 px it would be negative.
  const edge = 2 * MOBILE_SIDE_MARGIN_PX + MOBILE_LANE_WIDTH;
  for (const width of [edge, edge - 14]) {
    assert.throws(() => layoutVertical(NODE_IDS, { width }), RangeError, `${width} px`);
    assert.throws(() => layoutGraph(NODE_IDS, { width }), RangeError, `${width} px`);
  }
  // Just above: a 1 px node, never 0.
  const tight = layoutVertical(NODE_IDS, { width: edge + 1 });
  assert.ok(tight.nodes.every((n) => n.width === 1));
  // An invalid margin is still a TypeError (previous behaviour kept).
  assert.throws(() => layoutVertical(NODE_IDS, { width: 30, sideMargin: 16 }), TypeError);
});

test('positive width: same result as before (default and identical explicit width)', () => {
  const before = layoutVertical(NODE_IDS, { width: 390 });
  assert.ok(before.nodes.every((n) => n.width === MOBILE_NODE_WIDTH && n.position.x === MOBILE_SIDE_MARGIN_PX));
  assert.equal(before.width, MOBILE_NODE_WIDTH + MOBILE_LANE_WIDTH);
  assert.deepEqual(layoutVertical(NODE_IDS, { width: 390, nodeWidth: MOBILE_NODE_WIDTH }), before);
  assert.deepEqual(layoutGraph(NODE_IDS, { width: 390 }), before);
  // Width smaller than the available room: it is respected.
  const narrow = layoutVertical(NODE_IDS, { width: 390, nodeWidth: 200 });
  assert.ok(narrow.nodes.every((n) => n.width === 200));
  assert.equal(narrow.lane.x, MOBILE_SIDE_MARGIN_PX + 200);
  // Horizontal: identical to the default computeFit framing.
  const desk = layoutGraph(NODE_IDS, { width: 940, height: 612 });
  const fit = computeFit({ panel: { width: 940, height: 612 } });
  assert.deepEqual(desk.viewport, fit.viewport);
  assert.deepEqual(desk.nodes.map((n) => n.position), NODE_IDS.map((id) => fit.nodes.find((n) => n.id === id).position));
});
