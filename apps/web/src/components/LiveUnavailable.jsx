import { memo } from 'react';
import Icon from './Icon.jsx';
import { t } from '../copy/en.js';
import { NOT_RUN_ON_TESTNET, unavailableCopy } from '../logic/live-availability.js';

/**
 * Live unavailable: inline in the story area, never a modal, never over the
 * graph. VITE_SUBGRAPH_URL not set: one small line under the controls (Real run is disabled with its tooltip).
 * Network, HTTP or GraphQL error: a panel with one detail line from a copy key (never a raw error code), Retry and
 * 'Continue in Simulate'. The Actual column is never filled with simulated data: switching keeps what arrived.
 */
function LiveUnavailable({ availability, error, onRetry, onUseSimulate }) {
  if (availability.reason === NOT_RUN_ON_TESTNET) {
    // Scenario without testnet escrow (config/live-scenarios.json): its own line, distinct from 'Live is unavailable'.
    return (
      <p className="story-note" data-key="live.notRunOnTestnet">
        <Icon name="dot" size={14} /> {availability.label}
      </p>
    );
  }
  if (availability.reason === 'no_url') {
    return (
      <p className="live-hint" data-key="live.unavailable.body">
        <Icon name="cross" size={14} /> {t('live.unavailable.body')}
      </p>
    );
  }
  const copy = unavailableCopy(availability, error);
  return (
    <section className="live-unavailable" role="status" aria-live="polite">
      <div className="live-unavailable-text">
        <h2 className="live-unavailable-title" data-key="live.unavailable.title">
          <Icon name="cross" size={16} /> {copy.title}
        </h2>
        <p data-key="live.unavailable.unreachable">{copy.body}</p>
        {copy.detail && <p className="live-unavailable-detail" data-key="live.unavailable.networkError">{copy.detail}</p>}
        <p className="live-unavailable-offer" data-key="live.unavailable.offer">{copy.offer}</p>
      </div>
      <div className="live-unavailable-actions">
        {onRetry && (
          <button type="button" onClick={onRetry} data-key="live.unavailable.retry">{t('live.unavailable.retry')}</button>
        )}
        <button type="button" className="primary" onClick={onUseSimulate} data-key="live.unavailable.useSimulate">
          {t('live.unavailable.useSimulate')}
        </button>
      </div>
    </section>
  );
}

/**
 * Real run served from the recorded snapshot of the subgraph (logic/subgraph-snapshot.js): one exact line, 'Recorded
 * from our testnet run', with the date of the recording. The data are the subgraph's own response, never fictitious.
 */
export const RecordedNote = memo(function RecordedNote({ date = null }) {
  return (
    <p className="story-note live-recorded" role="status" data-key="live.recorded">
      <Icon name="dot" size={14} /> <strong>{t('live.recorded')}</strong>
      {date && <span className="live-recorded-detail"> · {t('live.recorded.detail', { date })}</span>}
    </p>
  );
});

export default memo(LiveUnavailable);
