import { fireEvent, render, screen } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import type { FilmView } from '../../../../packages/loopback-transport/src/contracts/index';
import { FilmSubtitles } from './FilmSubtitles';
import { I18nProvider } from '../i18n';
import { EditorUiScope } from '../ui';

const cue = { id: 'removed_cue', startFrame: '12', endFrame: '24', text: 'Câu đã mất hình' };
const view = {
  document: {
    output: { fps: { num: 24, den: 1 } },
    subtitles: {
      schemaVersion: 1,
      documentKind: 'subtitle',
      ref: { filmTimelineId: 't', filmRevision: 2 },
      cues: [cue],
      burnIn: false,
    },
  },
  spans: [{ id: 'a', kind: 'gap', startFrame: '0', endFrame: '48' }],
} as FilmView;

function mount(film: FilmView) {
  const onEdit = vi.fn();
  render(
    <I18nProvider locale="vi">
      <EditorUiScope>
        <FilmSubtitles view={film} onEdit={onEdit} disabled={false} time={0} />
      </EditorUiScope>
    </I18nProvider>,
  );
  return onEdit;
}

it('lists dropped cues before requesting confirmation for the exact drop set', () => {
  const onEdit = mount({
    ...view,
    subtitleStatus: {
      state: 'needs_reconform',
      reconform: { cues: [], dropped: [{ cue, reason: 'source_removed' }] },
    },
  });
  expect(screen.getByRole('listitem')).toHaveTextContent('Câu đã mất hình');
  expect(onEdit).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: /Xác nhận khớp lại và bỏ/u }));
  expect(onEdit).toHaveBeenCalledWith({ kind: 'reconformFilmSubtitles', droppedCueIds: [cue.id] });
});

it('edits the subtitle text and saves a burn-in choice on the frame clock', () => {
  const onEdit = mount(view);
  fireEvent.change(screen.getByLabelText('Nội dung'), { target: { value: 'Câu đã sửa' } });
  fireEvent.click(screen.getByRole('checkbox', { name: 'Ghi phụ đề trực tiếp lên hình' }));
  fireEvent.click(screen.getByRole('button', { name: 'Lưu phụ đề' }));
  expect(onEdit).toHaveBeenCalledWith({
    kind: 'setFilmSubtitles',
    subtitles: {
      burnIn: true,
      cues: [{ ...cue, text: 'Câu đã sửa' }],
    },
  });
});

it('keeps styling braces available for SRT and gives a clear error for burn-in', () => {
  const onEdit = mount(view);
  const text = '{\\i1}Nguyên văn';
  fireEvent.change(screen.getByLabelText('Nội dung'), { target: { value: text } });
  const burn = screen.getByRole('checkbox', { name: 'Ghi phụ đề trực tiếp lên hình' });
  const save = screen.getByRole('button', { name: 'Lưu phụ đề' });
  fireEvent.click(burn);
  fireEvent.click(save);
  expect(screen.getByRole('alert')).toHaveTextContent('Bỏ dấu ngoặc nhọn');
  expect(onEdit).not.toHaveBeenCalled();
  fireEvent.click(burn);
  fireEvent.click(save);
  expect(onEdit).toHaveBeenCalledWith({
    kind: 'setFilmSubtitles',
    subtitles: {
      burnIn: false,
      cues: [{ ...cue, text }],
    },
  });
});

it('lets a stale legacy burn-in cue with braces reconform as SRT without removing the text', () => {
  const previous = { ...cue, text: '{\\i1}Nguyên văn' };
  const onEdit = mount({
    ...view,
    document: {
      ...view.document,
      subtitles: { ...view.document.subtitles!, burnIn: true, cues: [previous] },
    },
    subtitleStatus: { state: 'needs_reconform', reconform: { cues: [previous], dropped: [] } },
  });
  fireEvent.click(screen.getByRole('button', { name: 'Khớp lại và chỉ xuất SRT' }));
  expect(onEdit).toHaveBeenCalledWith({
    kind: 'reconformFilmSubtitles',
    droppedCueIds: [],
    burnIn: false,
  });
});
