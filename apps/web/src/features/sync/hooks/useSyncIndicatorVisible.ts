/**
 * Whether the header's sync chip is on screen, given whether a cycle runs
 * now. The rules (wait out a short delay, then stay a minimum time) are
 * `decideSyncIndicator`'s; this hook feeds it the clock and arms a timer for
 * the moment its answer would change by itself.
 */
import { useEffect, useRef, useState } from "react";
import {
  decideSyncIndicator,
  SYNC_INDICATOR_HIDDEN,
  type SyncIndicatorTimeline,
} from "../lib/sync-indicator-visibility";

export function useSyncIndicatorVisible(syncing: boolean): boolean {
  // The timeline outlives each effect run: a cycle that starts while the chip
  // lingers must find the time it appeared.
  const timelineRef = useRef<SyncIndicatorTimeline>(SYNC_INDICATOR_HIDDEN);
  const [visible, setVisible] = useState(false);

  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const evaluate = () => {
      const decision = decideSyncIndicator(timelineRef.current, syncing, Date.now());
      timelineRef.current = decision.timeline;
      setVisible(decision.visible);
      timer = decision.recheckInMs === null ? undefined : setTimeout(evaluate, decision.recheckInMs);
    };
    evaluate();
    return () => clearTimeout(timer);
  }, [syncing]);

  return visible;
}
