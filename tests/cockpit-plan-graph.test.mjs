// Workflow graph of P1 'Pool project' (logic/plan-graph.js): nodes, state of each escrow at the
// time cursor in Simulate (fixture p1.json) and in Real run (escrows #165 to #169 of config/live-scenarios.json),
// the CRON → heating edge, and a layout that fits 1280×720 without horizontal scroll.
import test from 'node:test';
import assert from 'node:assert/strict';
import { STATE } from '../apps/web/src/logic/escrow-states.js';
import { createPlanLiveSource } from '../apps/web/src/logic/plan.js';
import {
  buildPlanGraph, buildPlanGraphFromFixture, fitPlanGraph, PLAN_GRAPH_HEIGHT, planGraphKey, planGraphPanel, TRADE_NODE,
} from '../apps/web/src/logic/plan-graph.js';
import { PLAN_P1 } from '../apps/web/src/logic/scenarios.js';
import { countingFetch, TEST_URL } from './cockpit-live-helpers.mjs';
import { P1_IDS, p1LiveResponse, RUN_START } from './cockpit-plan-live-p1.mjs';
import { read, readFixture } from './cockpit-scenario-helpers.mjs';

const FIXTURE = readFixture('p1.json');
const DAO = /\bDAO\b/;
const FRENCH = /\b(étape|propriétaire|artisan|artisans|piscine|chantier|échéance|remboursé|payé|verrouillé|preuve|avec|sans|pour|les|des|une|est)\b|[éèêàçùûôî]/i;
const LIVE_CONFIG = JSON.parse(read('config', 'live-scenarios.json'));

const tsOf = (escrowId, event) => FIXTURE.events.find((e) => e.event === event && e.args.escrowId === escrowId).timestamp;
const states = (graph) => graph.nodes.filter((n) => n.id.startsWith('escrow-')).map((n) => n.data.state);
const edgeOf = (graph, id) => graph.edges.find((e) => e.id === id);

async function liveEvents() {
  const { fetch } = countingFetch(p1LiveResponse());
  const source = createPlanLiveSource('P1', { P1: { escrowIds: P1_IDS } }, { url: TEST_URL, fetch, schedule: () => () => {} });
  const got = [];
  await source.start((ev) => got.push(ev));
  source.stop();
  return got;
}

test('P1 graph nodes: you, vault, 6 escrows, the 4 trades with their imposed labels, reactive and cron', async () => {
  const sim = buildPlanGraphFromFixture(PLAN_P1, FIXTURE, null);
  const ids = sim.nodes.map((n) => n.id);
  const trades = ['artisan-excavation', 'artisan-pool', 'artisan-heating', 'artisan-new-heating'];
  assert.deepEqual([...ids].sort(), ['you', 'vault', 'escrow-1', 'escrow-2', 'escrow-3', 'escrow-4', 'escrow-5', 'escrow-6', ...trades, 'reactive', 'cron'].sort());
  const byId = Object.fromEntries(sim.nodes.map((n) => [n.id, n]));
  assert.equal(byId['artisan-excavation'].data.label, 'Excavation crew');
  assert.equal(byId['artisan-pool'].data.label, 'Pool builder');
  assert.equal(byId['artisan-heating'].data.label, 'Heating installer');
  assert.equal(byId.you.data.label, 'You');
  assert.deepEqual(sim.nodes.filter((n) => n.id.startsWith('escrow-')).map((n) => n.data.label),
    ['Deposit', 'Excavation', 'Pool shell & liner', 'Filtration, pump & heating', 'Filtration, pump & heating', 'Handover']);
  assert.equal(byId['artisan-new-heating'].data.label, 'New heating installer');
  assert.equal(byId.reactive.data.chain, 'lasna');
  assert.equal(byId.cron.data.chain, 'lasna');
  assert.deepEqual(Object.values(TRADE_NODE).sort(), [...trades].sort());

  // Real run: the testnet escrows of config/live-scenarios.json, in step order.
  assert.deepEqual(LIVE_CONFIG.P1.escrowIds, [214, 215, 216, 217, 219, 218]);
  const live = buildPlanGraph(PLAN_P1, await liveEvents(), null, { escrowIds: P1_IDS });
  assert.deepEqual(live.nodes.filter((n) => n.id.startsWith('escrow-')).map((n) => n.id), P1_IDS.map((id) => `escrow-${id}`));

  for (const g of [sim, live]) {
    for (const n of g.nodes) {
      for (const text of [n.data.label, n.data.role]) {
        assert.doesNotMatch(text, DAO, `${n.id}: ${text}`);
        assert.doesNotMatch(text, FRENCH, `${n.id}: ${text}`);
      }
    }
    for (const e of g.edges) {
      assert.ok(ids.includes(e.source) || e.source.startsWith('escrow-'), e.id);
      assert.doesNotMatch(e.data.label, DAO);
    }
  }
});

test('Simulate (p1.json): each escrow node carries its ABI state at the cursor; CRON → heating active after the refund', () => {
  const afterLocks = tsOf('5', 'FundsLocked');
  assert.deepEqual(states(buildPlanGraphFromFixture(PLAN_P1, FIXTURE, afterLocks)), [STATE.LOCKED, STATE.LOCKED, STATE.LOCKED, STATE.LOCKED, null, STATE.LOCKED]);
  assert.equal(states(buildPlanGraphFromFixture(PLAN_P1, FIXTURE, afterLocks - 1)).at(-1), null, 'escrow 5 not locked yet');

  const proof1 = tsOf('1', 'MilestoneVerified');
  const atProof = buildPlanGraphFromFixture(PLAN_P1, FIXTURE, proof1);
  assert.equal(states(atProof)[0], STATE.VERIFIED);
  assert.equal(edgeOf(atProof, 'reactive-escrow-1').data.active, true, 'the Reactive callback is on its way');
  const paid1 = buildPlanGraphFromFixture(PLAN_P1, FIXTURE, tsOf('1', 'FundsReleased'));
  assert.equal(states(paid1)[0], STATE.RELEASED);
  assert.equal(edgeOf(paid1, 'escrow-1-artisan-pool').data.done, true);

  const refund = tsOf('4', 'FundsRefunded');
  const before = buildPlanGraphFromFixture(PLAN_P1, FIXTURE, refund - 1);
  assert.equal(states(before)[3], STATE.LOCKED);
  assert.equal(edgeOf(before, 'cron-escrow-4').data.active, false);
  const after = buildPlanGraphFromFixture(PLAN_P1, FIXTURE, refund);
  assert.equal(states(after)[3], STATE.REFUNDED);
  assert.equal(edgeOf(after, 'cron-escrow-4').data.active, true, 'CRON → heating escrow active');
  assert.equal(edgeOf(after, 'escrow-4-you').data.done, true, 'the money goes back to you');

  const end = buildPlanGraphFromFixture(PLAN_P1, FIXTURE, null);
  assert.deepEqual(states(end), [STATE.RELEASED, STATE.RELEASED, STATE.RELEASED, STATE.REFUNDED, STATE.RELEASED, STATE.RELEASED]);
  assert.equal(edgeOf(end, 'escrow-6-artisan-new-heating').data.done, true, 'the New heating installer is paid');
  assert.ok(!end.edges.some((e) => e.id.startsWith('cron-') && e.id !== 'cron-escrow-4'), 'one CRON edge: the heating step');
});

test('Real run (simulated subgraph answer of #165..#169): states at the cursor, CRON → #168 active after its refund', async () => {
  const events = await liveEvents();
  const response = p1LiveResponse().data.escrows;
  const g = (t) => buildPlanGraph(PLAN_P1, events, t, { escrowIds: P1_IDS });
  assert.deepEqual(states(g(RUN_START + 100)), [STATE.LOCKED, STATE.LOCKED, STATE.LOCKED, STATE.LOCKED, STATE.LOCKED]);
  const v0 = Number(response[0].verifiedAt);
  assert.equal(states(g(v0))[0], STATE.VERIFIED);
  assert.equal(states(g(Number(response[0].closedAt)))[0], STATE.RELEASED);
  const heating = response.findIndex((e) => e.status === 'REFUNDED');
  assert.equal(P1_IDS[heating], '168', 'the heating step is escrow #168');
  const refundAt = Number(response[heating].closedAt);
  assert.equal(edgeOf(g(refundAt - 1), 'cron-escrow-168').data.active, false);
  const after = g(refundAt);
  assert.equal(states(after)[heating], STATE.REFUNDED);
  assert.equal(edgeOf(after, 'cron-escrow-168').data.active, true);
  assert.deepEqual(states(g(null)), [STATE.RELEASED, STATE.RELEASED, STATE.RELEASED, STATE.REFUNDED, STATE.RELEASED]);
});

test('the P1 graph fits 1280×720 without horizontal scroll, readable text, plan.css at the same height', () => {
  const graph = buildPlanGraphFromFixture(PLAN_P1, FIXTURE, null);
  for (const w of [1280, 1024, 1920, 390]) {
    const panel = planGraphPanel(w);
    assert.ok(panel.width <= Math.min(w, 1280), `${w}: panel inside the page`);
    const fit = fitPlanGraph(graph.nodes, panel);
    assert.ok(fit.screen.left >= 0 && fit.screen.right <= panel.width, `${w}: no horizontal overflow`);
    assert.ok(fit.screen.top >= 0 && fit.screen.bottom <= panel.height, `${w}: inside the panel height`);
    if (w >= 1024) assert.ok(fit.zoom * 11 >= 10, `${w}: text at least 10 px`);
  }
  const at1280 = planGraphPanel(1280);
  assert.ok(at1280.height + 300 <= 720, 'graph + timeline fit a 720 px high screen');
  const css = read('apps', 'web', 'src', 'plan.css');
  assert.match(css, new RegExp(`\\.plan-graph \\{[^}]*height: ${PLAN_GRAPH_HEIGHT}px;`));
  assert.match(css, /\.plan-graph \{[^}]*overflow: hidden;/);
  // 60 fps: the graph is rebuilt only when a state changes, not on every frame of the cursor.
  assert.equal(planGraphKey([{ escrowId: '1', state: 1 }]), planGraphKey([{ escrowId: '1', state: 1 }]));
  const screen = read('apps', 'web', 'src', 'components', 'PlanScreen.jsx');
  assert.match(screen, /<PlanGraph graph=\{graph\} \/>/);
  assert.match(screen, /planGraphKey\(escrowsAt\)/);
  const comp = read('apps', 'web', 'src', 'components', 'PlanGraph.jsx');
  assert.match(comp, /EscrowNode/);
  assert.match(comp, /FlowEdge/);
  assert.match(comp, /@xyflow\/react/);
});
