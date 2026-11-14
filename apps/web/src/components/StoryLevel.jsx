import { memo } from 'react';
import Icon from './Icon.jsx';
import LiveUnavailable from './LiveUnavailable.jsx';
import { t } from '../copy/en.js';
import { NOT_RUN_ON_TESTNET } from '../logic/live-availability.js';
import { scenarioSentence } from '../logic/live-scenarios.js';

/**
 * Level 1, story area: the one-sentence story and, inline, the notes of the selected mode: the
 * operator note in Real run, the wallet note in Your wallet, 'Fixture not available yet' when Simulate has no typed
 * fixture, and the Live unavailable state. Failure is shown as a line in the story, never as a banner
 * over the graph.
 */
function StoryLevel({
  scenario, mode, simAvailable, availability, liveIssue, liveError, onRetry, onUseSimulate, escrow = null, walletFollowing = false,
}) {
  // Real run and Your wallet: the story never announces an amount that is not the real escrow's (logic/live-scenarios.js).
  const story = scenarioSentence(scenario.summaryKey, { mode, escrow });
  if (mode === 'wallet') {
    // Your wallet: the visitor's own escrow, followed in the subgraph once locked; without the subgraph URL, only
    // the wallet panel (on-chain reads) follows it.
    return (
      <section className="story-area" aria-label={t(scenario.titleKey)}>
        <p className="story">{story}</p>
        {availability.reason === 'no_url'
          ? <p className="story-note"><Icon name="help" size={14} /> {t('wallet.graphOff')}</p>
          : <p className="story-note"><Icon name="bolt" size={14} /> {t('mode.wallet.note')}</p>}
        {liveIssue && walletFollowing && availability.reason !== 'no_url' && (
          <LiveUnavailable availability={{ available: false, reason: liveIssue }} error={liveError} onRetry={onRetry} onUseSimulate={onUseSimulate} />
        )}
      </section>
    );
  }
  if (scenario.live && availability.reason === NOT_RUN_ON_TESTNET) {
    // No testnet escrow for this scenario (config/live-scenarios.json): distinct from 'Live is unavailable'.
    return (
      <section className="story-area" aria-label={t(scenario.titleKey)}>
        <p className="story">{story}</p>
        {scenario.noteKey && <p className="story-note"><Icon name="help" size={14} /> {t(scenario.noteKey)}</p>}
        {mode === 'simulate' && !simAvailable && (
          <p className="story-note" title={t('picker.card.noFixture')}>
            <Icon name="help" size={14} /> {t('picker.card.noFixture')}
          </p>
        )}
        {mode === 'live' && <LiveUnavailable availability={availability} onUseSimulate={onUseSimulate} />}
      </section>
    );
  }
  const liveBlocked = scenario.live && availability.reason === 'no_url';
  return (
    <section className="story-area" aria-label={t(scenario.titleKey)}>
      <p className="story">{story}</p>
      {scenario.noteKey && <p className="story-note"><Icon name="help" size={14} /> {t(scenario.noteKey)}</p>}
      {mode === 'simulate' && !simAvailable && (
        <p className="story-note" title={t('picker.card.noFixture')}>
          <Icon name="help" size={14} /> {t('picker.card.noFixture')}
        </p>
      )}
      {!scenario.live && (
        <p className="story-note"><Icon name="dot" size={14} /> {t('live.unavailable.simOnly')}</p>
      )}
      {liveBlocked && <LiveUnavailable availability={availability} onUseSimulate={onUseSimulate} />}
      {mode === 'live' && scenario.live && !liveBlocked && !liveIssue && (
        <p className="story-note"><Icon name="bolt" size={14} /> {t('mode.realRun.operator')}</p>
      )}
      {mode === 'live' && liveIssue && !liveBlocked && (
        <LiveUnavailable
          availability={{ available: false, reason: liveIssue }}
          error={liveError}
          onRetry={onRetry}
          onUseSimulate={onUseSimulate}
        />
      )}
    </section>
  );
}

export default memo(StoryLevel);
