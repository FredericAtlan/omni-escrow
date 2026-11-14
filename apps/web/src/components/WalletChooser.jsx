import { memo } from 'react';
import { t } from '../copy/en.js';
import { WALLET_INSTALL } from '../logic/faucets.js';

/**
 * Wallet choice shared by the top bar button and the 'Your wallet' panel: no wallet found (with the install link),
 * or the installed wallets (EIP-6963) as buttons. Shows nothing while discovering or with a single wallet.
 */
function WalletChooser({ wallets, chosenId = null, onPick, disabled = false, always = false }) {
  if (wallets === null) return <p className="wallet-note" role="status">{t('wallet.discovering')}</p>;
  if (wallets.length === 0) {
    return (
      <p className="wallet-alert" role="alert">
        {t('wallet.noWallet')}{' '}
        <a href={WALLET_INSTALL.url} target="_blank" rel="noopener noreferrer">{t('wallet.install', { name: WALLET_INSTALL.name })} ↗</a>
      </p>
    );
  }
  if (wallets.length === 1 && !always) return null;
  return (
    <fieldset className="wallet-picker">
      <legend>{t('wallet.pick.title')}</legend>
      {wallets.map((w) => (
        <button
          key={w.id}
          type="button"
          className={`wallet-choice${chosenId === w.id ? ' is-chosen' : ''}`}
          aria-pressed={chosenId === w.id}
          disabled={disabled}
          onClick={() => onPick(w)}
        >
          {w.icon && <img src={w.icon} alt="" width="20" height="20" />}
          <span>{w.name}</span>
        </button>
      ))}
    </fieldset>
  );
}

export default memo(WalletChooser);
