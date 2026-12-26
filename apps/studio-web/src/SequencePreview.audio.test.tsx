import { act, fireEvent, render } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import type { StudioBrowserClient } from '../../../packages/loopback-transport/src/browser-client/index';
import type { PreviewAudioPlan } from '../../../packages/loopback-transport/src/contracts/index';
import { SequencePreview, type SequenceControls } from './SequencePreview';

const observed = vi.hoisted(() => ({
  position: null as number | null,
  engines: [] as Array<{
    metrics: { activeNodes: number; scheduledBytes: number };
    context: { state: string };
  }>,
}));
vi.mock('./preview-audio-graph', () => ({
  PreviewAudioEngine: class {
    static afterPendingClose() {
      return Promise.resolve();
    }
    metrics = { activeNodes: 0, scheduledBytes: 0 };
    context = { state: 'suspended' };
    private playing = false;
    private at = 0;
    constructor() {
      observed.engines.push(this);
    }
    volume() {}
    async play(seconds: number) {
      this.playing = true;
      this.at = seconds;
      this.context.state = 'running';
      this.metrics.activeNodes = 1;
      this.metrics.scheduledBytes = 100;
    }
    pause() {
      this.playing = false;
      this.metrics.activeNodes = 0;
      this.metrics.scheduledBytes = 0;
    }
    isPlaying() {
      return this.playing;
    }
    position() {
      return observed.position ?? this.at;
    }
    async close() {
      this.pause();
      this.context.state = 'closed';
    }
  },
}));
beforeEach(() => {
  observed.engines.length = 0;
  observed.position = null;
  vi.useFakeTimers();
  vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue();
  vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => undefined);
  vi.spyOn(HTMLMediaElement.prototype, 'readyState', 'get').mockReturnValue(4);
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});
const plan: PreviewAudioPlan = {
  contentItemId: 'content',
  durationSamples: 480000,
  nativeEligible: false,
  clips: [],
  ducking: [],
  disclosures: [],
};
function fixture(
  items: Array<{ assetId: string; start: number; end: number; fps?: number }> = [
    { assetId: 'asset', start: 0, end: 10 },
  ],
) {
  let resolve!: (plan: PreviewAudioPlan) => void;
  const read = vi.fn(
    () =>
      new Promise<PreviewAudioPlan>((done) => {
        resolve = done;
      }),
  );
  let controls: SequenceControls | null = null;
  const status = vi.fn();
  const view = render(
    <SequencePreview
      client={
        {
          studioManagedAssetUrl: () => '/fixture.mp4',
          fetchPreviewAudioPlan: read,
          fetchPreviewAudioChunk: vi.fn(),
        } as unknown as StudioBrowserClient
      }
      items={items}
      audio={{
        contentId: 'content',
        pin: {
          assemblyId: 'assembly',
          assemblyRevision: 1,
          timelineId: 'timeline',
          timelineRevision: 1,
        },
        nativeEligible: false,
      }}
      autoPlay={false}
      onControls={(value) => {
        controls = value;
      }}
      onAudioStatus={status}
    />,
  );
  return { view, read, status, controls: () => controls!, resolve: () => resolve(plan) };
}
test('one pending plan read serves rapid commands and only the last Play creates output', async () => {
  const f = fixture();
  expect(f.read).not.toHaveBeenCalled();
  act(() => {
    for (let n = 0; n < 10; n++) {
      f.controls().play();
      f.controls().seek(n / 30);
      f.controls().pause();
    }
    f.controls().play();
  });
  expect(f.read).toHaveBeenCalledTimes(1);
  await act(async () => {
    f.resolve();
  });
  expect(observed.engines).toHaveLength(1);
  expect(observed.engines[0]!.metrics.activeNodes).toBe(1);
  expect(f.status).toHaveBeenLastCalledWith('active');
  f.view.unmount();
  expect(observed.engines[0]!.metrics).toEqual({ activeNodes: 0, scheduledBytes: 0 });
  expect(observed.engines[0]!.context.state).toBe('closed');
});
test('a final Pause invalidates every pending continuation without constructing a context', async () => {
  const f = fixture();
  act(() => {
    f.controls().play();
    f.controls().seek(0.5);
    f.controls().pause();
  });
  await act(async () => {
    f.resolve();
  });
  expect(observed.engines).toHaveLength(0);
  expect(f.view.getByRole('button', { name: 'Phát xem thử' })).toBeVisible();
  f.view.unmount();
});
test('stale media events cannot override the multitrack transport intent', async () => {
  const f = fixture();
  act(() => f.controls().play());
  await act(async () => {
    f.resolve();
  });
  const video = f.view.container.querySelector('video')!;
  fireEvent.pause(video);
  expect(f.view.getByRole('button', { name: 'Tạm dừng xem thử' })).toBeVisible();
  expect(observed.engines[0]!.metrics.activeNodes).toBe(1);
  act(() => f.controls().pause());
  fireEvent.play(video);
  expect(f.view.getByRole('button', { name: 'Phát xem thử' })).toBeVisible();
  expect(observed.engines[0]!.metrics.activeNodes).toBe(0);
  expect([...f.view.container.querySelectorAll('video')].every((v) => v.muted)).toBe(true);
  f.view.unmount();
});

test.each(['continuous', 'source-gap', 'different-source'])(
  'multitrack cut handoff: %s preserves source continuity and seek ownership',
  async (kind) => {
    const f = fixture([
      { assetId: 'asset', start: 0, end: 1, fps: 30 },
      {
        assetId: kind === 'different-source' ? 'other' : 'asset',
        start: kind === 'source-gap' ? 3 : 1,
        end: kind === 'source-gap' ? 4 : 2,
        fps: 30,
      },
    ]);
    const video = f.view.container.querySelector('video')!;
    let mediaTime = 0;
    const seeks: number[] = [];
    Object.defineProperty(video, 'currentTime', {
      configurable: true,
      get: () => mediaTime,
      set: (value: number) => {
        seeks.push(value);
        mediaTime = value;
      },
    });
    vi.spyOn(HTMLMediaElement.prototype, 'paused', 'get').mockReturnValue(false);
    fireEvent.seeked(video);
    act(() => f.controls().play());
    await act(async () => f.resolve());
    mediaTime = 0.99;
    observed.position = 0.99;
    act(() => vi.advanceTimersByTime(4));
    const pause = vi.mocked(HTMLMediaElement.prototype.pause);
    pause.mockClear();
    seeks.length = 0;
    mediaTime = 1.004;
    observed.position = 1.004;
    act(() => vi.advanceTimersByTime(4));
    expect(f.view.container.querySelector('figure')).toHaveAttribute('data-index', '1');
    if (kind === 'continuous') {
      expect(pause).not.toHaveBeenCalled();
      expect(seeks).toEqual([]);
      expect(video.muted).toBe(true);
      expect(observed.engines[0]!.metrics.activeNodes).toBe(1);
    } else expect(pause).toHaveBeenCalled();
    f.view.unmount();
  },
);

test('a pre-cut video callback cannot release the spare-slot resync guard', async () => {
  const f = fixture([
    { assetId: 'asset', start: 0, end: 1, fps: 30 },
    { assetId: 'other', start: 3, end: 4, fps: 30 },
  ]);
  const [active, spare] = [...f.view.container.querySelectorAll('video')];
  let mediaTime = 3 + 1 / 30000;
  const seeks: number[] = [];
  const callbacks = new Map<number, (now: number, metadata: VideoFrameCallbackMetadata) => void>();
  let ticket = 0;
  Object.defineProperty(spare!, 'currentTime', {
    configurable: true,
    get: () => mediaTime,
    set: (value: number) => {
      seeks.push(value);
      mediaTime = value;
    },
  });
  Object.defineProperty(spare!, 'requestVideoFrameCallback', {
    configurable: true,
    value: (callback: (now: number, metadata: VideoFrameCallbackMetadata) => void) => {
      callbacks.set(++ticket, callback);
      return ticket;
    },
  });
  Object.defineProperty(spare!, 'cancelVideoFrameCallback', {
    configurable: true,
    value: (id: number) => callbacks.delete(id),
  });
  vi.spyOn(HTMLMediaElement.prototype, 'paused', 'get').mockReturnValue(false);
  fireEvent.seeked(active!);
  act(() => f.controls().play());
  await act(async () => f.resolve());
  const pause = vi.mocked(HTMLMediaElement.prototype.pause);
  pause.mockClear();
  seeks.length = 0;
  observed.position = 1.004;
  act(() => vi.advanceTimersByTime(4));
  expect(f.view.container.querySelector('figure')).toHaveAttribute('data-index', '1');
  expect(ticket).toBe(1);
  observed.position = 1.08;
  act(() => {
    callbacks.get(1)!(0, { mediaTime: 3 - 1 / 30 } as VideoFrameCallbackMetadata);
    vi.advanceTimersByTime(4);
  });
  expect(ticket).toBe(2);
  expect(pause).toHaveBeenCalledTimes(1);
  expect(seeks).toEqual([]);
  act(() => {
    callbacks.get(2)!(0, { mediaTime: 4 } as VideoFrameCallbackMetadata);
    vi.advanceTimersByTime(4);
  });
  expect(ticket).toBe(3);
  expect(pause).toHaveBeenCalledTimes(1);
  expect(seeks).toEqual([]);
  mediaTime = 3.08;
  act(() => {
    callbacks.get(3)!(0, { mediaTime: 3 } as VideoFrameCallbackMetadata);
    vi.advanceTimersByTime(4);
  });
  expect(pause).toHaveBeenCalledTimes(1);
  expect(seeks).toEqual([]);
  f.view.unmount();
});
