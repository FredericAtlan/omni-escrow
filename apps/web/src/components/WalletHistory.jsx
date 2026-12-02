import { memo, useEffect, useState } from 'react';
import Icon from './Icon.jsx';
import RunAudit, { downloadAuditFile } from './RunAudit.jsx';
import { t } from '../copy/en.js';
import { runLabel, runOpen, runPlanName } from '../logic/wallet-history.js';
import { stopwatch } from '../logic/wallet-timing.js';

/** Time since the run started, ticking every second (a run still open on chain). */
function RunningFor({ since }) {
  const [now, setNow] = useState(() => Date.now() / 1000);
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now() / 1000), 1000);
    return () => clearInterval(id);
  }, []);
  return (
    <p className="wallet-chrono" role="timer" aria-live="off">
      <strong className="wallet-chrono-time">{stopwatch(Number.isFinite(since) ? now - since : 0)}</strong>
      <span className="wallet-chrono-label">{t('wallet.history.running')}</span>
    </p>
  );
}

/** Audit window and JSON download of one run played with the visitor's wallet (audit: logic/wallet-run-audit.js). */
export function WalletRunActions({ audit }) {
  if (!audit) return null;
  return (
    <div className="wallet-run-actions">
      <RunAudit audit={audit} title={t('wallet.history.auditTitle')} label={t('wallet.history.audit')} className="ghost run-audit-open" />
      <button type="button" className="ghost" onClick={() => downloadAuditFile(audit.file)} title={audit.file.name}>
        <Icon name="external" size={12} /> {t('wallet.history.json')}
      </button>
    </div>
  );
}

/**
 * 'Your wallet', back on a scenario already played with the visitor's wallet in this browser: nothing is sent again by
 * itself. The runs are listed, the latest first; each one can be read again in the steps panel and on the graph
 * (onReview: its escrows, read from the subgraph like Real run), audited and downloaded as JSON. 'Play a new run' opens the
 * usual wallet panel for a new run, which is kept in the list once it starts.
 */
function WalletHistory({ scenario, runs, auditOf, reviewing, onReview, onPlayAgain, projects = false }) {
  // 'Your projects' (Plan your own): one file with the audit of every project, to keep outside the browser.
  const downloadAll = () => downloadAuditFile({
    name: `omni-escrow-your-projects-${new Date().toISOString().slice(0, 10)}.json`,
    data: { kind: 'omni-escrow-your-projects', exportedAt: new Date().toISOString(), projects: runs.map((r) => auditOf(r)?.file?.data ?? null).filter(Boolean) },
  });
  return (
    <section className="wallet-panel wallet-history" id="wallet-panel" aria-labelledby="wallet-history-title">
      <div className="wallet-head"><h2 id="wallet-history-title">{projects ? t('wallet.projects.title') : t('wallet.history.title', { id: scenario.id })}</h2></div>
      <p className="wallet-note">{t(projects ? 'wallet.projects.lead' : 'wallet.history.lead')}</p>
      <ol className="wallet-history-runs">
        {runs.map((r) => (
          <li key={r.key} className={`wallet-history-run is-${runOpen(r) ? 'open' : r.outcome}${reviewing === r.key ? ' is-on' : ''}`}>
            {runPlanName(r) ? <p className="wallet-history-line"><b>{runPlanName(r)}</b></p> : null}
            <p className="wallet-history-line">{runPlanName(r) ? runLabel(r) : <b>{runLabel(r)}</b>}</p>
            {runOpen(r)
              ? <RunningFor since={r.startedAt} />
              : <p className="wallet-note">{t(`wallet.history.outcome.${r.outcome}`)}</p>}
            <div className="wallet-run-actions">
              <button type="button" className={reviewing === r.key ? 'cta' : 'ghost'} aria-pressed={reviewing === r.key} onClick={() => onReview(r)}>
                <Icon name="check" size={12} /> {t(reviewing === r.key ? 'wallet.history.reading' : 'wallet.history.read')}
              </button>
            </div>
            <WalletRunActions audit={auditOf(r)} />
          </li>
        ))}
      </ol>
      <button type="button" className="cta" onClick={onPlayAgain}>{t(projects ? 'wallet.projects.new' : 'wallet.history.again')}</button>
      {projects && runs.length > 0 && (
        <button type="button" className="ghost" onClick={downloadAll}><Icon name="external" size={12} /> {t('wallet.projects.downloadAll')}</button>
      )}
      <p className="cell-note">{t(projects ? 'wallet.projects.kept' : 'wallet.history.kept')}</p>
    </section>
  );
}

export default memo(WalletHistory);
