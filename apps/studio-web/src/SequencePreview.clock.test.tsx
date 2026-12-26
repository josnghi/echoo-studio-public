import { act, fireEvent, render } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import type { StudioBrowserClient } from '../../../packages/loopback-transport/src/browser-client/index';
import { SequencePreview, type SequenceControls } from './SequencePreview';
const clock = vi.hoisted(() => ({ position: 0 }));
vi.mock('./preview-audio-graph', () => ({
  PreviewAudioEngine: class {
    static afterPendingClose() {
      return Promise.resolve();
    }
    private playing = false;
    volume() {}
    async play(seconds: number) {
      clock.position = seconds;
      this.playing = true;
    }
    pause() {
      this.playing = false;
    }
    isPlaying() {
      return this.playing;
    }
    position() {
      return clock.position;
    }
    async close() {
      this.pause();
    }
  },
}));
beforeEach(() => {
  clock.position = 0;
  vi.useFakeTimers();
  vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue();
  vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => undefined);
  vi.spyOn(HTMLMediaElement.prototype, 'readyState', 'get').mockReturnValue(4);
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});
function fixture(slate = false) {
  const progress = vi.fn();
  let controls: SequenceControls | null = null;
  const view = render(
    <SequencePreview
      client={
        {
          studioManagedAssetUrl: () => '/fixture.mp4',
          fetchPreviewAudioPlan: async () => ({
            contentItemId: 'content',
            durationSamples: 960000,
            nativeEligible: false,
            clips: [],
            ducking: [],
            disclosures: [],
          }),
          fetchPreviewAudioChunk: vi.fn(),
        } as unknown as StudioBrowserClient
      }
      items={
        slate
          ? [
              { assetId: 'asset', start: 0, end: 2 },
              { assetId: null, start: 0, end: 1 },
              { assetId: 'asset', start: 0, end: 2 },
            ]
          : [{ assetId: 'asset', start: 0, end: 20 }]
      }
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
      onControls={(c) => {
        controls = c;
      }}
      onProgress={progress}
    />,
  );
  return { view, progress, controls: () => controls! };
}
test('async video seek readiness cannot replace newer audio transport progress', async () => {
  const f = fixture();
  await act(async () => f.controls().play());
  await act(async () => f.controls().seek(4));
  expect(f.progress).toHaveBeenLastCalledWith(4);
  clock.position = 6;
  act(() => vi.advanceTimersByTime(4));
  expect(f.progress).toHaveBeenLastCalledWith(6);
  fireEvent.seeked(f.view.container.querySelector('video')!);
  expect(f.progress).toHaveBeenLastCalledWith(6); // Old ready() would publish the captured4.
  f.view.unmount();
});
test('cut entry into a slate publishes live audio position rather than its start boundary', async () => {
  const f = fixture(true);
  await act(async () => f.controls().play());
  clock.position = 2.02;
  act(() => vi.advanceTimersByTime(4));
  expect(f.view.container.querySelector('figure')).toHaveAttribute('data-index', '1');
  expect(f.progress).toHaveBeenLastCalledWith(2.02); // Old slate entry would publish2.
  expect([...f.view.container.querySelectorAll('video')].every((v) => v.paused && v.muted)).toBe(
    true,
  );
  f.view.unmount();
});
test('explicit backwards and paused seeks still publish their requested target immediately', async () => {
  const f = fixture();
  await act(async () => f.controls().play());
  clock.position = 6;
  act(() => vi.advanceTimersByTime(4));
  await act(async () => f.controls().seek(2));
  expect(f.progress).toHaveBeenLastCalledWith(2);
  fireEvent.seeked(f.view.container.querySelector('video')!);
  expect(f.progress).toHaveBeenLastCalledWith(2);
  act(() => {
    f.controls().pause();
    f.controls().seek(1);
  });
  expect(f.progress).toHaveBeenLastCalledWith(1);
  clock.position = 9;
  fireEvent.seeked(f.view.container.querySelector('video')!);
  expect(f.progress).toHaveBeenLastCalledWith(1);
  f.view.unmount();
});
