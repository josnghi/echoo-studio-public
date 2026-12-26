import { IconText } from './ui';
import { useEffect } from 'react';
export function EditorKeys({
  onFocus,
  onPlay,
  onMark,
  onStep,
  onSave,
  onCancel,
  onDelete,
  onUndo,
  onRedo,
  onZoom,
  dirty,
}: {
  onFocus?: () => void;
  onPlay: () => void;
  onMark: (end: 'in' | 'out') => void;
  onStep: (delta: number, seconds: boolean) => void;
  onSave: () => void;
  onCancel: () => void;
  onDelete: () => void;
  onUndo: () => void;
  onRedo: () => void;
  onZoom: (delta: number) => void;
  dirty: boolean;
}) {
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      const target = e.target instanceof HTMLElement ? e.target : null;
      const overlayEvent = e
        .composedPath()
        .some(
          (node) =>
            node instanceof Element &&
            node.matches('[role="menu"],[role="alertdialog"],[role="dialog"],.ui-popover'),
        );
      if (
        (e.defaultPrevented && (e.key !== 'Escape' || overlayEvent)) ||
        (!target?.closest('.editor-footage, .editor-toolbar') && target !== document.body) ||
        target?.closest('input,textarea,select,[contenteditable="true"]') ||
        e.altKey ||
        e.metaKey
      )
        return;
      const value = e.key.toLowerCase();
      if (document.querySelector('[role="alertdialog"],[role="dialog"],[role="menu"],.ui-popover'))
        return;
      if (value === 'escape' && document.fullscreenElement) return;
      if (e.ctrlKey) {
        if (value !== 'z') return;
        e.preventDefault();
        if (e.shiftKey) onRedo();
        else onUndo();
        return;
      }
      if (
        ![
          ' ',
          'f',
          'i',
          'o',
          'arrowleft',
          'arrowright',
          'enter',
          'escape',
          'delete',
          'backspace',
          '+',
          '=',
          '-',
        ].includes(value)
      )
        return;
      e.preventDefault();
      if (value === 'f') onFocus?.();
      else if (value === ' ') onPlay();
      else if (value === 'i' || value === 'o') onMark(value === 'i' ? 'in' : 'out');
      else if (value === 'arrowleft' || value === 'arrowright')
        onStep(value === 'arrowleft' ? -1 : 1, e.shiftKey);
      else if (value === 'enter') onSave();
      else if (value === 'escape') onCancel();
      else if (value === 'delete' || value === 'backspace') onDelete();
      else onZoom(value === '-' ? -1 : 1);
    };
    const leave = (e: BeforeUnloadEvent) => {
      if (dirty) {
        e.preventDefault();
        e.returnValue = '';
      }
    };
    window.addEventListener('keydown', key);
    window.addEventListener('beforeunload', leave);
    return () => {
      window.removeEventListener('keydown', key);
      window.removeEventListener('beforeunload', leave);
    };
  }, [onPlay, onMark, onStep, onSave, onCancel, onDelete, onUndo, onRedo, onZoom, dirty]);
  return (
    <details className="editor-key-help">
      <summary title="Phím tắt" aria-label="Phím tắt">
        <IconText>⌨</IconText>
      </summary>
      <div>
        Space · Phát/dừng
        <br />I / O · Điểm vào/ra
        <br />← / → · Một khung, Shift · Một giây
        <br />
        Enter · Lưu, Esc · Hủy
        <br />
        Delete · Xóa đoạn hoặc bỏ clip
        <br />
        Ctrl+Z / Ctrl+Shift+Z · Hoàn tác / Làm lại
        <br />+ / − · Zoom
      </div>
    </details>
  );
}
