// Right "Plan" panel of the 3D page, pure (strings and models, no DOM, no three): node --test reads it.
// It holds the plan (the same SVG drawing as blueprint.js, lit by the selection) and the complete list: for P4 the
// step 0 'Deposit' (the homeowner fills the vault, nobody is paid), the steps (number, title, trade, By the day / By
// the task, amount or cap, state), for P4 the materials (delivered / to order, step, amount), the vault in test USDC
// and the proofs of each step. Planning: a click or a hover on a row lights its groups. Animation: read-only, the row
// of the step in progress is active. The three calls to action close the planning.
import { renderPlanSvg } from './blueprint.js';
import { GROUP_LABELS, groupsForStep, P1_STEPS, PLAN_GROUPS } from './plan-groups.js';
import { highlight } from './plan-groups.js';
import { AUDIT_LABEL, materialRows, planRows as viewRows } from './plan-view.js';
import { fixedAmount, p4Run, poolRun } from './run-data.js';
import { P4 } from '../logic/stream-scenarios.js';
import { runP4 } from '../logic/stream-sim.js';
import { fromMicro, TEST_UNIT } from '../logic/token-amount.js';

// Cockpit addresses (same scheme as logic/routes.js routeHash, checked equal by tests/pool3d-plan-panel.test.mjs).
// routes.js is not imported here: it pulls the cockpit's copy into the 3D bundle.
export const COCKPIT_HASH = Object.freeze({ P1: '#/scenario/P1/simulate', P4: '#/scenario/P4/simulate' });
export const WALLET_HASH = '#/plan/new?preset=P1';

export const PANEL_TITLE = 'Plan';
export const PANEL_TOGGLE = Object.freeze({ open: 'Hide the plan ▸', closed: '◂ Plan' });
export const BY_THE_DAY = 'By the day';
export const BY_THE_TASK = 'By the task';
export const DEPOSIT_TITLE = 'Deposit';
export const DEPOSIT_WHO = 'Homeowner → vault';

/** Budget of P4 in test USDC ('1.00'), read from config/stream-scenarios.json through runP4. */
export function p4BudgetText() {
  return fromMicro(runP4(P4, 0).budget);
}

const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

function p1Rows() {
  const escrows = viewRows('P1');
  const rows = [];
  for (let n = 1; n <= P1_STEPS.length; n += 1) {
    const mine = escrows.filter((r) => r.n === n);
    if (!mine.length) continue;
    const first = mine[0];
    rows.push(Object.freeze({
      kind: 'step', index: n, scenario: 'P1', title: P1_STEPS[n - 1], artisan: [...new Set(mine.map((r) => r.trade))].join(' → '),
      pay: BY_THE_TASK, amount: first.amountLabel, state: mine.map((r) => r.state).join(' → '), groups: [...groupsForStep('P1', n - 1)],
    }));
  }
  const budget = poolRun.filter((s) => !s.replaces).reduce((a, s) => a + Number(s.amountRaw ?? 0), 0);
  rows.push(Object.freeze({
    kind: 'vault', index: rows.length + 1, scenario: 'P1', title: 'Vault', artisan: 'Homeowner',
    amount: `${fixedAmount(budget) ?? '—'} ${TEST_UNIT}`, state: 'Five escrows locked at once', groups: [],
  }));
  for (let n = 1; n <= P1_STEPS.length; n += 1) {
    const links = escrows.filter((r) => r.n === n).flatMap((r) => (Array.isArray(r.proofs) ? r.proofs : []));
    rows.push(Object.freeze({
      kind: 'proof', index: n, scenario: 'P1', title: `Proofs · ${P1_STEPS[n - 1]}`, artisan: 'Public explorers',
      state: `${links.length} links`, groups: [...groupsForStep('P1', n - 1)], links: Object.freeze(links),
    }));
  }
  return rows;
}

function p4Rows(t) {
  const run = runP4(P4, t);
  const rows = [Object.freeze({
    kind: 'deposit', index: 0, scenario: 'P4', title: DEPOSIT_TITLE, artisan: DEPOSIT_WHO, amount: `${p4BudgetText()} ${TEST_UNIT}`,
    state: 'In the vault before the first trade · nobody is paid', groups: [],
  })];
  for (const r of viewRows('P4', t)) {
    const conf = P4.steps.find((s) => s.n === r.n);
    const day = conf.mode === 'by-the-day';
    rows.push(Object.freeze({
      kind: 'step', index: r.n, scenario: 'P4', title: r.title, artisan: r.artisan, pay: day ? BY_THE_DAY : BY_THE_TASK,
      ...(day ? { cap: r.amountLabel } : { amount: r.amountLabel }), state: r.state, groups: [...r.groups],
    }));
  }
  materialRows('P4', t).forEach((m, i) => rows.push(Object.freeze({
    kind: 'material', index: i + 1, scenario: 'P4', title: m.label, artisan: 'Homeowner (bought directly)', step: m.step,
    amount: m.amountLabel, state: m.status, groups: [...groupsForStep('P4', m.step - 1)],
  })));
  rows.push(Object.freeze({
    kind: 'vault', index: rows.length, scenario: 'P4', title: 'Vault', artisan: 'Homeowner',
    amount: `${fromMicro(run.vaultLeft)} of ${fromMicro(run.budget)} ${TEST_UNIT}`, state: run.vaultText, groups: [],
  }));
  for (const r of viewRows('P4', t)) {
    const links = Array.isArray(r.proofs) ? r.proofs : [];
    rows.push(Object.freeze({
      kind: 'proof', index: r.n, scenario: 'P4', title: `Proofs · ${r.title}`, artisan: 'Public explorers',
      state: links.length ? `${links.length} links` : String(r.proofs), groups: [...r.groups], links: Object.freeze(links),
    }));
  }
  return rows;
}

/**
 * Rows of the panel.
 * @param {'P1'|'P4'} scenarioId
 * @param {{ t?: number }} [data] time of the P4 simulation (seconds)
 */
export function planRows(scenarioId, data = {}) {
  if (scenarioId === 'P1') return Object.freeze(p1Rows());
  if (scenarioId === 'P4') return Object.freeze(p4Rows(Number(data?.t ?? 0)));
  throw new Error(`unknown scenario ${scenarioId}`);
}

/** Panel mode for a journey state: open in planning and in the animation, read-only in the animation. */
export function panelMode(journeyState, currentStepIndex = null) {
  const screen = journeyState?.screen;
  const animation = screen === 'animation';
  return Object.freeze({
    open: screen === 'planning' || animation,
    readOnly: animation,
    activeIndex: animation && Number.isInteger(currentStepIndex) ? currentStepIndex : null,
  });
}

/**
 * Selection of a row (click or hover): in planning the new selection; in the animation (read-only) it is refused and
 * the current selection stays, so the highlight follows the step and the journey does not move.
 */
export function selectRow(mode, current, next) {
  if (mode?.readOnly) return current ?? null;
  if (!next) return null;
  return Object.freeze({ kind: next.kind, index: next.index, groups: [...(next.groups ?? [])] });
}

/** What will be built, by whom and how it is paid, in English, for a row. */
export function describeSelection(row) {
  if (!row) return Object.freeze({ what: '', who: '', howPaid: '' });
  const parts = (row.groups ?? []).map((g) => GROUP_LABELS[g]).filter(Boolean);
  const built = parts.length ? parts.join(', ') : 'the plan';
  switch (row.kind) {
    case 'deposit':
      return Object.freeze({
        what: `The homeowner puts the whole budget (${row.amount}) in the vault before the first trade arrives.`,
        who: row.artisan, howPaid: 'Nobody is paid: the money waits in the vault until a step or a material needs it.',
      });
    case 'material':
      return Object.freeze({
        what: `${row.title}, delivered for step ${row.step} (${built}).`, who: row.artisan,
        howPaid: `Bought directly: ${row.amount} leave the vault on delivery (${row.state}).`,
      });
    case 'vault':
      return Object.freeze({ what: 'The budget of the project, locked in the contracts.', who: row.artisan, howPaid: `${row.amount} · ${row.state}` });
    case 'proof':
      return Object.freeze({
        what: `${row.title}: the public transactions of this step.`, who: row.artisan,
        howPaid: row.links?.length ? 'Each link opens its explorer (Etherscan or Reactscan).' : row.state,
      });
    default: {
      const how = row.pay === BY_THE_DAY
        ? `By the day: a stream pays by the second up to ${row.cap}; Reactive pauses it without a check-in.`
        : row.scenario === 'P1'
          ? `By the task: one escrow of ${row.amount}, paid when you approve the step, refunded by the Reactive cron after its deadline.`
          : `By the task: ${row.amount}, paid once you approve the task.`;
      return Object.freeze({ what: `Step ${row.index} · ${row.title}: ${built}.`, who: row.artisan, howPaid: how });
    }
  }
}

/** The three calls to action that close the planning. */
export function ctaButtons(scenarioId, hasRealRun) {
  return Object.freeze([
    Object.freeze({ id: 'replay', label: hasRealRun ? 'Replay the real run in 3D' : 'Start the 3D simulation' }),
    Object.freeze({ id: 'cockpit', label: 'Open in the cockpit', href: `./index.html${COCKPIT_HASH[scenarioId] ?? COCKPIT_HASH.P1}` }),
    Object.freeze({ id: 'wallet', label: 'Try it with your wallet', href: `./index.html${WALLET_HASH}` }),
  ]);
}

/** True when the scenario has a recorded testnet run (P1 always, P4 once P4R is recorded). */
export function hasRealRunOf(scenarioId) {
  return scenarioId === 'P1' ? poolRun.length > 0 : Boolean(p4Run.view);
}

/** Who does a row (the trade, the homeowner, the explorers). */
const whoOf = (r) => r.artisan;
const rowText = (r) => [r.amount, r.cap && `cap ${r.cap}`].filter(Boolean).join(' · ');

/**
 * Inner HTML of the right panel: the plan lit by the selection, the list (rows with data-kind / data-index /
 * data-groups), the description of the selection and the three calls to action (planning only).
 */
export function renderPlanPanel(scenarioId, { t = 0, selection = null, mode = { open: true, readOnly: false, activeIndex: null } } = {}) {
  const rows = planRows(scenarioId, { t });
  const lit = mode.readOnly && Number.isInteger(mode.activeIndex)
    ? (rows.find((r) => r.kind === 'step' && r.index === mode.activeIndex)?.groups ?? [])
    : highlight(selection, [...PLAN_GROUPS]).lit;
  const sel = selection ? rows.find((r) => r.kind === selection.kind && r.index === selection.index) : null;
  const d = describeSelection(sel);
  const section = (kinds, title) => {
    const list = rows.filter((r) => kinds.includes(r.kind));
    if (!list.length) return '';
    return `<h3>${esc(title)}</h3><ul class="pp-list">${list.map((r) => {
      const active = mode.readOnly && r.kind === 'step' && r.index === mode.activeIndex;
      const chosen = sel === r;
      const links = r.kind === 'proof' && r.links?.length
        ? `<span class="pp-links">${r.links.map((l) => `<a href="${esc(l.href)}" target="_blank" rel="noopener">${esc(l.label)}</a>`).join(' · ')}</span>` : '';
      return `<li class="pp-row${active ? ' is-active' : ''}${chosen ? ' is-chosen' : ''}" data-kind="${r.kind}" data-index="${r.index}"`
        + ` data-groups="${esc(r.groups.join(' '))}"${mode.readOnly ? ' aria-disabled="true"' : ' tabindex="0" role="button"'}${active ? ' aria-current="step"' : ''}>`
        + `<span class="pp-n">${r.kind === 'step' || r.kind === 'deposit' ? r.index : ''}</span>`
        + `<span class="pp-main"><b>${esc(r.title)}</b> <small>${esc(whoOf(r))}</small>`
        + `${r.pay ? ` <span class="pp-badge">${esc(r.pay)}</span>` : ''}${r.kind === 'material' ? ` <small>step ${r.step}</small>` : ''}`
        + `<br><small>${esc(rowText(r))}${rowText(r) ? ' · ' : ''}${esc(r.state)}</small>${links}</span></li>`;
    }).join('')}</ul>`;
  };
  const cta = mode.readOnly ? '' : `<div class="pp-cta">${ctaButtons(scenarioId, hasRealRunOf(scenarioId)).map((b) => (b.href
    ? `<a class="pp-cta-link" data-cta="${b.id}" href="${esc(b.href)}">${esc(b.label)}</a>`
    : `<button type="button" class="primary" data-cta="${b.id}">${esc(b.label)}</button>`)).join('')}</div>`;
  return `<div class="pp-plan" data-plan-svg>${renderPlanSvg({ variant: 'full', lit })}</div>`
    + (mode.readOnly ? '<p class="pp-note" role="status">Read-only while the 3D plays: the list follows the step in progress.</p>' : '')
    + `<div class="pp-say" aria-live="polite">${sel ? `<b>${esc(d.what)}</b><br>${esc(d.who)} · ${esc(d.howPaid)}` : 'Click or hover a step, a trade or a material to light it on the plan.'}</div>`
    + section(['deposit', 'step'], 'Steps') + section(['material'], 'Materials you buy directly') + section(['vault'], 'Vault')
    + section(['proof'], 'Proofs') + cta + auditButton(scenarioId);
}

/** 'Audit this run' (who's who, step by step, how to check, JSON): for a recorded run, in planning and while the 3D plays. */
export function auditButton(scenarioId) {
  return hasRealRunOf(scenarioId)
    ? `<p class="pp-audit"><button type="button" class="audit-open" data-audit="${esc(scenarioId)}">🔍 ${AUDIT_LABEL}</button></p>` : '';
}
