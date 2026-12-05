// Step bar of the signed plan flow: Plan, Wallets, Sign, Lock, Follow. A step already reached is a button (a click
// goes back to it); the others are plain text. A finished step shows a check mark and the word 'Done', never colour
// alone; the step on screen says 'Current' (never 'Done', even when it is finished and revisited).
import { t } from '../../copy/en.js';
import Icon from '../Icon.jsx';
import './flow-screen.css';

const STEPS = Object.freeze([1, 2, 3, 4, 5]);

/**
 * Props: { current (furthest step reached, 1 to 4), shown (step on screen), done (finished step numbers),
 * locked (the funds are locked: step 5 opens), onGo (called with a step number, 1 to 5) }.
 */
export default function FlowStepNav({ current, shown, done = [], locked = false, onGo }) {
  return (
    <nav aria-label={t('signed.flowscreen.nav.aria')}>
      <ol className="signed-flownav">
        {STEPS.map((n) => {
          const isShown = n === shown;
          const isDone = done.includes(n) && !isShown;
          const reachable = locked ? true : n <= current;
          const className = `signed-flownav-step${isShown ? ' is-shown' : ''}${isDone ? ' is-done' : ''}`;
          const body = (
            <>
              <span className="signed-flownav-num" aria-hidden="true">{isDone ? <Icon name="check" size={14} /> : n}</span>
              <span className="signed-flownav-label">{t(`signed.flowscreen.step.${n}`)}</span>
              {isDone && <span className="signed-flownav-done">{t('signed.flowscreen.nav.done')}</span>}
              {isShown && <span className="signed-flownav-now">{t('signed.flowscreen.nav.current')}</span>}
            </>
          );
          return (
            <li key={n} className={className} aria-current={isShown ? 'step' : undefined}>
              {reachable && !isShown
                ? <button type="button" className="signed-flownav-button" onClick={() => onGo(n)}>{body}</button>
                : <span className="signed-flownav-button is-plain">{body}</span>}
            </li>
          );
        })}
      </ol>
    </nav>
  );
}
