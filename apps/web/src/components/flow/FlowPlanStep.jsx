import { useState } from 'react';
import './flow-plan.css';
import { t } from '../../copy/en.js';
import { validateSignedPlan } from '../../logic/signed-plan.js';
import { maxStepsFor, maxTranchesFor } from '../../logic/signed-plan-ladder.js';

const EXAMPLE_AMOUNT = '0.20';
const EXAMPLE_PLANNED = 3;
const EXAMPLE_FINAL = 10;
const EXAMPLE_TRANCHES = 2;
const EXAMPLE_PERCENT = 5;
const EXAMPLE_EVERY = 2;
// Shown in the placeholders and used in the summary of the Advanced fold while a penalty field is still empty.
const DEFAULT_PERCENT = 5;
const DEFAULT_EVERY = 2;
const NEW_STEP = { label: '', amount: '', plannedMinutes: 30, finalMinutes: 60 };
const AMOUNT_CODES = new Set(['INVALID_AMOUNT', 'ZERO_AMOUNT', 'TOO_MANY_DECIMALS', 'PART_BELOW_MINIMUM']);
const PENALTY_CODES = new Set(['INVALID_PENALTY', 'PENALTY_OVER_HALF']);

/** '1 step', '3 steps': the plural is chosen by copy key, never by adding an s (kind: 'steps' or 'parts'). */
const count = (kind, n) => t(`signed.flowplan.limit.${kind}.${n === 1 ? 'one' : 'many'}`, { n });

/** Field key of a validator error (name, penalty, step.N.part), or null for a plan-wide or address error. */
function fieldOf(error, plan) {
  const { field, index, code } = error;
  if (field === 'name') return 'name';
  if (field === 'penalty' && PENALTY_CODES.has(code)) return 'penalty';
  if (field === 'steps' && index !== undefined) {
    if (code === 'EMPTY_LABEL' || code === 'LABEL_TOO_LONG') return `step.${index}.label`;
    if (AMOUNT_CODES.has(code)) return `step.${index}.amount`;
    if (code === 'FINAL_BEFORE_LAST_TRANCHE') return `step.${index}.finalMinutes`;
    if (code === 'INVALID_DATES') {
      const planned = plan.steps[index].plannedMinutes;
      return planned === '' || planned < 2 ? `step.${index}.plannedMinutes` : `step.${index}.finalMinutes`;
    }
  }
  return null;
}

/** The plan as the validator reads it: a blank number counts as 0, which the rules refuse. */
function forValidation(plan) {
  const zero = (v) => (v === '' ? 0 : v);
  return {
    ...plan,
    steps: plan.steps.map((s) => ({ ...s, plannedMinutes: zero(s.plannedMinutes), finalMinutes: zero(s.finalMinutes) })),
    penalty: { ...plan.penalty, percent: zero(plan.penalty.percent), everyMinutes: zero(plan.penalty.everyMinutes) },
  };
}

const fieldId = (key) => `signed-flowplan-${key.replace(/\./g, '-')}`;
const describedBy = (...ids) => ids.filter(Boolean).join(' ') || undefined;
/** Attributes of an input: its id, its error state, and the ids of its hint and error. */
const inputAttrs = (id, message, hintId) => ({
  id,
  'aria-invalid': message ? 'true' : undefined,
  'aria-describedby': describedBy(hintId, message ? `${id}-error` : null),
});

function Field({ id, label, message, children }) {
  return (
    <div className={`signed-flowplan-field${message ? ' is-error' : ''}`}>
      <label className="signed-flowplan-label" htmlFor={id}>{label}</label>
      {children}
      {message && <p className="signed-flowplan-error" id={`${id}-error`}>{message}</p>}
    </div>
  );
}

/**
 * Step 1 of the flow: the project name, one or more steps, and the penalty ladder behind the Advanced fold.
 * Controlled: it keeps no plan of its own; every change goes to onChange as a new object. Errors show under a field
 * once it has been left, or for every field when showErrors is set. Addresses belong to step 2 and are not checked here.
 */
export default function FlowPlanStep({ plan, onChange, decimals, symbol, showErrors = false, onHelp }) {
  const [touched, setTouched] = useState(() => new Set());
  const steps = plan.steps;
  const tranches = plan.penalty.tranches;

  const result = validateSignedPlan(forValidation(plan), { decimals });
  const errors = result.errors.map((e) => ({ ...e, key: fieldOf(e, plan) })).filter((e) => e.key !== null || e.field === 'steps');
  const isShown = (key) => showErrors || touched.has(key);
  const messageFor = (key) => {
    const found = errors.find((e) => e.key === key);
    return found && isShown(key) ? t(`signed.form.error.${found.code}`) : null;
  };
  const planWide = (showErrors || touched.size > 0)
    ? errors.filter((e) => e.key === null).map((e) => t(`signed.form.error.${e.code}`))
    : [];

  const touch = (key) => setTouched((prev) => (prev.has(key) ? prev : new Set(prev).add(key)));
  const update = (patch) => onChange({ ...plan, ...patch });
  const setStep = (index, patch) => update({ steps: steps.map((s, j) => (j === index ? { ...s, ...patch } : s)) });
  const setPenalty = (patch) => update({ penalty: { ...plan.penalty, ...patch } });
  const numberValue = (raw) => (raw === '' ? '' : Number(raw));
  const addStep = () => update({ steps: [...steps, { ...NEW_STEP }] });
  const removeStep = (index) => update({ steps: steps.filter((_, j) => j !== index) });

  // 'Load an example': the quick-test plan (Kitchen refit) in the free fields; the parties and the escrow are not touched here.
  const loadExample = () => onChange({
    ...plan,
    name: t('signed.flowplan.example.name'),
    steps: [{ label: t('signed.flowplan.example.label'), amount: EXAMPLE_AMOUNT, plannedMinutes: EXAMPLE_PLANNED, finalMinutes: EXAMPLE_FINAL }],
    penalty: { tranches: EXAMPLE_TRANCHES, percent: EXAMPLE_PERCENT, everyMinutes: EXAMPLE_EVERY },
  });

  const maxK = maxTranchesFor(steps.length);
  const trancheOptions = Array.from({ length: maxK + 1 }, (_, k) => k);
  const canAddStep = steps.length < maxStepsFor(tranches);
  const percentShown = plan.penalty.percent === '' ? DEFAULT_PERCENT : plan.penalty.percent;
  const everyShown = plan.penalty.everyMinutes === '' ? DEFAULT_EVERY : plan.penalty.everyMinutes;
  let penaltySummary;
  if (tranches === 0) penaltySummary = t('signed.flowplan.penalty.none');
  else if (tranches === 1) penaltySummary = t('signed.flowplan.penalty.summary.one', { percent: percentShown, every: everyShown });
  else penaltySummary = t('signed.flowplan.penalty.summary', { tranches, percent: percentShown, every: everyShown });
  const penaltyMessage = messageFor('penalty');

  return (
    <div className="signed-flowplan">
      <header className="signed-flowplan-head">
        <h2 className="signed-flowplan-title">{t('signed.flowplan.title')}</h2>
        <button type="button" className="signed-flowplan-link" onClick={loadExample}>{t('signed.flowplan.example')}</button>
      </header>

      {planWide.length > 0 && (
        <ul className="signed-flowplan-alert" role="alert">
          {planWide.map((message, i) => <li key={`plan-${i}`}>{message}</li>)}
        </ul>
      )}

      <Field id={fieldId('name')} label={t('signed.flowplan.name')} message={messageFor('name')}>
        <input
          className="signed-flowplan-input"
          type="text"
          value={plan.name}
          onChange={(e) => update({ name: e.target.value })}
          onBlur={() => touch('name')}
          placeholder={t('signed.flowplan.ph.name')}
          {...inputAttrs(fieldId('name'), messageFor('name'), fieldId('name-hint'))}
        />
        <p className="signed-flowplan-hint" id={fieldId('name-hint')}>{t('signed.flowplan.name.hint')}</p>
      </Field>

      <section className="signed-flowplan-section" aria-labelledby="signed-flowplan-steps-title">
        <div className="signed-flowplan-section-head">
          <h3 className="signed-flowplan-subtitle" id="signed-flowplan-steps-title">{t('signed.flowplan.steps')}</h3>
          {onHelp && (
            <button type="button" className="signed-flowplan-link" onClick={() => onHelp('dates')}>{t('signed.flowplan.help')}</button>
          )}
        </div>
        <p className="signed-flowplan-hint" id={fieldId('steps-hint')}>{t('signed.flowplan.step.hint')}</p>
        <p className="signed-flowplan-hint" id={fieldId('dates-hint')}>{t('signed.flowplan.dates.hint')}</p>

        {steps.map((step, i) => {
          const pre = (part) => `step.${i}.${part}`;
          const label = messageFor(pre('label'));
          const amount = messageFor(pre('amount'));
          const planned = messageFor(pre('plannedMinutes'));
          const final = messageFor(pre('finalMinutes'));
          return (
            <div className="signed-flowplan-step" key={i}>
              <div className="signed-flowplan-step-head">
                <h4 className="signed-flowplan-subtitle">{t('signed.flowplan.step.heading', { n: i + 1 })}</h4>
                {steps.length > 1 && (
                  <button type="button" className="signed-flowplan-link" onClick={() => removeStep(i)}>
                    {t('signed.flowplan.step.remove')}
                  </button>
                )}
              </div>
              <div className="signed-flowplan-grid signed-flowplan-pair">
                <Field id={fieldId(pre('label'))} label={t('signed.flowplan.step.label')} message={label}>
                  <input
                    className="signed-flowplan-input"
                    type="text"
                    value={step.label}
                    onChange={(e) => setStep(i, { label: e.target.value })}
                    onBlur={() => touch(pre('label'))}
                    placeholder={t('signed.flowplan.ph.label')}
                    {...inputAttrs(fieldId(pre('label')), label, null)}
                  />
                </Field>
                <Field id={fieldId(pre('amount'))} label={t('signed.flowplan.step.amount', { symbol })} message={amount}>
                  <input
                    className="signed-flowplan-input is-mono"
                    type="text"
                    inputMode="decimal"
                    value={step.amount}
                    onChange={(e) => setStep(i, { amount: e.target.value })}
                    onBlur={() => touch(pre('amount'))}
                    placeholder={t('signed.flowplan.ph.amount')}
                    {...inputAttrs(fieldId(pre('amount')), amount, null)}
                  />
                </Field>
                <Field id={fieldId(pre('plannedMinutes'))} label={t('signed.flowplan.step.planned')} message={planned}>
                  <input
                    className="signed-flowplan-input is-mono"
                    type="number"
                    inputMode="numeric"
                    min="2"
                    step="1"
                    value={step.plannedMinutes}
                    onChange={(e) => setStep(i, { plannedMinutes: numberValue(e.target.value) })}
                    onBlur={() => touch(pre('plannedMinutes'))}
                    placeholder={t('signed.flowplan.ph.planned')}
                    {...inputAttrs(fieldId(pre('plannedMinutes')), planned, fieldId('dates-hint'))}
                  />
                </Field>
                <Field id={fieldId(pre('finalMinutes'))} label={t('signed.flowplan.step.final')} message={final}>
                  <input
                    className="signed-flowplan-input is-mono"
                    type="number"
                    inputMode="numeric"
                    min="1"
                    step="1"
                    value={step.finalMinutes}
                    onChange={(e) => setStep(i, { finalMinutes: numberValue(e.target.value) })}
                    onBlur={() => touch(pre('finalMinutes'))}
                    placeholder={t('signed.flowplan.ph.final')}
                    {...inputAttrs(fieldId(pre('finalMinutes')), final, fieldId('dates-hint'))}
                  />
                </Field>
              </div>
            </div>
          );
        })}

        {canAddStep && (
          <button type="button" className="signed-flowplan-add" onClick={addStep}>{t('signed.flowplan.step.add')}</button>
        )}
      </section>

      <section className="signed-flowplan-section" aria-labelledby="signed-flowplan-penalty-title">
        <h3 className="signed-flowplan-subtitle" id="signed-flowplan-penalty-title">{t('signed.flowplan.penalty.heading')}</h3>
        <details className="signed-flowplan-advanced">
          <summary className="signed-flowplan-summary">
            <span>{t('signed.flowplan.penalty.advanced')}</span>
            <span className="signed-flowplan-summary-value">{penaltySummary}</span>
          </summary>
          <div className="signed-flowplan-grid signed-flowplan-pair signed-flowplan-penalty">
            <Field id={fieldId('penalty-tranches')} label={t('signed.flowplan.penalty.tranches')} message={null}>
              <select
                className="signed-flowplan-input"
                value={tranches}
                onChange={(e) => setPenalty({ tranches: Number(e.target.value) })}
                onBlur={() => touch('penalty')}
                aria-describedby={fieldId('penalty-hint')}
                id={fieldId('penalty-tranches')}
              >
                {trancheOptions.map((k) => <option key={k} value={k}>{k}</option>)}
              </select>
            </Field>
            <Field id={fieldId('penalty-percent')} label={t('signed.flowplan.penalty.percent')} message={null}>
              <input
                className="signed-flowplan-input is-mono"
                type="number"
                inputMode="numeric"
                min="1"
                max="20"
                step="1"
                disabled={tranches === 0}
                value={plan.penalty.percent}
                onChange={(e) => setPenalty({ percent: numberValue(e.target.value) })}
                onBlur={() => touch('penalty')}
                placeholder={t('signed.flowplan.ph.percent')}
                {...inputAttrs(fieldId('penalty-percent'), null, fieldId('penalty-hint'))}
              />
            </Field>
            <Field id={fieldId('penalty-every')} label={t('signed.flowplan.penalty.every')} message={null}>
              <input
                className="signed-flowplan-input is-mono"
                type="number"
                inputMode="numeric"
                min="1"
                step="1"
                disabled={tranches === 0}
                value={plan.penalty.everyMinutes}
                onChange={(e) => setPenalty({ everyMinutes: numberValue(e.target.value) })}
                onBlur={() => touch('penalty')}
                placeholder={t('signed.flowplan.ph.every')}
                {...inputAttrs(fieldId('penalty-every'), null, fieldId('penalty-hint'))}
              />
            </Field>
          </div>
          <p className="signed-flowplan-hint" id={fieldId('penalty-hint')}>{t('signed.flowplan.penalty.hint')}</p>
          {tranches === 0 && <p className="signed-flowplan-hint">{t('signed.flowplan.penalty.off')}</p>}
          {onHelp && (
            <button type="button" className="signed-flowplan-link" onClick={() => onHelp('penalty')}>{t('signed.flowplan.help')}</button>
          )}
        </details>
        {penaltyMessage && <p className="signed-flowplan-error" role="alert">{penaltyMessage}</p>}
        <p className="signed-flowplan-hint">{t('signed.flowplan.limit', { steps: count('steps', steps.length), parts: count('parts', 1 + tranches) })}</p>
      </section>
    </div>
  );
}
