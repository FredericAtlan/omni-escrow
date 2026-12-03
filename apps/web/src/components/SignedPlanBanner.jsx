// Banner of a signed plan, above the escrow cards of the tracking page. Renders nothing without a view (no agreement).
import { t } from '../copy/en.js';
import { formatBaseUnits, shortHex } from '../logic/signed-plan-banner.js';
import Icon from './Icon.jsx';
import '../signed-plan-banner.css';

const ROLE_KEYS = Object.freeze({
  homeowner: 'signed.banner.role.homeowner',
  trade: 'signed.banner.role.trade',
  approver: 'signed.banner.role.approver',
});

/** Props: { view (result of bannerView), decimals, symbol }. */
export default function SignedPlanBanner({ view, decimals, symbol }) {
  if (!view) return null;
  const { status, outcome, matches, parties } = view;
  const complete = status.complete === true;
  const amount = (units) => `${formatBaseUnits(units, decimals)} ${symbol}`;

  return (
    <section className={`signed-banner${complete ? '' : ' is-warning'}`} aria-labelledby="signed-banner-title">
      <header className="signed-banner-head">
        <h2 id="signed-banner-title" className="signed-banner-title">{t('signed.banner.title')}</h2>
        <p className={`signed-banner-state${complete ? '' : ' is-warning'}`}>
          <Icon name={complete ? 'check' : 'cross'} size={16} />
          <span>{t(complete ? 'signed.banner.complete' : 'signed.banner.incomplete')}</span>
        </p>
      </header>

      <p className="signed-banner-meta">
        <span className="signed-banner-label">{t('signed.banner.fingerprint')}</span>
        <code className="signed-banner-mono" title={view.hash}>{shortHex(view.hash, 10, 6)}</code>
        <span>{t('signed.banner.version', { n: view.revision })}</span>
      </p>

      <h3 className="signed-banner-subtitle">{t('signed.banner.parties')}</h3>
      <ul className="signed-banner-parties">
        {parties.map((p) => (
          <li key={p.role} className="signed-banner-party">
            <span className="signed-banner-role">{t(ROLE_KEYS[p.role])}</span>
            <code className="signed-banner-mono" title={p.address}>{shortHex(p.address)}</code>
            <span className={`signed-banner-sign${p.signed ? ' is-signed' : ' is-missing'}`}>
              {t(p.signed ? 'signed.banner.signed' : 'signed.banner.notSigned')}
            </span>
          </li>
        ))}
      </ul>

      {matches && outcome && (
        <>
          <h3 className="signed-banner-subtitle">{t('signed.banner.steps')}</h3>
          <ul className="signed-banner-steps">
            {outcome.steps.map((s) => (
              <li key={s.stepIndex} className="signed-banner-step">
                <span className="signed-banner-step-label">{s.label}</span>
                <span>{t('signed.banner.paid', { x: amount(s.paid) })}</span>
                <span>{t('signed.banner.returned', { y: amount(s.returned) })}</span>
                <span>{t('signed.banner.locked', { z: amount(s.pending) })}</span>
                {s.lateTranches > 0 && (
                  <span className="signed-banner-late">{t('signed.banner.late', { n: s.lateTranches })}</span>
                )}
              </li>
            ))}
          </ul>
          <h3 className="signed-banner-subtitle">{t('signed.banner.totals')}</h3>
          <ul className="signed-banner-totals">
            <li>{t('signed.banner.totalPaid', { x: amount(outcome.paid) })}</li>
            <li>{t('signed.banner.totalReturned', { y: amount(outcome.returned) })}</li>
            <li>{t('signed.banner.totalLocked', { z: amount(outcome.pending) })}</li>
          </ul>
        </>
      )}

      {!matches && <p className="signed-banner-note is-warning">{t('signed.banner.mismatch')}</p>}
      <p className="signed-banner-note">{t('signed.banner.limits')}</p>
    </section>
  );
}
