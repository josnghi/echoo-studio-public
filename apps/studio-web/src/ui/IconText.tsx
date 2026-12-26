import {
  memo,
  Children,
  cloneElement,
  isValidElement,
  type ReactNode,
  type ReactElement,
} from 'react';
import {
  Play,
  Pause,
  Plus,
  Minus,
  Info,
  Keyboard,
  GripVertical,
  Lock,
  Unlock,
  Eye,
  Maximize,
  Trash2,
  Undo2,
  Redo2,
  List,
  MoreHorizontal,
  ArrowLeft,
  ArrowRight,
  ChevronLeft,
  ChevronRight,
  ChevronDown,
  Check,
  Film,
  Layers,
  Download,
  X,
} from 'lucide-react';
const icons = {
  '▶': Play,
  '◀': ChevronLeft,
  Ⅱ: Pause,
  '‖': Pause,
  '＋': Plus,
  '+': Plus,
  '−': Minus,
  'ⓘ': Info,
  '⌨': Keyboard,
  '⠿': GripVertical,
  '🔒': Lock,
  '🔓': Unlock,
  '◉': Eye,
  '⛶': Maximize,
  '🗑': Trash2,
  '↶': Undo2,
  '↷': Redo2,
  '☷': List,
  '⋯': MoreHorizontal,
  '←': ArrowLeft,
  '→': ArrowRight,
  '↔': GripVertical,
  '‹': ChevronLeft,
  '›': ChevronRight,
  '▾': ChevronDown,
  '│': GripVertical,
  '✓': Check,
  '①': Film,
  '②': Layers,
  '③': Download,
};
const pattern = new RegExp(
  '(' +
    Object.keys(icons)
      .map((v) => v.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&'))
      .join('|') +
    ')',
  'gu',
);
/** Converts existing translated control labels as well as literal icons to accessible SVGs. */
export const IconText = memo(function IconTextContent({
  children,
}: {
  children: ReactNode;
}): ReactNode {
  return Children.map(children, (child): ReactNode => {
    if (typeof child === 'string' && child.trim() === '×')
      return <X size={16} strokeWidth={1.8} aria-hidden="true" focusable="false" />;
    if (typeof child === 'string')
      return child.split(pattern).map((part, index) => {
        const Icon = icons[part as keyof typeof icons];
        return Icon ? (
          <Icon key={index} size={16} strokeWidth={1.8} aria-hidden="true" focusable="false" />
        ) : (
          part
        );
      });
    if (isValidElement<{ children?: ReactNode }>(child) && typeof child.type === 'string')
      return cloneElement(
        child as ReactElement<{ children?: ReactNode }>,
        {},
        <IconText>{child.props.children}</IconText>,
      );
    return child;
  });
});
