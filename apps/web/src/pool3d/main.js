// Entry point of the 3D page (pool-3d.html): the 2D view (a table of the six escrows with stage, trade, amount,
// outcome and proofs, plain DOM, readable without WebGL), the stage chips and the proof panel, the 2D / 3D toggle, then
// the 3D replay. three.js is loaded only when WebGL is available (dynamic import of replay.js); without WebGL, or if the
// scene fails to start, the page stays on the 2D view.
import { fixedAmount, idRange, poolBudgetRaw, poolRun } from './run-data.js';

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

// ---------- 2D view and stage chips (plain DOM, readable without WebGL) ----------
document.getElementById('rows').innerHTML = RUN.map((s) => `<tr><td>${nameOf(s)}</td><td>${esc(s.trade)}</td><td>${usdc(s.amount)}</td><td>${tagOf(s)}</td><td>${proofs(s)}</td></tr>`).join('');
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
const toggle = document.getElementById('toggle');
const setFlat = (on) => { document.body.classList.toggle('flat', on); toggle.setAttribute('aria-pressed', String(on)); toggle.textContent = on ? '3D view' : '2D view'; };
toggle.onclick = () => setFlat(!document.body.classList.contains('flat'));

// ---------- 3D, only with WebGL ----------
function hasWebGL() {
  try {
    const probe = document.createElement('canvas');
    return Boolean(probe.getContext('webgl2') || probe.getContext('webgl'));
  } catch {
    return false;
  }
}

async function start() {
  const { readReplayOptions, startReplay } = await import('./replay.js');
  await startReplay({
    stage: document.getElementById('stage'), narr, left, panel, chips, showProof, usdc, titleOf,
    play: document.getElementById('play'), best: document.getElementById('best'),
    run: RUN, budget, ingotUnit: budget / 20,
    signRange: idRange(RUN, ' – '),
    lockedRange: idRange(RUN.filter((s) => !s.replaces)).replace('–', ' to '),
    allRange: idRange(RUN).replace('–', ' to '),
    options: readReplayOptions({ search: location.search, matchMedia: (q) => matchMedia(q) }),
  });
}

if (!hasWebGL()) { setFlat(true); toggle.disabled = true; }
else start().catch((e) => { console.error(e); setFlat(true); });
