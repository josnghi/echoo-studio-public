import { render, screen, fireEvent } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { ClipTrimFields } from './ClipTrimFields';
const list = {
  frames: ['0', '512', '1024', '1536', '2048'],
  endPTS: '2560',
  timebase: { num: 1, den: 15360 },
  fps: { num: 30, den: 1 },
  streams: [0],
  maxOut: 5,
};
const clip = { id: 'clip', revision: 1, sourceInPTS: '512', sourceOutPTS: '2048' };
it('shows seconds and frame numbers, steps verified frames and keeps PTS inside the technical popover', () => {
  const onTrim = vi.fn();
  render(
    <ClipTrimFields
      clip={clip}
      bounds={{ inPTS: '0', outPTS: '2560' }}
      list={list}
      pending={false}
      onTrim={onTrim}
    />,
  );
  expect(screen.getByRole('spinbutton', { name: 'Cắt In clip' })).toHaveValue(0.033);
  expect(screen.getByText('s · khung 2')).toBeInTheDocument();
  expect(screen.queryByText(/PTS 512/)).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Cắt In +1 khung' }));
  expect(onTrim).toHaveBeenLastCalledWith('in', '1024');
  fireEvent.click(screen.getByRole('button', { name: 'Cắt Out −1 khung' }));
  expect(onTrim).toHaveBeenLastCalledWith('out', '1536');
  const input = screen.getByRole('spinbutton', { name: 'Cắt In clip' });
  fireEvent.change(input, { target: { value: '0.07' } });
  fireEvent.blur(input);
  expect(onTrim).toHaveBeenLastCalledWith('in', '1024');
  fireEvent.click(screen.getByText('Thông tin kỹ thuật', { selector: 'summary' }));
  fireEvent.click(screen.getByRole('button', { name: 'Kỹ thuật Cắt In' }));
  expect(screen.getByText('PTS 512 · timebase 1/15360')).toBeInTheDocument();
});
it('refuses stepping beyond the pinned source range and disables edits while a command is pending', () => {
  const onTrim = vi.fn();
  const { rerender } = render(
    <ClipTrimFields
      clip={clip}
      bounds={{ inPTS: '512', outPTS: '2048' }}
      list={list}
      pending={false}
      onTrim={onTrim}
    />,
  );
  expect(screen.getByRole('button', { name: 'Cắt In −1 khung' })).toBeDisabled();
  expect(screen.getByRole('button', { name: 'Cắt Out +1 khung' })).toBeDisabled();
  rerender(
    <ClipTrimFields
      clip={clip}
      bounds={{ inPTS: '0', outPTS: '2560' }}
      list={list}
      pending
      onTrim={onTrim}
    />,
  );
  expect(screen.getByRole('button', { name: 'Cắt In +1 khung' })).toBeDisabled();
  expect(onTrim).not.toHaveBeenCalled();
});
