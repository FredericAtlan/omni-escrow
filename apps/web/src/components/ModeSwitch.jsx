import { memo } from 'react';
import { t } from '../copy/en.js';
import { modeBadge } from '../logic/mode-badge.js';

/** LIVE / REPLAY / SIMULATED badge of the current mode (logic/mode-badge.js), outside the radio group. */
export function ModeBadge({ mode }) {
  const b = modeBadge(mode);
  if (!b) return null;
  return <span className={`mode-badge is-${b.kind}`} title={t(b.hintKey)}>{t(b.labelKey)}</span>;
}

/**
 * Mode control of the scenario screen: 'Simulate' (local typed data), 'Real run' (our own run on testnet, read-only)
 * and, only for a scenario with a wallet script (logic/wallet-scripts.js), 'Your wallet' (the visitor plays it with
 * their own wallet). A radio group; the state reads without colour (filled / empty indicator, aria-checked). An
 * unavailable option is disabled with its reason as tooltip.
 */
function ModeSwitch({ mode, onChange, disabled = false, simulateDisabled = null, liveDisabled = null, showWallet = false }) {
  const option = (value, labelKey, hintKey, blockedReason) => {
    const on = mode === value;
    return (
      <button
        type="button"
        role="radio"
        aria-checked={on}
        className={`mode-option${on ? ' is-on' : ''}${value === 'wallet' ? ' is-wallet' : ''}`}
        onClick={() => onChange(value)}
        title={blockedReason ?? t(hintKey)}
        disabled={disabled || Boolean(blockedReason)}
      >
        <span className="mode-indicator" aria-hidden="true">{on ? '◉' : '○'}</span>
        {t(labelKey)}
      </button>
    );
  };
  return (
    <>
    <div className="mode-switch" role="radiogroup" aria-label={t('mode.aria')}>
      {option('simulate', 'mode.simulate', 'mode.simulate.hint', simulateDisabled)}
      {option('live', 'mode.realRun', 'mode.realRun.hint', liveDisabled)}
      {showWallet && option('wallet', 'mode.wallet', 'mode.wallet.hint', null)}
    </div>
    <ModeBadge mode={mode} />
    </>
  );
}

export default memo(ModeSwitch);
