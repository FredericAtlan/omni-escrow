import { memo } from 'react';
import VaultLines from './VaultLines.js';
import { t } from '../copy/en.js';
import { formatPlanAmount, vaultLevel } from '../logic/plan.js';
import { tokenOptions } from '../logic/token-amount.js';

/**
 * Budget vault of a plan (left of the plan screen): what is still locked, out of the total locked. The fill level
 * moves with transform: scaleY only (composited, 60 fps), its transition is off under prefers-reduced-motion.
 * lines (logic/budget-labels.js vaultLines, at the replay cursor): once a step has been refunded, the vault says
 * '… still locked', '… back to you', then 're-locked' when the replacement escrow is locked.
 */
function BudgetVault({ total, remaining, live = false, lines = null }) {
  const detailed = Array.isArray(lines) && lines.length > 1;
  const { ratio, empty } = vaultLevel(total, remaining);
  const token = live ? tokenOptions() : {};
  const totalText = formatPlanAmount(total, { live, ...token });
  const remainingText = formatPlanAmount(remaining, { live, ...token });
  return (
    <section className="plan-vault" aria-label={t('plan.vault.aria', { remaining: remainingText, total: totalText })}>
      <h2 className="plan-vault-title">{t('plan.vault.title')}</h2>
      {empty ? (
        // Nothing locked any more (0 USDC): a level line, not an empty frame.
        <div className="plan-vault-level" aria-hidden="true" />
      ) : (
        <div className="plan-vault-box" aria-hidden="true">
          <div className="plan-vault-fill" style={{ transform: `scaleY(${ratio})` }} />
        </div>
      )}
      <p className="plan-vault-amount">{remainingText}</p>
      {detailed ? (
        <>
          <VaultLines lines={lines} />
          <p className="plan-vault-note">{t('plan.vault.total', { total: totalText })}</p>
        </>
      ) : (
        <p className="plan-vault-note">{t('plan.vault.remaining')} · {t('plan.vault.total', { total: totalText })}</p>
      )}
    </section>
  );
}

export default memo(BudgetVault);
