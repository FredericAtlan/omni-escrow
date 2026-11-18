// Technical plan of the pool, seen from above: pure declaration (no three, no DOM), importable by node --test. Every
// element of the plan belongs to one of eight groups; the step in progress lights its groups in colour. Who does each
// group and how it is paid depends on the scenario: P1 'I pay each trade when its step is done', P4 'I buy the kit and hire the
// trades'. Element positions live in blueprint.js; this module only says what each element is.
import { P4 } from '../logic/stream-scenarios.js';
import { modeLabel } from '../logic/stream-sim.js';

export const PLAN_GROUPS = Object.freeze(['excavation', 'shell', 'plumbing', 'electrical', 'liner', 'plant-room', 'heating', 'garden']);

/** Colour of each group once lit (the plan is grey otherwise). Warm palette. */
export const GROUP_COLORS = Object.freeze({
  excavation: '#c7814a', shell: '#d9c7a3', plumbing: '#3b8fd9', electrical: '#f2b632',
  liner: '#3fb7c9', 'plant-room': '#8e6fc9', heating: '#e0603a', garden: '#6aa84f',
});

/** Display name of each group. */
export const GROUP_LABELS = Object.freeze({
  excavation: 'Excavation', shell: 'Pool shell', plumbing: 'Plumbing', electrical: 'Electrical', liner: 'Liner',
  'plant-room': 'Plant room', heating: 'Heating', garden: 'Garden',
});

/** Who does the work of a group, and how it is paid, per scenario. */
const P1_ROLES = Object.freeze({
  excavation: { who: 'Excavation crew', howPaid: 'One escrow, paid when you approve the step' },
  shell: { who: 'Pool builder', howPaid: 'One escrow, paid when you approve the step' },
  liner: { who: 'Pool builder', howPaid: 'One escrow, paid when you approve the step' },
  plumbing: { who: 'Heating installer', howPaid: 'One escrow, refunded by the Reactive cron if the deadline passes' },
  electrical: { who: 'Heating installer', howPaid: 'One escrow, refunded by the Reactive cron if the deadline passes' },
  'plant-room': { who: 'Heating installer', howPaid: 'One escrow, refunded by the Reactive cron if the deadline passes' },
  heating: { who: 'Heating installer', howPaid: 'One escrow, refunded by the Reactive cron if the deadline passes' },
  garden: { who: 'Pool builder', howPaid: 'Deposit and handover escrows, paid on approval' },
});

function p4Roles() {
  const roles = {};
  for (const step of P4.steps) {
    for (const g of step.groups) {
      if (roles[g]) continue;
      const how = step.mode === 'by-the-day'
        ? `${modeLabel(step.mode)}: a stream that Reactive pauses without a check-in`
        : `${modeLabel(step.mode)}: paid once the task is approved`;
      roles[g] = { who: step.artisan, howPaid: how };
    }
  }
  return Object.freeze(roles);
}
const P4_ROLES = p4Roles();
const ROLES = Object.freeze({ P1: P1_ROLES, P4: P4_ROLES });

const el = (id, group, label) => Object.freeze({ id, group, label, who: P1_ROLES[group].who, howPaid: P1_ROLES[group].howPaid });

/** Elements of the plan: id, group, label, who does it and how it is paid (in P1; elementInfo gives P4). */
export const PLAN_ELEMENTS = Object.freeze([
  el('dig', 'excavation', 'Dig (pool hole)'),
  el('setting-out', 'excavation', 'Setting-out lines'),
  el('dimensions', 'excavation', 'Dimensions 8 x 4 m'),
  el('basin', 'shell', 'Pool basin 8 x 4 m'),
  el('steps', 'shell', 'Pool steps'),
  el('liner', 'liner', 'Liner'),
  el('coping', 'liner', 'Coping'),
  el('skimmers', 'plumbing', 'Skimmers'),
  el('returns', 'plumbing', 'Return jets'),
  el('pipes', 'plumbing', 'Pipes'),
  el('power-line', 'electrical', 'Power line'),
  el('switchboard', 'electrical', 'Switchboard'),
  el('plant-room', 'plant-room', 'Plant room'),
  el('pump', 'plant-room', 'Pump'),
  el('filter', 'plant-room', 'Sand filter'),
  el('heat-pump', 'heating', 'Heat pump'),
  el('heat-pipes', 'heating', 'Heating loop'),
  el('house', 'garden', 'House'),
  el('terrace', 'garden', 'Terrace'),
  el('deck', 'garden', 'Pool deck'),
  el('beds', 'garden', 'Flower beds'),
  el('hedge', 'garden', 'Hedge'),
  el('lawn', 'garden', 'Lawn'),
]);

/** Steps of P1 (imposed labels) and the groups each one lights. */
export const P1_STEP_GROUPS = Object.freeze({
  Deposit: Object.freeze(['excavation', 'garden']),
  Excavation: Object.freeze(['excavation']),
  'Pool shell & liner': Object.freeze(['shell', 'liner']),
  'Filtration, pump & heating': Object.freeze(['plumbing', 'electrical', 'plant-room', 'heating']),
  Handover: Object.freeze(['garden', 'liner']),
});

/** Steps of P4 (config/stream-scenarios.json) and the groups each one lights. */
export const P4_STEP_GROUPS = Object.freeze(Object.fromEntries(P4.steps.map((s) => [s.id, Object.freeze([...s.groups])])));

/** The five steps of P1, in order. */
export const P1_STEPS = Object.freeze(Object.keys(P1_STEP_GROUPS));

/**
 * Groups lit by a step. A number is the index of the step (0-based) in its scenario. P1 steps are also named by their
 * label ('Excavation', …) and the re-locked heating escrow by 'Heating · new installer'; P4 steps by their id or their
 * title. Throws on an unknown step.
 */
export function groupsForStep(scenarioId, stepId) {
  if (scenarioId === 'P1') {
    if (Number.isInteger(stepId) && P1_STEPS[stepId]) return P1_STEP_GROUPS[P1_STEPS[stepId]];
    const key = stepId === 'Heating · new installer' ? 'Filtration, pump & heating' : stepId;
    if (Object.prototype.hasOwnProperty.call(P1_STEP_GROUPS, key)) return P1_STEP_GROUPS[key];
  } else if (scenarioId === 'P4') {
    if (Number.isInteger(stepId) && P4.steps[stepId]) return P4_STEP_GROUPS[P4.steps[stepId].id];
    if (Object.prototype.hasOwnProperty.call(P4_STEP_GROUPS, stepId)) return P4_STEP_GROUPS[stepId];
    const byTitle = P4.steps.find((s) => s.title === stepId);
    if (byTitle) return P4_STEP_GROUPS[byTitle.id];
  }
  throw new Error(`unknown step ${stepId} of ${scenarioId}`);
}

/** Groups of a trade in a scenario: every group of its steps. */
export function groupsForArtisan(scenarioId, name) {
  if (scenarioId === 'P4') {
    const inc = P4.incident;
    const own = P4.steps.filter((s) => s.artisan === name || (inc && name === inc.replacementLabel && s.n === inc.step));
    return Object.freeze([...new Set(own.flatMap((s) => s.groups))]);
  }
  return Object.freeze([...new Set(Object.entries(P1_ROLES).filter(([, r]) => r.who === name).map(([g]) => g))]);
}

/**
 * Groups a selection lights: { kind, index, scenario?, groups?, name? }. Explicit groups win; otherwise a step by its
 * number (1-based), a material by its step, a trade (kind 'trade') by its name. null → nothing.
 */
export function groupsOfSelection(selection) {
  if (!selection) return [];
  if (Array.isArray(selection.groups)) return selection.groups;
  const sc = selection.scenario ?? 'P1';
  if (selection.kind === 'step' && selection.index > 0) return groupsForStep(sc, selection.index - 1);
  if (selection.kind === 'material' && sc === 'P4') {
    const m = P4.materials[selection.index - 1];
    return m ? groupsForStep('P4', m.step - 1) : [];
  }
  if (selection.kind === 'trade') return groupsForArtisan(sc, selection.name);
  return [];
}

/**
 * Lit and grey groups for a selection: lit and gray partition allGroups; no selection → everything grey. The 3D plan
 * (blueprint.setLit) and the plan of the panel (renderPlanSvg lit) both take `lit`, so they show the same set.
 */
export function highlight(selection, allGroups = PLAN_GROUPS) {
  const on = new Set(groupsOfSelection(selection));
  const lit = allGroups.filter((g) => on.has(g));
  const gray = allGroups.filter((g) => !on.has(g));
  return Object.freeze({ lit: Object.freeze(lit), gray: Object.freeze(gray) });
}

/** Label, who does it and how it is paid, for an element of the plan, in a scenario (P1 by default). */
export function elementInfo(id, scenarioId = 'P1') {
  const e = PLAN_ELEMENTS.find((x) => x.id === id);
  if (!e) throw new Error(`unknown plan element ${id}`);
  const role = ROLES[scenarioId]?.[e.group] ?? P1_ROLES[e.group];
  return Object.freeze({ label: e.label, group: e.group, groupLabel: GROUP_LABELS[e.group], who: role.who, howPaid: role.howPaid });
}
