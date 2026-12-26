import { act, fireEvent, render, renderHook, waitFor } from '@testing-library/react';
import type { ComponentProps } from 'react';
import { expect, it, vi } from 'vitest';
import type { StudioBrowserClient } from '../../../packages/loopback-transport/src/browser-client/index';
import type { PreviewStripView } from '../../../packages/loopback-transport/src/contracts/index';
import { SceneLane } from './SceneLane';
import { useScenePreviewStrips } from './SceneMode';
import { mediaQueue, MediaWorkCancelled } from './media-queue';
import { CutPictures } from './CutPictures';

const ready: PreviewStripView = {
  status: 'ready',
  tileWidth: 160,
  tileHeight: 90,
  imagePath: '/synthetic-strip.jpg',
  tiles: [
    { pts: '30', frameIndex: 30 },
    { pts: '60', frameIndex: 60 },
    { pts: '90', frameIndex: 90 },
  ],
};
it('Scene alone bootstraps pinned filmstrips without footage thumbnails or checked rows', async () => {
  const read = vi.fn().mockResolvedValue(ready);
  const client = { mediaPreviewStrip: read } as unknown as StudioBrowserClient;
  function ScenePictures() {
    const { strips } = useScenePreviewStrips(client, ['pin', 'pin']);
    return (
      <CutPictures
        client={client}
        range={{
          assetId: 'pin',
          segmentId: 'segment',
          segmentRevision: 1,
          inPTS: '30',
          outPTS: '120',
          timebase: { num: 1, den: 30 },
          seconds: 3,
        }}
        {...(strips.pin ? { strip: strips.pin } : {})}
      />
    );
  }
  const view = render(<ScenePictures />);
  await waitFor(() => expect(view.getAllByRole('img')).toHaveLength(3));
  expect(read).toHaveBeenCalledExactlyOnceWith('pin');
});
it('keeps retained pin interest during revisions and releases removed pins and unmounted Scene', async () => {
  const read = vi.fn().mockResolvedValue(ready);
  const client = { mediaPreviewStrip: read } as unknown as StudioBrowserClient;
  const queue = mediaQueue(client),
    watch = vi.spyOn(queue, 'watch');
  const hook = renderHook(({ ids }) => useScenePreviewStrips(client, ids), {
    initialProps: { ids: ['a', 'a'] },
  });
  await waitFor(() => expect(hook.result.current.strips.a?.status).toBe('ready'));
  hook.rerender({ ids: ['a', 'b'] });
  await waitFor(() => expect(hook.result.current.strips.b?.status).toBe('ready'));
  expect(watch.mock.calls).toEqual([['a'], ['b']]);
  hook.rerender({ ids: ['b'] });
  const removed = vi.fn();
  const pending = queue.request('removed-a', 'a', removed).catch((e: unknown) => e);
  await act(async () => {
    await Promise.resolve();
  });
  expect(removed).not.toHaveBeenCalled();
  queue.cancelQueued();
  expect(await pending).toBeInstanceOf(MediaWorkCancelled);
  hook.unmount();
  const unmounted = vi.fn();
  const last = queue.request('unmounted-b', 'b', unmounted).catch((e: unknown) => e);
  await Promise.resolve();
  expect(unmounted).not.toHaveBeenCalled();
  queue.cancelQueued();
  expect(await last).toBeInstanceOf(MediaWorkCancelled);
});
it('exports Scene position to the existing sampler and supports bounded frame/second/Home/End seeks', () => {
  type Props = ComponentProps<typeof SceneLane>;
  const onSeek = vi.fn<(value: number) => void>();
  const props = {
    scene: { sceneOrder: 1, shots: [] },
    assembly: {
      blocks: [],
      reservations: [{ markerId: 'hold', label: 'Giữ chỗ', frame: '0', endFrame: '90' }],
    },
    document: {
      output: { fps: { num: 30, den: 1 } },
      clips: [],
      tracks: [],
      markers: [],
      compositionGroups: [],
    },
    ranges: {},
    strips: {},
    library: {},
    client: {},
    editing: { pending: false },
    selected: null,
    time: 1,
    playing: false,
    seekSerial: 0,
    playSerial: 0,
    onSelect: vi.fn(),
    onControls: vi.fn(),
    onSeek,
  } as unknown as Props;
  const view = render(<SceneLane {...props} />);
  const ruler = view.getByRole('slider', { name: 'Vị trí bản dựng' });
  expect(ruler).toHaveAttribute('aria-valuenow', '1');
  expect(ruler).toHaveAttribute('aria-valuemax', '3');
  for (const key of ['ArrowRight', 'ArrowLeft', 'Home', 'End']) fireEvent.keyDown(ruler, { key });
  fireEvent.keyDown(ruler, { key: 'ArrowRight', shiftKey: true });
  expect(onSeek.mock.calls.map(([v]) => v)).toEqual([1 + 1 / 30, 1 - 1 / 30, 0, 3, 2]);
  view.rerender(<SceneLane {...props} time={3} />);
  fireEvent.keyDown(ruler, { key: 'ArrowRight' });
  expect(onSeek).toHaveBeenLastCalledWith(3);
  expect(ruler).toHaveAttribute('aria-valuenow', '3');
});
