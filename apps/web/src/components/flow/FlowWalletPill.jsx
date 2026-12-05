// Wallet pill of the signed plan flow header: who is connected and which role that wallet has in the plan. It only shows
// the state: the one button that connects the wallet (or switches the network) is the main button of the action bar.
// Presentational: the parent passes the text.
import Icon from '../Icon.jsx';
import './flow-screen.css';

const ICON = Object.freeze({ none: 'wallet', wrongNetwork: 'cross', ok: 'check', notInPlan: 'help' });

/** Props: { state ('none' | 'wrongNetwork' | 'ok' | 'notInPlan'), label (text) }. */
export default function FlowWalletPill({ state, label }) {
  return (
    <p className={`signed-flowpill is-${state}`} role="status">
      <Icon name={ICON[state] ?? 'wallet'} size={14} />
      <span>{label}</span>
    </p>
  );
}
