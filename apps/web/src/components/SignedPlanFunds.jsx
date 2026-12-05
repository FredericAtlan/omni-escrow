// Block 2 of the signed plan: one entry per wallet, with what it needs, what it holds and whether that is enough.
// Renders nothing without a plan or a report. The faucet list appears under the rows when a wallet is short.
import { t } from '../copy/en.js';
import { formatBaseUnits } from '../logic/signed-plan-banner.js';
import { formatEth } from '../logic/signed-plan-funds.js';
import { USDC_DECIMALS } from '../logic/wallet.js';
import FaucetList from './FaucetList.jsx';
import Icon from './Icon.jsx';
import '../signed-plan-funds.css';

const ROLE_KEYS = Object.freeze({
  homeowner: 'signed.funds.role.homeowner',
  trade: 'signed.funds.role.trade',
  approver: 'signed.funds.role.approver',
});

const STATE_ICONS = Object.freeze({ ok: 'check', missing: 'cross', unknown: 'pending', none: 'dot' });

/** Props: { plan (SignedPlan), report (fundsReport), symbol (token symbol) }. */
export default function SignedPlanFunds({ plan, report, symbol }) {
  if (!plan || !report) return null;
  const usdc = (units) => t('signed.funds.need.usdc', { amount: formatBaseUnits(units, USDC_DECIMALS), symbol });
  const eth = (wei) => t('signed.funds.need.eth', { amount: formatEth(wei) });
  const anyMissing = report.rows.some((row) => row.state === 'missing');

  const needText = (row) => {
    const parts = [];
    if (row.needUsdc > 0n) parts.push(usdc(row.needUsdc));
    if (row.needEth > 0n) parts.push(eth(row.needEth));
    return parts.length ? t('signed.funds.need', { parts: parts.join(t('signed.funds.joiner')) }) : t('signed.funds.need.none');
  };

  const haveText = (row) => {
    const haveUsdc = row.haveUsdc === null
      ? t('signed.funds.have.unknown')
      : t('signed.funds.have.usdc', { amount: formatBaseUnits(row.haveUsdc, USDC_DECIMALS), symbol });
    const haveEth = row.haveEth === null
      ? t('signed.funds.have.unknown')
      : t('signed.funds.have.eth', { amount: formatEth(row.haveEth) });
    return t('signed.funds.have', { usdc: haveUsdc, eth: haveEth });
  };

  const stateText = (row) => {
    if (row.state === 'none') return t('signed.funds.state.none');
    if (row.state === 'ok') return t('signed.funds.state.ok');
    if (row.state === 'unknown') return t('signed.funds.state.unknown');
    const parts = [];
    if ((row.missingUsdc ?? 0n) > 0n) parts.push(t('signed.funds.missing.usdc', { amount: formatBaseUnits(row.missingUsdc, USDC_DECIMALS), symbol }));
    if ((row.missingEth ?? 0n) > 0n) parts.push(t('signed.funds.missing.eth', { amount: formatEth(row.missingEth) }));
    return parts.join(t('signed.funds.missing.joiner'));
  };

  return (
    <section className="signed-funds" aria-labelledby="signed-funds-title">
      <h3 id="signed-funds-title" className="signed-funds-title">{t('signed.funds.title')}</h3>
      <p className="signed-funds-intro" id="signed-funds-intro">{t('signed.funds.intro')}</p>
      <ol className="signed-funds-list" aria-describedby="signed-funds-intro">
        {report.rows.map((row) => (
          <li key={row.role} className={`signed-funds-row is-${row.state}`}>
            <p className="signed-funds-head">
              <span className="signed-funds-number">{t('signed.funds.wallet', { n: row.n })}</span>
              <span className="signed-funds-role">{t(ROLE_KEYS[row.role])}</span>
            </p>
            <p className="signed-funds-address"><code>{row.address}</code></p>
            <p className="signed-funds-need">{needText(row)}</p>
            <p className="signed-funds-have">{haveText(row)}</p>
            <p className={`signed-funds-state is-${row.state}`}>
              <Icon name={STATE_ICONS[row.state] ?? 'help'} size={16} />
              <span>{stateText(row)}</span>
            </p>
          </li>
        ))}
      </ol>
      {anyMissing && (
        <div className="signed-funds-faucets">
          <p className="signed-funds-faucets-text">{t('signed.funds.faucets')}</p>
          <FaucetList />
        </div>
      )}
    </section>
  );
}
