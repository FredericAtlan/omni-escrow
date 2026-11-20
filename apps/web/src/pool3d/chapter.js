// Chapter banner of the 3D (decision of 20/11): at the top of the scene, the steps of the scenario as a frieze of
// numbered dots (done in green, refunded or paused in orange, the step in progress in yellow), and above the story the
// line 'Step 2 of 5 · Excavation'. Pure module (no three, no DOM): replay.js feeds it, node --test reads it.
import { P4 } from '../logic/stream-scenarios.js';

/** The five stages of the pool project (P1), in the order of the plan. */
export const P1_STAGES = Object.freeze(['Deposit', 'Excavation', 'Pool shell & liner', 'Filtration, pump & heating', 'Handover']);

/** Titles of the steps of a scenario, in order. */
export function chapterSteps(scenarioId) {
  return scenarioId === 'P4' ? P4.steps.map((s) => s.title) : [...P1_STAGES];
}

/**
 * @param {string[]} titles the steps, in order
 * @param {number|null} current the step in progress, 1-based (0: P4's deposit, before step 1); null when nothing plays
 * @param {Array<'done'|'warn'|null>} status per step: paid or settled, refunded or paused, or nothing yet
 * @returns {{ label: string, dots: Array<{ n: number, title: string, state: 'done'|'warn'|'now'|'todo' }> }}
 */
export function chapterModel(titles, current, status = []) {
  const dots = titles.map((title, i) => {
    const n = i + 1;
    const st = status[i] ?? null;
    return Object.freeze({ n, title, state: n === current && st !== 'done' ? 'now' : st ?? 'todo' });
  });
  let label = '';
  if (current === 0) label = 'Deposit · the homeowner fills the vault';
  else if (Number.isInteger(current) && current >= 1 && current <= titles.length) label = `Step ${current} of ${titles.length} · ${titles[current - 1]}`;
  else if (titles.length && dots.every((d) => d.state === 'done' || d.state === 'warn')) label = `All ${titles.length} steps done`;
  return Object.freeze({ label, dots: Object.freeze(dots) });
}

const esc = (v) => String(v).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const SAID = Object.freeze({ done: 'done', warn: 'refunded or paused', now: 'in progress', todo: 'to come' });

/** The frieze as list items: a numbered dot per step (a check mark once done), its title and state for screen readers. */
export function chapterHtml(model) {
  return model.dots.map((d) => `<li class="ch-dot is-${d.state}" title="${esc(d.title)}"><span aria-hidden="true">${d.state === 'done' ? '✓' : d.n}</span><span class="sr-only">Step ${d.n}, ${esc(d.title)}: ${SAID[d.state]}</span></li>`).join('');
}

/** P1: the state of each stage from the replayed escrows (a re-locked stage paid after its refund counts as done). */
export function p1StageStatus(run, outcomes) {
  const status = P1_STAGES.map(() => null);
  run.forEach((s, i) => {
    const k = s.replaces ? 3 : P1_STAGES.indexOf(s.stage);
    if (k < 0) return;
    if (outcomes[i] === 'paid') status[k] = 'done';
    else if (outcomes[i] === 'refunded' && status[k] !== 'done') status[k] = 'warn';
  });
  return status;
}

/** P4: the state of each step from the simulation (state 'done', or paused by Reactive). */
export function p4StepStatus(steps = []) {
  return P4.steps.map((p) => {
    const s = steps.find((x) => x.n === p.n);
    return s?.state === 'done' ? 'done' : s?.paused ? 'warn' : null;
  });
}
