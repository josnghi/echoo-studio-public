import { useState, useCallback } from 'react';
import type { EditorLibraryShotView } from '../../../packages/loopback-transport/src/contracts/index';
function read<T>(storage: 'localStorage' | 'sessionStorage', key: string, fallback: T): T {
  try {
    const raw = window[storage].getItem(key);
    if (!raw) return fallback;
    const parsed: unknown = JSON.parse(raw);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as T)
      : fallback;
  } catch {
    return fallback;
  }
}
function store(storage: 'localStorage' | 'sessionStorage', key: string, value: unknown) {
  try {
    window[storage].setItem(key, JSON.stringify(value));
  } catch {
    /* View conveniences remain usable in memory. */
  }
}
export function useCheckedTakes(
  contentId: string,
  bucket: string | null,
  shot: EditorLibraryShotView | null,
) {
  const key = 'echoo.editor.checked.' + contentId;
  const [sets, setSets] = useState<Record<string, string[]>>(() => read('localStorage', key, {}));
  const defaults =
    shot?.takes
      .filter((t) => t.available)
      .slice(0, 4)
      .map((t) => t.assetId) ?? [];
  const checked = bucket && Array.isArray(sets[bucket]) ? sets[bucket] : defaults;
  const toggle = (scope: string, assetId: string, available: string[]) =>
    setSets((all) => {
      const ids = Array.isArray(all[scope]) ? all[scope] : available.slice(0, 4);
      const next = {
        ...all,
        [scope]: ids.includes(assetId) ? ids.filter((id) => id !== assetId) : [...ids, assetId],
      };
      store('localStorage', key, next);
      return next;
    });
  const reveal = (assetId: string) => {
    if (!bucket || checked.includes(assetId)) return;
    setSets((all) => {
      const next = {
        ...all,
        [bucket]: [
          ...(Array.isArray(all[bucket]) ? all[bucket] : checked).filter((id) => id !== assetId),
          assetId,
        ],
      };
      store('localStorage', key, next);
      return next;
    });
  };
  const checkedFor = useCallback(
    (scope: string, available: string[]) =>
      Array.isArray(sets[scope]) ? sets[scope] : available.slice(0, 4),
    [sets],
  );
  return { checked, toggle, reveal, checkedFor };
}
