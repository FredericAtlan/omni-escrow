import { memo, useEffect, useState } from 'react';
import { formatTimer, timerElapsedMs } from '../logic/tour.js';

const TIMER_REFRESH_MS = 200;
const clock = () => performance.now();

/**
 * Tour timer : tour only, top right, muted, 'mm:ss'. It refreshes itself while the tour runs, so the
 * scenario screen does not re-render on every tick; frozen once the tour ends (timer.endedAt).
 */
function TourTimer({ timer }) {
  const [now, setNow] = useState(clock);
  const running = Boolean(timer) && timer.endedAt === null;
  useEffect(() => {
    if (!running) return undefined;
    const id = setInterval(() => setNow(clock()), TIMER_REFRESH_MS);
    return () => clearInterval(id);
  }, [running]);
  return <span className="tour-timer" aria-hidden="true">{formatTimer(timerElapsedMs(timer, now))}</span>;
}

export default memo(TourTimer);
