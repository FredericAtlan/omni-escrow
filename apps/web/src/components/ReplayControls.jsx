import { memo, useEffect } from 'react';
import Icon from './Icon.jsx';
import { t } from '../copy/en.js';
import { keyToReplayAction } from '../logic/replay.js';

/**
 * Replay controls shared by every scenario and by the pool plan, in Simulate and in Real run: previous step,
 * Play / Pause, next step and a cursor over the steps (logic/replay.js). The keyboard works on the whole screen:
 * space = Play / Pause, ← → = previous / next step (never inside a form field, never with a modifier, never while a
 * dialog is open). The keys are taken in the capture phase, so the scenario navigation does not also see them.
 * Props: { count, index, playing, onAction(action), label? (text of the current step), timeLabel? (time of the cursor,
 * e.g. 'Minute 12' of a plan's real run, shown in the same row, right after 'Step n of m') }.
 */
function ReplayControls({ count, index, playing, onAction, label = '', timeLabel = '', disabled = false }) {
  useEffect(() => {
    if (disabled || typeof window === 'undefined') return undefined;
    const onKey = (e) => {
      if (e.defaultPrevented || e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;
      if (typeof document !== 'undefined' && document.querySelector('dialog[open]')) return;
      const action = keyToReplayAction({ key: e.key, target: e.target });
      if (!action) return;
      e.preventDefault();
      onAction(action);
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [disabled, onAction]);
  const last = Math.max(0, count - 1);
  const position = count > 0 ? t('replay.position', { n: index + 1, total: count }) : t('replay.empty');
  return (
    <div className="replay-controls" role="group" aria-label={t('replay.aria')}>
      <button type="button" className="ghost icon-only replay-prev" disabled={disabled || index <= 0}
        aria-label={t('replay.prev')} title={`${t('replay.prev')} (←)`} onClick={() => onAction({ type: 'prev' })}>
        <Icon name="back" size={14} />
      </button>
      <button type="button" className="primary replay-play" disabled={disabled || count === 0}
        aria-pressed={playing} title={`${t(playing ? 'replay.pause' : 'replay.play')} (${t('replay.space')})`}
        onClick={() => onAction({ type: 'toggle' })}>
        {playing ? <span className="replay-pause-mark" aria-hidden="true" /> : <Icon name="play" size={14} />} {t(playing ? 'replay.pause' : 'replay.play')}
      </button>
      <button type="button" className="ghost icon-only replay-next" disabled={disabled || index >= last}
        aria-label={t('replay.next')} title={`${t('replay.next')} (→)`} onClick={() => onAction({ type: 'next' })}>
        <Icon name="next" size={14} />
      </button>
      <input
        type="range"
        className="replay-range"
        min="0"
        max={last}
        step="1"
        value={Math.min(index, last)}
        disabled={disabled || count <= 1}
        aria-label={t('replay.cursor')}
        aria-valuetext={label ? `${position} · ${label}` : position}
        onChange={(ev) => onAction({ type: 'seek', index: Number(ev.target.value) })}
      />
      <span className="replay-position">{position}</span>
      {timeLabel && <span className="replay-time">{timeLabel}</span>}
    </div>
  );
}

export default memo(ReplayControls);
