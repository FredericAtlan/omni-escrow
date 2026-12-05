// The one main button of the signed plan flow. Wide screens: at the foot of the left column, always in the same place.
// Under 900 px: fixed at the bottom of the screen. Presentational: the parent passes the label and the handler.
import { t } from '../../copy/en.js';
import './flow-screen.css';

/** Props: { id (the flow state button id), label (text), disabled (bool), onClick }. */
export default function FlowActionBar({ id, label, disabled = false, onClick }) {
  return (
    <div className="signed-flowbar" role="group" aria-label={t('signed.flowscreen.bar.aria')}>
      <button type="button" className="signed-flowbar-primary" data-action={id} disabled={disabled} onClick={onClick}>
        {label}
      </button>
    </div>
  );
}
