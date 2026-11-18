// Entry point of the 3D page (pool-3d.html). Three screens (opening.js): the entry card "How do you build it?" over
// the plan, the plan view (plan-view.js: the SVG plan and the complete list, plain DOM, readable without WebGL) and the
// 3D scene (replay.js) with the plan in a medallion. entry --choose--> plan --start--> scene --planView--> plan;
// "Change scenario" brings back the entry. three.js is loaded only when the scene starts and WebGL is available
// (dynamic import of replay.js); without WebGL, or if the scene fails to start, the page stays on the plan view.
import { auditOf, fixedAmount, idRange, p4Run, poolBudgetRaw, poolRun } from './run-data.js';
import { entryCardHtml, initialRoute, nextScreen, startEnabled } from './opening.js';
import { clampSplit, PLAN_SPLIT, planOpenTime, renderAudit, renderPlanView, splitColumns, splitForKey, splitFromPointer } from './plan-view.js';
import { renderPlanSvg } from './blueprint.js';
import { SCENARIOS_3D } from './scenarios-3d.js';

const usdc = (raw) => fixedAmount(Math.round(Number(raw))) ?? '—';
const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const short = (h) => `${h.slice(0, 10)}…`;

// The run as the replay reads it: stage title, trade, amount in base units.
const RUN = poolRun.map((s) => ({ ...s, stage: s.title ?? `Escrow #${s.id}`, trade: s.trade ?? '', amount: Number(s.amountRaw ?? 0) }));
const budget = Number(poolBudgetRaw() ?? RUN.filter((s) => !s.replaces).reduce((a, s) => a + s.amount, 0));

const titleOf = (s) => (s.replaces ? 'Heating · new installer' : s.stage);
const proofs = (s) => [
  s.proofs.lock && `<a href="${esc(s.proofs.lock)}" target="_blank" rel="noopener">Lock ${esc(short(s.hashes.lock))}</a> (Etherscan)`,
  s.proofs.approval && `<a href="${esc(s.proofs.approval)}" target="_blank" rel="noopener">Approval ${esc(short(s.hashes.approval))}</a> (Etherscan)`,
  s.proofs.callback && `<a href="${esc(s.proofs.callback)}" target="_blank" rel="noopener">${s.outcome === 'REFUNDED' ? 'Cron refund' : 'Reactive release'} ${esc(short(s.hashes.callback))}</a> (Reactscan)`,
].filter(Boolean).join('<br>');
const tagOf = (s) => `<span class="tag ${esc(s.outcome)}">${s.outcome === 'RELEASED' ? 'Paid' : s.refundedBy === 'cron' ? 'Refunded by cron' : 'Refunded'}</span>`;
const nameOf = (s) => `#${s.id} ${esc(titleOf(s))}`;

// ---------- stage chips and proof panel of the scene (P1) ----------
const panel = document.getElementById('panel'), narr = document.getElementById('narr'), left = document.getElementById('left');
left.textContent = usdc(budget);
document.getElementById('budget').textContent = usdc(budget);
document.getElementById('range').textContent = idRange(RUN);
const showProof = (s) => {
  panel.style.display = 'block';
  panel.innerHTML = `<b>${nameOf(s)}</b> ${tagOf(s)}<br>${esc(s.trade)} · ${usdc(s.amount)} test USDC<p>${proofs(s)}</p><button type="button" id="close">Close</button>`;
  panel.querySelector('#close').onclick = () => { panel.style.display = 'none'; };
};
const chips = RUN.map((s) => { const b = document.createElement('button'); b.type = 'button'; b.textContent = `#${s.id} ${titleOf(s)}`; b.onclick = () => showProof(s); document.getElementById('chips').append(b); return b; });
// ---------- contracts of P4 (recorded run): one per escrow or stream, its proofs on click ----------
const P4_TX = Object.freeze({
  purchase: 'Purchase', lock: 'Lock', approval: 'Your approval', release: 'Reactive release', opened: 'Stream opened',
  'checked-in': 'Check-in', accepted: 'Accepted by you', paused: 'Reactive pause', stopped: 'Stopped by you', settled: 'Reactive settlement',
});
const sharedStep = (c) => p4Run.contracts.filter((x) => x.step === c.step).length > 1;
const contractName = (c) => `${c.mode === 'task' ? c.ref : `Stream ${c.ref.replace(/^stream /, '')}`} ${c.stage}${sharedStep(c) ? ` · ${c.trade.toLowerCase()}` : ''}`;
const showContract = (c) => {
  panel.style.display = 'block';
  const links = c.txs.map((x) => (x.url ? `${esc(P4_TX[x.kind] ?? x.kind)}: <a href="${esc(x.url)}" target="_blank" rel="noreferrer">${esc(x.tx.slice(0, 10))}…</a> (Etherscan)` : '')).filter(Boolean).join('<br>');
  const how = c.mode === 'task' ? 'paid by the task, on your approval' : 'paid by the day, as a stream';
  panel.innerHTML = `<b>${esc(contractName(c))}</b><br>${esc(c.trade)} · ${how}<p>${links}</p><button type="button" id="close">Close</button>`;
  panel.querySelector('#close').onclick = () => { panel.style.display = 'none'; };
};
const p4Contracts = {
  contracts: p4Run.contracts,
  buttons: p4Run.contracts.map((c) => {
    const b = document.createElement('button');
    b.type = 'button';
    b.textContent = contractName(c);
    b.onclick = () => showContract(c);
    document.getElementById('chips-p4').append(b);
    return b;
  }),
};
// On phones the stage chips and the vault sit in a sheet opened from a button above the narration.
const dock = document.querySelector('.dock'), sheetToggle = document.getElementById('sheet-toggle');
const setSheet = (open) => { dock.classList.toggle('open', open); sheetToggle.setAttribute('aria-expanded', String(open)); sheetToggle.textContent = open ? 'Hide stages ▾' : 'Stages & budget ▴'; };
sheetToggle.onclick = () => setSheet(!dock.classList.contains('open'));
addEventListener('keydown', (e) => { if (e.key === 'Escape') setSheet(false); });

// ---------- WebGL probe ----------
function hasWebGL() {
  try {
    const probe = document.createElement('canvas');
    return Boolean(probe.getContext('webgl2') || probe.getContext('webgl'));
  } catch {
    return false;
  }
}
let webgl = hasWebGL();

// ---------- the three screens ----------
const card = document.getElementById('opening');
const planView = document.getElementById('planview');
const loading = document.getElementById('loading');
document.getElementById('entry-plan').innerHTML = renderPlanSvg({ variant: 'full' });
card.innerHTML = entryCardHtml();
let screen = 'entry';
let scenarioId = null;
let scene3d = null;

/** Lights the groups of a step on the plan of the plan view (hover, focus or touch of its row). */
const light = (groups) => {
  const drawing = document.getElementById('plan-drawing');
  if (drawing) drawing.innerHTML = renderPlanSvg({ variant: 'full', lit: groups });
};

/** Share of the plan in the plan view: remembered in this browser only (per-viewer convenience, never required). */
let planSplit = PLAN_SPLIT.initial;
try { planSplit = clampSplit(localStorage.getItem(PLAN_SPLIT.storageKey) ?? PLAN_SPLIT.initial); } catch { /* storage blocked */ }

function setSplit(pct, save = false) {
  planSplit = clampSplit(pct);
  planView.style.gridTemplateColumns = splitColumns(planSplit);
  planView.querySelector('[data-plan-split]')?.setAttribute('aria-valuenow', String(planSplit));
  if (save) { try { localStorage.setItem(PLAN_SPLIT.storageKey, String(planSplit)); } catch { /* storage blocked */ } }
}

/** The splitter between the plan and the table: drag with the pointer, arrow keys, double-click back to the start. */
function wireSplit() {
  const bar = planView.querySelector('[data-plan-split]');
  if (!bar) return;
  setSplit(planSplit);
  bar.addEventListener('pointerdown', (e) => {
    e.preventDefault();
    bar.setPointerCapture(e.pointerId);
    bar.classList.add('is-dragging');
    const box = planView.getBoundingClientRect();
    const pad = parseFloat(getComputedStyle(planView).paddingLeft) || 0;
    const move = (ev) => setSplit(splitFromPointer(ev.clientX, box.left + pad, box.width - 2 * pad));
    const up = () => {
      bar.classList.remove('is-dragging');
      bar.removeEventListener('pointermove', move);
      setSplit(planSplit, true);
    };
    bar.addEventListener('pointermove', move);
    bar.addEventListener('pointerup', up, { once: true });
    bar.addEventListener('pointercancel', up, { once: true });
  });
  bar.addEventListener('keydown', (e) => {
    const next = splitForKey(planSplit, e.key);
    if (next === null) return;
    e.preventDefault();
    setSplit(next, true);
  });
  bar.addEventListener('dblclick', () => setSplit(PLAN_SPLIT.initial, true));
}

// Scenario of a scene left for the plan view: the 3D button of the plan view goes back to it where it was.
let resumeId = null;

function renderPlan() {
  const t = scenarioId === 'P4' && scene3d ? scene3d.p4Time() : planOpenTime(scenarioId);
  const resume = resumeId === scenarioId && scene3d;
  planView.innerHTML = renderPlanView(scenarioId, { t, webgl: startEnabled({ webgl }), resume: Boolean(resume) });
  // The step the 3D scene was on: its row highlighted, its parts lit on the plan.
  const at = resume ? scene3d.currentStep() : null;
  const row = at ? planView.querySelector(`tr.step-row[data-step="${CSS.escape(at)}"]`) : null;
  if (row) {
    row.classList.add('is-current');
    row.setAttribute('aria-current', 'step');
    light(row.dataset.groups.split(' ').filter(Boolean));
  }
  for (const row of planView.querySelectorAll('[data-groups]')) {
    const groups = row.dataset.groups.split(' ').filter(Boolean);
    row.addEventListener('mouseenter', () => light(groups));
    row.addEventListener('focus', () => light(groups));
    row.addEventListener('touchstart', () => light(groups), { passive: true });
    row.addEventListener('mouseleave', () => light(planView.querySelector('tr.is-current')?.dataset.groups.split(' ').filter(Boolean) ?? []));
  }
  for (const b of planView.querySelectorAll('button[data-action]')) b.onclick = () => go(b.dataset.action);
  for (const b of planView.querySelectorAll('button[data-audit]')) b.onclick = () => openAudit(b.dataset.audit, b);
  wireSplit();
}

// ---------- 'Audit this run': who's who, step by step links, how to check, JSON download ----------
const auditBox = document.getElementById('audit');
function openAudit(id, opener) {
  const audit = auditOf(id);
  if (!audit || !auditBox?.showModal) return;
  document.getElementById('audit-body').innerHTML = renderAudit(audit);
  auditBox.querySelector('[data-audit-close]').onclick = () => auditBox.close();
  for (const c of auditBox.querySelectorAll('[data-copy]')) {
    c.onclick = async () => {
      try { await navigator.clipboard.writeText(c.dataset.copy); c.textContent = 'Copied'; } catch { c.textContent = 'Select it'; }
      setTimeout(() => { c.textContent = 'Copy'; }, 1500);
    };
  }
  auditBox.querySelector('[data-audit-download]').onclick = () => {
    const url = URL.createObjectURL(new Blob([JSON.stringify(audit.file.data, null, 2)], { type: 'application/json' }));
    const a = document.createElement('a'); a.href = url; a.download = audit.file.name; a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };
  auditBox.onclose = () => opener?.focus();
  auditBox.onclick = (e) => { if (e.target === auditBox) auditBox.close(); }; // a click on the backdrop closes it
  auditBox.showModal();
  auditBox.querySelector('[data-audit-close]').focus();
}

function show(next) {
  screen = next;
  document.body.dataset.screen = next;
  card.hidden = next !== 'entry';
  planView.hidden = next !== 'plan';
  if (next === 'plan') {
    renderPlan();
    planView.scrollTop = 0;
    planView.querySelector('button[data-action="start"]')?.focus();
    planView.querySelector('tr.is-current')?.scrollIntoView({ block: 'nearest' });
  }
  if (next === 'entry') card.querySelector('button.choice')?.focus();
}

async function enterScene() {
  loading.hidden = false;
  loading.classList.remove('done');
  try {
    if (!scene3d) scene3d = await start();
    scene3d.enter(scenarioId, { resume: resumeId === scenarioId });
    resumeId = null;
  } catch (e) {
    // The scene failed: back to the plan view, with the 3D button disabled.
    console.error(e); webgl = false; loading.hidden = true; show('plan');
  }
}

function go(action) {
  const to = nextScreen(screen, action, { webgl });
  if (to === screen) return;
  if (screen === 'scene') {
    resumeId = action === 'planView' ? scenarioId : null;
    scene3d?.leave({ hold: action === 'planView' });
  }
  if (to === 'entry') resumeId = null;
  show(to);
  if (to === 'scene') enterScene();
}

// The title of the chosen scenario under 'Omni-Escrow · the pool project' (top left of the 3D page).
const hudScenario = document.getElementById('hud-scenario');
const choose = (id) => {
  scenarioId = id;
  document.body.dataset.scenario = id;
  if (hudScenario) hudScenario.textContent = SCENARIOS_3D[id]?.choiceLabel ?? '';
  go('choose');
};
for (const b of card.querySelectorAll('button.choice')) b.onclick = () => choose(b.dataset.id);
document.getElementById('change').onclick = () => go('changeScenario');
document.getElementById('plan-view').onclick = () => go('planView');

// ---------- the story and the vault fold to a small tab (remembered in this browser only) ----------
for (const box of document.querySelectorAll('.foldable')) {
  const btn = box.querySelector('.fold');
  const key = `oe.pool3d.fold.${box.id}`;
  const set = (folded, save) => {
    box.classList.toggle('folded', folded);
    btn.setAttribute('aria-expanded', String(!folded));
    btn.textContent = `${btn.dataset.fold} ${folded ? '▸' : '▾'}`;
    if (save) { try { localStorage.setItem(key, folded ? '1' : '0'); } catch { /* storage blocked */ } }
  };
  let start = false;
  try { start = localStorage.getItem(key) === '1'; } catch { /* storage blocked */ }
  set(start, false);
  btn.onclick = () => set(!box.classList.contains('folded'), true);
}

// ---------- the list on the left (stages, or streams and contracts) folds in one go (remembered in this browser) ----------
{
  const btn = document.getElementById('chips-fold');
  const key = 'oe.pool3d.fold.chips';
  const set = (folded, save) => {
    document.body.classList.toggle('chips-folded', folded);
    btn.setAttribute('aria-expanded', String(!folded));
    btn.querySelector('.fold-mark').textContent = folded ? '▸' : '▾';
    if (save) { try { localStorage.setItem(key, folded ? '1' : '0'); } catch { /* storage blocked */ } }
  };
  let start = false;
  try { start = localStorage.getItem(key) === '1'; } catch { /* storage blocked */ }
  set(start, false);
  btn.onclick = () => set(!document.body.classList.contains('chips-folded'), true);
}

// ---------- 3D, only with WebGL ----------
async function start() {
  const { readReplayOptions, startReplay } = await import('./replay.js');
  return startReplay({
    stage: document.getElementById('stage'), narr, left, panel, chips, showProof, usdc, titleOf,
    play: document.getElementById('play'), best: document.getElementById('best'),
    // Plan medallion, scenario switch, sound button, loading screen and the vault box (P4 rewrites it).
    medallion: document.getElementById('medallion'), medalToggle: document.getElementById('medal-toggle'),
    change: document.getElementById('change'), sound: document.getElementById('sound'), loading,
    vault: document.getElementById('vault-body'),
    p4Contracts,
    run: RUN, budget, ingotUnit: budget / 20,
    signRange: idRange(RUN, ' – '),
    lockedRange: idRange(RUN.filter((s) => !s.replaces)).replace('–', ' to '),
    allRange: idRange(RUN).replace('–', ' to '),
    options: readReplayOptions({ search: location.search, matchMedia: (q) => matchMedia(q) }),
  });
}

// Without WebGL the plan view is the whole page: the 3D button stays disabled (startEnabled is false).
if (!hasWebGL()) { webgl = false; document.body.classList.add('no-webgl'); }
show('entry');
// ?scenario=P1|P4 opens the plan view of that scenario directly (no entry card); &view=3d goes on to the scene
// (stays on the plan view without WebGL). ?auto: straight to the replay of the real run (P1), through the plan view.
const route = initialRoute(location.search, { webgl });
if (route.scenarioId) { choose(route.scenarioId); if (route.screen === 'scene') go('start'); }
else if (new URLSearchParams(location.search).has('auto')) { choose('P1'); go('start'); }
