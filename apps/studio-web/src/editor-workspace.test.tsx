import { mediaQueue } from './media-queue';
import { act, fireEvent, render, renderHook, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { useSidebar, SIDEBAR_KEY } from './useSidebar';
import { decodePinnedRange } from './pinned-range-decoder';
import { usePinnedRanges } from './usePinnedRanges';
import { PreviewTile, nearestTile, requestPreviewStrip } from './PreviewTile';
import { CutPictures } from './CutPictures';
import { EditorKeys } from './EditorKeys';
import { useEditorHistory } from './useEditorHistory';
import type { StudioBrowserClient } from '../../../packages/loopback-transport/src/browser-client/index';
import type { EditorLibraryShotView } from '../../../packages/loopback-transport/src/contracts/index';
import type { PreviewStripView } from '../../../packages/loopback-transport/src/contracts/index';
const take = {
  assetId: 'asset_1',
  sha256: 'a'.repeat(64),
  mimeType: 'video/mp4',
  jobId: 'job_1',
  jobCreatedAt: '',
  candidateOrdinal: 1,
  available: true,
  unavailableReason: null,
  source: { sourceId: 'source_1', probes: [] },
};
const takes: EditorLibraryShotView['takes'] = [take];
beforeEach(() => localStorage.clear());
afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});
it('defaults the editor to collapsed, persists an explicit choice, and keeps it on other pages', () => {
  const hook = renderHook(({ editor }) => useSidebar(editor), { initialProps: { editor: false } });
  expect(hook.result.current.collapsed).toBe(false);
  hook.rerender({ editor: true });
  expect(hook.result.current.collapsed).toBe(true);
  act(() => hook.result.current.toggle());
  expect(localStorage.getItem(SIDEBAR_KEY)).toBe('false');
  hook.rerender({ editor: false });
  hook.rerender({ editor: true });
  expect(hook.result.current.collapsed).toBe(false);
  hook.unmount();
  expect(renderHook(() => useSidebar(true)).result.current.collapsed).toBe(false);
});
it('keeps the sidebar usable with blocked storage', () => {
  vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
    throw new Error('blocked');
  });
  vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
    throw new Error('blocked');
  });
  const hook = renderHook(() => useSidebar(true));
  expect(hook.result.current.collapsed).toBe(true);
  act(() => hook.result.current.toggle());
  expect(hook.result.current.collapsed).toBe(false);
});
it('decodes typed pinned ranges and fails closed for corrupt snapshots', () => {
  const row = {
    source_id: 'source_1',
    in_pts: '0',
    out_pts: '10',
    timebase_num: 1,
    timebase_den: 30,
  };
  expect(decodePinnedRange(row, takes)).toEqual({
    assetId: 'asset_1',
    inPTS: '0',
    outPTS: '10',
    timebase: { num: 1, den: 30 },
  });
  for (const invalid of [
    undefined,
    {},
    { ...row, out_pts: null },
    { ...row, in_pts: 3 },
    { ...row, timebase_den: 0 },
    { ...row, timebase_num: '1' },
    { ...row, out_pts: '0' },
    { ...row, source_id: 'other' },
  ])
    expect(decodePinnedRange(invalid, takes)).toBeNull();
});
it('reads each unresolved pin once in flight across rerenders and never substitutes its head', async () => {
  let resolve!: (value: unknown) => void;
  const read = vi.fn(
    () =>
      new Promise((r) => {
        resolve = r;
      }),
  );
  const client = { studioEditorRead: read } as unknown as StudioBrowserClient;
  const shot = {
    takes,
    segments: [{ segmentId: 'segment_1', revision: 2 }],
    assemblies: [],
  } as unknown as EditorLibraryShotView;
  const hook = renderHook(({ entries }) => usePinnedRanges(client, shot, entries), {
    initialProps: { entries: [{ segmentId: 'segment_1', segmentRevision: 1 }] },
  });
  hook.rerender({ entries: [{ segmentId: 'segment_1', segmentRevision: 1 }] });
  expect(read).toHaveBeenCalledTimes(1);
  expect(hook.result.current).toEqual({});
  await act(async () =>
    resolve({
      data: {
        snapshot: {
          source_id: 'source_1',
          in_pts: '2',
          out_pts: '5',
          timebase_num: 1,
          timebase_den: 30,
        },
      },
    }),
  );
  expect(hook.result.current['segment_1:1']?.inPTS).toBe('2');
  expect(read).toHaveBeenCalledTimes(1);
});
it('shows pending then a real same-origin tile and selects the nearest known PTS', async () => {
  vi.useFakeTimers();
  const ready: PreviewStripView = {
    status: 'ready',
    imagePath: '/__echoo/ui/preview-strips/a.jpg',
    tileWidth: 68,
    tileHeight: 120,
    tiles: [
      { frameIndex: 0, pts: '0' },
      { frameIndex: 20, pts: '100' },
    ],
  };
  const request = vi
    .fn()
    .mockResolvedValueOnce({ ...ready, status: 'pending', imagePath: undefined })
    .mockResolvedValue(ready);
  const client = { mediaPreviewStrip: request } as unknown as StudioBrowserClient;
  const view = render(<PreviewTile client={client} assetId="asset_1" pts="90" />);
  await act(async () => Promise.resolve());
  expect(view.container.querySelector('img')).toBeNull();
  expect(screen.getByText('Đang tạo hình xem trước…')).toBeInTheDocument();
  await act(async () => vi.advanceTimersByTimeAsync(500));
  expect(view.container.querySelector('svg image')).toHaveAttribute('href', ready.imagePath);
  expect(nearestTile(ready, '90')).toBe(1);
  expect(nearestTile(ready, '1')).toBe(0);
});
it('shows an honest unavailable tile with an actionable tooling link', async () => {
  const open = vi.fn();
  const client = {
    mediaPreviewStrip: vi.fn(async () => ({
      status: 'unavailable',
      reason: 'tooling_not_ready',
      tileWidth: 0,
      tileHeight: 0,
      tiles: [],
    })),
  } as unknown as StudioBrowserClient;
  const view = render(<PreviewTile client={client} assetId="asset_1" onOpenSystem={open} />);
  await waitFor(() =>
    expect(screen.getByText('Cần FFmpeg để có hình xem trước')).toBeInTheDocument(),
  );
  expect(view.container.querySelector('img')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Hệ thống → FFmpeg' }));
  expect(open).toHaveBeenCalledTimes(1);
});

it('cut pictures use only in-range tiles and show a placeholder when a short range contains none', () => {
  const request = vi.fn(),
    client = { mediaPreviewStrip: request } as unknown as StudioBrowserClient;
  const strip: PreviewStripView = {
    status: 'ready',
    imagePath: '/__echoo/ui/preview-strips/synthetic.jpg',
    tileWidth: 68,
    tileHeight: 120,
    tiles: [
      { frameIndex: 0, pts: '0' },
      { frameIndex: 100, pts: '100' },
      { frameIndex: 200, pts: '200' },
    ],
  };
  const range = {
    segmentId: 'segment',
    segmentRevision: 1,
    assetId: 'asset',
    inPTS: '100',
    outPTS: '201',
    timebase: { num: 1, den: 30 },
    seconds: 101 / 30,
  };
  const view = render(<CutPictures range={range} strip={strip} client={client} />);
  expect([...view.container.querySelectorAll('svg')].map((e) => e.getAttribute('viewBox'))).toEqual(
    ['68 0 68 120', '136 0 68 120'],
  );
  view.rerender(
    <CutPictures range={{ ...range, inPTS: '101', outPTS: '199' }} strip={strip} client={client} />,
  );
  expect(view.container.querySelectorAll('svg,img')).toHaveLength(0);
  expect(screen.getByText('Chưa có hình trong khoảng cắt này')).toBeInTheDocument();
  expect(request).not.toHaveBeenCalled();
});
it('deduplicates strip requests shared by library, row and cut while they are in flight', async () => {
  let resolve!: (v: PreviewStripView) => void;
  const request = vi.fn(
    () =>
      new Promise<PreviewStripView>((r) => {
        resolve = r;
      }),
  );
  const client = { mediaPreviewStrip: request } as unknown as StudioBrowserClient;
  mediaQueue(client).rows('asset', ['asset']);
  const a = requestPreviewStrip(client, 'asset'),
    b = requestPreviewStrip(client, 'asset');
  expect(a).toBe(b);
  await waitFor(() => expect(request).toHaveBeenCalledTimes(1));
  resolve({ status: 'pending', tileWidth: 68, tileHeight: 120, tiles: [] });
  await a;
  void requestPreviewStrip(client, 'asset');
  await waitFor(() => expect(request).toHaveBeenCalledTimes(2));
});
it('maps the editor keyboard and ignores text, numeric and editable fields', () => {
  const callbacks = {
    onPlay: vi.fn(),
    onMark: vi.fn(),
    onStep: vi.fn(),
    onSave: vi.fn(),
    onCancel: vi.fn(),
    onDelete: vi.fn(),
    onUndo: vi.fn(),
    onRedo: vi.fn(),
    onZoom: vi.fn(),
  };
  const { container } = render(
    <section className="editor-footage" tabIndex={0}>
      <EditorKeys {...callbacks} dirty />
      <input aria-label="seconds" type="number" />
      <textarea />
      <div contentEditable />
    </section>,
  );
  fireEvent.keyDown(window, { key: 'Delete' });
  expect(callbacks.onDelete).not.toHaveBeenCalled();
  const region = container.querySelector<HTMLElement>('.editor-footage')!;
  region.focus();
  for (const key of [
    ' ',
    'i',
    'o',
    'ArrowLeft',
    'ArrowRight',
    'Enter',
    'Escape',
    'Delete',
    '+',
    '-',
  ])
    fireEvent.keyDown(region, { key });
  fireEvent.keyDown(region, { key: 'ArrowRight', shiftKey: true });
  fireEvent.keyDown(region, { key: 'z', ctrlKey: true });
  fireEvent.keyDown(region, { key: 'z', ctrlKey: true, shiftKey: true });
  expect(callbacks.onPlay).toHaveBeenCalledTimes(1);
  expect(callbacks.onMark.mock.calls).toEqual([['in'], ['out']]);
  expect(callbacks.onStep.mock.calls).toEqual([
    [-1, false],
    [1, false],
    [1, true],
  ]);
  expect(callbacks.onSave).toHaveBeenCalledTimes(1);
  expect(callbacks.onCancel).toHaveBeenCalledTimes(1);
  expect(callbacks.onDelete).toHaveBeenCalledTimes(1);
  expect(callbacks.onUndo).toHaveBeenCalledTimes(1);
  expect(callbacks.onRedo).toHaveBeenCalledTimes(1);
  for (const target of container.querySelectorAll('input,textarea,[contenteditable]'))
    for (const key of ['i', 'Delete', 'Enter', 'z'])
      fireEvent.keyDown(target, { key, ctrlKey: key === 'z' });
  expect(callbacks.onSave).toHaveBeenCalledTimes(1);
  expect(callbacks.onDelete).toHaveBeenCalledTimes(1);
  expect(callbacks.onUndo).toHaveBeenCalledTimes(1);
  const event = new Event('beforeunload', { cancelable: true });
  window.dispatchEvent(event);
  expect(event.defaultPrevented).toBe(true);
});
it('retains refused undo actions, redoes acknowledged ones and retains only the latest delete', async () => {
  const hook = renderHook(() => useEditorHistory());
  const undo = vi.fn().mockResolvedValueOnce(false).mockResolvedValue(true),
    redo = vi.fn(() => true);
  act(() => hook.result.current.push({ kind: 'range', label: 'trim', undo, redo }));
  await act(() => hook.result.current.undo());
  expect(hook.result.current.undoLabel).toBe('trim');
  await act(() => hook.result.current.undo());
  expect(hook.result.current.redoLabel).toBe('trim');
  await act(() => hook.result.current.redo());
  expect(redo).toHaveBeenCalledTimes(1);
  act(() => {
    hook.result.current.push({ kind: 'delete', label: 'delete1', undo: () => true, redo });
    hook.result.current.push({ kind: 'delete', label: 'delete2', undo: () => true, redo });
  });
  await act(() => hook.result.current.undo());
  expect(hook.result.current.undoLabel).toBe('trim');
});
