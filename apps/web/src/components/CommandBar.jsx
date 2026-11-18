import { memo } from 'react';
import Icon from './Icon.jsx';
import ModeSwitch from './ModeSwitch.jsx';
import { t } from '../copy/en.js';

/**
 * Command bar of the scenario screen: the mode control and Play (Stop while running,
 * Replay once done) and, while a Real run plays, 'Switch to Simulate'. In 'Your wallet' there is no Play: the
 * visitor's own transactions drive the run (wallet panel), the bar shows the next action as status. Under the top bar on desktop; fixed to the bottom
 * of the screen on a phone (styles.css, 56 px, within thumb reach). One click plays the scenario: no keyboard input.
 * The mode and the reading level are independent: this bar never changes the level.
 * withPlay=false: the replay controls under the bar are shown and carry the only Play (one Play per screen).
 */
function CommandBar({
  mode, onModeChange, status, statusText, canPlay, playBlockedReason, onPlay, onStop,
  simulateDisabled, liveDisabled, onSwitchToSimulate, showWallet = false, withPlay = true,
}) {
  const running = status === 'running';
  const done = status === 'done';
  return (
    <div className="command-bar hud-command" role="group" aria-label={t('run.controls.aria')}>
      <ModeSwitch
        mode={mode}
        onChange={onModeChange}
        disabled={running && mode !== 'wallet'}
        simulateDisabled={simulateDisabled}
        liveDisabled={liveDisabled}
        showWallet={showWallet}
      />
      {mode === 'wallet' ? null : running ? (
        <button type="button" className="ghost" onClick={onStop}>
          <Icon name="stop" size={14} /> {t('run.stop')}
        </button>
      ) : !withPlay ? null : (
        <button type="button" className="cta" onClick={onPlay} disabled={!canPlay} title={playBlockedReason ?? undefined}>
          <Icon name={done ? 'replay' : 'play'} size={14} /> {t(done ? 'run.replay' : 'run.play')}
        </button>
      )}
      {running && mode === 'live' && onSwitchToSimulate && (
        <button type="button" className="ghost" onClick={onSwitchToSimulate}>{t('run.switchToSimulate')}</button>
      )}
      {statusText && <span className="status run-status">{statusText}</span>}
    </div>
  );
}

export default memo(CommandBar);
