import { act, fireEvent, render } from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';
import { SequencePreview, type SequenceControls } from './SequencePreview';
import type { StudioBrowserClient } from '../../../packages/loopback-transport/src/browser-client/index';

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

test.each(['clip-end', 'media-error', 'clip-to-clip'])(
  'ENGINE-A: %s commits a silent slate and never unmutes behind the old slate',
  (transition) => {
    vi.useFakeTimers();
    const paused = new WeakMap<HTMLMediaElement, boolean>();
    vi.spyOn(HTMLMediaElement.prototype, 'paused', 'get').mockImplementation(function (
      this: HTMLMediaElement,
    ) {
      return paused.get(this) ?? true;
    });
    const play = vi.spyOn(HTMLMediaElement.prototype, 'play').mockImplementation(function (
      this: HTMLMediaElement,
    ) {
      paused.set(this, false);
      return Promise.resolve();
    });
    vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(function (
      this: HTMLMediaElement,
    ) {
      paused.set(this, true);
    });
    vi.spyOn(HTMLMediaElement.prototype, 'readyState', 'get').mockReturnValue(4);
    const mutedSetter = Object.getOwnPropertyDescriptor(HTMLMediaElement.prototype, 'muted')!.set!;
    const writes: boolean[] = [],
      unsafe: boolean[] = [];
    vi.spyOn(HTMLMediaElement.prototype, 'muted', 'set').mockImplementation(function (
      this: HTMLMediaElement,
      value,
    ) {
      writes.push(value);
      if (!value && document.querySelector('.scene-slate')) unsafe.push(value);
      mutedSetter.call(this, value);
    });
    let controls: SequenceControls | null = null;
    const view = render(
      <SequencePreview
        client={{ studioManagedAssetUrl: () => '/synthetic.mp4' } as unknown as StudioBrowserClient}
        items={[
          { assetId: 'a', start: 0, end: 1 },
          { assetId: null, start: 0, end: 1 },
          { assetId: 'b', start: 0, end: 1 },
        ]}
        onControls={(value) => {
          controls = value;
        }}
      />,
    );
    const videos = [...view.container.querySelectorAll('video')],
      active = videos.find((v) => !v.hidden)!;
    expect(active.muted).toBe(false);
    writes.length = 0;
    if (transition === 'clip-end') {
      active.currentTime = 1;
      fireEvent.timeUpdate(active);
    } else if (transition === 'media-error') fireEvent.error(active);
    if (transition !== 'clip-to-clip') {
      expect(view.getByRole('img')).toBeVisible();
      expect(videos.every((v) => v.paused && v.muted)).toBe(true);
      expect(writes.every(Boolean)).toBe(true);
    }
    play.mockClear();
    // ENGINE-A: Addendum 1 — was exit asserted only after act commit
    act(() => {
      if (transition === 'media-error') controls!.retry?.(0);
      else controls!.seek(2);
      // readyState=4 drives ready synchronously; React has not committed the exit yet.
      expect(play).not.toHaveBeenCalled();
      expect(videos.every((v) => v.paused && v.muted)).toBe(true);
      if (transition !== 'clip-to-clip') expect(view.getByRole('img')).toBeVisible();
    });
    expect(view.queryByRole('img')).toBeNull();
    expect(play).toHaveBeenCalledTimes(1);
    expect(videos.find((v) => !v.hidden)!.paused).toBe(false);
    expect(videos.find((v) => !v.hidden)!.muted).toBe(false);
    expect(unsafe).toEqual([]);
    view.unmount();
  },
);

test('one clock plays and seeks slates silently, then failed media remains a slate until retry', () => {
  vi.useFakeTimers();
  vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue();
  const pause = vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => undefined);
  vi.spyOn(HTMLMediaElement.prototype, 'readyState', 'get').mockReturnValue(4);
  let now = 0;
  vi.spyOn(performance, 'now').mockImplementation(() => now);
  let controls: SequenceControls | null = null;
  const onError = vi.fn(),
    positions: number[] = [];
  const view = render(
    <SequencePreview
      client={{ studioManagedAssetUrl: () => '/synthetic.mp4' } as unknown as StudioBrowserClient}
      items={[
        { assetId: null, start: 0, end: 1, fps: 30, label: 'Giữ chỗ · Không phải footage' },
        { assetId: 'a', start: 0, end: 1, fps: 30 },
        { assetId: null, start: 0, end: 1, label: 'Khoảng trống' },
      ]}
      onControls={(v) => {
        controls = v;
      }}
      onMediaError={onError}
      onProgress={(v) => positions.push(v)}
    />,
  );
  expect(view.getByRole('img')).toHaveTextContent('Không phải footage');
  expect([...view.container.querySelectorAll('video')].every((v) => v.muted)).toBe(true);
  act(() => {
    now = 500;
    vi.advanceTimersByTime(4);
  });
  expect(positions.at(-1)).toBeCloseTo(0.5);
  act(() => controls!.pause());
  act(() => {
    now = 800;
    vi.advanceTimersByTime(100);
  });
  expect(positions.at(-1)).toBeCloseTo(0.5);
  act(() => controls!.play());
  act(() => {
    now = 1400;
    vi.advanceTimersByTime(4);
  });
  expect(view.container.querySelector('figure')).toHaveAttribute('data-index', '1');
  const video = [...view.container.querySelectorAll('video')].find((v) => !v.hidden)!;
  fireEvent.error(video);
  fireEvent.pause(video);
  expect(view.container.querySelector('figure')).toHaveAttribute('data-state', 'playing');
  expect(onError).toHaveBeenCalledWith(1);
  expect(view.getByRole('img')).toHaveTextContent('Không tải được nguồn');
  expect([...view.container.querySelectorAll('video')].every((v) => v.muted)).toBe(true);
  act(() => controls!.retry?.(1));
  expect(view.queryByRole('img')).toBeNull();
  act(() => controls!.seek(2.5));
  expect(view.getByRole('img')).toHaveTextContent('Khoảng trống');
  expect([...view.container.querySelectorAll('video')].every((v) => v.muted)).toBe(true);
  expect(pause).toHaveBeenCalled();
  view.unmount();
  expect(vi.getTimerCount()).toBe(0);
});
test('media clock stops on pause, refusal, finish and unmount; ended advances with an epoch', () => {
  vi.useFakeTimers();
  vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue();
  vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => undefined);
  vi.spyOn(HTMLMediaElement.prototype, 'readyState', 'get').mockReturnValue(4);
  let ended = false;
  vi.spyOn(HTMLMediaElement.prototype, 'ended', 'get').mockImplementation(() => ended);
  let controls: SequenceControls | null = null;
  const view = render(
    <SequencePreview
      client={{ studioManagedAssetUrl: () => '/synthetic.mp4' } as unknown as StudioBrowserClient}
      items={[
        { assetId: 'a', start: 0, end: 1 },
        { assetId: 'a', start: 0, end: 1 },
      ]}
      onControls={(v) => {
        controls = v;
      }}
    />,
  );
  expect(vi.getTimerCount()).toBe(1);
  act(() => controls!.pause());
  expect(vi.getTimerCount()).toBe(0);
  act(() => controls!.play());
  expect(vi.getTimerCount()).toBe(1);
  const video = view.container.querySelector('video')!;
  // Browser ended below the declared end: no currentTime threshold may gate advance.
  Object.defineProperty(video, 'currentTime', { configurable: true, value: 0.97, writable: true });
  ended = true;
  fireEvent.ended(video);
  expect(view.container.querySelector('figure')).toHaveAttribute('data-index', '1');
  fireEvent.seeked(video);
  // Old ended queued after same-element seek must be ignored while element.ended is false.
  ended = false;
  fireEvent.ended(video);
  expect(view.container.querySelector('figure')).not.toHaveAttribute('data-state', 'finished');
  ended = true;
  fireEvent.ended(video);
  expect(view.container.querySelector('figure')).toHaveAttribute('data-state', 'finished');
  expect(vi.getTimerCount()).toBe(0);
  act(() => controls!.play());
  expect(vi.getTimerCount()).toBe(1);
  view.unmount();
  expect(vi.getTimerCount()).toBe(0);
});
