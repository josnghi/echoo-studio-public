import { useEffect, useRef, useState } from 'react';
export const SIDEBAR_KEY = 'echoo.sidebar.collapsed';
export function readSidebar(): boolean | null {
  try {
    const raw = localStorage.getItem(SIDEBAR_KEY);
    return raw === 'true' ? true : raw === 'false' ? false : null;
  } catch {
    return null;
  }
}
export function useSidebar(editor: boolean) {
  const [collapsed, setCollapsed] = useState(() => readSidebar() ?? false);
  const chosen = useRef(readSidebar() !== null);
  useEffect(() => {
    if (editor && !chosen.current) setCollapsed(true);
  }, [editor]);
  const toggle = () => {
    chosen.current = true;
    setCollapsed((old) => {
      try {
        localStorage.setItem(SIDEBAR_KEY, String(!old));
      } catch {
        /* In-memory preference. */
      }
      return !old;
    });
  };
  return { collapsed, toggle };
}
