import { describe, expect, it, vi } from 'vitest';
import { PreviewStrips, previewStripPlan } from '../../packages/application/src/preview-strips';
import { previewStripArguments } from '../../packages/adapters/src/media-tooling';
import type {
  PreviewStripCachePort,
  PreviewStripMetadata,
} from '../../packages/contracts/src/preview-strip';
import { FakeMediaTooling } from '../helpers/media-tooling';

const metadata: PreviewStripMetadata = {
  tileWidth: 68,
  tileHeight: 120,
  tiles: [{ frameIndex: 0, pts: '0' }],
};
function memory() {
  const stored = new Map<string, PreviewStripMetadata>();
  const cache: PreviewStripCachePort = {
    read: async (key) => stored.get(key) ?? null,
    write: async (key, value) => {
      stored.set(key, value);
    },
    image: async () => null,
  };
  return { stored, cache };
}
function barrier() {
  let release!: (value: Uint8Array) => void;
  const promise = new Promise<Uint8Array>((resolve) => {
    release = resolve;
  });
  return { promise, release };
}
describe('preview strips', () => {
  it('selects only verified indices and PTS, includes the poster and refuses unsupported spans', () => {
    const probe = new FakeMediaTooling().recorded('cfr').probe!;
    const plan = previewStripPlan(probe)!;
    expect(plan.tileHeight).toBe(120);
    expect(plan.tiles).toHaveLength(8);
    const frames = probe.streams.find((s) => s.kind === 'video')!.framePTS;
    for (const tile of plan.tiles) expect(tile.pts).toBe(frames[tile.frameIndex]);
    expect(plan.tiles.some((t) => t.frameIndex === Math.round((frames.length - 1) * 0.1))).toBe(
      true,
    );
    expect(previewStripPlan({ ...probe, status: 'unsupported' })).toBeNull();
    expect(
      previewStripPlan({ ...probe, streams: probe.streams.map((s) => ({ ...s, endPTS: null })) }),
    ).toBeNull();
  });
  it('uses a fixed shell-free filter argument, refusing injected or unordered indices', () => {
    const args = previewStripArguments(
      'D:\\Media\\a b.mp4',
      [0, 30, 299],
      'D:\\Runtime\\strip.jpg',
    );
    expect(args).toEqual([
      '-hide_banner',
      '-nostdin',
      '-v',
      'error',
      '-protocol_whitelist',
      'file',
      '-i',
      'file:D:\\Media\\a b.mp4',
      '-an',
      '-sn',
      '-dn',
      '-vf',
      "select='eq(n\\,0)+eq(n\\,30)+eq(n\\,299)',scale=-2:120,tile=3x1",
      '-frames:v',
      '1',
      '-fps_mode',
      'vfr',
      '-q:v',
      '5',
      'D:\\Runtime\\strip.jpg',
    ]);
    for (const indices of [
      [],
      [2, 1],
      [-1],
      [0, Number.NaN],
      Array.from({ length: 33 }, (_, i) => i),
    ])
      expect(() => previewStripArguments('a', indices, 'b')).toThrow('PREVIEW_STRIP_INVALID');
  });
  it('runs at most two renders, deduplicates in-flight keys and returns an immutable URL on a hit', async () => {
    const { cache } = memory(),
      queue = new PreviewStrips(cache);
    const gates = [barrier(), barrier(), barrier()];
    const renders = gates.map((g) => vi.fn(() => g.promise));
    expect((await queue.request('a', metadata, renders[0]!)).status).toBe('pending');
    await queue.request('a', metadata, renders[0]!);
    await queue.request('b', metadata, renders[1]!);
    await queue.request('c', metadata, renders[2]!);
    expect(renders.map((r) => r.mock.calls.length)).toEqual([1, 1, 0]);
    gates[0]!.release(new Uint8Array([1]));
    await vi.waitFor(() => expect(renders[2]).toHaveBeenCalledTimes(1));
    expect(await queue.request('a', metadata, renders[0]!)).toMatchObject({
      status: 'ready',
      imagePath: '/__echoo/ui/preview-strips/a.jpg',
    });
    gates[1]!.release(new Uint8Array([1]));
    gates[2]!.release(new Uint8Array([1]));
  });
  it('does not retry a failed render in a loop; the next observation reports the failure', async () => {
    const { cache } = memory(),
      queue = new PreviewStrips(cache);
    const render = vi.fn(async () => {
      throw new Error('failure');
    });
    await queue.request('a', metadata, render);
    await Promise.resolve();
    expect(await queue.request('a', metadata, render)).toMatchObject({
      status: 'unavailable',
      reason: 'failed',
    });
    expect(render).toHaveBeenCalledTimes(1);
    // An explicit new request may retry after the service rechecks its source.
    await queue.request('a', metadata, async () => new Uint8Array([1]));
    await vi.waitFor(async () =>
      expect((await queue.request('a', metadata, render)).status).toBe('ready'),
    );
  });
});
