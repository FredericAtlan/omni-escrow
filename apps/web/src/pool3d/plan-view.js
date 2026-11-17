// Plan view of the 3D page: the screen shown right after the choice of a scenario, full screen and without 3D. On the
// left the architect's plan in SVG (blueprint.js); on the right the complete list: steps (number, title, artisan, badge
// 'By the day' / 'By the task', amount or cap, state, proofs), for P4 the materials (delivered / to order) and the
// vault in test USDC. Hovering or touching a step lights its groups on the plan. It replaces the old flat table view and is the
// fallback without WebGL. Pure module (strings and models, no DOM, no three): importable by node --test.
// Proof links of P1 come from the public records through run-data.js and logic/explorers.js; P4 has no proof yet.
import { fixedAmount, poolRun } from './run-data.js';
import { renderPlanSvg } from './blueprint.js';
import { groupsForStep, P1_STEPS } from './plan-groups.js';
import { SCENARIOS_3D, SIMULATED } from './scenarios-3d.js';
import { P4 } from '../logic/stream-scenarios.js';
import { runP4 } from '../logic/stream-sim.js';
import { testAmount, TEST_UNIT, vaultText } from '../logic/token-amount.js';

export const PLAN_VIEW_LABEL = 'Plan view';
export const START_3D = 'Start the 3D simulation';
export const REPLAY_3D = 'Replay the real run in 3D';
export const CHANGE_SCENARIO_LABEL = 'Change scenario';
export const NO_PROOF = 'Simulated · no proof yet';
export const BY_THE_TASK = 'By the task';

const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const short = (h) => `${String(h).slice(0, 10)}…`;
const p1Title = (s) => (s.replaces ? 'Heating · new installer' : s.title);
const p1State = (s) => (s.outcome === 'RELEASED' ? 'Paid' : s.outcome === 'REFUNDED' ? (s.refundedBy === 'cron' ? 'Refunded by cron' : 'Refunded') : 'Locked');

/** Proof links of one escrow of the real run: lock and approval (Sepolia), Reactive callback (Lasna). */
function p1Proofs(s) {
  const out = [];
  if (s.proofs.lock) out.push({ kind: 'lock', href: s.proofs.lock, label: `Lock ${short(s.hashes.lock)}`, explorer: 'Etherscan' });
  if (s.proofs.approval) out.push({ kind: 'approval', href: s.proofs.approval, label: `Approval ${short(s.hashes.approval)}`, explorer: 'Etherscan' });
  if (s.proofs.callback) out.push({ kind: 'callback', href: s.proofs.callback, label: `${s.outcome === 'REFUNDED' ? 'Cron refund' : 'Reactive release'} ${short(s.hashes.callback)}`, explorer: 'Reactscan' });
  return Object.freeze(out);
}

/**
 * Rows of the list. P1: the six escrows of the real run (five steps, the heating step locked again), with their proofs.
 * P4: the eight steps of config/stream-scenarios.json at time t of the simulation, with 'Simulated · no proof yet'.
 */
export function planRows(scenarioId, t = 0) {
  if (scenarioId === 'P1') {
    return Object.freeze(poolRun.map((s) => {
      const title = p1Title(s);
      const n = P1_STEPS.indexOf(s.replaces ? 'Filtration, pump & heating' : s.title) + 1;
      return Object.freeze({
        n, id: s.id, title, artisan: s.trade ?? '', trade: s.trade ?? '', badge: BY_THE_TASK,
        amountLabel: `${fixedAmount(s.amountRaw) ?? '—'} ${TEST_UNIT}`, state: p1State(s), outcome: s.outcome,
        groups: groupsForStep('P1', title), proofs: p1Proofs(s),
      });
    }));
  }
  if (scenarioId === 'P4') {
    return Object.freeze(runP4(P4, t).steps.map((s) => Object.freeze({
      n: s.n, id: s.id, title: s.title, artisan: s.trade, trade: s.trade, badge: s.modeLabel, amountLabel: s.amountLabel,
      state: s.paused ? s.statusLabel : stateText(s), groups: s.groups, proofs: NO_PROOF, counter: s.counter,
    })));
  }
  throw new Error(`unknown scenario ${scenarioId}`);
}

function stateText(s) {
  if (s.state === 'flowing') return `Paid by the second · ${s.counter}`;
  if (s.state === 'stopped') return `Stopped · kept ${testAmount(s.kept ?? s.paid, 4)}`;
  if (s.state === 'done') return s.replacedBy ? `Paid · finished by the ${s.replacedBy.toLowerCase()}` : 'Paid';
  return { pending: 'Waiting', working: 'At work' }[s.state] ?? s.state;
}

/** Materials of P4 at time t: label, amount, step, 'delivered' or 'to order'. */
export function materialRows(scenarioId = 'P4', t = 0) {
  if (scenarioId !== 'P4') return Object.freeze([]);
  return Object.freeze(runP4(P4, t).deliveries.map((d) => Object.freeze({
    id: d.id, label: d.label, amountLabel: testAmount(d.amount), step: d.step, status: d.delivered ? 'delivered' : 'to order',
  })));
}

/** 'Vault 0.63 of 1.00 left'. */
export function vaultLabel(leftMicro, budgetMicro) {
  return vaultText(leftMicro, budgetMicro);
}

/** Label of the main button: start the 3D simulation (P4) or replay the real run in 3D (P1). */
export function primaryLabel(scenarioId) {
  return scenarioId === 'P4' ? START_3D : REPLAY_3D;
}

const proofsHtml = (r) => (Array.isArray(r.proofs)
  ? r.proofs.map((p) => `<a href="${esc(p.href)}" target="_blank" rel="noopener" data-proof-link="${esc(p.kind)}">${esc(p.label)}</a> (${esc(p.explorer)})`).join('<br>')
  : `<span class="sim">${esc(r.proofs)}</span>`);

/**
 * HTML of the plan view of a scenario (plan at the left, list at the right). The rows carry data-groups (lit on hover
 * or touch by main.js), the buttons data-action ('start' or 'changeScenario').
 * @param {string} scenarioId 'P1' | 'P4'
 * @param {{ t?: number, webgl?: boolean, lit?: string[] }} o
 */
export function renderPlanView(scenarioId, { t = 0, webgl = true, lit = [] } = {}) {
  const sc = SCENARIOS_3D[scenarioId];
  if (!sc) throw new Error(`unknown scenario ${scenarioId}`);
  const rows = planRows(scenarioId, t);
  const p4 = scenarioId === 'P4';
  const lead = p4
    ? `<p class="lead"><span class="sim">${SIMULATED}</span> · You buy the kit and the materials yourself and hire seven trades. Budget ${testAmount(runP4(P4, t).budget)}.</p>`
    : '<p class="lead">Our real testnet run of 16 Nov 2026: five escrows locked at once; the heating installer never came, so the Reactive cron refunded that stage; the homeowner locked it again for a new heating installer; every other stage was paid when the homeowner approved it.</p>';
  const list = rows.map((r) => `<tr class="step-row" tabindex="0" data-step="${esc(r.id)}" data-groups="${esc(r.groups.join(' '))}" data-n="${r.n}">`
    + `<td class="n">${r.n}</td><td><b>${esc(r.title)}</b><br><small>${esc(r.trade)}</small></td>`
    + `<td><span class="badge">${esc(r.badge)}</span></td><td class="amount">${esc(r.amountLabel)}</td>`
    + `<td>${esc(r.state)}</td><td class="proofs">${proofsHtml(r)}</td></tr>`).join('');
  let extra = '';
  if (p4) {
    const run = runP4(P4, t);
    extra = `<h3>Materials you buy directly</h3><table class="materials"><thead><tr><th scope="col">Material</th><th scope="col">Step</th><th scope="col">Amount</th><th scope="col">Status</th></tr></thead><tbody>`
      + materialRows('P4', t).map((m) => `<tr class="material-row" data-groups="${esc(groupsForStep('P4', m.step - 1).join(' '))}"><td>${esc(m.label)}</td><td>${m.step}</td><td class="amount">${esc(m.amountLabel)}</td><td class="status ${m.status === 'delivered' ? 'delivered' : 'to-order'}">${esc(m.status)}</td></tr>`).join('')
      + `</tbody></table><p class="vault-line" id="plan-vault">${esc(vaultLabel(run.vaultLeft, run.budget))} · ${TEST_UNIT}</p>`;
  }
  const disabled = webgl ? '' : ' disabled aria-describedby="no-webgl"';
  return `<div class="plan-left"><div class="plan-drawing" id="plan-drawing" data-plan-svg>${renderPlanSvg({ variant: 'full', lit })}</div></div>`
    + `<div class="plan-right" data-plan-list><h2>${esc(sc.choiceLabel)}</h2>${lead}`
    + `<div class="plan-actions"><button type="button" class="primary" data-action="start" id="plan-start"${disabled}>${esc(primaryLabel(scenarioId))}</button>`
    + `<button type="button" data-action="changeScenario">${esc(CHANGE_SCENARIO_LABEL)}</button></div>`
    + (webgl ? '' : '<p class="note" id="no-webgl">3D needs WebGL, which this browser does not offer: the plan view shows the whole project.</p>')
    + `<table class="steps"><thead><tr><th scope="col">#</th><th scope="col">Stage</th><th scope="col">Pay</th><th scope="col">Amount</th><th scope="col">State</th><th scope="col">Proofs</th></tr></thead>`
    + `<tbody id="rows">${list}</tbody></table>${extra}</div>`;
}
