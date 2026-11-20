// Entry point of the 3D page (pool-3d.html). Three screens (opening.js): the entry card "How do you build it?" over
// the plan, the plan view (plan-view.js: the SVG plan and the complete list, plain DOM, readable without WebGL) and the
// 3D scene (replay.js) with the plan in a medallion. entry --choose--> plan --start--> scene --planView--> plan;
// "Change scenario" brings back the entry. three.js is loaded only when the scene starts and WebGL is available
// (dynamic import of replay.js); without WebGL, or if the scene fails to start, the page stays on the plan view.
import { approverOfRun, auditOf, fixedAmount, idRange, p4Run, poolBudgetRaw, poolRun } from './run-data.js';
import { entryCardHtml, initialRoute, nextScreen, startEnabled } from './opening.js';
import { clampSplit, PLAN_SPLIT, planOpenTime, renderAudit, renderPlanView, splitColumns, splitForKey, splitFromPointer } from './plan-view.js';
import { renderPlanSvg } from './blueprint.js';
import { SCENARIOS_3D } from './scenarios-3d.js';
import { initialJourney, step as journeyStep } from './journey.js';
import { hudIcon, hudName } from './hud-icons.js';
import { auditHref } from './cockpit-links.js';
import { cockpitHash, panelMode, PANEL_TOGGLE, planRows as panelRows, renderPlanPanel, selectRow } from './plan-panel.js';
import { highlight, PLAN_GROUPS } from './plan-groups.js';
import { contractsPanel, otherSide } from './contracts-panel.js';
import { FROM_3D_TAB } from './cockpit-links.js';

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
// Who signs P4's task approvals, read from the recorded run (run-data.js approverOfRun).
const P4_APPROVER = approverOfRun('P4');
const P4_TX = Object.freeze({
  purchase: 'Purchase', lock: 'Lock', approval: P4_APPROVER.apart ? 'Approval by Who approves' : 'Your approval', release: 'Reactive release', opened: 'Stream opened',
  'checked-in': 'Check-in', accepted: 'Accepted by you', paused: 'Reactive pause', stopped: 'Stopped by you', settled: 'Reactive settlement',
});
const sharedStep = (c) => p4Run.contracts.filter((x) => x.step === c.step).length > 1;
const contractName = (c) => `${c.mode === 'task' ? c.ref : `Stream ${c.ref.replace(/^stream /, '')}`} ${c.stage}${sharedStep(c) ? ` · ${c.trade.toLowerCase()}` : ''}`;
const showContract = (c) => {
  panel.style.display = 'block';
  const links = c.txs.map((x) => (x.url ? `${esc(P4_TX[x.kind] ?? x.kind)}: <a href="${esc(x.url)}" target="_blank" rel="noreferrer">${esc(x.tx.slice(0, 10))}…</a> (${/reactscan/.test(x.url) ? 'Reactscan' : 'Etherscan'})` : '')).filter(Boolean).join('<br>');
  const how = c.mode === 'task' ? `paid per task, on ${P4_APPROVER.apart ? 'approval by Who approves' : 'your approval'}` : 'paid continuously, as a stream';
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
// The browser has WebGL but the 3D did not load (a chunk of three.js lost, memory): the plan view says so and offers to retry.
let loadFailed = false;
// Under prefers-reduced-motion: reduce the flat plan view replaces the 3D (journey.js 'flat-fallback').
const reducedMotion = Boolean(globalThis.matchMedia?.('(prefers-reduced-motion: reduce)').matches);
const flat = () => !webgl || reducedMotion;
// Journey (journey.js): choice → planning (3D from above, right panel open) → animation ⇄ pause → planning.
let journey = initialJourney({ webgl, reducedMotion });
const act = (type, extra = {}) => { journey = journeyStep(journey, { type, ...extra }); return journey; };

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
  planView.innerHTML = renderPlanView(scenarioId, { t, webgl: startEnabled({ webgl }), resume: Boolean(resume), reducedMotion, loadFailed });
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
  // Retry: the page address keeps the scenario and the screen (syncAddress), so a reload loads the 3D again from there.
  const retry = planView.querySelector('button[data-retry-3d]');
  if (retry) retry.onclick = () => location.reload();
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

// ---------- right panel 'Plan': the plan and the complete list; lights the 3D plan and its own plan ----------
const planPanel = document.getElementById('planpanel');
const planPanelBody = document.getElementById('planpanel-body');
const planPanelToggle = document.getElementById('planpanel-toggle');
let selection = null;
let panelOpen = true;
let activeIndex = null;
const setPanelOpen = (open) => {
  panelOpen = open;
  planPanel.classList.toggle('folded', !open);
  planPanelToggle.setAttribute('aria-expanded', String(open));
  planPanelToggle.textContent = open ? PANEL_TOGGLE.open : PANEL_TOGGLE.closed;
};
planPanelToggle.onclick = () => setPanelOpen(!panelOpen);

// While the 3D plays, the panel follows the step in progress: the plan drawing is folded on small screens (unless the
// viewer opened it), and the list scrolls inside the panel so the highlighted step stays in view, below the sticky
// 'Now' line (scroll-margin in pool-3d.html). The panel only: the page itself never scrolls.
let planFoldOpen = null;
const smallScreen = () => globalThis.matchMedia?.('(max-width: 760px), (max-height: 720px)').matches ?? false;
function followStep() {
  const fold = planPanelBody.querySelector('[data-plan-fold]');
  if (fold) {
    fold.open = planFoldOpen ?? !smallScreen();
    fold.addEventListener('toggle', () => { planFoldOpen = fold.open; });
  }
  const row = planPanelBody.querySelector('.pp-row.is-active');
  if (!row) return;
  const top = row.getBoundingClientRect().top - planPanel.getBoundingClientRect().top + planPanel.scrollTop;
  const margin = (planPanel.querySelector('.pp-head')?.offsetHeight ?? 0) + (planPanelBody.querySelector('[data-pp-now]')?.offsetHeight ?? 0) + 8;
  const want = Math.max(0, top - margin);
  if (want < planPanel.scrollTop || top + row.offsetHeight > planPanel.scrollTop + planPanel.clientHeight) planPanel.scrollTop = want;
}

function renderPanel() {
  if (!scenarioId) return;
  const mode = panelMode(journey, activeIndex);
  planPanel.hidden = !mode.open;
  if (!mode.open) return;
  const t = scenarioId === 'P4' && scene3d ? scene3d.p4Time() : planOpenTime(scenarioId);
  planPanelBody.innerHTML = renderPlanPanel(scenarioId, { t, selection, mode });
  planPanel.classList.toggle('read-only', mode.readOnly);
  for (const b of planPanelBody.querySelectorAll('button[data-audit]')) b.onclick = () => openAudit(b.dataset.audit, b);
  if (mode.readOnly) { followStep(); return; }
  const rows = panelRows(scenarioId, { t });
  for (const li of planPanelBody.querySelectorAll('.pp-row')) {
    const row = rows.find((r) => r.kind === li.dataset.kind && String(r.index) === li.dataset.index);
    // Hovering a row only previews it on the plans; the selection (click, Enter, Space) stays until another click, and
    // leaving the row lights the selection again (a hover never replaces what was chosen).
    const light = (sel) => {
      const lit = highlight(sel, [...PLAN_GROUPS]).lit;
      scene3d?.highlight(lit);
      const svg = planPanelBody.querySelector('[data-plan-svg]');
      if (svg) svg.innerHTML = renderPlanSvg({ variant: 'full', lit });
    };
    li.querySelector('button.pp-pick')?.addEventListener('click', () => {
      selection = selectRow(panelMode(journey, activeIndex), selection, row);
      light(selection);
      renderPanel();
    });
    li.addEventListener('mouseenter', () => light(selectRow(panelMode(journey, activeIndex), null, row)));
    li.addEventListener('mouseleave', () => light(selection));
  }
  // Replay / Start: the click is the user gesture that lets the party music start later (sound.js).
  planPanelBody.querySelector('[data-cta="replay"]')?.addEventListener('click', () => { scene3d?.gesture(); go('start'); });
}

// ---------- the bridge to the cockpit and the address of this page ----------
// 'Back to the cockpit' opens the chosen scenario in the cockpit: its Real run when recorded (never a simulation),
// on the step the 3D is showing; without a scenario, the cockpit home. The page address keeps the scenario and the
// 3D screen (?scenario=P4&view=3d, read back by entry-route.js initialRoute), so a reload or a shared link reopens it.
const backLink = document.querySelector('a.back');
// 'Audit this run in the cockpit' in the top bar (20/11, same words as the end card): the cockpit's audit of the same run, on the step shown.
const hudAudit = document.getElementById('hud-audit');
function syncBridge() {
  if (backLink) backLink.href = `./index.html${scenarioId ? cockpitHash(scenarioId, { step: activeIndex }) : '#/'}`;
  if (hudAudit) {
    hudAudit.hidden = !scenarioId || screen === 'entry';
    if (scenarioId) hudAudit.href = auditHref(scenarioId, activeIndex);
  }
}

// Top bar in icons (hud-icons.js): each button keeps its words (accessible name, tooltip) and shows the icon of its
// current label; repainted whenever the replay or the sound changes a label.
function paintHud() {
  for (const id of ['play', 'pause', 'best', 'sound']) {
    const b = document.getElementById(id);
    if (!b) continue;
    const label = b.textContent.trim();
    const icon = hudIcon(id, label);
    if (b.dataset.icon !== icon) b.dataset.icon = icon;
    const name = hudName(label);
    if (b.getAttribute('aria-label') !== name) b.setAttribute('aria-label', name);
    if (id !== 'best' && id !== 'sound' && b.title !== name) b.title = name;
  }
}
{
  const watch = new MutationObserver(paintHud);
  for (const id of ['play', 'pause', 'sound']) {
    const b = document.getElementById(id);
    if (b) watch.observe(b, { childList: true, characterData: true, subtree: true });
  }
  paintHud();
}
function syncAddress() {
  try {
    const q = new URLSearchParams(location.search);
    q.delete('auto');
    if (scenarioId && screen !== 'entry') q.set('scenario', scenarioId); else q.delete('scenario');
    if (scenarioId && screen === 'scene') q.set('view', '3d'); else q.delete('view');
    const search = q.toString();
    const next = `${location.pathname}${search ? `?${search}` : ''}${location.hash}`;
    if (next !== `${location.pathname}${location.search}${location.hash}`) history.replaceState(null, '', next);
  } catch { /* history blocked (sandboxed preview): the page works without it */ }
  syncBridge();
}

// While the 3D plays, the read-only list follows the step in progress (and the bridge to the cockpit follows it too).
setInterval(() => {
  if (journey.screen !== 'animation' || !scene3d) return;
  const i = scene3d.stepIndex();
  if (i === activeIndex) return;
  activeIndex = i;
  renderPanel();
  syncBridge();
}, 400);

// ---------- left panel 'Contracts': small, folds to a tab, docks left or right, folded by default while it plays ----------
let contractsChoice = {};
const contractsTab = document.getElementById('chips-fold');
const contractsSide = document.getElementById('contracts-side');
function applyContracts() {
  const c = contractsPanel(journey, contractsChoice);
  document.body.classList.toggle('chips-folded', c.collapsed);
  document.body.classList.toggle('contracts-right', c.side === 'right');
  contractsTab.setAttribute('aria-expanded', String(!c.collapsed));
  contractsTab.querySelector('.fold-mark').textContent = c.collapsed ? '▸' : '▾';
  contractsTab.title = c.tabLabel;
}
contractsSide.onclick = () => { contractsChoice = { ...contractsChoice, side: otherSide(contractsPanel(journey, contractsChoice).side) }; applyContracts(); };

function show(next) {
  screen = next;
  // The 3D planning: the scene from above, the right panel open; the flat plan view only as the fallback.
  const planning3d = next === 'plan' && !flat();
  document.body.dataset.screen = planning3d ? 'scene' : next;
  document.body.dataset.journey = journey.screen;
  card.hidden = next !== 'entry';
  planView.hidden = next !== 'plan' || planning3d;
  planPanel.hidden = !(planning3d || next === 'scene');
  if (next !== 'scene') activeIndex = null;
  applyContracts();
  if (planning3d) {
    setPanelOpen(true);
    renderPanel();
    enterPlanning();
    return;
  }
  // While the 3D plays, the Plan panel starts folded (20/11): the story at the bottom is what to follow.
  if (next === 'scene') { setPanelOpen(false); renderPanel(); }
  if (next === 'plan') {
    renderPlan();
    planView.scrollTop = 0;
    planView.querySelector('button[data-action="start"]')?.focus();
    planView.querySelector('tr.is-current')?.scrollIntoView({ block: 'nearest' });
  }
  if (next === 'entry') card.querySelector('button.choice')?.focus();
}

/** Planning in 3D: three.js is loaded, the camera goes straight above the grey plan on the lawn, nothing plays. */
async function enterPlanning() {
  loading.hidden = false;
  loading.classList.remove('done');
  try {
    if (!scene3d) scene3d = await sceneOnce();
    if (journey.screen !== 'planning') return; // ?auto or view=3d went on to the animation meanwhile
    scene3d.plan(scenarioId, { resume: resumeId === scenarioId });
    scene3d.highlight(highlight(selection, [...PLAN_GROUPS]).lit);
  } catch (e) {
    console.error(e); webgl = false; loadFailed = true; loading.hidden = true; show('plan');
  }
}

// One scene for the page, even when the planning and the animation ask for it at once.
let starting = null;
const sceneOnce = () => (starting ??= start());

async function enterScene() {
  loading.hidden = false;
  loading.classList.remove('done');
  try {
    if (!scene3d) scene3d = await sceneOnce();
    scene3d.enter(scenarioId, { resume: resumeId === scenarioId });
    resumeId = null;
    syncPause();
  } catch (e) {
    // The scene failed: back to the plan view, with the 3D button disabled.
    console.error(e); webgl = false; loadFailed = true; loading.hidden = true; show('plan');
  }
}

const JOURNEY_OF = Object.freeze({ choose: 'choose', start: 'start', planView: 'backToPlanning', changeScenario: 'changeScenario' });
function go(action) {
  const to = nextScreen(screen, action, { webgl: webgl && !reducedMotion });
  if (to === screen) return;
  act(JOURNEY_OF[action], { scenario: scenarioId });
  if (to === 'scene') selection = null;
  if (screen === 'scene') {
    resumeId = action === 'planView' ? scenarioId : null;
    scene3d?.leave({ hold: action === 'planView' });
  }
  if (to === 'entry') resumeId = null;
  show(to);
  syncAddress();
  syncPause();
  if (to === 'scene') enterScene();
}

// The title of the chosen scenario under 'Omni-Escrow · the pool project' (top left of the 3D page).
const hudScenario = document.getElementById('hud-scenario');
const choose = (id) => {
  scenarioId = id;
  document.body.dataset.scenario = id;
  if (hudScenario) hudScenario.textContent = SCENARIOS_3D[id]?.choiceLabel ?? '';
  // The narration of the chosen project before Play (the page starts with the pool's text).
  if (SCENARIOS_3D[id]?.idleText) narr.textContent = SCENARIOS_3D[id].idleText;
  go('choose');
};
for (const b of card.querySelectorAll('button.choice')) b.onclick = () => choose(b.dataset.id);
document.getElementById('change').onclick = () => go('changeScenario');
document.getElementById('plan-view').onclick = () => go('planView');
// Pause / resume of the animation (journey.js pause ⇄ resume). One setter for the label, aria-pressed and the journey,
// read from the scene itself: the P4 Play button of the HUD, leaving for the planning and coming back all change the
// state of the scene, and the Pause button follows instead of keeping its old label.
const pauseBtn = document.getElementById('pause');
function syncPause() {
  // A function declaration: go() may call it before this line has run (an address that opens the animation).
  const btn = document.getElementById('pause');
  if (!btn) return;
  const paused = journey.screen === 'animation' && Boolean(scene3d?.isHeld());
  if (journey.screen === 'animation' && paused !== journey.paused) act(paused ? 'pause' : 'resume');
  btn.textContent = paused ? '▶ Resume' : '❚❚ Pause';
  btn.setAttribute('aria-pressed', String(paused));
}
pauseBtn.onclick = () => {
  if (journey.screen !== 'animation' || !scene3d) return;
  scene3d.togglePause();
  syncPause();
};
document.getElementById('play')?.addEventListener('click', () => queueMicrotask(syncPause));
// On the plan, ▶ of the top bar starts the animation, like 'Replay the real run in 3D' of the Plan panel (20/11).
document.addEventListener('click', (e) => {
  if (journey.screen !== 'planning' || !e.target.closest?.('#play')) return;
  e.stopImmediatePropagation(); e.preventDefault();
  scene3d?.gesture(); go('start');
}, true);
// 'Audit the real run' (right panel, plan view): the cockpit's audit opens in its own tab, named so that the audit
// offers 'Back to the 3D' (it closes that tab). The 3D pauses first and stays where it was, step and camera included.
document.addEventListener('click', (e) => {
  const a = e.target.closest?.('a.audit-open');
  if (!a || e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
  e.preventDefault();
  if (journey.screen === 'animation' && pauseBtn.getAttribute('aria-pressed') !== 'true') pauseBtn.click();
  window.open(a.href, FROM_3D_TAB);
});
// A first click anywhere in the page is the gesture that lets the party music start (?auto opens without a click).
addEventListener('pointerdown', () => scene3d?.gesture(), { passive: true });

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

// ---------- the list on the left (stages, or streams and contracts) folds in one go (for this visit) ----------
{
  const btn = document.getElementById('chips-fold');
  const set = (folded, save) => {
    document.body.classList.toggle('chips-folded', folded);
    btn.setAttribute('aria-expanded', String(!folded));
    btn.querySelector('.fold-mark').textContent = folded ? '▸' : '▾';
  };
  // A click of the viewer wins over the default of contracts-panel.js (folded while the 3D plays, open in the
  // planning) for the rest of the visit; a new visit starts from the default again.
  applyContracts();
  btn.onclick = () => {
    const folded = !document.body.classList.contains('chips-folded');
    contractsChoice = { ...contractsChoice, collapsed: folded };
    set(folded, true);
    applyContracts();
  };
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
// ?scenario=P1|P4 opens the plan view of that scenario directly (no entry card), &view=3d too
// (stays on the plan view without WebGL). ?auto: straight to the replay of the real run (P1), through the plan view.
const route = initialRoute(location.search, { webgl });
// 20/11: a scenario in the address (even &view=3d) opens on its plan; Play starts the animation.
if (route.scenarioId) choose(route.scenarioId);
else if (new URLSearchParams(location.search).has('auto')) { choose('P1'); go('start'); }
