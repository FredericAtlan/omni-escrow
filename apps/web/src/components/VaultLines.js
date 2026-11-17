// Lines of the budget vault at the replay cursor. Written with createElement (no JSX) so that node --test renders it.
import { createElement as h, memo } from 'react';
import { t } from '../copy/en.js';

/**
 * '0.1 USDC still locked', '0.15 USDC back to you', 're-locked' (logic/budget-labels.js vaultLines), one per line.
 * Props: { lines: string[] }. Nothing is rendered without lines.
 */
function VaultLines({ lines }) {
  if (!Array.isArray(lines) || lines.length === 0) return null;
  return h(
    'ul',
    { className: 'plan-vault-lines', 'aria-label': t('plan.vault.lines.aria') },
    ...lines.map((line, i) => h('li', { key: `${i}-${line}`, className: 'plan-vault-line' }, line)),
  );
}

export default memo(VaultLines);
