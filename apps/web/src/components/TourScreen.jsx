import { useCallback, useEffect, useMemo, useReducer, useState } from 'react';
import ScenarioScreen from './ScenarioScreen.jsx';
import { t } from '../copy/en.js';
import { scenarioById } from '../logic/scenarios.js';
import { currentChapter, initialTourState, TOUR_CHAPTERS, tourReducer } from '../logic/tour.js';

const clock = () => performance.now();

/**
 * Tour 'Play the demo': a playlist of two catalog scenarios, S1 then S2, played as two
 * chapters on the scenario screen itself (same levels, same graph, same Expected / Actual column), started by the
 * single click on the home page, no keyboard. This component only holds the playlist (logic/tour.js): the chapter
 * being played, the timer and the automatic switch to Simulate, announced by a
 * banner and the 'Simulated data' pill. Push: the FundsReleased / FundsRefunded notification is a step annotation of
 * the scenario screen.
 */
export default function TourScreen({ liveUrl, liveScenarios = null, scenarioTests = null, mode = 'simulate', onExit }) {
  const [tour, dispatch] = useReducer(tourReducer, undefined, initialTourState);
  // Run number: Replay remounts the scenario screen from the first chapter.
  const [run, setRun] = useState(0);
  // Reading level kept across chapters: the steps panel stays open in S2 if it was open in S1.
  const [showSteps, setShowSteps] = useState(false);

  /** One click: the whole S1 + S2 playlist with no input. */
  const launch = useCallback(() => {
    dispatch({ type: 'start', now: clock(), mode: mode ?? 'simulate', liveAvailable: liveUrl !== '' });
    setRun((r) => r + 1);
  }, [liveUrl, mode]);

  // Started by the 'Play the demo' click on the home page: nothing else to press.
  useEffect(() => {
    launch();
  }, [launch]);

  const onSwitched = useCallback(({ reason, stepId }) => dispatch({ type: 'liveUnavailable', reason, stepId }), []);
  // End of a chapter: the next one, or the end of the tour (the timer stops).
  const onChapterDone = useCallback(() => dispatch({ type: 'chapterDone', now: clock() }), []);

  const chapter = currentChapter(tour);
  const banner = tour.switched
    ? `${t(tour.switched.bannerKey)}${tour.switched.stepId ? ` ${t('live.switched.step', { step: tour.switched.stepId })}` : ''}`
    : null;
  const tourProps = useMemo(() => (chapter ? {
    chapter,
    number: tour.index + 1,
    total: TOUR_CHAPTERS.length,
    timer: tour.timer,
    banner,
    done: tour.done,
    showSteps,
    onSwitched,
    onChapterDone,
    onReplay: launch,
    onShowSteps: setShowSteps,
  } : null), [chapter, tour.index, tour.timer, tour.done, banner, showSteps, onSwitched, onChapterDone, launch]);

  if (!tourProps) return null;
  const scenario = scenarioById(chapter.scenarioId);
  return (
    <ScenarioScreen
      key={`${run}-${scenario.id}`}
      scenario={scenario}
      liveUrl={liveUrl}
      liveScenarios={liveScenarios}
      scenarioTests={scenarioTests}
      initialMode={tour.mode}
      onBack={onExit}
      tour={tourProps}
    />
  );
}
