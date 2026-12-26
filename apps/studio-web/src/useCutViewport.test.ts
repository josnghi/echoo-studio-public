import { describe, expect, it } from 'vitest';
import { cutTime, cutX } from './useCutViewport';

describe('cut rendered geometry', () => {
  const boxes = Array.from({ length: 20 }, (_, i) => ({
    left: i * 104,
    width: 100,
    start: i * 0.1,
    length: 0.1,
  }));
  it('keeps every sampled time inside its actual minimum-width clip, including the final edge', () => {
    for (const box of boxes)
      for (const fraction of [0, 0.2, 0.5, 0.99]) {
        const time = box.start + box.length * fraction,
          x = cutX(boxes, time);
        expect(x).toBeGreaterThanOrEqual(box.left - 0.001);
        expect(x).toBeLessThanOrEqual(box.left + box.width + 0.001);
        expect(cutTime(boxes, x)).toBeCloseTo(time, 6);
      }
    expect(cutX(boxes, 2)).toBe(2076);
  });
  it('catches the old proportional drift and clamps gaps, empty cuts and outside pointers', () => {
    expect((0.05 / 2) * 2076).not.toBe(cutX(boxes, 0.05));
    expect(cutTime(boxes, 102)).toBeCloseTo(0.1);
    expect(cutTime(boxes, -100)).toBe(0);
    expect(cutTime(boxes, 99999)).toBeCloseTo(2);
    expect(cutX([], 10)).toBe(0);
    expect(cutTime([], 100)).toBe(0);
  });
});
