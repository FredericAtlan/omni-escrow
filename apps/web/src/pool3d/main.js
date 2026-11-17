// Entry point of the 3D page (pool-3d.html). Three screens (opening.js): the entry card "How do you build it?" over
// the plan, the plan view (plan-view.js: the SVG plan and the complete list, plain DOM, readable without WebGL) and the
// 3D scene (replay.js) with the plan in a medallion. entry --choose--> plan --start--> scene --planView--> plan;
// "Change scenario" brings back the entry. three.js is loaded only when the scene starts and WebGL is available
// (dynamic import of replay.js); without WebGL, or if the scene fails to start, the page stays on the plan view.
import { fixedAmount, idRange, poolBudgetRaw, poolRun } from './run-data.js';
import { entryCardHtml, initialRoute, nextScreen, startEnabled } from './opening.js';
import { planOpenTime, renderPlanView } from './plan-view.js';
import { renderPlanSvg } from './blueprint.js';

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

function renderPlan() {
  const t = scenarioId === 'P4' && scene3d ? scene3d.p4Time() : planOpenTime(scenarioId);
  planView.innerHTML = renderPlanView(scenarioId, { t, webgl: startEnabled({ webgl }) });
  for (const row of planView.querySelectorAll('[data-groups]')) {
    const groups = row.dataset.groups.split(' ').filter(Boolean);
    row.addEventListener('mouseenter', () => light(groups));
    row.addEventListener('focus', () => light(groups));
    row.addEventListener('touchstart', () => light(groups), { passive: true });
    row.addEventListener('mouseleave', () => light([]));
  }
  for (const b of planView.querySelectorAll('button[data-action]')) b.onclick = () => go(b.dataset.action);
}

function show(next) {
  screen = next;
  document.body.dataset.screen = next;
  card.hidden = next !== 'entry';
  planView.hidden = next !== 'plan';
  if (next === 'plan') { renderPlan(); planView.scrollTop = 0; planView.querySelector('button[data-action="start"]')?.focus(); }
  if (next === 'entry') card.querySelector('button.choice')?.focus();
}

async function enterScene() {
  loading.hidden = false;
  loading.classList.remove('done');
  try {
    if (!scene3d) scene3d = await start();
    scene3d.enter(scenarioId);
  } catch (e) {
    // The scene failed: back to the plan view, with the 3D button disabled.
    console.error(e); webgl = false; loading.hidden = true; show('plan');
  }
}

function go(action) {
  const to = nextScreen(screen, action, { webgl });
  if (to === screen) return;
  if (screen === 'scene') scene3d?.leave();
  show(to);
  if (to === 'scene') enterScene();
}

const choose = (id) => { scenarioId = id; document.body.dataset.scenario = id; go('choose'); };
for (const b of card.querySelectorAll('button.choice')) b.onclick = () => choose(b.dataset.id);
document.getElementById('change').onclick = () => go('changeScenario');
document.getElementById('plan-view').onclick = () => go('planView');

// ---------- 3D, only with WebGL ----------
async function start() {
  const { readReplayOptions, startReplay } = await import('./replay.js');
  return startReplay({
    stage: document.getElementById('stage'), narr, left, panel, chips, showProof, usdc, titleOf,
    play: document.getElementById('play'), best: document.getElementById('best'),
    // Plan medallion, scenario switch, sound button, loading screen and the vault box (P4 rewrites it).
    medallion: document.getElementById('medallion'), medalToggle: document.getElementById('medal-toggle'),
    change: document.getElementById('change'), sound: document.getElementById('sound'), loading,
    vault: document.querySelector('.vault'),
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
