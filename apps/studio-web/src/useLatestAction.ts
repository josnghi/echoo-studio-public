import { useCallback, useRef } from 'react';
/** Stable view callbacks always consult the current render, including unsaved-change guards. */
export function useLatestAction<A extends unknown[], R>(action: (...args: A) => R) {
  const latest = useRef(action);
  latest.current = action;
  return useCallback((...args: A) => latest.current(...args), []);
}
