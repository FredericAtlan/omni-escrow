// Plan view of the 3D page: the screen shown right after the choice of a scenario, full screen and without 3D. On the
// left the architect's plan in SVG (blueprint.js); on the right the complete list: steps (number, title, artisan, badge
// 'Continuous' / 'Per task', amount or cap, state, proofs), for P4 the materials (delivered / to order) and the
// vault in test USDC. A splitter between the two resizes them (drag or arrow keys). Hovering or touching a step lights its groups on the plan. It replaces the old flat table view and is the
// fallback without WebGL. Pure module (strings and models, no DOM, no three): importable by node --test.
// Proof links of P1 and of P4 (once liveScenarios.P4R is recorded) come from the public records through run-data.js,
// logic/p4-real-run.js and logic/explorers.js; without a recorded P4R, P4 says 'Simulated · no proof yet'.
import { auditHref } from './cockpit-links.js';
import { addressesOf, auditOf, fixedAmount, p4Run, poolRun } from './run-data.js';
import { shortAddress } from '../logic/run-addresses.js';
import { renderPlanSvg } from './blueprint.js';
import { groupsForStep, P1_STEPS } from './plan-groups.js';
import { P4_SOURCE, SCENARIOS_3D } from './scenarios-3d.js';
import { P4 } from '../logic/stream-scenarios.js';
import { runP4, scenarioEnd } from '../logic/stream-sim.js';
import { testAmount, TEST_UNIT, vaultText } from '../logic/token-amount.js';

export const PLAN_VIEW_LABEL = 'Plan view';
export const START_3D = 'Start the 3D simulation';
export const REPLAY_3D = 'Replay the real run in 3D';
export const CHANGE_SCENARIO_LABEL = 'Change scenario';
/** Why the 3D button is disabled under prefers-reduced-motion (the replay animates the camera and the site). */
export const REDUCED_MOTION_NOTE = 'Your system asks for reduced motion, so the 3D replay stays off: the plan view and the audit show the whole run.';
export const NO_PROOF = 'Simulated · no proof yet';
export const BY_THE_TASK = 'Per task';

/** Splitter between the plan (left) and the table (right): share of the plan in %, its bounds, its keyboard step. */
export const PLAN_SPLIT = Object.freeze({ initial: 53, min: 25, max: 75, step: 5, storageKey: 'oe.pool3d.planSplit' });
export const SPLIT_LABEL = 'Resize the plan and the table';

/** Share of the plan, kept between the bounds; a value that is not a number gives the initial share. */
export function clampSplit(pct) {
  const n = Number(pct);
  if (!Number.isFinite(n)) return PLAN_SPLIT.initial;
  return Math.min(PLAN_SPLIT.max, Math.max(PLAN_SPLIT.min, Math.round(n)));
}

/** Share of the plan for a pointer at x inside a box [left, left + width]. */
export function splitFromPointer(x, left, width) {
  return width > 0 ? clampSplit(((x - left) / width) * 100) : PLAN_SPLIT.initial;
}

/** Next share for a key of the splitter (arrows by one step, Home / End to the bounds, Enter back to the initial). */
export function splitForKey(pct, key) {
  const { step, min, max, initial } = PLAN_SPLIT;
  if (key === 'ArrowLeft' || key === 'ArrowDown') return clampSplit(pct - step);
  if (key === 'ArrowRight' || key === 'ArrowUp') return clampSplit(pct + step);
  if (key === 'Home') return min;
  if (key === 'End') return max;
  if (key === 'Enter') return initial;
  return null;
}

/** grid-template-columns of the plan view for a share of the plan: plan, splitter, table. */
export function splitColumns(pct) {
  const left = clampSplit(pct);
  return `minmax(0, ${left}fr) 12px minmax(0, ${100 - left}fr)`;
}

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
 * Time at which the plan view of a scenario opens before any 3D: the end of the run once P4 has a recorded run (its
 * steps paid and materials bought, like P1), the start of the simulation otherwise.
 */
export function planOpenTime(scenarioId) {
  return scenarioId === 'P4' && p4Run.view ? scenarioEnd(P4) : 0;
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
/** '2026-11-17' → '17 Nov 2026'; null otherwise. */
export function runDate(iso) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(iso ?? ''));
  return m && Number(m[2]) >= 1 && Number(m[2]) <= 12 ? `${Number(m[3])} ${MONTHS[Number(m[2]) - 1]} ${m[1]}` : null;
}

const explorerOf = (url) => (/reactscan/.test(url) ? 'Reactscan' : 'Etherscan');
const hashIn = (url) => (String(url).match(/0x[0-9a-fA-F]{64}/) || [''])[0];
const p4Link = (p, prefix = '') => Object.freeze({
  kind: p.kind, href: p.url, label: `${prefix}${p.label} ${short(hashIn(p.url))}`, explorer: explorerOf(p.url),
});

/** Proof links of step n of the recorded P4 run: lock, approval and release, or the transactions of its streams. */
function p4Proofs(n) {
  const step = p4Run.view?.steps.find((s) => s.n === n);
  if (!step) return Object.freeze([]);
  const out = step.proofs.map((p) => p4Link(p));
  // The trade is named only when the step has two streams (the replaced landscaper and the second one).
  const many = step.streams.length > 1;
  for (const s of step.streams) for (const p of s.proofs) out.push(p4Link(p, many && s.label ? `${s.label} · ` : ''));
  return Object.freeze(out);
}

/**
 * Rows of the list. P1: the six escrows of the real run (five steps, the heating step locked again), with their proofs.
 * P4: the eight steps of config/stream-scenarios.json at time t of the replay, with the proofs of the recorded run
 * (liveScenarios.P4R), or 'Simulated · no proof yet' when no run is recorded.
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
      state: s.paused ? s.statusLabel : stateText(s), groups: s.groups, proofs: p4Run.view ? p4Proofs(s.n) : NO_PROOF,
      counter: s.counter,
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

/** Materials of P4 at time t: label, amount, step, 'delivered' or 'to order', and the purchase proof of the recorded run. */
export function materialRows(scenarioId = 'P4', t = 0) {
  if (scenarioId !== 'P4') return Object.freeze([]);
  const bought = p4Run.view?.materials ?? [];
  return Object.freeze(runP4(P4, t).deliveries.map((d) => {
    const rec = bought.find((m) => m.label === d.label && m.proof);
    return Object.freeze({
      id: d.id, label: d.label, amountLabel: testAmount(d.amount), step: d.step, status: d.delivered ? 'delivered' : 'to order',
      proof: rec ? p4Link(rec.proof) : null,
    });
  }));
}

/** 'Vault 0.63 of 1.00 left'. */
export function vaultLabel(leftMicro, budgetMicro) {
  return vaultText(leftMicro, budgetMicro);
}

/** Label of the main button: replay the real run in 3D (P1, P4 once recorded) or start the 3D simulation (P4). */
/** Button of the plan view when a scene was left for it: back to the 3D where it was. */
export const RESUME_3D = 'Back to the 3D';
/** The 3D did not load although the browser has WebGL (network cut, memory of the device): not the same as no WebGL. */
export const LOAD_FAILED_NOTE = 'The 3D did not load (network or memory of this device): the plan view shows the whole project.';
export const RETRY_3D = 'Try the 3D again';
export const ADDRESSES_TITLE = 'Addresses';
export const AUDIT_LABEL = 'Audit the real run';
// Links of the 3D page to the cockpit's audit (decision of 20/11): they say where they lead. On the step in progress
// while the 3D plays; on the whole run in planning, where no step is in progress.
export const AUDIT_STEP_LABEL = 'Check this step in the cockpit →';
export const AUDIT_RUN_LABEL = 'Check the real run in the cockpit →';
export const auditLinkLabel = (step) => (step === null || step === undefined ? AUDIT_RUN_LABEL : AUDIT_STEP_LABEL);
export const ONE_WALLET_NOTE = 'Testnet run: one wallet plays the homeowner and every trade, so each payment is a transfer between the contracts and that wallet.';
export const TEST_WALLETS_NOTE = 'Testnet run: test wallets, one for the homeowner and one for every trade and the supplier.';
export const ROLE_WALLETS_NOTE = 'Testnet run: one test wallet per role, all controlled by us. Each payment, refund and approval can be checked on Etherscan from its own address.';

export function primaryLabel(scenarioId) {
  return scenarioId === 'P4' && p4Run.simulated ? START_3D : REPLAY_3D;
}

const proofsHtml = (r) => (Array.isArray(r.proofs)
  ? r.proofs.map((p) => `<a href="${esc(p.href)}" target="_blank" rel="noopener" data-proof-link="${esc(p.kind)}">${esc(p.label)}</a> (${esc(p.explorer)})`).join('<br>')
  : `<span class="sim">${esc(r.proofs)}</span>`);

/**
 * HTML of the plan view of a scenario (plan at the left, list at the right). The rows carry data-groups (lit on hover
 * or touch by main.js), the buttons data-action ('start' or 'changeScenario').
 * @param {string} scenarioId 'P1' | 'P4'
 * @param {{ t?: number, webgl?: boolean, lit?: string[], resume?: boolean, reducedMotion?: boolean, loadFailed?: boolean }} o
 *   loadFailed: the browser has WebGL but the 3D did not load (network, memory): said as such, with a retry button.
 * reducedMotion: the visitor asked for reduced motion; the 3D does not start (main.js), so its button is disabled
 * and the reason is shown.
 */
/** Lead of the pool project: its recorded run, dated from the record; the approvals by Who approves when it has its own wallet. */
function p1Lead() {
  const audit = auditOf('P1');
  const date = runDate(audit?.date);
  const approver = audit?.who?.some((w) => w.label === 'Who approves') ? 'Who approves (a wallet apart from the homeowner)' : 'the homeowner';
  return `<p class="lead">Our real testnet run${date ? ` of ${esc(date)}` : ''}: five escrows locked at once; the heating installer never came, so the Reactive cron refunded that stage; the homeowner locked it again for a new heating installer; every other stage was paid when ${approver} approved it.</p>`;
}

export function renderPlanView(scenarioId, { t = 0, webgl = true, lit = [], resume = false, reducedMotion = false, loadFailed = false } = {}) {
  const sc = SCENARIOS_3D[scenarioId];
  if (!sc) throw new Error(`unknown scenario ${scenarioId}`);
  const rows = planRows(scenarioId, t);
  const p4 = scenarioId === 'P4';
  const lead = p4
    ? (p4Run.view
      ? `<p class="lead"><span class="real">${esc(P4_SOURCE)}</span> · Our real testnet run${runDate(p4Run.view.date) ? ` of ${runDate(p4Run.view.date)}` : ''}: the homeowner bought the kit and the materials directly and hired seven trades, two paid by the second; the landscaper missed a check-in, so Reactive paused that stream, the homeowner stopped it and a second landscaper finished the garden. Budget ${testAmount(runP4(P4, t).budget)}.</p>`
      : `<p class="lead"><span class="sim">${esc(P4_SOURCE)}</span> · You buy the kit and the materials yourself and hire seven trades. Budget ${testAmount(runP4(P4, t).budget)}.</p>`)
    : p1Lead();
  const list = rows.map((r) => `<tr class="step-row" tabindex="0" data-step="${esc(r.id)}" data-groups="${esc(r.groups.join(' '))}" data-n="${r.n}">`
    + `<td class="n">${r.n}</td><td><b>${esc(r.title)}</b><br><small>${esc(r.trade)}</small></td>`
    + `<td><span class="badge">${esc(r.badge)}</span></td><td class="amount">${esc(r.amountLabel)}</td>`
    + `<td>${esc(r.state)}</td><td class="proofs">${proofsHtml(r)}</td></tr>`).join('');
  let extra = '';
  if (p4) {
    const run = runP4(P4, t);
    const proofCol = Boolean(p4Run.view);
    extra = `<h3>Materials you buy directly</h3><table class="materials"><thead><tr><th scope="col">Material</th><th scope="col">Step</th><th scope="col">Amount</th><th scope="col">Status</th>${proofCol ? '<th scope="col">Proof</th>' : ''}</tr></thead><tbody>`
      + materialRows('P4', t).map((m) => `<tr class="material-row" data-groups="${esc(groupsForStep('P4', m.step - 1).join(' '))}"><td>${esc(m.label)}</td><td>${m.step}</td><td class="amount">${esc(m.amountLabel)}</td><td class="status ${m.status === 'delivered' ? 'delivered' : 'to-order'}">${esc(m.status)}</td>`
        + (proofCol ? `<td class="proofs">${m.proof ? proofsHtml({ proofs: [m.proof] }) : '—'}</td>` : '') + '</tr>').join('')
      + `</tbody></table><p class="vault-line" id="plan-vault">${esc(vaultLabel(run.vaultLeft, run.budget))} · ${TEST_UNIT}</p>`;
  }
  // Addresses of the real run: the contracts and the wallets, to audit the proofs above on the explorers.
  const addresses = !p4 || p4Run.view ? addressesOf(scenarioId) : [];
  if (addresses.length) {
    const one = addresses.filter((a) => a.group === 'wallet').length === 1;
    const perRole = addresses.some((a) => a.group === 'wallet' && a.label === 'Who approves');
    extra += `<h3>${ADDRESSES_TITLE}</h3><table class="addresses" id="plan-addresses"><tbody>`
      + addresses.map((a) => `<tr data-address-group="${esc(a.group)}"><td>${esc(a.label)}</td>`
        + `<td><a href="${esc(a.url)}" target="_blank" rel="noopener" title="${esc(a.address)}"><code>${esc(shortAddress(a.address))}</code></a> (${a.chain === 'lasna' ? 'Reactscan' : 'Etherscan'})</td></tr>`).join('')
      + `</tbody></table><p class="note">${perRole ? ROLE_WALLETS_NOTE : one ? ONE_WALLET_NOTE : TEST_WALLETS_NOTE}</p>`
      + `<p><a class="audit-open" href="${esc(auditHref(scenarioId))}">${AUDIT_RUN_LABEL}</a></p>`;
  }
  const real = !p4 || Boolean(p4Run.view);
  const why = loadFailed ? 'load-failed' : !webgl ? 'no-webgl' : reducedMotion ? 'reduced-motion' : null;
  const disabled = why ? ` disabled aria-describedby="${why}"` : '';
  return `<div class="plan-left"><div class="plan-drawing" id="plan-drawing" data-plan-svg>${renderPlanSvg({ variant: 'full', lit })}</div></div>`
    + `<div class="plan-split" data-plan-split role="separator" tabindex="0" aria-orientation="vertical" aria-label="${SPLIT_LABEL}"`
    + ` aria-valuemin="${PLAN_SPLIT.min}" aria-valuemax="${PLAN_SPLIT.max}" aria-valuenow="${PLAN_SPLIT.initial}" title="${SPLIT_LABEL} (drag, or arrow keys; double-click to reset)"></div>`
    + `<div class="plan-right" data-plan-list><h2>${esc(sc.choiceLabel)}</h2>${lead}`
    + `<div class="plan-actions"><button type="button" class="primary" data-action="start" id="plan-start"${disabled}>${esc(resume ? RESUME_3D : primaryLabel(scenarioId))}</button>`
    + `<button type="button" data-action="changeScenario">${esc(CHANGE_SCENARIO_LABEL)}</button>`
    + (real ? `<a class="audit-open" href="${esc(auditHref(scenarioId))}">${AUDIT_RUN_LABEL}</a>` : '') + '</div>'
    + (loadFailed ? `<p class="note" id="load-failed">${LOAD_FAILED_NOTE} <button type="button" data-retry-3d>${RETRY_3D}</button></p>`
      : webgl ? '' : '<p class="note" id="no-webgl">3D needs WebGL, which this browser does not offer: the plan view shows the whole project.</p>')
    + (webgl && reducedMotion ? `<p class="note" id="reduced-motion">${REDUCED_MOTION_NOTE}</p>` : '')
    + `<table class="steps"><thead><tr><th scope="col">#</th><th scope="col">Stage</th><th scope="col">Pay</th><th scope="col">Amount</th><th scope="col">State</th><th scope="col">Proofs</th></tr></thead>`
    + `<tbody id="rows">${list}</tbody></table>${extra}</div>`;
}

/**
 * Inner HTML of the 'Audit this run' window: who's who, then step by step who locked, who proved, who decided and where
 * the money went (each link to its explorer), the purchases (P4), how to check it yourself, and the JSON download.
 * @param {ReturnType<typeof auditOf>} a
 */
export function renderAudit(a) {
  if (!a) return '';
  const lk = (l) => `<a href="${esc(l.url)}" target="_blank" rel="noopener" data-audit-link="${esc(l.chain)}">${esc(short(l.hash))}</a> <small>${esc(l.explorer)}</small>`;
  const who = a.who.map((w) => `<li><span>${esc(w.label)}</span> <a href="${esc(w.url)}" target="_blank" rel="noopener"><code>${esc(w.address)}</code></a>`
    + ` <button type="button" class="audit-copy" data-copy="${esc(w.address)}" aria-label="Copy the address of ${esc(w.label)}">Copy</button></li>`).join('');
  const steps = a.steps.map((s) => `<li class="audit-step is-${esc(s.outcome)}"><div class="audit-step-head"><span class="audit-dot" aria-hidden="true"></span>`
    + `<b>${s.n}. ${esc(s.title)}</b> · ${esc(s.trade)} · ${esc(s.amount)}</div>`
    + `<ol class="audit-chain">${s.links.map((l) => `<li><span class="audit-role">${esc(l.role)}</span> <span class="audit-actor">by ${esc(l.actor)}</span> ${lk(l)}</li>`).join('')}</ol>`
    + `<p class="audit-result">${esc(s.result)}</p></li>`).join('');
  const buys = a.purchases.length
    ? `<h3>Materials bought directly</h3><ul class="audit-buys">${a.purchases.map((p) => `<li>${esc(p.label)} · ${esc(p.amount)} ${p.link ? lk(p.link) : ''}</li>`).join('')}</ul>` : '';
  const checks = a.checks.map((c) => `<li><b>${esc(c.title)}</b>: ${esc(c.text)}${c.url ? ` <a href="${esc(c.url)}" target="_blank" rel="noopener">Open</a>` : ''}</li>`).join('');
  return `<div class="audit-head"><h2 id="audit-title">${AUDIT_LABEL}</h2><button type="button" class="audit-close" data-audit-close aria-label="Close">✕</button></div>`
    + `<p class="audit-lead">Real testnet run${runDate(a.date) ? ` of ${esc(runDate(a.date))}` : ''} · ${a.chains.map(esc).join(' · ')}. `
    + 'Everything below is public: you can check it on the explorers without trusting us.</p>'
    + `<h3>Who's who</h3><ul class="audit-who">${who}</ul>`
    + `<h3>Step by step</h3><ol class="audit-steps">${steps}</ol>${buys}`
    + `<h3>How to check it yourself</h3><ol class="audit-checks">${checks}</ol>`
    + `<p><button type="button" class="primary" data-audit-download>Download the proofs (JSON)</button> <small>${esc(a.file.name)}</small></p>`;
}
