// 390 px mobile: 16 px side margin around the vertical graph.
// Pure logic (layout.js) and text assertion on styles.css; no rendering.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { ROOT } from './abi-utils.mjs';
import { NODE_IDS } from '../apps/web/src/logic/graph-model.js';
import {
  fitInPane, isVertical, layoutGraph, layoutVertical, MOBILE_LANE_WIDTH, MOBILE_NODE_WIDTH, MOBILE_SIDE_MARGIN_PX, MOBILE_WIDTH,
  paneViewport, VERTICAL_MAX_WIDTH,
} from '../apps/web/src/logic/layout.js';
import { DESKTOP_SIDE_MARGIN_PX, initialSideMargin } from '../apps/web/src/logic/graph-fit.js';

const read = (...p) => readFileSync(join(ROOT, ...p), 'utf8');
const stripComments = (css) => css.replace(/\/\*[\s\S]*?\*\//g, '');

/** Body of an @media block (balanced braces). */
function mediaBody(css, query) {
  const start = css.indexOf(`@media ${query}`);
  assert.ok(start >= 0, `@media ${query} missing`);
  let i = css.indexOf('{', start) + 1;
  let depth = 1;
  const from = i;
  for (; i < css.length && depth > 0; i += 1) {
    if (css[i] === '{') depth += 1;
    else if (css[i] === '}') depth -= 1;
  }
  return css.slice(from, i - 1);
}

test('390 px: every node and the refund lane within the [16, 374] px band', () => {
  assert.equal(MOBILE_SIDE_MARGIN_PX, 16);
  assert.equal(MOBILE_WIDTH, 390);
  for (const fit of [layoutGraph(NODE_IDS, { width: 390 }), layoutVertical(NODE_IDS, { width: 390 })]) {
    assert.equal(fit.orientation, 'vertical');
    assert.equal(fit.nodes.length, NODE_IDS.length);
    for (const n of fit.nodes) {
      assert.ok(n.position.x >= 16, `${n.id}: x = ${n.position.x} < 16`);
      assert.ok(n.position.x + n.width <= 374, `${n.id}: right edge ${n.position.x + n.width} > 374`);
      assert.equal(n.width, MOBILE_NODE_WIDTH, 'compact node of 326 px');
    }
    assert.ok(fit.lane.x >= 16 && fit.lane.x + fit.lane.width <= 374, 'refund lane within the band');
    assert.equal(fit.lane.width, MOBILE_LANE_WIDTH);
    assert.equal(fit.nodes[0].position.x, 16, 'exact left margin: the nodes no longer touch the edge');
  }
});

test('parameterised margin, still respected for other vertical widths', () => {
  for (const width of [320, 360, 375, 390, 414, 480]) {
    assert.ok(isVertical(width));
    const fit = layoutGraph(NODE_IDS, { width });
    for (const n of fit.nodes) {
      assert.ok(n.position.x >= MOBILE_SIDE_MARGIN_PX);
      assert.ok(fit.lane.x + fit.lane.width <= width - MOBILE_SIDE_MARGIN_PX, `${width} px: lane outside the band`);
      assert.ok(n.position.x + n.width <= width - MOBILE_SIDE_MARGIN_PX);
    }
  }
  const custom = layoutVertical(NODE_IDS, { width: 390, sideMargin: 24 });
  assert.ok(custom.nodes.every((n) => n.position.x === 24 && n.position.x + n.width <= 390 - 24));
  assert.throws(() => layoutVertical(NODE_IDS, { width: 30, sideMargin: 16 }), TypeError);
});

test('framing inside the padded XYFlow pane: the 16 px margin is counted only once', () => {
  // .graph.is-vertical has a 16 px padding-inline: the XYFlow pane starts 16 px from the edge of the area.
  const fit = layoutGraph(NODE_IDS, { width: 390 });
  const vp = paneViewport(fit.viewport, MOBILE_SIDE_MARGIN_PX);
  assert.equal(vp.zoom, 1);
  for (const n of fit.nodes) {
    const screenX = MOBILE_SIDE_MARGIN_PX + n.position.x * vp.zoom + vp.x;
    assert.equal(screenX, n.position.x, 'screen x = area x');
    assert.ok(screenX >= 16 && screenX + n.width <= 374);
  }
  assert.equal(paneViewport(fit.viewport, 0), fit.viewport, 'without padding: viewport unchanged');
  const inPane = fitInPane(fit, MOBILE_SIDE_MARGIN_PX);
  assert.deepEqual(inPane.viewport, vp);
  assert.equal(inPane.nodes, fit.nodes, 'positions unchanged');
  assert.equal(fitInPane(fit, 0), fit);
  // The component does wire this framing.
  const graph = read('apps', 'web', 'src', 'components', 'CockpitGraph.jsx');
  assert.match(graph, /fitInPane\(layoutGraph\(NODE_IDS, \{ width: areaWidth, height: panel\.height \}\), inset\)/);
  assert.match(graph, /borderBoxSize/);
});

test('mobile margin applied before the first measurement: pure initialSideMargin()', () => {
  // No measurement: only the estimated width (window) is known.
  assert.equal(initialSideMargin(390), MOBILE_SIDE_MARGIN_PX);
  assert.equal(initialSideMargin(MOBILE_WIDTH), 16);
  assert.equal(initialSideMargin(VERTICAL_MAX_WIDTH), MOBILE_SIDE_MARGIN_PX, 'mobile threshold included');
  assert.equal(initialSideMargin(VERTICAL_MAX_WIDTH + 1), DESKTOP_SIDE_MARGIN_PX);
  assert.equal(initialSideMargin(1280), DESKTOP_SIDE_MARGIN_PX);
  assert.equal(DESKTOP_SIDE_MARGIN_PX, 0, 'desktop: no side padding (base .graph)');
  // First framing at 390 px with this margin: screen x of each node = area x, within [16, 374].
  const fit = fitInPane(layoutGraph(NODE_IDS, { width: 390 }), initialSideMargin(390));
  for (const n of fit.nodes) {
    const screenX = MOBILE_SIDE_MARGIN_PX + n.position.x * fit.viewport.zoom + fit.viewport.x;
    assert.equal(screenX, n.position.x);
    assert.ok(screenX >= 16 && screenX + n.width <= 374);
  }
  // CockpitGraph.jsx: initial state computed by initialSideMargin, used as long as no measurement exists.
  const graph = read('apps', 'web', 'src', 'components', 'CockpitGraph.jsx');
  assert.match(graph, /import \{[^}]*initialSideMargin[^}]*\} from '\.\.\/logic\/graph-fit\.js'/);
  assert.match(graph, /const \[initialInset\] = useState\(\(\) => initialSideMargin\(initialPanel\.width\)\)/);
  assert.match(graph, /const inset = hasMeasure \? [^;]+ : initialInset;/);
  assert.match(graph, /const \[defaultViewport\] = useState\(\(\) => fit\.viewport\)/, 'first viewport from the framing with margin');
});

test('styles.css: 16 px side padding on the graph container in the mobile media query', () => {
  const css = stripComments(read('apps', 'web', 'src', 'styles.css'));
  const mobile = mediaBody(css, '(max-width: 480px)');
  assert.match(mobile, /\.graph\.is-vertical \{[^}]*padding-inline:\s*16px/);
  assert.match(mobile, /\.graph\.is-vertical \{[^}]*box-sizing:\s*border-box/);
  // No desktop regression: the base .graph rule has no side padding.
  const base = css.slice(0, css.indexOf('@media'));
  const graphRule = /\n\.graph \{([^}]*)\}/.exec(base);
  assert.ok(graphRule, 'base .graph rule');
  assert.doesNotMatch(graphRule[1], /padding/);
  // Same value in the logic and in the CSS.
  assert.ok(mobile.includes(`padding-inline: ${MOBILE_SIDE_MARGIN_PX}px`));
});

test('magnetic chain: the nodes spread to fill the height (20 to 64 px), relations visible at rest', async () => {
  const { magneticGap, MOBILE_GAP, MOBILE_GAP_MAX, MOBILE_NODE_HEIGHT } = await import('../apps/web/src/logic/layout.js');
  assert.equal(magneticGap(5, undefined), MOBILE_GAP);
  assert.equal(magneticGap(5, 200), MOBILE_GAP, 'height too short: minimal gap');
  assert.equal(magneticGap(5, 5 * MOBILE_NODE_HEIGHT + 4 * 40), 40);
  assert.equal(magneticGap(5, 2000), MOBILE_GAP_MAX);
  const spread = layoutVertical(NODE_IDS, { width: 375, height: 420 });
  assert.equal(spread.nodes[1].position.y - spread.nodes[0].position.y, MOBILE_NODE_HEIGHT + magneticGap(5, 420));
  assert.ok(spread.height <= 420, 'the chain fits in the height');
  assert.deepEqual(layoutVertical(NODE_IDS, { width: 375 }).nodes[1].position.y, MOBILE_NODE_HEIGHT + MOBILE_GAP, 'without a height: unchanged');
  const css = readFileSync(new URL('../apps/web/src/styles.css', import.meta.url), 'utf8');
  assert.match(css, /\.graph\.is-vertical \.edge-label:not\(\.is-done\):not\(\.is-active\) \{ opacity: 0\.8; \}/);
});
