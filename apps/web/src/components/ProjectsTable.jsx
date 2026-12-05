import { useMemo, useState } from 'react';
import Icon from './Icon.jsx';
import { downloadAuditFile } from './RunAudit.jsx';
import { WalletRunActions } from './WalletHistory.jsx';
import { t } from '../copy/en.js';
import { DEPLOYMENTS } from '../hooks/stack-contracts.js';
import { PROJECT_FILTERS, projectCounts, projectRows, recordedSignedRuns } from '../logic/project-table.js';

const short = (a) => (a ? `${a.slice(0, 6)}…${a.slice(-4)}` : '—');
const when = (s) => (Number.isFinite(s) ? `${new Date(s * 1000).toISOString().slice(0, 16).replace('T', ' ')} UTC` : '—');

/**
 * 'Your projects' (Plan your own): one row per project kept in this browser, with its run, date, escrows, status,
 * what is left to do and the wallets in play; actions per row (read the proofs, audit, JSON); filters by status and
 * name; 'New project' and 'Download all (JSON)' at the top right.
 */
export default function ProjectsTable({ runs, auditOf, onOpen, onNew }) {
  const [filter, setFilter] = useState('all');
  const [query, setQuery] = useState('');
  const nowSec = Math.floor(Date.now() / 1000);
  const rows = useMemo(() => projectRows(runs, { nowSec, filter, query }), [runs, filter, query, nowSec]);
  const recorded = useMemo(() => recordedSignedRuns(DEPLOYMENTS.main), []);
  const counts = useMemo(() => projectCounts(runs, nowSec), [runs, nowSec]);
  const downloadAll = () => downloadAuditFile({
    name: `omni-escrow-your-projects-${new Date().toISOString().slice(0, 10)}.json`,
    data: { kind: 'omni-escrow-your-projects', exportedAt: new Date().toISOString(), projects: runs.map((r) => auditOf(r)?.file?.data ?? null).filter(Boolean) },
  });
  return (
    <section className="projects" aria-labelledby="projects-title">
      <div className="projects-head">
        <div>
          <h2 id="projects-title">{t('wallet.projects.title')}</h2>
          <p className="wallet-note">{t('wallet.projects.lead')}</p>
        </div>
        <div className="projects-actions">
          <button type="button" className="cta" onClick={onNew}>{t('wallet.projects.new')}</button>
          {runs.length > 0 && <button type="button" className="ghost" onClick={downloadAll}><Icon name="external" size={12} /> {t('wallet.projects.downloadAll')}</button>}
        </div>
      </div>
      <div className="projects-filters" role="group" aria-label={t('projects.filters')}>
        {PROJECT_FILTERS.map((f) => (
          <button key={f} type="button" className={filter === f ? 'cta' : 'ghost'} aria-pressed={filter === f} onClick={() => setFilter(f)}>
            {t(`projects.filter.${f}`)} ({counts[f]})
          </button>
        ))}
        <input type="search" className="projects-search" placeholder={t('projects.search')} aria-label={t('projects.search')} value={query} onChange={(ev) => setQuery(ev.target.value)} />
      </div>
      <div className="projects-scroll">
        <table className="projects-table">
          <thead>
            <tr>
              <th scope="col">{t('projects.col.name')}</th>
              <th scope="col">{t('projects.col.run')}</th>
              <th scope="col">{t('projects.col.date')}</th>
              <th scope="col">{t('projects.col.escrows')}</th>
              <th scope="col">{t('projects.col.status')}</th>
              <th scope="col">{t('projects.col.todo')}</th>
              <th scope="col">{t('projects.col.wallets')}</th>
              <th scope="col">{t('projects.col.actions')}</th>
            </tr>
          </thead>
          <tbody>
            {rows.length === 0 && (
              <tr><td colSpan={8} className="projects-empty">{t('projects.empty')}</td></tr>
            )}
            {rows.map((row) => (
              <tr key={row.key} className={`is-${row.status}`}>
                <th scope="row">{row.name}</th>
                <td>{row.n ?? '—'}</td>
                <td className="projects-mono">{when(row.startedAt)}</td>
                <td className="projects-mono">{row.escrows.map((e) => `#${e.id}`).join(', ')}</td>
                <td><span className={`projects-status is-${row.status}`}>{t(`projects.status.${row.status}`)}</span></td>
                <td>{t(row.todo.key, row.todo.params)}</td>
                <td className="projects-mono"><div className="projects-wallets">
                  <span title={row.wallets.payer ?? ''}>{t('projects.wallet.payer')} {short(row.wallets.payer)}</span>
                  {row.wallets.trades.map((a) => <span key={`t-${a}`} title={a}>{t('projects.wallet.trade')} {short(a)}</span>)}
                  {row.wallets.approvers.map((a) => <span key={`a-${a}`} title={a}>{t('projects.wallet.approver')} {short(a)}</span>)}
                </div></td>
                <td><div className="projects-row-actions">
                  <button type="button" className="ghost" onClick={() => onOpen(row.run)} disabled={!row.run.track}>
                    <Icon name="check" size={12} /> {t('wallet.history.read')}
                  </button>
                  <WalletRunActions audit={auditOf(row.run)} />
                </div></td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="cell-note">{t('wallet.projects.kept')}</p>
      {recorded.length > 0 && (
        <section className="projects-recorded" aria-labelledby="projects-recorded-title">
          <h3 id="projects-recorded-title">{t('projects.recorded.title')}</h3>
          <p className="wallet-note">{t('projects.recorded.lead')}</p>
          <ul className="projects-recorded-list">
            {recorded.map((r) => (
              <li key={r.key}>
                <strong>{r.name}</strong>
                <span className="projects-mono">{r.date}</span>
                <span className="projects-mono">{t('projects.recorded.escrows', { range: r.range })}</span>
                <span>{t('projects.recorded.outcome', { paid: r.paid, refunded: r.refunded })}</span>
                <a className="ghost" href={r.href}><Icon name="check" size={12} /> {t('projects.recorded.open')}</a>
              </li>
            ))}
          </ul>
        </section>
      )}
    </section>
  );
}
