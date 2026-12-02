// 'Your wallet' on P1: the pool plan as a preset of the 'Plan your own' form (logic/plan-builder.js).
// Five steps with the imposed labels, 0.30 / 0.20 / 0.25 / 0.15 / 0.10 test USDC (total 1.00, the cap of the wallet
// scenarios), and a short deadline for the heating step so the visitor sees the Reactive CRON refund it. The trades
// and the approver are the visitor's own address, given at run time (never written in the code); without a wallet
// they stay empty. Nothing is sent from here: the form still needs the click on 'Lock the plan'.
import { DEFAULT_DEADLINE_MINUTES } from './plan-builder.js';
import { t } from '../copy/en.js';

/**
 * Deadline of the heating step, in minutes after the lock. Assumption, adjustable by the homeowner of the demo: the
 * real CRON period and fallback delay are not a verified fact here.
 */
export const POOL_SHORT_DEADLINE_MINUTES = 15;
/** Deadline of the other steps, in minutes after the lock. */
export const POOL_DEADLINE_MINUTES = DEFAULT_DEADLINE_MINUTES;

export const POOL_PRESET = Object.freeze({
  scenarioId: 'P1',
  nameKey: 'plan.P1.name',
  steps: Object.freeze([
    Object.freeze({ label: 'Deposit', amount: '0.30', artisan: 'Pool builder' }),
    Object.freeze({ label: 'Excavation', amount: '0.20', artisan: 'Excavation crew' }),
    Object.freeze({ label: 'Pool shell & liner', amount: '0.25', artisan: 'Pool builder' }),
    Object.freeze({ label: 'Filtration, pump & heating', amount: '0.15', artisan: 'Heating installer', shortDeadline: true }),
    Object.freeze({ label: 'Handover', amount: '0.10', artisan: 'Pool builder' }),
  ]),
});

/** Presets by scenario id (the form route names one: #/plan/new?preset=P1). */
export const PRESETS = Object.freeze({ P1: POOL_PRESET });

/**
 * Scenario of a plan from its step labels (the tracking address keeps only labels and escrow ids): 'P1' when they are
 * the pool preset's, in order; null otherwise (a plan of the visitor's own).
 */
export function presetIdOfLabels(labels) {
  const list = Array.isArray(labels) ? labels.map((l) => String(l ?? '').trim()) : [];
  for (const [id, preset] of Object.entries(PRESETS)) {
    if (list.length === preset.steps.length && preset.steps.every((s, i) => s.label === list[i])) return id;
  }
  return null;
}

/** Preset of a scenario id, or null. */
export function presetById(id) {
  return Object.prototype.hasOwnProperty.call(PRESETS, String(id)) ? PRESETS[String(id)] : null;
}

/**
 * Initial state of the form from a preset. The visitor plays the homeowner and every trade with test tokens:
 * selfTest marks that on purpose, so the interface guard TRADE_IS_APPROVER (logic/plan-builder.js) lets this preset
 * through; any other plan keeps the guard. Who approves is left empty: the deployed contract refuses the wallet that
 * locks (SignerIsPayer), so the visitor names another wallet (a second account of theirs).
 * @param {object} preset POOL_PRESET
 * @param {{ visitorAddress?: string|null, now?: number }} [options]
 */
export function presetToForm(preset, { visitorAddress = null, now = null } = {}) {
  const me = typeof visitorAddress === 'string' ? visitorAddress : '';
  return Object.freeze({
    name: t(preset.nameKey),
    // The homeowner approves from this tab by default (logic/plan-approver.js); a trusted third party is an option.
    approval: 'self',
    approver: '',
    selfTest: true,
    preset: preset.scenarioId,
    createdAt: Number.isFinite(now) ? Math.floor(now) : null,
    steps: Object.freeze(preset.steps.map((s) => Object.freeze({
      label: s.label,
      amount: s.amount,
      deadlineMinutes: s.shortDeadline ? POOL_SHORT_DEADLINE_MINUTES : POOL_DEADLINE_MINUTES,
      trade: me,
      artisan: s.artisan,
    }))),
  });
}
