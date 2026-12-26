import type {
  PreviewAudioClip,
  PreviewAudioPlan,
} from '../../../packages/loopback-transport/src/contracts/index';

const RATE = 48000,
  CHUNK = 480000,
  CACHE_CAP = 96 * 1024 * 1024,
  TOTAL_CAP = 128 * 1024 * 1024;
type Buffers = ReadonlyMap<string, AudioBuffer>;
export const previewChunkKey = (source: string, index: number, samples = CHUNK) =>
  `${source}:${String(index)}:${String(samples)}`;
export function previewEnvelope(clip: PreviewAudioClip, sample: number) {
  let gain = clip.gain;
  for (const fade of clip.envelopes) {
    let value = Math.max(0, Math.min(1, (sample - fade.start) / fade.length));
    if (fade.edge === 'out') value = 1 - value;
    gain *= fade.curve === 'qsin' ? Math.sin((value * Math.PI) / 2) : value;
  }
  return gain;
}
function copyClipSamples(
  clip: PreviewAudioClip,
  buffers: Buffers,
  start: number,
  count: number,
  channel: number,
  chunkSamples: number,
  target: Float32Array,
) {
  let i = Math.max(0, clip.start - start, clip.start - clip.sourceStart - start);
  const end = Math.min(
    count,
    clip.start + clip.length - start,
    clip.start + clip.sourceEnd - clip.sourceStart - start,
  );
  while (i < end) {
    const source = clip.sourceStart + start + i - clip.start;
    const regular = buffers.get(
      previewChunkKey(clip.sourceId, Math.floor(source / chunkSamples), chunkSamples),
    );
    const startup = regular
      ? undefined
      : buffers.get(previewChunkKey(clip.sourceId, Math.floor(source / RATE), RATE));
    const buffer = regular ?? startup,
      activeChunkSamples = regular ? chunkSamples : RATE;
    if (!buffer) throw new Error('PREVIEW_AUDIO_CHUNK_MISSING');
    const offset = source % activeChunkSamples,
      span = Math.min(end - i, activeChunkSamples - offset);
    const values = buffer.getChannelData(Math.min(channel, buffer.numberOfChannels - 1));
    target.set(values.subarray(offset, offset + span), i);
    i += span;
  }
}
export function previewWindowChunks(
  plan: PreviewAudioPlan,
  start: number,
  count: number,
  chunkSamples = plan.chunkSamples ?? CHUNK,
) {
  const keys = new Map<string, { sourceId: string; chunkIndex: number }>();

  for (const clip of plan.clips) {
    if (!clip.gain || clip.start >= start + count || clip.start + clip.length <= start) continue;
    const left = clip.sourceStart + Math.max(0, start - clip.start);
    const right = Math.min(
      clip.sourceEnd,
      clip.sourceStart + Math.min(clip.length, start + count - clip.start),
    );
    for (
      let index = Math.floor(left / chunkSamples);
      index <= Math.floor((right - 1) / chunkSamples);
      index++
    ) {
      if (index < 0 || index > (chunkSamples === CHUNK ? 720 : 7200))
        throw new Error('PREVIEW_AUDIO_SOURCE_RANGE');
      keys.set(previewChunkKey(clip.sourceId, index, chunkSamples), {
        sourceId: clip.sourceId,
        chunkIndex: index,
      });
    }
  }
  return keys;
}
/** The same graph constructor feeds live and OfflineAudioContext destinations. Pre-limiter only. */
export function buildPreviewAudioWindow(
  context: BaseAudioContext,
  plan: PreviewAudioPlan,
  buffers: Buffers,
  start: number,
  count: number,
  when: number | (() => number),
  master: AudioNode,
  detectors: number[] = [],
) {
  const live = plan.clips.filter(
    (c) => c.gain && c.start < start + count && c.start + c.length > start,
  );
  const prepared = live.map((clip) => {
    const data = context.createBuffer(2, count, RATE);
    for (let channel = 0; channel < 2; channel++)
      copyClipSamples(
        clip,
        buffers,
        start,
        count,
        channel,
        plan.chunkSamples ?? CHUNK,
        data.getChannelData(channel),
      );
    return { clip, data };
  });
  const duckCurves = plan.ducking.map((route, index) => {
    const curve = new Float32Array(count + 1);
    let state = detectors[index] ?? 0;
    const keys = prepared
      .filter((p) => route.keys.includes(p.clip.id))
      .map((p) => ({
        clip: p.clip,
        channels: [p.data.getChannelData(0), p.data.getChannelData(1)],
      }));
    for (let i = 0; i <= count; i++) {
      const at = Math.min(i, count - 1),
        sample = start + at;
      let peak = 0;
      for (let channel = 0; channel < 2; channel++) {
        let sum = 0;
        for (const key of keys)
          sum += (key.channels[channel]?.[at] ?? 0) * previewEnvelope(key.clip, sample);
        peak = Math.max(peak, Math.abs(sum));
      }
      const time = peak > state ? route.attackMs : route.releaseMs;
      const coefficient = Math.exp(-1 / ((RATE * Math.max(time, 0.01)) / 1000));
      state = coefficient * state + (1 - coefficient) * peak;
      const over = Math.max(0, 20 * Math.log10(Math.max(state, 1e-12)) - route.thresholdDb);
      curve[i] = Math.max(
        10 ** (-route.rangeDb / 20),
        10 ** ((-over * (1 - 1 / route.ratio)) / 20),
      );
    }
    detectors[index] = state;
    return curve;
  });
  const ready = prepared.map(({ clip, data }) => {
    let curve: Float32Array | undefined;
    if (clip.envelopes.length || plan.ducking.length) {
      curve = new Float32Array(count + 1);
      for (let i = 0; i <= count; i++) {
        let gain = previewEnvelope(clip, start + Math.min(i, count - 1));
        plan.ducking.forEach((route, index) => {
          if (route.destinations.includes(clip.id)) gain *= duckCurves[index]?.[i] ?? 1;
        });
        curve[i] = gain;
      }
    }
    return { clip, data, curve };
  });
  // Resolve the live anchor only AFTER copying PCM and assembling envelopes.
  const at = typeof when === 'function' ? when() : when;
  const nodes: AudioBufferSourceNode[] = [];
  for (const { clip, data, curve } of ready) {
    const source = context.createBufferSource(),
      gain = context.createGain();
    source.buffer = data;
    source.connect(gain);
    gain.connect(master);
    if (curve) gain.gain.setValueCurveAtTime(curve, at, count / RATE);
    else gain.gain.setValueAtTime(clip.gain, at);
    source.start(at, 0, count / RATE);
    source.onended = () => {
      source.disconnect();
      gain.disconnect();
      source.buffer = null;
    };
    nodes.push(source);
  }
  return { nodes, bytes: live.length * count * 8 };
}

type ChunkClient = {
  fetchPreviewAudioChunk(input: {
    contentItemId: string;
    sourceId: string;
    chunkIndex: number;
    chunkDurationSec?: 1 | 10;
    signal?: AbortSignal;
  }): Promise<ArrayBuffer>;
};
class AbortableSlots {
  active = 0;
  private readonly queue: Array<() => void> = [];
  constructor(private readonly cap: number) {}
  async acquire(signal: AbortSignal) {
    signal.throwIfAborted();
    if (this.active < this.cap) {
      this.active++;
      return;
    }
    await new Promise<void>((resolve, reject) => {
      const ready = () => {
        signal.removeEventListener('abort', abort);
        resolve();
      };
      const abort = () => {
        const i = this.queue.indexOf(ready);
        if (i >= 0) this.queue.splice(i, 1);
        reject(signal.reason instanceof Error ? signal.reason : new Error('PREVIEW_AUDIO_ABORTED'));
      };
      this.queue.push(ready);
      signal.addEventListener('abort', abort, { once: true });
      if (signal.aborted) abort();
    });
  }
  release() {
    const next = this.queue.shift();
    if (next) next();
    else this.active--;
  }
}
/** Bounded chunks only. Seek epochs own all requests/nodes; no whole-source browser decoding. */
export class PreviewAudioEngine {
  private static closing: Promise<void> = Promise.resolve();
  static afterPendingClose() {
    return PreviewAudioEngine.closing;
  }
  readonly context: AudioContext;
  readonly master: GainNode;
  readonly analyser: AnalyserNode;
  readonly metrics = {
    peakDecodedBytes: 0,
    decodedBytes: 0,
    scheduledBytes: 0,
    aborts: 0,
    evictions: 0,
    underruns: 0,
    activeNodes: 0,
    t_resumeMs: 0,
    t_prepareStartupMs: 0,
    contextStateBeforePlay: '' as AudioContextState | '',
    contextTimeBeforePlay: 0,
    contextTimeAtResume: 0,
    contextTimeAtSchedule: 0,
    firstContinuationRequestContextTime: null as number | null,
    minimumScheduledBytes: 0,
    firstSampleContextTime: 0,
    phases: [] as Array<{ t_queueWaitMs: number; t_httpTransferMs: number; t_decodeMs: number }>,
  };
  private readonly cache = new Map<string, AudioBuffer>();
  private readonly inFlight = new Map<string, Promise<AudioBuffer>>();
  private readonly nodes = new Map<AudioBufferSourceNode, number>();
  private readonly releases = new Map<AudioBufferSourceNode, () => void>();
  private epoch = 0;
  private controller = new AbortController();
  private timer: ReturnType<typeof setTimeout> | null = null;
  private playing = false;
  private next = 0;
  private anchor = 0;
  private detectors: number[] = [];
  private readonly fetchers = new AbortableSlots(4);
  private readonly decoders = new AbortableSlots(4);
  constructor(
    private readonly client: ChunkClient,
    readonly plan: PreviewAudioPlan,
    private readonly failure: (error: unknown) => void = () => undefined,
  ) {
    this.context = new AudioContext({ sampleRate: RATE });
    this.master = this.context.createGain();
    this.analyser = this.context.createAnalyser();
    this.master.connect(this.context.destination);
    this.master.connect(this.analyser);
  }
  volume(value: number) {
    this.master.gain.value = Math.max(0, Math.min(1, value));
  }
  private meter() {
    this.metrics.scheduledBytes = [...this.nodes.values()].reduce((sum, n) => sum + n, 0);
    this.metrics.activeNodes = this.nodes.size;
    this.metrics.minimumScheduledBytes = Math.min(
      this.metrics.minimumScheduledBytes,
      this.metrics.scheduledBytes,
    );
    this.metrics.decodedBytes =
      [...this.cache.values()].reduce((sum, b) => sum + b.length * b.numberOfChannels * 4, 0) +
      this.metrics.scheduledBytes +
      this.decoders.active * (this.plan.chunkSamples ?? CHUNK) * 8;
    this.metrics.peakDecodedBytes = Math.max(
      this.metrics.peakDecodedBytes,
      this.metrics.decodedBytes,
    );
    if (this.metrics.scheduledBytes < 0 || this.metrics.decodedBytes < 0)
      throw new Error('PREVIEW_AUDIO_ACCOUNTING_INVALID');
    if (this.metrics.decodedBytes > TOTAL_CAP) throw new Error('PREVIEW_AUDIO_MEMORY_LIMIT');
  }
  private async decode(
    key: string,
    sourceId: string,
    chunkIndex: number,
    signal: AbortSignal,
    chunkSamples: number,
  ) {
    const queued = performance.now();
    await this.fetchers.acquire(signal);
    let bytes: ArrayBuffer;
    let t_httpTransferMs: number;
    let t_queueWaitMs = performance.now() - queued;
    try {
      signal.throwIfAborted();
      const at = performance.now();
      bytes = await this.client.fetchPreviewAudioChunk({
        contentItemId: this.plan.contentItemId,
        sourceId,
        chunkIndex,
        chunkDurationSec: chunkSamples === RATE ? 1 : 10,
        signal,
      });
      t_httpTransferMs = performance.now() - at;
    } finally {
      this.fetchers.release();
    }
    signal.throwIfAborted();
    const decodeQueued = performance.now();
    await this.decoders.acquire(signal);
    t_queueWaitMs += performance.now() - decodeQueued;
    try {
      signal.throwIfAborted();
      this.meter();
      const at = performance.now();
      const buffer = await this.context.decodeAudioData(bytes);
      const t_decodeMs = performance.now() - at;
      signal.throwIfAborted();
      if (
        buffer.sampleRate !== RATE ||
        buffer.length !== chunkSamples ||
        buffer.numberOfChannels !== 2
      )
        throw new Error('PREVIEW_AUDIO_CHUNK_INVALID');
      let size = [...this.cache.values()].reduce(
        (sum, b) => sum + b.length * b.numberOfChannels * 4,
        0,
      );
      const bytesNeeded = buffer.length * buffer.numberOfChannels * 4;
      for (const [old, value] of this.cache) {
        if (size + bytesNeeded <= CACHE_CAP) break;
        this.cache.delete(old);
        this.metrics.evictions++;
        size -= value.length * value.numberOfChannels * 4;
      }
      this.cache.set(key, buffer);
      this.metrics.phases.push({ t_queueWaitMs, t_httpTransferMs, t_decodeMs });
      if (this.metrics.phases.length > 512) this.metrics.phases.shift();
      return buffer;
    } finally {
      this.decoders.release();
      this.meter();
    }
  }
  private load(
    key: string,
    sourceId: string,
    index: number,
    signal: AbortSignal,
    chunkSamples: number,
  ) {
    const hit = this.cache.get(key);
    if (hit) {
      this.cache.delete(key);
      this.cache.set(key, hit);
      return Promise.resolve(hit);
    }
    const active = this.inFlight.get(key);
    if (active) return active;
    const work = this.decode(key, sourceId, index, signal, chunkSamples);
    this.inFlight.set(key, work);
    void work
      .finally(() => {
        if (this.inFlight.get(key) === work) this.inFlight.delete(key);
      })
      .catch(() => undefined);
    return work;
  }
  async prepare(
    start: number,
    count: number,
    signal = this.controller.signal,
    chunkSamples = this.plan.chunkSamples ?? CHUNK,
  ) {
    const result = new Map<string, AudioBuffer>();
    await Promise.all(
      [...previewWindowChunks(this.plan, start, count, chunkSamples)].map(async ([key, value]) => {
        result.set(
          key,
          await this.load(key, value.sourceId, value.chunkIndex, signal, chunkSamples),
        );
      }),
    );
    return result;
  }
  pause() {
    this.playing = false;
    this.epoch++;
    this.controller.abort();
    this.metrics.aborts++;
    this.controller = new AbortController();
    this.inFlight.clear();
    if (this.timer !== null) clearTimeout(this.timer);
    this.timer = null;
    for (const node of [...this.nodes.keys()]) {
      const release = this.releases.get(node);
      node.onended = null;
      try {
        node.stop();
      } catch {
        /* already ended */
      }
      release?.();
      node.disconnect();
      node.buffer = null;
    }
    this.nodes.clear();
    this.releases.clear();
    this.detectors = [];
    this.meter();
  }
  /** Audible output time is the master; video follows the existing seek path. */
  position() {
    const stamp = this.context.getOutputTimestamp();
    const outputTime =
      stamp.performanceTime !== undefined &&
      stamp.performanceTime > 0 &&
      stamp.contextTime !== undefined
        ? Math.min(
            this.context.currentTime,
            stamp.contextTime + (performance.now() - stamp.performanceTime) / 1000,
          )
        : this.context.currentTime;
    return Math.max(0, Math.min(this.plan.durationSamples / RATE, outputTime - this.anchor));
  }
  isPlaying() {
    return this.playing;
  }
  async play(seconds: number) {
    this.metrics.contextStateBeforePlay = this.context.state;
    this.metrics.contextTimeBeforePlay = this.context.currentTime;
    this.metrics.firstContinuationRequestContextTime = null;
    this.pause();
    const epoch = this.epoch,
      signal = this.controller.signal;

    this.next = Math.max(0, Math.round(seconds * RATE));
    const count = Math.min(12000, this.plan.durationSamples - this.next);
    const startupReady = Math.min(24000, this.plan.durationSamples - this.next);
    if (count <= 0) return;
    let buffers: Map<string, AudioBuffer>;
    const resumeAt = performance.now();
    try {
      const results = await Promise.all([
        this.context.resume().then(() => {
          this.metrics.t_resumeMs = performance.now() - resumeAt;
          this.metrics.contextTimeAtResume = this.context.currentTime;
        }),
        this.prepare(this.next, startupReady, signal, RATE).then((value) => {
          this.metrics.t_prepareStartupMs = performance.now() - resumeAt;
          return value;
        }),
      ]);
      buffers = results[1];
    } catch (error) {
      if (signal.aborted || epoch !== this.epoch) return;
      throw error;
    }
    if (epoch !== this.epoch || signal.aborted) return;

    this.playing = true;
    this.schedule(buffers, this.next, count, true);
    this.next += count;
    this.timer = setTimeout(() => {
      void this.pump(epoch);
    }, 0);
  }
  private schedule(buffers: Buffers, start: number, count: number, initial = false) {
    const active = this.plan.clips.filter(
      (c) => c.gain && c.start < start + count && c.start + c.length > start,
    ).length;
    if (this.metrics.decodedBytes + active * count * 8 > TOTAL_CAP)
      throw new Error('PREVIEW_AUDIO_MEMORY_LIMIT');
    const built = buildPreviewAudioWindow(
      this.context,
      this.plan,
      buffers,
      start,
      count,
      () => {
        if (initial) {
          this.metrics.contextTimeAtSchedule = this.context.currentTime;
          this.anchor = this.context.currentTime + 0.005 - start / RATE;
          this.metrics.firstSampleContextTime = this.anchor + start / RATE;
        } else if (this.anchor + start / RATE < this.context.currentTime)
          throw new Error('PREVIEW_AUDIO_UNDERRUN');
        return this.anchor + start / RATE;
      },
      this.master,
      this.detectors,
    );
    for (const node of built.nodes) {
      this.nodes.set(node, count * 8);
      const original = node.onended;
      let released = false;
      const release = (event?: Event) => {
        if (released) return;
        released = true;
        node.onended = null;
        original?.call(node, event ?? new Event('ended'));
        this.nodes.delete(node);
        this.releases.delete(node);
        this.meter();
      };
      this.releases.set(node, () => release());
      node.onended = (event) => release(event);
    }
    this.meter();
  }
  availableContiguousSamples(start: number, maxCount: number) {
    const end = Math.min(this.plan.durationSamples, start + maxCount),
      chunkSamples = this.plan.chunkSamples ?? CHUNK;
    let cursor = start;
    while (cursor < end) {
      let until = end;
      for (const clip of this.plan.clips) {
        if (!clip.gain || clip.start + clip.length <= cursor) continue;
        if (clip.start > cursor) {
          until = Math.min(until, clip.start);
          continue;
        }
        until = Math.min(until, clip.start + clip.length);
        const source = clip.sourceStart + cursor - clip.start;
        if (source < 0) {
          until = Math.min(until, cursor - source);
          continue;
        }
        if (source >= clip.sourceEnd) continue;
        const regular = this.cache.get(
          previewChunkKey(clip.sourceId, Math.floor(source / chunkSamples), chunkSamples),
        );
        const startup = regular
          ? undefined
          : this.cache.get(previewChunkKey(clip.sourceId, Math.floor(source / RATE), RATE));
        if (!regular && !startup) return cursor - start;
        const span = regular ? chunkSamples : RATE;
        until = Math.min(until, cursor + Math.min(clip.sourceEnd - source, span - (source % span)));
      }
      if (until <= cursor) return cursor - start;
      cursor = until;
    }
    return cursor - start;
  }
  private async pump(epoch: number) {
    const signal = this.controller.signal;
    try {
      while (
        this.playing &&
        epoch === this.epoch &&
        this.next < this.plan.durationSamples &&
        this.anchor + this.next / RATE < this.context.currentTime + 0.75
      ) {
        const count = Math.min(12000, this.plan.durationSamples - this.next);
        const ready = this.availableContiguousSamples(this.next, count);
        if (ready > 0) {
          if (this.anchor + this.next / RATE < this.context.currentTime)
            throw new Error('PREVIEW_AUDIO_UNDERRUN');
          this.schedule(this.cache, this.next, ready);
          this.next += ready;
          continue;
        }
        // The first pass drains decoded startup PCM without issuing any I/O before output starts.
        if (this.context.currentTime < this.metrics.firstSampleContextTime) break;
        const runway = this.anchor + this.next / RATE - this.context.currentTime;
        this.metrics.firstContinuationRequestContextTime ??= this.context.currentTime;
        await this.prepare(
          this.next,
          count,
          signal,
          runway < 0.35 ? RATE : (this.plan.chunkSamples ?? CHUNK),
        );
        if (epoch !== this.epoch || signal.aborted) return;
        if (this.anchor + this.next / RATE < this.context.currentTime)
          throw new Error('PREVIEW_AUDIO_UNDERRUN');
        const available = this.availableContiguousSamples(this.next, count);
        if (!available) throw new Error('PREVIEW_AUDIO_CHUNK_MISSING');
        this.schedule(this.cache, this.next, available);
        this.next += available;
      }
      if (this.playing && epoch === this.epoch)
        this.timer = setTimeout(() => {
          void this.pump(epoch);
        }, 25);
    } catch (error) {
      if (epoch === this.epoch) {
        if (error instanceof Error && error.message === 'PREVIEW_AUDIO_UNDERRUN')
          this.metrics.underruns++;
        this.pause();
        this.failure(error);
      }
    }
  }
  async seek(seconds: number) {
    const resume = this.playing;
    this.pause();
    if (resume) await this.play(seconds);
  }
  async close() {
    this.pause();
    this.cache.clear();
    this.meter();
    if (this.context.state !== 'closed') {
      const closed = this.context.close();
      PreviewAudioEngine.closing = Promise.allSettled([PreviewAudioEngine.closing, closed]).then(
        () => undefined,
      );
      await closed;
    }
  }
}
