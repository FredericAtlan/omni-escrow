import { memo } from 'react';
import { t } from '../copy/en.js';
import { faucetsFor } from '../logic/faucets.js';

/** Drop-down list of the public faucets (Sepolia ETH for gas, Circle test USDC), opened on demand. */
function FaucetList() {
  const group = (asset) => (
    <div className="faucet-group">
      <p className="faucet-kicker">{t(`wallet.faucets.${asset}`)}</p>
      <ul>
        {faucetsFor(asset).map((f) => (
          <li key={f.id}><a href={f.url} target="_blank" rel="noopener noreferrer">{f.name} ↗</a></li>
        ))}
      </ul>
    </div>
  );
  return (
    <details className="faucets">
      <summary>{t('wallet.faucets.summary')}</summary>
      {group('usdc')}
      {group('eth')}
      <p className="faucet-note">{t('wallet.faucets.note')}</p>
    </details>
  );
}

export default memo(FaucetList);
