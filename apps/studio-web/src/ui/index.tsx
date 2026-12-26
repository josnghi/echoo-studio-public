import {
  createContext,
  useContext,
  Children,
  isValidElement,
  useRef,
  type ButtonHTMLAttributes,
  type ReactElement,
  type ReactNode,
} from 'react';
import * as Context from '@radix-ui/react-context-menu';
import * as Dropdown from '@radix-ui/react-dropdown-menu';
import * as Tips from '@radix-ui/react-tooltip';
import * as ToastPrimitive from '@radix-ui/react-toast';
import * as DialogPrimitive from '@radix-ui/react-dialog';
import * as PopoverPrimitive from '@radix-ui/react-popover';
import './tokens.css';
import { IconText } from './IconText';
export { IconText } from './IconText';

const EditorScope = createContext(false);
export function EditorUiScope({ children }: { children: ReactNode }) {
  return <EditorScope.Provider value={true}>{children}</EditorScope.Provider>;
}
function useOverlayClass(name: string) {
  return name + (useContext(EditorScope) ? ' editor-overlay' : '');
}

type ButtonProps = ButtonHTMLAttributes<HTMLButtonElement> & {
  variant?: 'primary' | 'secondary' | 'ghost' | 'danger' | 'accent';
  size?: 'sm' | 'md' | 'lg';
  loading?: boolean;
  disabledReason?: string | undefined;
};
function controlLabel(children: ReactNode): string {
  return Children.toArray(children)
    .map((child) => {
      if (typeof child === 'string' || typeof child === 'number') return String(child);
      if (
        isValidElement<{ children?: ReactNode; 'aria-hidden'?: boolean | 'true' | 'false' }>(
          child,
        ) &&
        typeof child.type === 'string' &&
        child.props['aria-hidden'] !== true &&
        child.props['aria-hidden'] !== 'true'
      )
        return controlLabel(child.props.children);
      return '';
    })
    .join('');
}
export function Tooltip({ text, children }: { text: string; children: ReactElement }) {
  const overlay = useOverlayClass('ui-tooltip');
  return (
    <Tips.Provider delayDuration={250}>
      <Tips.Root>
        <Tips.Trigger asChild>{children}</Tips.Trigger>
        <Tips.Portal>
          <Tips.Content className={overlay} sideOffset={5}>
            {text}
            <Tips.Arrow />
          </Tips.Content>
        </Tips.Portal>
      </Tips.Root>
    </Tips.Provider>
  );
}
export function Button({
  variant = 'secondary',
  size = 'md',
  loading,
  disabledReason,
  title,
  className = '',
  children,
  disabled,
  ...props
}: ButtonProps) {
  const editor = useContext(EditorScope);
  const blocked = !!disabled || !!loading || !!disabledReason;
  const reason =
    disabledReason ??
    (blocked
      ? (title ?? 'Chưa thể thực hiện. Chờ dữ liệu sẵn sàng hoặc hoàn tất thao tác hiện tại.')
      : undefined);
  const iconOnly = !controlLabel(children)
    .replace(/[▶◀Ⅱ‖＋+−ⓘ⌨⠿🔒🔓◉⛶🗑↶↷☷⋯←→↔‹›▾│✓×↗]/gu, '')
    .trim();
  const control = (
    <button
      type="button"
      {...props}
      aria-label={
        props['aria-label'] ?? (controlLabel(children).trim() ? controlLabel(children) : title)
      }
      title={title ?? disabledReason ?? (iconOnly ? props['aria-label'] : undefined)}
      className={`ui-button ${iconOnly ? 'ui-icon' : ''} ${className}`}
      data-variant={variant}
      data-size={size}
      disabled={editor ? undefined : blocked}
      aria-disabled={blocked || undefined}
      onClick={(event) => {
        if (blocked) {
          event.preventDefault();
          event.stopPropagation();
          return;
        }
        props.onClick?.(event);
      }}
      aria-busy={loading ? true : undefined}
    >
      {loading ? 'Đang lưu…' : <IconText>{children}</IconText>}
    </button>
  );
  const tip = editor
    ? (reason ?? title ?? (iconOnly ? props['aria-label'] : undefined))
    : (disabledReason ?? title);
  return tip ? <Tooltip text={tip}>{control}</Tooltip> : control;
}

export function IconButton({
  label,
  tooltip,
  ...props
}: ButtonProps & { label: string; tooltip: string }) {
  return (
    <Button
      {...props}
      className={`ui-icon ${props.className ?? ''}`}
      aria-label={label}
      title={tooltip}
    />
  );
}
export type MenuAction = {
  label: string;
  run: () => void;
  disabled?: boolean;
  reason?: string;
  icon?: ReactNode;
  shortcut?: string;
};
export function Segmented({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="ui-segmented" role="group" aria-label={label}>
      {children}
    </div>
  );
}
export function FrameField({
  label,
  frame,
  children,
  onStep,
  disabledReason,
}: {
  label: string;
  frame: number | null;
  children: ReactNode;
  onStep: (delta: number) => void;
  disabledReason?: string;
}) {
  return (
    <div className="ui-frame-field">
      <span>{label}</span>
      <label>
        {children}
        <span className="frame-caption">s · khung {frame ?? '—'}</span>
      </label>
      {[-1, 1].map((delta) => (
        <IconButton
          key={delta}
          label={label + (delta < 0 ? ' −1 khung' : ' +1 khung')}
          tooltip={delta < 0 ? 'Lùi một khung' : 'Tiến một khung'}
          size="sm"
          {...(disabledReason ? { disabledReason } : {})}
          onClick={() => onStep(delta)}
        >
          {delta < 0 ? '‹' : '›'}
        </IconButton>
      ))}
    </div>
  );
}
export function Chip({
  children,
  tone = 'neutral',
}: {
  children: ReactNode;
  tone?: 'neutral' | 'saved' | 'dirty';
}) {
  return (
    <span className="ui-chip" data-tone={tone}>
      {children}
    </span>
  );
}

export function ContextMenu({
  children,
  actions,
}: {
  children: ReactElement;
  actions: MenuAction[];
}) {
  const editor = useContext(EditorScope);
  const overlay = useOverlayClass('ui-menu');
  const trigger = useRef<HTMLSpanElement>(null);
  const touchGesture = useRef(false);
  return (
    <Context.Root>
      <Context.Trigger
        asChild
        ref={trigger}
        onPointerDown={(event) => {
          touchGesture.current = event.pointerType === 'touch';
        }}
      >
        {children}
      </Context.Trigger>
      <Context.Portal>
        <Context.Content
          className={overlay}
          onFocusOutside={(event) => {
            if (
              touchGesture.current &&
              event.target instanceof Node &&
              trigger.current?.contains(event.target)
            )
              event.preventDefault();
          }}
          onPointerDownOutside={(event) => {
            const original = event.detail.originalEvent;
            // A held touch opens the menu before its compatibility click arrives. That release
            // belongs to the trigger gesture, rather than a new outside dismissal.
            if (
              original.pointerType === 'touch' &&
              original.target instanceof Node &&
              trigger.current?.contains(original.target)
            )
              event.preventDefault();
          }}
        >
          {actions.map((a) => (
            <Context.Item
              key={a.label}
              aria-label={a.label}
              aria-description={
                a.disabled
                  ? (a.reason ?? 'Chờ dữ liệu sẵn sàng hoặc hoàn tất thao tác hiện tại.')
                  : undefined
              }
              disabled={editor ? undefined : a.disabled}
              aria-disabled={a.disabled ?? undefined}
              onSelect={(event) => {
                if (a.disabled) event.preventDefault();
                else a.run();
              }}
            >
              {a.icon}
              <span>
                {a.label}
                {a.disabled && editor && (
                  <small className="ui-disabled-reason">
                    {a.reason ?? 'Chờ dữ liệu sẵn sàng hoặc hoàn tất thao tác hiện tại.'}
                  </small>
                )}
              </span>
              {a.shortcut && <kbd>{a.shortcut}</kbd>}
            </Context.Item>
          ))}
        </Context.Content>
      </Context.Portal>
    </Context.Root>
  );
}
export function Menu({ children, actions }: { children: ReactElement; actions: MenuAction[] }) {
  const editor = useContext(EditorScope);
  const overlay = useOverlayClass('ui-menu');
  return (
    <Dropdown.Root>
      <Dropdown.Trigger asChild>{children}</Dropdown.Trigger>
      <Dropdown.Portal>
        <Dropdown.Content className={overlay} sideOffset={4}>
          {actions.map((a) => (
            <Dropdown.Item
              key={a.label}
              aria-label={a.label}
              aria-description={
                a.disabled
                  ? (a.reason ?? 'Chờ dữ liệu sẵn sàng hoặc hoàn tất thao tác hiện tại.')
                  : undefined
              }
              disabled={editor ? undefined : a.disabled}
              aria-disabled={a.disabled ?? undefined}
              onSelect={(event) => {
                if (a.disabled) event.preventDefault();
                else a.run();
              }}
            >
              {a.icon}
              <span>
                {a.label}
                {a.disabled && editor && (
                  <small className="ui-disabled-reason">
                    {a.reason ?? 'Chờ dữ liệu sẵn sàng hoặc hoàn tất thao tác hiện tại.'}
                  </small>
                )}
              </span>
              {a.shortcut && <kbd>{a.shortcut}</kbd>}
            </Dropdown.Item>
          ))}
        </Dropdown.Content>
      </Dropdown.Portal>
    </Dropdown.Root>
  );
}
export function Dialog({
  title,
  open,
  onClose,
  children,
  showClose = true,
  className = '',
}: {
  className?: string;
  showClose?: boolean;
  title: string;
  open: boolean;
  onClose: () => void;
  children: ReactNode;
}) {
  const overlay = useOverlayClass('ui-dialog');
  const dim = useOverlayClass('ui-dialog-overlay');
  return (
    <DialogPrimitive.Root
      open={open}
      onOpenChange={(next) => {
        if (!next) onClose();
      }}
    >
      <DialogPrimitive.Portal>
        <DialogPrimitive.Overlay className={dim} />
        <DialogPrimitive.Content
          className={`${overlay} ${className}`}
          role="alertdialog"
          aria-describedby={undefined}
        >
          <DialogPrimitive.Title>{title}</DialogPrimitive.Title>
          {children}
          {showClose && (
            <DialogPrimitive.Close asChild>
              <Button>Đóng</Button>
            </DialogPrimitive.Close>
          )}
        </DialogPrimitive.Content>
      </DialogPrimitive.Portal>
    </DialogPrimitive.Root>
  );
}
export function Popover({
  trigger,
  children,
  label,
}: {
  trigger: ReactElement;
  children: ReactNode;
  label: string;
}) {
  const overlay = useOverlayClass('ui-popover');
  return (
    <PopoverPrimitive.Root>
      <PopoverPrimitive.Trigger asChild>{trigger}</PopoverPrimitive.Trigger>
      <PopoverPrimitive.Portal>
        <PopoverPrimitive.Content className={overlay} aria-label={label} sideOffset={5}>
          {children}
          <PopoverPrimitive.Close asChild>
            <Button>Đóng</Button>
          </PopoverPrimitive.Close>
        </PopoverPrimitive.Content>
      </PopoverPrimitive.Portal>
    </PopoverPrimitive.Root>
  );
}
export function Toast({
  text,
  action,
  onClose,
}: {
  text: string;
  action?: ReactNode;
  onClose: () => void;
}) {
  const overlay = useOverlayClass('ui-toast');
  return (
    <ToastPrimitive.Provider duration={5000} label="Thông báo">
      <ToastPrimitive.Root
        role="status"
        className={overlay}
        open
        onOpenChange={(next) => {
          if (!next) onClose();
        }}
      >
        <ToastPrimitive.Description>{text}</ToastPrimitive.Description>
        {action}
        <ToastPrimitive.Close asChild>
          <Button aria-label="Đóng thông báo">Đóng</Button>
        </ToastPrimitive.Close>
      </ToastPrimitive.Root>
      <ToastPrimitive.Viewport className="ui-toast-region" />
    </ToastPrimitive.Provider>
  );
}
