import '../signed-plan-flow.css';
import { t } from '../copy/en.js';
import Icon from './Icon.jsx';

const STEP_NUMBERS = [1, 2, 3, 4, 5];

/**
 * Top bar of the signed plan: five numbered steps. `current` is the step in view (1 to 5), `done` the numbers already
 * finished. A finished step shows a check mark and the word, so the state is never carried by colour alone.
 */
export default function SignedPlanStepBar({ current, done = [] }) {
  return (
    <ol className="signed-flow-bar" aria-label={t('signed.explain.bar.aria')}>
      {STEP_NUMBERS.map((n) => {
        const isDone = done.includes(n);
        const isCurrent = n === current;
        const className = `signed-flow-bar-step${isCurrent ? ' is-current' : ''}${isDone ? ' is-done' : ''}`;
        return (
          <li
            key={n}
            className={className}
            aria-current={isCurrent ? 'step' : undefined}
          >
            <span className="signed-flow-bar-num" aria-hidden="true">
              {isDone ? <Icon name="check" size={14} /> : n}
            </span>
            <span className="signed-flow-bar-label">{t(`signed.explain.bar.${n}`)}</span>
            {isDone && <span className="signed-flow-bar-state">{t('signed.explain.done')}</span>}
          </li>
        );
      })}
    </ol>
  );
}
