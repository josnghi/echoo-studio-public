import { describe, expect, it } from 'vitest';
import { MediaQueue, MediaWorkCancelled } from './media-queue';
const flush = async () => {
  for (let i = 0; i < 12; i++) await Promise.resolve();
};
describe('26-take shared client loading queue', () => {
  it('prioritises monitor, checked rows then visible thumbnails, at most two in flight', async () => {
    const queue = new MediaQueue();
    const ids = Array.from({ length: 26 }, (_, i) => `take_${i}`);
    queue.rows(ids[2]!, [ids[0]!, ids[1]!, ids[2]!]);
    queue.watch(ids[3]!);
    const barriers = new Map<string, () => void>();
    const results = ids.map((id) =>
      queue
        .request(
          id,
          id,
          () =>
            new Promise<void>((resolve) => {
              barriers.set(id, resolve);
            }),
        )
        .catch((e: unknown) => e),
    );
    await flush();
    expect(queue.started).toEqual(['take_2', 'take_0']);
    expect(queue.peak).toBe(2);
    barriers.get('take_2')!();
    await flush();
    expect(queue.started).toEqual(['take_2', 'take_0', 'take_1']);
    barriers.get('take_0')!();
    await flush();
    expect(queue.started).toEqual(['take_2', 'take_0', 'take_1', 'take_3']);
    // Unchecked/off-screen work is never registered or rendered.
    queue.rows(null, []);
    barriers.get('take_1')!();
    barriers.get('take_3')!();
    await flush();
    expect(queue.started).toHaveLength(4);
    expect(
      (await Promise.all(results)).slice(4).every((e) => e instanceof MediaWorkCancelled),
    ).toBe(true);
  });
  it('cancels an unchecked queued take while a ready take remains usable', async () => {
    const queue = new MediaQueue();
    queue.rows('a', ['a', 'b', 'c']);
    let releaseA!: () => void, releaseB!: () => void;
    const a = queue.request(
      'a',
      'a',
      () =>
        new Promise<void>((r) => {
          releaseA = r;
        }),
    );
    const b = queue.request(
      'b',
      'b',
      () =>
        new Promise<void>((r) => {
          releaseB = r;
        }),
    );
    const c = queue.request('c', 'c', async () => 'must not start').catch((e: unknown) => e);
    await flush();
    queue.rows('a', ['a', 'b']);
    expect(await c).toBeInstanceOf(MediaWorkCancelled);
    releaseA();
    await a;
    expect(queue.started).toEqual(['a', 'b']);
    releaseB();
    await b;
    // A ready source can be operated independently of the unfinished b task.
    expect(await queue.request('edit-ready', 'a', async () => 'editable')).toBe('editable');
  });
});
