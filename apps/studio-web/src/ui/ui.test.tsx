import { render, screen, fireEvent } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { Button, Dialog, IconButton, EditorUiScope } from './index';
describe('editor interaction foundation', () => {
  it('replaces glyph icons in translated and nested button labels with lucide SVGs', () => {
    const { container } = render(
      <Button aria-label="Điều khiển">
        <span>🔒 ＋ ▶ ‖ ⓘ ⌨ ⠿</span>
      </Button>,
    );
    expect(screen.getByRole('button')).not.toHaveTextContent(/[🔒＋▶‖ⓘ⌨⠿]/u);
    expect(container.querySelectorAll('svg')).toHaveLength(7);
  });
  it('requires a named icon control and preserves disabled reasons', () => {
    const click = vi.fn();
    render(
      <IconButton
        label="Thêm đoạn"
        tooltip="Thêm vào bản dựng"
        disabledReason="Nguồn chưa sẵn sàng"
        onClick={click}
      >
        ＋
      </IconButton>,
    );
    expect(screen.getByRole('button', { name: 'Thêm đoạn' })).toBeDisabled();
    fireEvent.click(screen.getByRole('button'));
    expect(click).not.toHaveBeenCalled();
  });
  it('the dialog can close without another editor command', () => {
    const close = vi.fn();
    render(
      <Dialog title="Thử lại" open onClose={close}>
        <p>Server từ chối, tải lại rồi thử lại.</p>
      </Dialog>,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Đóng' }));
    expect(close).toHaveBeenCalledOnce();
  });
});

it('editor disabled buttons stay focusable, explain refusal and block click; enabled control works', () => {
  const click = vi.fn();
  const { rerender } = render(
    <EditorUiScope>
      <Button disabledReason="Thêm clip vào bản dựng để tiếp tục" onClick={click}>
        Tiếp
      </Button>
    </EditorUiScope>,
  );
  const button = screen.getByRole('button');
  expect(button).not.toBeDisabled();
  expect(button).toHaveAttribute('aria-disabled', 'true');
  button.focus();
  expect(button).toHaveFocus();
  fireEvent.click(button);
  expect(click).not.toHaveBeenCalled();
  rerender(
    <EditorUiScope>
      <Button onClick={click}>Tiếp</Button>
    </EditorUiScope>,
  );
  fireEvent.click(screen.getByRole('button'));
  expect(click).toHaveBeenCalledOnce();
});
