import Icon from './Icon.jsx';
import { t } from '../copy/en.js';
import '../signed-plan-actions.css';

const STATE_ICON = Object.freeze({ done: 'check', now: 'bolt', todo: 'pending' });
const HANDLERS = Object.freeze({
  connect: 'onConnect', switchChain: 'onSwitchChain', switchAccount: 'onSwitchAccount', sign: 'onSign', lock: 'onLock', copy: 'onCopy',
});

// The role in a copy param is a key of the plan; the visible word comes from the copy.
const withRoleName = (params) => (params && params.role ? { ...params, roleName: t(`signed.actions.role.${params.role}`) } : params);

/**
 * 'What to do now' of the signed plan (logic/signed-plan-actions.js): the steps, the wallet expected and the one
 * connected, then the buttons side by side. The page passes the handlers; nothing here talks to a wallet.
 */
export default function SignedPlanActions({ model, onConnect, onSwitchChain, onSwitchAccount, onSign, onLock, onCopy }) {
  if (!model) return null;
  const handlers = { onConnect, onSwitchChain, onSwitchAccount, onSign, onLock, onCopy };
  const { expected, connectedRole } = model;
  const rightWallet = Boolean(expected) && connectedRole === expected.role;
  return (
    <section className="signed-actions" aria-labelledby="signed-actions-title" aria-live="polite">
      <h2 id="signed-actions-title" className="signed-actions-head">{t('signed.actions.heading')}</h2>
      <ol className="signed-actions-steps">
        {model.steps.map((s) => (
          <li key={s.id} className={`signed-actions-step is-${s.state}`}>
            <Icon name={STATE_ICON[s.state]} size={14} />
            <span className="signed-actions-state">{t(`signed.actions.state.${s.state}`)}</span>
            <span>{t(s.label.key, s.label.params)}</span>
          </li>
        ))}
      </ol>
      {expected && (
        <div className="signed-actions-wallets">
          <p className="signed-actions-wallet">
            <Icon name="wallet" size={14} /> {t('signed.actions.expected', withRoleName({ n: expected.n, role: expected.role }))}
            <code className="signed-actions-address">{expected.address}</code>
          </p>
          <p className={`signed-actions-wallet ${rightWallet ? 'is-ok' : 'is-no'}`}>
            <Icon name={rightWallet ? 'check' : 'cross'} size={14} />
            {connectedRole ? t('signed.actions.connected.role', withRoleName({ role: connectedRole })) : t('signed.actions.connected.none')}
            <span className="signed-actions-match">{rightWallet ? t('signed.actions.match.ok') : t('signed.actions.match.no')}</span>
          </p>
        </div>
      )}
      <div className="signed-actions-buttons">
        {model.buttons.map((b) => (
          <button
            key={b.id}
            type="button"
            className={`signed-actions-btn${b.primary ? ' is-primary' : ''}`}
            disabled={b.disabled}
            onClick={handlers[HANDLERS[b.id]]}
          >
            {t(b.label.key, withRoleName(b.label.params))}
          </button>
        ))}
      </div>
    </section>
  );
}
