// 'Your projects': a project still marked open in this browser (no release or refund read yet) is read again from the
// subgraph while the list is shown, so a step refunded by the CRON or paid by Reactive while its page was closed shows
// its outcome instead of a running stopwatch. Reads stop once every escrow of the project is closed in the index.
import { useEffect, useMemo } from 'react';
import { createLiveSource } from '../logic/sources/live-source.js';
import { runOpen, runRecord, walletHistory } from '../logic/wallet-history.js';
import { escrowsSettled } from '../logic/subgraph-lag.js';

const POLL_MS = 15000;
const schedule = (fn, ms) => {
  const id = setTimeout(fn, ms);
  return () => clearTimeout(id);
};

/** The run with the events read from the subgraph (its own start kept when nothing earlier is read). */
export function refreshedRun(run, events) {
  const next = runRecord({ ...run, events, now: run.startedAt });
  return next;
}

export function useRefreshOpenRuns(runs, liveUrl) {
  const open = useMemo(() => (Array.isArray(runs) ? runs : []).filter(runOpen), [runs]);
  const key = open.map((r) => r.key).join('|');
  useEffect(() => {
    if (!liveUrl || open.length === 0) return undefined;
    const sources = open.map((run) => {
      const seen = [];
      const source = createLiveSource({
        url: liveUrl, fetch: (...args) => window.fetch(...args), intervalMs: POLL_MS, schedule,
        escrowId: run.escrowIds[0], escrowIds: [...run.escrowIds],
      });
      source.start(
        (ev) => { seen.push(ev); },
        () => {},
        () => {
          if (seen.length > 0) walletHistory.save(refreshedRun(run, seen));
          if (escrowsSettled(seen, run.escrowIds)) source.stop();
        },
      );
      return source;
    });
    return () => sources.forEach((s) => s.stop());
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, liveUrl]);
}
