import { describe, expect, it } from 'vitest';
import {
  loadingResultTileCount,
  preparedIdentityMatches,
  preparedPickerEntry,
  providerPickerIdentityObservation,
} from '../../apps/browser-worker/src/attached-chrome-session';

const uuid = 'fdb1b2f3-a558-4636-b151-e0360d35375b';
const identity = { kind: 'provider_uuid', value: uuid } as const;

describe('prepared receipt lookup in the Flow picker (live 2026-11-13)', () => {
  it('finds a UUID image that Flow names only by data-media-id', () => {
    const entries = new Map([
      [
        'flow_media_sha256_a',
        {
          mediaKind: 'image',
          canonicalMediaUrl: 'https://lh3.googleusercontent.com/opaque-signed-token',
          occurrences: 1,
          providerMediaId: uuid,
        },
      ],
      [
        'flow_media_sha256_b',
        {
          mediaKind: 'image',
          canonicalMediaUrl: 'https://lh3.googleusercontent.com/other',
          occurrences: 1,
          providerMediaId: '11111111-2222-4333-8444-555555555555',
        },
      ],
    ]);
    expect(preparedPickerEntry(entries, identity)).toBe('flow_media_sha256_a');
  });

  it('still finds a UUID in the /image/<uuid> path, and refuses two different UUIDs', () => {
    const byPath = providerPickerIdentityObservation(
      `https://flow-content.google/image/${uuid}`,
      null,
    );
    expect(preparedIdentityMatches(byPath, identity)).toBe(true);
    const conflicting = providerPickerIdentityObservation(
      `https://flow-content.google/image/${uuid}`,
      '11111111-2222-4333-8444-555555555555',
    );
    expect(preparedIdentityMatches(conflicting, identity)).toBe(false);
  });
});

describe('pre-Create baseline waits for loading tiles (headless live 2026-11-13)', () => {
  const item = (id: string, settled: boolean) => ({
    providerResultId: `flow_media_id_${id}`,
    imageReady: settled,
    videoReady: false,
    settled,
  });
  const inventory = (settled: boolean[], generatingCount: number, diagnostics?: number) => ({
    pageSessionOrdinal: 1,
    items: settled.map((value, index) => item(String(index), value)),
    generatingCount,
    ...(diagnostics === undefined
      ? {}
      : {
          readDiagnostics: {
            observedRelevantCount: settled.length,
            uncanonicalisableCount: 0,
            ambiguousIdentityCount: 0,
            unsettledRelevantCount: diagnostics,
          },
        }),
  });

  it('counts every unsettled tile, including ones Flow reports as generating', () => {
    expect(loadingResultTileCount(inventory([true, false, false], 0) as never)).toBe(2);
    expect(loadingResultTileCount(inventory([true, false, false], 0, 9) as never)).toBe(9);
    expect(loadingResultTileCount(inventory([true, false], 9, 9) as never)).toBe(9);
  });

  it('is zero once every tile has settled', () => {
    expect(loadingResultTileCount(inventory([true, true], 0, 0) as never)).toBe(0);
    expect(loadingResultTileCount(inventory([true, true], 0) as never)).toBe(0);
  });
});
