'use client';

import { Dispatch, SetStateAction, useCallback, useEffect, useRef, useState } from 'react';
import { api } from './api';

export interface UseApiOptions<T> {
  /** Value before the first answer arrives (default null) */
  initial?: T;
  /** Value to show when the request fails; without it the previous data stays and `error` is set */
  fallback?: T;
  /** Reload every this many milliseconds while the browser tab is visible */
  poll?: number;
  /** Called with every successful answer (e.g. to update a counter elsewhere) */
  onData?: (data: T) => void;
}

export interface UseApi<T> {
  data: T;
  setData: Dispatch<SetStateAction<T>>;
  error: string;
  /** Fetches the URL again; resolves when the new data is in place */
  reload: () => Promise<void>;
}

/**
 * GET a JSON endpoint into component state, the pattern most pages share:
 *  - reloads when the URL changes; `null` means "nothing to load yet";
 *  - answers to an older URL or an older reload are dropped, so a slow response never overwrites a newer one;
 *  - polling pauses while the tab is hidden and catches up when it is shown again, so idle tabs cost the
 *    server nothing.
 */
// NoInfer: the type comes from the explicit argument (or any), never from `fallback`/`initial`
export function useApi<T = any>(
  url: string | null,
  opts: UseApiOptions<NoInfer<T>> & { initial: NoInfer<T> },
): UseApi<T>;
export function useApi<T = any>(url: string | null, opts?: UseApiOptions<NoInfer<T>>): UseApi<T | null>;

export function useApi<T>(url: string | null, opts: UseApiOptions<T> = {}): UseApi<T | null> {
  const { poll } = opts;
  const [data, setData] = useState<T | null>(opts.initial ?? null);
  const [error, setError] = useState('');
  const optsRef = useRef(opts);
  const requestId = useRef(0);

  optsRef.current = opts;

  const reload = useCallback(async () => {
    if (!url) return;

    const id = ++requestId.current;

    try {
      const answer: T = await api.get(url);

      if (id !== requestId.current) return;

      setData(answer);
      setError('');
      optsRef.current.onData?.(answer);
    } catch (error: any) {
      if (id !== requestId.current) return;

      setError(error?.message || 'Request failed');

      if ('fallback' in optsRef.current) setData(optsRef.current.fallback as T);
    }
  }, [url]);

  useEffect(() => {
    reload();

    if (!poll) return;

    const tick = () => {
      if (!document.hidden) reload();
    };

    const timer = setInterval(tick, poll);

    document.addEventListener('visibilitychange', tick);

    return () => {
      clearInterval(timer);
      document.removeEventListener('visibilitychange', tick);
    };
  }, [reload, poll]);

  return { data, setData, error, reload };
}
