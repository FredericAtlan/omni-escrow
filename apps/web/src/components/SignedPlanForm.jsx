import { useState } from 'react';
import '../signed-plan-form.css';
import { t } from '../copy/en.js';
import { parseAmount } from '../logic/plan-builder.js';
import { validateSignedPlan } from '../logic/signed-plan.js';
import { maxStepsFor, maxTranchesFor, stepLadder } from '../logic/signed-plan-ladder.js';

const PARTY_LABEL = {
  homeowner: 'signed.form.homeowner',
  trade: 'signed.form.trade',
  approver: 'signed.form.approver',
};
const PARTIES = ['homeowner', 'trade', 'approver'];
const AMOUNT_CODES = new Set(['INVALID_AMOUNT', 'ZERO_AMOUNT', 'TOO_MANY_DECIMALS']);

/** Field key of an error (name, party, step.N.part, penalty.part), or null for a plan-wide error. */
function fieldOf(error, plan) {
  const { field, index, code } = error;
  if (field === 'name' || PARTIES.includes(field)) return field;
  if (field === 'penalty') return code === 'INVALID_PENALTY' ? 'penalty.percent' : 'penalty.tranches';
  if (field === 'steps' && index !== undefined) {
    if (code === 'EMPTY_LABEL' || code === 'LABEL_TOO_LONG') return `step.${index}.label`;
    if (AMOUNT_CODES.has(code) || code === 'PART_BELOW_MINIMUM') return `step.${index}.amount`;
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

/** Decimal text of a base-unit amount, with the token decimals. No float arithmetic. */
function formatUnits(baseUnits, decimals) {
  const unit = 10n ** BigInt(decimals);
  const whole = baseUnits / unit;
  const frac = decimals === 0 ? '' : (baseUnits % unit).toString().padStart(decimals, '0').replace(/0+$/, '');
  return frac ? `${whole}.${frac}` : `${whole}`;
}

/** Schedule of one step from the ladder rules (contract section 4.2), or null while the step is incomplete. */
function stepPreview(step, penalty, decimals) {
  const amount = parseAmount(step.amount, decimals);
  if (amount.code || step.plannedMinutes === '' || step.finalMinutes === '') return null;
  const k = penalty.tranches;
  if (k > 0 && (penalty.percent === '' || penalty.everyMinutes === '')) return null;
  try {
    const ladder = stepLadder(amount.value, { tranches: k, percent: k > 0 ? penalty.percent : 0 });
    return Object.freeze({
      paidBefore: step.plannedMinutes,
      late: ladder.tranches.map((value, j) => ({ j: j + 1, value, minute: step.plannedMinutes + j * penalty.everyMinutes })),
      refundAfter: step.finalMinutes,
    });
  } catch {
    return null;
  }
}

const fieldId = (key) => `signed-${key.replace(/\./g, '-')}`;
/** Attributes of a field: its error (when shown) and the help paragraph that describes its group (hint id). */
const ui = (id, message, hint) => {
  const described = [hint, message ? `${id}-error` : null].filter(Boolean).join(' ');
  return { id, 'aria-invalid': message ? 'true' : undefined, 'aria-describedby': described || undefined };
};

function Field({ id, label, message, children }) {
  return (
    <div className={`signed-form-field${message ? ' is-error' : ''}`}>
      <label className="signed-form-label" htmlFor={id}>{label}</label>
      {children}
      {message && <p className="signed-form-error" id={`${id}-error`}>{message}</p>}
    </div>
  );
}

/**
 * Controlled form of a signed plan. It keeps no plan of its own: every change is sent to onChange as a new object.
 * Errors show once their field has been left or the form has been submitted; a plan-wide error is listed in an alert.
 */
export default function SignedPlanForm({
  plan,
  onChange,
  decimals,
  symbol,
  capBaseUnits,
  mode = 'draft',
  lockedFields = [],
  onSubmit,
  onCancel,
}) {
  const [touched, setTouched] = useState(() => new Set());
  const [submitted, setSubmitted] = useState(false);
  const propose = mode === 'propose';
  const steps = plan.steps;
  const tranches = plan.penalty.tranches;

  const result = validateSignedPlan(forValidation(plan), { decimals, capBaseUnits });
  const errors = result.errors.map((e) => ({ ...e, key: fieldOf(e, plan) }));
  const isShown = (key) => submitted || touched.has(key);
  const messageFor = (key) => {
    const found = errors.find((e) => e.key === key);
    return found && isShown(key) ? t(`signed.form.error.${found.code}`) : null;
  };
  const globalMessages = submitted || touched.size > 0
    ? errors.filter((e) => e.key === null).map((e) => t(`signed.form.error.${e.code}`))
    : [];

  const touch = (key) => setTouched((prev) => (prev.has(key) ? prev : new Set(prev).add(key)));
  const update = (patch) => onChange({ ...plan, ...patch });
  const setStep = (index, patch) => update({ steps: steps.map((s, j) => (j === index ? { ...s, ...patch } : s)) });
  const setPenalty = (patch) => update({ penalty: { ...plan.penalty, ...patch } });
  const numberValue = (raw) => (raw === '' ? '' : Number(raw));
  const locked = (field) => lockedFields.includes(field);
  const addStep = () => update({ steps: [...steps, { label: '', amount: '', plannedMinutes: 30, finalMinutes: 60 }] });
  const removeStep = (index) => update({ steps: steps.filter((_, j) => j !== index) });

  const handleSubmit = (event) => {
    event.preventDefault();
    setSubmitted(true);
    if (!result.ok) return;
    onSubmit?.();
  };

  const maxK = maxTranchesFor(steps.length);
  const trancheOptions = Array.from({ length: maxK + 1 }, (_, k) => k);
  const canAddStep = steps.length < maxStepsFor(tranches);
  const escrowCount = steps.length * (1 + tranches);

  // 'Load an example': a quick-test plan (Kitchen refit: 0.20, dates 3 and 10, 2 tranches of 5 % every 2 minutes) in the free fields; the parties and the escrow stay as they are.
  const loadExample = () => onChange({
    ...plan,
    name: t('signed.form.example.name'),
    steps: [{ label: t('signed.form.example.label'), amount: '0.20', plannedMinutes: 3, finalMinutes: 10 }],
    penalty: { tranches: 2, percent: 5, everyMinutes: 2 },
  });
  const partyInput = (role) => {
    const key = role;
    const message = messageFor(key);
    const id = fieldId(key);
    return (
      <Field key={role} id={id} label={t(PARTY_LABEL[role])} message={message}>
        <input
          className={`signed-form-input is-mono${locked(key) ? ' is-locked' : ''}`}
          type="text"
          spellCheck="false"
          autoComplete="off"
          value={plan[role]}
          readOnly={locked(key)}
          onChange={(e) => update({ [role]: e.target.value })}
          onBlur={() => touch(key)}
          placeholder={t('signed.form.ph.address')}
          {...ui(id, message, 'signed-hint-parties')}
        />
        {locked(key) && <p className="signed-form-hint">{t('signed.form.locked')}</p>}
      </Field>
    );
  };

  return (
    <form className="signed-form" onSubmit={handleSubmit} noValidate>
      <header className="signed-form-head">
        <h2 className="signed-form-title">{propose ? t('signed.form.title.propose') : t('signed.form.title.draft')}</h2>
        <p className="signed-form-intro">{propose ? t('signed.form.intro.propose') : t('signed.form.intro.draft')}</p>
        {!propose && (
          <button type="button" className="signed-form-link" onClick={loadExample}>{t('signed.form.example')}</button>
        )}
      </header>

      {globalMessages.length > 0 && (
        <ul className="signed-form-alert" role="alert">
          {globalMessages.map((message, i) => <li key={`global-${i}`}>{message}</li>)}
        </ul>
      )}

      <div className="signed-form-grid">
        <Field id={fieldId('name')} label={t('signed.form.name')} message={messageFor('name')}>
          <input
            className={`signed-form-input${locked('name') ? ' is-locked' : ''}`}
            type="text"
            value={plan.name}
            readOnly={locked('name')}
            onChange={(e) => update({ name: e.target.value })}
            onBlur={() => touch('name')}
            placeholder={t('signed.form.ph.name')}
            {...ui(fieldId('name'), messageFor('name'), 'signed-hint-name')}
          />
          <p className="signed-form-hint" id="signed-hint-name">{t('signed.explain.hint.name')}</p>
        </Field>

        {PARTIES.map((role) => partyInput(role))}
      </div>
      <p className="signed-form-hint" id="signed-hint-parties">{t('signed.explain.hint.parties')}</p>

      <section className="signed-form-section" aria-label={t('signed.form.steps')}>
        <p className="signed-form-hint" id="signed-hint-step">{t('signed.explain.hint.step')}</p>
        <p className="signed-form-hint" id="signed-hint-dates">{t('signed.explain.hint.dates')}</p>
        {steps.map((step, i) => {
          const pre = (part) => `step.${i}.${part}`;
          const planned = messageFor(pre('plannedMinutes'));
          const final = messageFor(pre('finalMinutes'));
          return (
            <div className="signed-form-step" key={i}>
              <div className="signed-form-step-head">
                <h3 className="signed-form-subtitle">{t('signed.form.step.heading', { n: i + 1 })}</h3>
                {steps.length > 1 && (
                  <button type="button" className="signed-form-link" onClick={() => removeStep(i)}>
                    {t('signed.form.step.remove')}
                  </button>
                )}
              </div>
              <div className="signed-form-grid signed-form-pair">
                <Field id={fieldId(pre('label'))} label={t('signed.form.step.label')} message={messageFor(pre('label'))}>
                  <input
                    className="signed-form-input"
                    type="text"
                    value={step.label}
                    onChange={(e) => setStep(i, { label: e.target.value })}
                    onBlur={() => touch(pre('label'))}
                    placeholder={t('signed.form.ph.label')}
                    {...ui(fieldId(pre('label')), messageFor(pre('label')), 'signed-hint-step')}
                  />
                </Field>
                <Field id={fieldId(pre('amount'))} label={t('signed.form.step.amount', { symbol })} message={messageFor(pre('amount'))}>
                  <input
                    className="signed-form-input is-mono"
                    type="text"
                    inputMode="decimal"
                    value={step.amount}
                    onChange={(e) => setStep(i, { amount: e.target.value })}
                    onBlur={() => touch(pre('amount'))}
                    placeholder={t('signed.form.ph.amount')}
                    {...ui(fieldId(pre('amount')), messageFor(pre('amount')), 'signed-hint-step')}
                  />
                </Field>
                <Field id={fieldId(pre('plannedMinutes'))} label={t('signed.form.step.planned')} message={planned}>
                  <input
                    className="signed-form-input is-mono"
                    type="number"
                    inputMode="numeric"
                    min="2"
                    step="1"
                    value={step.plannedMinutes}
                    onChange={(e) => setStep(i, { plannedMinutes: numberValue(e.target.value) })}
                    onBlur={() => touch(pre('plannedMinutes'))}
                    placeholder={t('signed.form.ph.planned')}
                    {...ui(fieldId(pre('plannedMinutes')), planned, 'signed-hint-dates')}
                  />
                </Field>
                <Field id={fieldId(pre('finalMinutes'))} label={t('signed.form.step.final')} message={final}>
                  <input
                    className="signed-form-input is-mono"
                    type="number"
                    inputMode="numeric"
                    min="1"
                    step="1"
                    value={step.finalMinutes}
                    onChange={(e) => setStep(i, { finalMinutes: numberValue(e.target.value) })}
                    onBlur={() => touch(pre('finalMinutes'))}
                    placeholder={t('signed.form.ph.final')}
                    {...ui(fieldId(pre('finalMinutes')), final, 'signed-hint-dates')}
                  />
                </Field>
              </div>
            </div>
          );
        })}
        {canAddStep && (
          <button type="button" className="signed-form-add" onClick={addStep}>{t('signed.form.step.add')}</button>
        )}
      </section>

      <section className="signed-form-section" aria-label={t('signed.form.penalty.heading')}>
        <h3 className="signed-form-subtitle">{t('signed.form.penalty.heading')}</h3>
        <div className="signed-form-grid signed-form-pair">
          <Field id={fieldId('penalty.tranches')} label={t('signed.form.penalty.tranches')} message={messageFor('penalty.tranches')}>
            <select
              className="signed-form-input"
              value={tranches}
              onChange={(e) => setPenalty({ tranches: Number(e.target.value) })}
              onBlur={() => touch('penalty.tranches')}
              {...ui(fieldId('penalty.tranches'), messageFor('penalty.tranches'), 'signed-hint-penalty')}
            >
              {trancheOptions.map((k) => <option key={k} value={k}>{k}</option>)}
            </select>
          </Field>
          <Field id={fieldId('penalty.percent')} label={t('signed.form.penalty.percent')} message={messageFor('penalty.percent')}>
            <input
              className="signed-form-input is-mono"
              type="number"
              inputMode="numeric"
              min="1"
              max="20"
              step="1"
              disabled={tranches === 0}
              value={plan.penalty.percent}
              onChange={(e) => setPenalty({ percent: numberValue(e.target.value) })}
              onBlur={() => touch('penalty.percent')}
              placeholder={t('signed.form.ph.percent')}
              {...ui(fieldId('penalty.percent'), messageFor('penalty.percent'), 'signed-hint-penalty')}
            />
          </Field>
          <Field id={fieldId('penalty.everyMinutes')} label={t('signed.form.penalty.every')} message={messageFor('penalty.everyMinutes')}>
            <input
              className="signed-form-input is-mono"
              type="number"
              inputMode="numeric"
              min="1"
              step="1"
              disabled={tranches === 0}
              value={plan.penalty.everyMinutes}
              onChange={(e) => setPenalty({ everyMinutes: numberValue(e.target.value) })}
              onBlur={() => touch('penalty.everyMinutes')}
              placeholder={t('signed.form.ph.every')}
              {...ui(fieldId('penalty.everyMinutes'), messageFor('penalty.everyMinutes'), 'signed-hint-penalty')}
            />
          </Field>
        </div>
        <p className="signed-form-hint" id="signed-hint-penalty">{t('signed.explain.hint.penalty')}</p>
        {tranches === 0 && <p className="signed-form-hint">{t('signed.form.penalty.none')}</p>}
        <p className="signed-form-hint">{t('signed.form.limit', { steps: steps.length, parts: 1 + tranches })}</p>
      </section>

      <section className="signed-form-preview" aria-labelledby="signed-form-preview-title">
        <h3 id="signed-form-preview-title" className="signed-form-subtitle">{t('signed.form.preview.heading')}</h3>
        {steps.map((step, i) => {
          const pre = stepPreview(step, plan.penalty, decimals);
          return (
            <div className="signed-preview-step" key={i}>
              <p className="signed-preview-title">
                <span>{t('signed.form.step.heading', { n: i + 1 })}</span>
                <span>{step.label}</span>
              </p>
              {pre === null && <p className="signed-preview-line is-muted">{t('signed.form.preview.incomplete')}</p>}
              {pre !== null && <p className="signed-preview-line">{t('signed.form.preview.paid', { n: pre.paidBefore })}</p>}
              {pre !== null && pre.late.map((row) => (
                <p className="signed-preview-line is-late" key={row.j}>
                  {t('signed.form.preview.tranche', { j: row.j, amount: formatUnits(row.value, decimals), symbol, n: row.minute })}
                </p>
              ))}
              {pre !== null && <p className="signed-preview-line">{t('signed.form.preview.refunded', { n: pre.refundAfter })}</p>}
            </div>
          );
        })}
        <p className="signed-form-totals">
          {t('signed.form.preview.total', { amount: formatUnits(result.totalBaseUnits, decimals), symbol })}
        </p>
        <p className="signed-form-totals">{t('signed.form.preview.escrows', { n: escrowCount })}</p>
      </section>

      <div className="signed-form-actions">
        {onCancel && (
          <button type="button" className="signed-form-cancel" onClick={onCancel}>{t('signed.form.cancel')}</button>
        )}
        <button
          type="submit"
          className={`signed-form-submit${result.ok ? '' : ' is-disabled'}`}
          aria-disabled={result.ok ? undefined : 'true'}
        >
          {propose ? t('signed.form.submit.propose') : t('signed.form.submit.draft')}
        </button>
      </div>
    </form>
  );
}
