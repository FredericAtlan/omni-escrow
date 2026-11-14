import { memo } from 'react';
import Icon from './Icon.jsx';
import { t } from '../copy/en.js';
import { STATE } from '../logic/escrow-states.js';
import { stepTrail } from '../logic/picker.js';
import { cardCopy } from '../logic/scenarios.js';
import { walletScriptFor } from '../logic/wallet-scripts.js';
import { cssVar, fullLabel, stateStyle } from '../theme/state-style.js';

/**
 * One scenario 'cartridge' of the home page: id chip (mono), name, the key question as a plain
 * subtitle, one-line story, the trail of its expected steps, the outcome in words (end state tone + icon, the on-chain
 * state in the tooltip), then up to two actions:
 * - 'Test with your wallet' (green, primary; only with a wallet script; when timing matters (S5, E2), a discreet
 *   'advanced' mention on the trail; the estimated duration lives in the wallet panel) → mode Your wallet;
 * - 'See the real run' (secondary; only when the scenario was played on testnet) → mode Real run.
 * Without 'See the real run', the card keeps its mention: 'Simulate only' with its reason, or 'Not run on testnet yet'.
 * The card is not a button: its name is the button that shows the scenario's route in the hero animation, stretched
 * over the card (a click anywhere on the card body selects it), and the actions sit above it: they open the modes. No button inside a button; Tab reaches the name
 * then each action; every target is 44 px at least.
 */
function ScenarioCard({ scenario, played, onOpen, selected = false, onSelect }) {
  const copy = cardCopy(scenario, { played });
  const trail = stepTrail(scenario);
  const steps = trail.length === 1 ? t('picker.card.step') : t('picker.card.steps', { n: trail.length });
  const walletScript = walletScriptFor(scenario);
  const realRun = scenario.live && played === true;
  const end = stateStyle(STATE[scenario.endState], { fallback: scenario.endFallback });
  return (
    <li data-scenario={scenario.id} className={`lp-card${copy.noFixture ? ' is-sim-missing' : ''}${selected ? ' is-selected' : ''}`}>
      <div className="lp-card-inner">
        <span className="lp-card-head">
          <span className="lp-card-id">{copy.id}</span>
          <button type="button" className="lp-card-open" aria-label={copy.openLabel} aria-pressed={selected} onClick={() => onSelect?.(scenario.id)}>
            <span className="lp-card-name">{copy.name}</span>
          </button>
        </span>
        {copy.question && <span className="lp-card-question">{copy.question}</span>}
        <span className="lp-card-story" title={copy.story}>{copy.story}</span>
        <span className="lp-card-trail">
          <span className="lp-trail" aria-hidden="true">
            {trail.map((m) => <span key={m.id} className={`lp-mark is-${m.kind} tone-${m.tone}`} />)}
          </span>
          <span className="lp-trail-count">
            {steps}{copy.chapters && <> · {copy.chapters}</>}
            {walletScript?.advanced && <span className="lp-card-advanced" title={t('picker.card.advanced.title')}>{t('picker.card.advanced')}</span>}
          </span>
        </span>
        <span className="lp-card-foot">
          <span className="lp-card-outcome" style={{ '--oe-tone': cssVar(end.colorVar) }} title={`${t('picker.card.endsIn')}: ${fullLabel(end)}`}>
            <Icon name={end.icon} size={12} /> {copy.outcome}
          </span>
          {!realRun && (
            <span className={`lp-card-live is-${copy.liveTag}`}>{copy.mention}</span>
          )}
        </span>
        {copy.noFixture && (
          <span className="lp-card-nofixture" title={copy.noFixture}>
            <Icon name="help" size={12} /> {copy.noFixture}
          </span>
        )}
        {(walletScript || realRun || !copy.noFixture) && (
          <span className="lp-card-actions">
            {walletScript && (
              <button
                type="button"
                className="lp-card-wallet"
                aria-label={t(walletScript.advanced ? 'picker.card.tryWallet.ariaAdvanced' : 'picker.card.tryWallet.aria', { id: scenario.id })}
                onClick={() => onOpen(scenario.id, 'wallet')}
              >
                <span className="lp-card-wallet-label"><Icon name="wallet" size={14} /> {t('picker.card.tryWallet')}</span>
              </button>
            )}
            {realRun && (
              <button
                type="button"
                className="lp-card-real"
                aria-label={t('picker.card.realRun.aria', { id: scenario.id })}
                onClick={() => onOpen(scenario.id, 'live')}
              >
                <span className="lp-live-dot" aria-hidden="true" /> {t('picker.card.realRun')}
              </button>
            )}
            {!copy.noFixture && (
              <button
                type="button"
                className="lp-card-sim"
                aria-label={t('picker.card.simulate.aria', { id: scenario.id })}
                onClick={() => onOpen(scenario.id, 'simulate')}
              >
                <Icon name="play" size={12} /> {t('picker.card.simulate')}
              </button>
            )}
          </span>
        )}
      </div>
    </li>
  );
}

export default memo(ScenarioCard);
