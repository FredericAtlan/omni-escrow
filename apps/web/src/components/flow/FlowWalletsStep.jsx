// Step 2 of the signed plan flow: one card per wallet (Homeowner, Trade, Who approves) with its role, its address, what it
// needs, what it holds and whether that covers it. Controlled: the parent owns the plan, the balances report and the
// connected account. Copy: copy/signed/flowwallets.js (prefix signed.flowwallets.).
import { useState } from 'react';
import { t } from '../../copy/en.js';
import { formatBaseUnits } from '../../logic/signed-plan-banner.js';
import { formatEth } from '../../logic/signed-plan-funds.js';
import { validateSignedPlan } from '../../logic/signed-plan.js';
import { USDC_DECIMALS } from '../../logic/wallet.js';
import FaucetList from '../FaucetList.jsx';
import Icon from '../Icon.jsx';
import './flow-wallets.css';

const ROLES = Object.freeze(['homeowner', 'trade', 'approver']);
const ROLE_NAME = Object.freeze({
  homeowner: 'signed.flowwallets.role.homeowner',
  trade: 'signed.flowwallets.role.trade',
  approver: 'signed.flowwallets.role.approver',
});
const ROLE_TEXT = Object.freeze({
  homeowner: 'signed.flowwallets.role.homeowner.text',
  trade: 'signed.flowwallets.role.trade.text',
  approver: 'signed.flowwallets.role.approver.text',
});
const STATE_ICON = Object.freeze({ ok: 'check', missing: 'cross', unknown: 'pending', none: 'dot' });

/** Address errors of the plan, by field: { homeowner?, trade?, approver?, parties? } = the error code. */
function addressErrorsOf(plan) {
  const errors = {};
  for (const error of validateSignedPlan(plan, { decimals: USDC_DECIMALS }).errors) {
    const known = ROLES.includes(error.field) || error.field === 'parties';
    if (known && !Object.prototype.hasOwnProperty.call(errors, error.field)) errors[error.field] = error.code;
  }
  return errors;
}

/** Needs of one row as text: 'Needs 0.20 USDC and 0.0035 ETH', or 'Needs nothing'. */
function needsText(row, symbol) {
  const items = [];
  if (row.needUsdc > 0n) items.push(t('signed.flowwallets.amount.usdc', { amount: formatBaseUnits(row.needUsdc, USDC_DECIMALS), symbol }));
  if (row.needEth > 0n) items.push(t('signed.flowwallets.amount.eth', { amount: formatEth(row.needEth) }));
  return items.length ? t('signed.flowwallets.needs', { parts: items.join(t('signed.flowwallets.joiner')) }) : t('signed.flowwallets.needs.none');
}

/** Holdings of one row as text; an unread balance is said in words, never shown as zero. */
function holdsText(row, symbol) {
  const usdc = row.haveUsdc === null
    ? t('signed.flowwallets.holds.unknown')
    : t('signed.flowwallets.amount.usdc', { amount: formatBaseUnits(row.haveUsdc, USDC_DECIMALS), symbol });
  const eth = row.haveEth === null
    ? t('signed.flowwallets.holds.unknown')
    : t('signed.flowwallets.amount.eth', { amount: formatEth(row.haveEth) });
  return t('signed.flowwallets.holds', { usdc, eth });
}

/** State of one row as words: 'Ready', 'Missing 0.1 USDC and 0.001 ETH', 'Balance unknown: ...'. */
function stateText(row, symbol) {
  if (row.state === 'none') return t('signed.flowwallets.state.none');
  if (row.state === 'ok') return t('signed.flowwallets.state.ok');
  if (row.state === 'unknown') return t('signed.flowwallets.state.unknown');
  const items = [];
  if ((row.missingUsdc ?? 0n) > 0n) items.push(t('signed.flowwallets.amount.usdc', { amount: formatBaseUnits(row.missingUsdc, USDC_DECIMALS), symbol }));
  if ((row.missingEth ?? 0n) > 0n) items.push(t('signed.flowwallets.amount.eth', { amount: formatEth(row.missingEth) }));
  return t('signed.flowwallets.state.missing', { parts: items.join(t('signed.flowwallets.joiner')) });
}

/**
 * Props: { plan (SignedPlan in progress, blank fields allowed), onChange (receives the next plan), report (fundsReport),
 * account (connected address or null), symbol (token symbol), onRefresh (re-reads the balances), showErrors (bool) }.
 */
export default function FlowWalletsStep({ plan, onChange, report, account = null, symbol, onRefresh, showErrors = false }) {
  const [touched, setTouched] = useState({});
  if (!plan || !report) return null;

  const errors = addressErrorsOf(plan);
  const anyTouched = Object.keys(touched).length > 0;
  const messageFor = (field) => (showErrors || touched[field]) && errors[field]
    ? t(`signed.form.error.${errors[field]}`)
    : null;
  const partiesMessage = (showErrors || anyTouched) && errors.parties ? t(`signed.form.error.${errors.parties}`) : null;
  const anyMissing = report.rows.some((row) => row.state === 'missing');
  const homeowner = plan.homeowner || account || '';

  const setAddress = (role, value) => onChange({ ...plan, [role]: value.trim().toLowerCase() });
  const markTouched = (role) => setTouched((current) => ({ ...current, [role]: true }));

  return (
    <section className="signed-wallets" aria-labelledby="signed-wallets-title">
      <h2 id="signed-wallets-title" className="signed-wallets-title">{t('signed.flowwallets.title')}</h2>
      <p className="signed-wallets-intro" id="signed-wallets-intro">{t('signed.flowwallets.intro')}</p>
      <ol className="signed-wallets-list" aria-describedby="signed-wallets-intro">
        {report.rows.map((row) => {
          const role = row.role;
          const id = `signed-wallets-${role}`;
          const message = messageFor(role);
          return (
            <li key={role} className={`signed-wallets-card is-${row.state}`}>
              <p className="signed-wallets-head">
                <span className="signed-wallets-number">{t('signed.flowwallets.card', { n: row.n })}</span>
                <span className="signed-wallets-role">{t(ROLE_NAME[role])}</span>
              </p>
              <p className="signed-wallets-pitch">{t(ROLE_TEXT[role])}</p>

              {role === 'homeowner' ? (
                <div className="signed-wallets-field">
                  <p className="signed-wallets-label">{t('signed.flowwallets.address.connected')}</p>
                  <p className="signed-wallets-address"><code>{homeowner || t('signed.flowwallets.address.connect')}</code></p>
                  {message && <p id={`${id}-error`} className="signed-wallets-error" role="alert">{message}</p>}
                </div>
              ) : (
                <div className={`signed-wallets-field${message ? ' is-error' : ''}`}>
                  <label className="signed-wallets-label" htmlFor={id}>{t('signed.flowwallets.address')}</label>
                  <input
                    id={id}
                    className="signed-wallets-input"
                    type="text"
                    inputMode="text"
                    autoComplete="off"
                    spellCheck={false}
                    value={plan[role] ?? ''}
                    placeholder={t('signed.flowwallets.ph.address')}
                    aria-invalid={message ? 'true' : undefined}
                    aria-describedby={message ? `${id}-error` : undefined}
                    onChange={(event) => setAddress(role, event.target.value)}
                    onBlur={() => markTouched(role)}
                  />
                  {message && <p id={`${id}-error`} className="signed-wallets-error" role="alert">{message}</p>}
                </div>
              )}

              <p className="signed-wallets-need">{needsText(row, symbol)}</p>
              <p className="signed-wallets-have">{holdsText(row, symbol)}</p>
              <p className={`signed-wallets-state is-${row.state}`}>
                <Icon name={STATE_ICON[row.state] ?? 'help'} size={16} />
                <span>{stateText(row, symbol)}</span>
              </p>
            </li>
          );
        })}
      </ol>

      {partiesMessage && <p className="signed-wallets-error signed-wallets-error-plan" role="alert">{partiesMessage}</p>}

      {(anyMissing || report.anyUnknown) && onRefresh && (
        <button type="button" className="signed-wallets-refresh" onClick={onRefresh}>{t('signed.flowwallets.refresh')}</button>
      )}
      {anyMissing && (
        <div className="signed-wallets-faucets">
          <p className="signed-wallets-faucets-text">{t('signed.flowwallets.faucets')}</p>
          <FaucetList />
        </div>
      )}
    </section>
  );
}
