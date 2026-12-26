import { describe, expect, it } from 'vitest';
import { planByteRange, strongAssetEtag } from '../../packages/application/src/media-delivery';

const etag = strongAssetEtag('a'.repeat(64));
const plan = (range?: string, ifRange?: string, size = 1000) =>
  planByteRange(range, ifRange, size, etag);

describe('M07 2a byte-range planning (RFC 9110 §14, D-206)', () => {
  it('serves the full body without Range', () => {
    expect(plan()).toEqual({ kind: 'full' });
  });

  it('plans a-b, open-ended a- and suffix -n', () => {
    expect(plan('bytes=0-99')).toEqual({ kind: 'partial', start: 0, end: 99 });
    expect(plan('bytes=900-5000')).toEqual({ kind: 'partial', start: 900, end: 999 });
    expect(plan('bytes=500-')).toEqual({ kind: 'partial', start: 500, end: 999 });
    expect(plan('bytes=-100')).toEqual({ kind: 'partial', start: 900, end: 999 });
    expect(plan('bytes=-5000')).toEqual({ kind: 'partial', start: 0, end: 999 });
    expect(plan('BYTES=0-0')).toEqual({ kind: 'partial', start: 0, end: 0 });
  });

  it('is unsatisfiable past the end or for an empty suffix', () => {
    expect(plan('bytes=1000-')).toEqual({ kind: 'unsatisfiable' });
    expect(plan('bytes=1000-1001')).toEqual({ kind: 'unsatisfiable' });
    expect(plan('bytes=-0')).toEqual({ kind: 'unsatisfiable' });
    expect(plan('bytes=0-1', undefined, 0)).toEqual({ kind: 'unsatisfiable' });
  });

  it('refuses malformed and multiple ranges as invalid (416), never as their first range', () => {
    for (const value of [
      'bytes=0-1,4-5',
      'bytes=0-1, 4-5',
      'bytes=-1,0-0',
      'bytes=abc',
      'bytes=5-2',
      'bytes=--1',
      'bytes=',
      'items=0-1',
      '0-1',
      'bytes=1.5-2',
      'bytes=0-1000000000000000',
    ])
      expect(plan(value), value).toEqual({ kind: 'invalid' });
  });

  it('honours If-Range only when it equals the strong ETag', () => {
    expect(plan('bytes=0-9', etag)).toEqual({ kind: 'partial', start: 0, end: 9 });
    expect(plan('bytes=0-9', `"sha256-${'b'.repeat(64)}"`)).toEqual({ kind: 'full' });
    expect(plan('bytes=0-9', 'Wed, 21 Oct 2026 07:28:00 GMT')).toEqual({ kind: 'full' });
    expect(plan('bytes=0-1,4-5', 'W/' + etag)).toEqual({ kind: 'full' });
  });

  it('derives a strong ETag from the stored digest', () => {
    expect(etag).toBe(`"sha256-${'a'.repeat(64)}"`);
  });
});
