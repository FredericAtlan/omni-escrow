import { useSyncExternalStore } from 'react';
import RunAudit from './RunAudit.jsx';
import { runsOf, walletHistory } from '../logic/wallet-history.js';
import { t } from '../copy/en.js';

/**
 * The three doors of a project screen, always in the same place (the 3D page shows the same trio in its right
 * panel): 'Story · 3D' (the same project in 3D), 'Audit · real run' (the audit window of the recorded run, opened on
 * arrival with ?audit=1 and on the step named by the 3D page) and, when the project has one, 'Try it yourself' (the
 * 'Plan your own' form). Off the Real run, 'Proof' goes to the Real run address with its audit open.
 */
export default function ProjectTrio({ scenarioId, live, realRunHref = `#/scenario/${scenarioId}/real-run`, walletHref = null, autoOpen = false, focusStep = null }) {
  // Runs already played with the visitor's wallet in this browser: the door opens their list (audit, JSON, play again).
  const history = useSyncExternalStore(walletHistory.subscribe, walletHistory.getSnapshot, walletHistory.getSnapshot);
  const runs = runsOf(history, scenarioId).length;
  return (
    <nav className="plan-trio" aria-label={t('trio.aria')}>
      <a className="plan-trio-link is-story" href={`./pool-3d.html?scenario=${scenarioId}&view=3d`}>
        <span aria-hidden="true">🎬 </span>{t('trio.story')}
      </a>
      {live
        ? <RunAudit scenarioId={scenarioId} autoOpen={autoOpen} focusStep={focusStep} label={t('trio.proof')} className="plan-trio-link is-proof" />
        : <a className="plan-trio-link is-proof" href={`${realRunHref}?audit=1`}><span aria-hidden="true">🔍 </span>{t('trio.proof')}</a>}
      {walletHref && (
        <a className="plan-trio-link is-try" href={walletHref}>
          <span aria-hidden="true">👛 </span>{runs > 0 ? t('trio.yourRuns', { n: runs }) : t('trio.try')}
        </a>
      )}
    </nav>
  );
}
