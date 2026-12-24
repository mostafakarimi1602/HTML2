import { useEffect, useRef } from 'react';

interface UseVisibilityPollingOptions {
  /** Polling interval in milliseconds when the tab is visible (default: 4000ms). */
  intervalMs?: number;
  /** Disable polling when false (e.g., while unauthenticated or missing route param). */
  enabled?: boolean;
  /** Callback invoked on interval ticks and when the tab becomes visible again. */
  onPoll: () => Promise<void>;
}

/**
 * Safely polls an async refresh callback while the document is visible:
 * - Never overlaps in-flight requests.
 * - Pauses automatically when the tab is hidden.
 * - Cleans up timers and listeners cleanly under unmount and React StrictMode.
 */
export function useVisibilityPolling({
  intervalMs = 4000,
  enabled = true,
  onPoll,
}: UseVisibilityPollingOptions): void {
  const onPollRef = useRef(onPoll);
  const inFlightRef = useRef(false);

  useEffect(() => {
    onPollRef.current = onPoll;
  }, [onPoll]);

  useEffect(() => {
    if (!enabled) return;

    let cancelled = false;
    let timerId: number | null = null;

    const clearTimer = () => {
      if (timerId !== null) {
        window.clearTimeout(timerId);
        timerId = null;
      }
    };

    const scheduleNext = () => {
      clearTimer();
      if (cancelled || document.visibilityState !== 'visible') return;
      timerId = window.setTimeout(() => {
        void runTick();
      }, intervalMs);
    };

    const runTick = async () => {
      if (cancelled || document.visibilityState !== 'visible') return;
      if (inFlightRef.current) {
        scheduleNext();
        return;
      }
      inFlightRef.current = true;
      try {
        await onPollRef.current();
      } catch {
        // Swallow rejected polling callbacks so timers remain safe and no unhandled rejection escapes.
      } finally {
        inFlightRef.current = false;
        if (!cancelled) {
          scheduleNext();
        }
      }
    };

    const handleVisibilityChange = () => {
      if (document.visibilityState === 'visible') {
        clearTimer();
        void runTick();
      } else {
        clearTimer();
      }
    };

    document.addEventListener('visibilitychange', handleVisibilityChange);
    scheduleNext();

    return () => {
      cancelled = true;
      clearTimer();
      document.removeEventListener('visibilitychange', handleVisibilityChange);
    };
  }, [enabled, intervalMs]);
}
