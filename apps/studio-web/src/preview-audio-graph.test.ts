import { afterEach, describe, expect, it, vi } from 'vitest';
import { PreviewAudioEngine, previewChunkKey } from './preview-audio-graph';
import type { PreviewAudioPlan } from '../../../packages/loopback-transport/src/contracts/index';
class Source {
  buffer: FakeBuffer | null = null;
  onended: ((event: Event) => void) | null = null;
  connect() {}
  disconnect() {}
  start() {}
  stop() {}
}
class FakeBuffer {
  readonly numberOfChannels = 2;
  readonly sampleRate = 48000;
  private readonly channels: Float32Array[];
  constructor(readonly length: number) {
    this.channels = [new Float32Array(length), new Float32Array(length)];
  }
  getChannelData(index: number) {
    return this.channels[index]!;
  }
}
class FakeContext {
  currentTime = 0;
  state = 'suspended';
  sampleRate = 48000;
  destination = {};
  readonly sources: Source[] = [];
  async resume() {
    this.state = 'running';
  }
  async close() {
    this.state = 'closed';
  }
  createGain() {
    return {
      gain: { value: 1, setValueAtTime() {}, setValueCurveAtTime() {} },
      connect() {},
      disconnect() {},
    };
  }
  createAnalyser() {
    return { connect() {}, disconnect() {}, fftSize: 2048 };
  }
  createBuffer(_channels: number, count: number) {
    return new FakeBuffer(count);
  }
  createBufferSource() {
    const node = new Source();
    this.sources.push(node);
    return node;
  }
  async decodeAudioData(bytes: ArrayBuffer) {
    return new FakeBuffer(new Uint32Array(bytes)[0]!);
  }
}
const plan: PreviewAudioPlan = {
  contentItemId: 'content',
  durationSamples: 480000,
  nativeEligible: false,
  disclosures: [],
  ducking: [],
  clips: [
    {
      id: 'clip',
      trackId: 'audio',
      sourceId: 'source',
      sourceStart: 350400,
      sourceEnd: 960000,
      start: 0,
      length: 480000,
      gain: 1,
      envelopes: [],
    },
  ],
};
function fixture() {
  vi.useFakeTimers();
  vi.stubGlobal('AudioContext', FakeContext);
  const calls: number[] = [];
  const engine = new PreviewAudioEngine(
    {
      fetchPreviewAudioChunk: async (input) => {
        calls.push(input.chunkDurationSec ?? 10);
        return new Uint32Array([(input.chunkDurationSec ?? 10) * 48000]).buffer;
      },
    },
    structuredClone(plan),
  );
  return { engine, context: engine.context as unknown as FakeContext, calls };
}
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});
type Inspect = {
  nodes: Map<Source, number>;
  cache: Map<string, FakeBuffer>;
  meter(): void;
  schedule(buffers: Map<string, FakeBuffer>, start: number, count: number): void;
};
function exact(engine: PreviewAudioEngine) {
  const inspected = engine as unknown as Inspect;
  expect(engine.metrics.scheduledBytes).toBe(
    [...inspected.nodes.values()].reduce((a, b) => a + b, 0),
  );
  expect(engine.metrics.scheduledBytes).toBeGreaterThanOrEqual(0);
  expect(engine.metrics.decodedBytes).toBeGreaterThanOrEqual(0);
  expect(engine.metrics.activeNodes).toBe(inspected.nodes.size);
}
describe('Gate P exact node ownership', () => {
  it('releases a naturally ended node exactly once', async () => {
    const { engine, context } = fixture();
    await engine.play(0);
    exact(engine);
    expect(engine.metrics.scheduledBytes).toBe(12000 * 8);
    const node = context.sources[0]!,
      ended = node.onended!;
    ended(new Event('ended'));
    exact(engine);
    expect(engine.metrics.scheduledBytes).toBe(0);
    ended(new Event('ended'));
    exact(engine);
    expect(engine.metrics.scheduledBytes).toBe(0);
    await engine.close();
  });
  it('pause and stale ended callbacks cannot subtract from a later play epoch', async () => {
    const { engine, context } = fixture();
    await engine.play(0);
    const ended = context.sources[0]!.onended!;
    engine.pause();
    exact(engine);
    expect(engine.metrics.scheduledBytes).toBe(0);
    await engine.play(0);
    const before = engine.metrics.scheduledBytes;
    ended(new Event('ended'));
    exact(engine);
    expect(engine.metrics.scheduledBytes).toBe(before);
    await engine.close();
    exact(engine);
    expect(engine.metrics.scheduledBytes).toBe(0);
  });
  it('rapid seek, close and repeated cleanup retain exact ownership', async () => {
    const { engine } = fixture();
    await engine.play(0);
    for (let i = 0; i < 10; i++) {
      await engine.seek(i / 30);
      exact(engine);
    }
    engine.pause();
    exact(engine);
    expect(engine.metrics.scheduledBytes).toBe(0);
    await engine.close();
    await engine.close();
    exact(engine);
    expect(engine.metrics.scheduledBytes).toBe(0);
  });
  it('drains cached startup without issuing a ten-second request before the first clock tick', async () => {
    const { engine, context, calls } = fixture();
    await engine.play(0);
    await vi.advanceTimersByTimeAsync(25);
    exact(engine);
    expect(calls).toEqual([1]);
    expect(engine.metrics.scheduledBytes).toBe(33600 * 8);
    context.currentTime = 0.03;
    await vi.advanceTimersByTimeAsync(25);
    expect(calls).toContain(10);
    expect(engine.metrics.firstContinuationRequestContextTime).toBeGreaterThanOrEqual(
      engine.metrics.firstSampleContextTime,
    );
    await engine.close();
    exact(engine);
  });
  it('enforces the 128 MiB guard using owned bytes, with a valid low-memory control', async () => {
    const { engine } = fixture();
    await engine.play(0);
    exact(engine);
    engine.pause();
    const inspected = engine as unknown as Inspect;
    inspected.nodes.set(new Source(), 128 * 1024 * 1024);
    expect(() => inspected.meter()).toThrow('PREVIEW_AUDIO_MEMORY_LIMIT');
    inspected.nodes.clear();
    inspected.cache.clear();
    inspected.meter();
    expect(engine.metrics.decodedBytes).toBe(0);
    expect(previewChunkKey('source', 0)).toContain('source');
    await engine.close();
  });
});
