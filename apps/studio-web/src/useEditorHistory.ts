import { useRef, useState } from 'react';
export type EditorUndoAction = {
  label: string;
  kind: 'range' | 'delete';
  undo: () => Promise<boolean> | boolean;
  redo: () => Promise<boolean> | boolean;
};
export function useEditorHistory() {
  const [past, setPast] = useState<EditorUndoAction[]>([]),
    [future, setFuture] = useState<EditorUndoAction[]>([]);
  const busy = useRef(false);
  const push = (action: EditorUndoAction) => {
    setPast((old) => [
      ...(action.kind === 'delete' ? old.filter((a) => a.kind !== 'delete') : old),
      action,
    ]);
    setFuture([]);
  };
  const run = async (direction: 'undo' | 'redo') => {
    const action = (direction === 'undo' ? past : future).at(-1);
    if (!action || busy.current) return;
    busy.current = true;
    try {
      if (!(await action[direction]())) return;
      if (direction === 'undo') {
        setPast((old) => old.slice(0, -1));
        setFuture((old) => [...old, action]);
      } else {
        setFuture((old) => old.slice(0, -1));
        setPast((old) => [...old, action]);
      }
    } finally {
      busy.current = false;
    }
  };
  return {
    push,
    undo: () => run('undo'),
    redo: () => run('redo'),
    undoLabel: past.at(-1)?.label,
    redoLabel: future.at(-1)?.label,
    forgetDelete: () => {
      setPast((old) => old.filter((a) => a.kind !== 'delete'));
      setFuture((old) => old.filter((a) => a.kind !== 'delete'));
    },
    clear: () => {
      setPast([]);
      setFuture([]);
    },
  };
}
