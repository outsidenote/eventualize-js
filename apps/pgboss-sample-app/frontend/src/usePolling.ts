import { useEffect, useState } from "react";

/**
 * Calls `fetcher` now and then every `ms`. A new `fetcher` identity restarts polling and
 * clears `data` (use `useCallback` so it only changes with its inputs). A failed poll keeps
 * the last `data` and sets `error`.
 */
export function usePolling<T>(
  fetcher: () => Promise<T>,
  ms = 1000,
): { data: T | null; error: string | null } {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    setData(null);
    setError(null);
    const tick = (): void => {
      fetcher().then(
        (next) => {
          if (cancelled) return;
          setData(next);
          setError(null);
        },
        (e: Error) => {
          if (!cancelled) setError(e.message);
        },
      );
    };
    tick();
    const timer = setInterval(tick, ms);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [fetcher, ms]);

  return { data, error };
}
