// Graph split by chain: Sepolia on the left (2 × 2 block), Reactive Lasna alone on the right, a border between them.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chainBands, EDGES, NODES, NODE_WIDTH, layoutNodes } from '../apps/web/src/logic/graph-model.js';
import { computeFit, DEMO_LEFT_PANEL } from '../apps/web/src/logic/graph-fit.js';

const byId = (nodes) => Object.fromEntries(nodes.map((n) => [n.id, n]));

test('topology: every Sepolia node is left of the Lasna node', () => {
  const n = byId(NODES);
  const lasnaLeft = n.reactive.position.x;
  for (const node of NODES.filter((x) => x.chain === 'sepolia')) {
    assert.ok(node.position.x + NODE_WIDTH < lasnaLeft, `${node.id} overlaps the Lasna column`);
  }
  assert.equal(NODES.filter((x) => x.chain === 'lasna').length, 1);
});

test('chainBands: the border runs through the gap between Sepolia and Lasna, bands are contiguous', () => {
  for (const gap of [130, 60]) {
    const nodes = layoutNodes(gap);
    const b = chainBands(nodes);
    const n = byId(nodes);
    const boundary = b.lasna.x;
    assert.equal(b.sepolia.x + b.sepolia.width, boundary, 'contiguous bands');
    assert.ok(boundary > n.verifier.position.x + NODE_WIDTH && boundary < n.reactive.position.x, `gap ${gap}`);
    assert.ok(b.lasna.x + b.lasna.width > n.reactive.position.x + NODE_WIDTH);
    assert.equal(b.sepolia.height, b.lasna.height);
  }
  assert.equal(chainBands([]), null);
});

test('edges: the proof goes up to Lasna, the callback comes back down to DAOEscrow, the handles exist', () => {
  const e = Object.fromEntries(EDGES.map((x) => [x.id, x]));
  assert.equal(e['verifier-reactive'].targetHandle, 'in-top');
  assert.equal(e['reactive-escrow'].targetHandle, 'in-right');
  assert.equal(e['escrow-beneficiary'].sourceHandle, 'out-left');
  assert.equal(e['escrow-dao'].sourceHandle, 'out-top');
  const fit = computeFit({ panel: DEMO_LEFT_PANEL });
  assert.equal(fit.fits, true, 'level 2 at 1280×720: the graph still fits');
});
