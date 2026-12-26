import { describe, expect, it } from 'vitest';
import {
  captureArmedComposerEvidence,
  COMPOSER_DIAGNOSTIC_TEXT,
} from '../../apps/browser-worker/src/composer-evidence';
import type {
  SurfaceEvidenceContext,
  SurfaceEvidenceRecorder,
} from '../../apps/browser-worker/src/surface-evidence';

describe('armed composer evidence', () => {
  it('is unreachable by default: zero locate, fill, click, and evidence writes', async () => {
    let locates = 0;
    let fills = 0;
    const clicks = 0;
    let writes = 0;
    const result = await captureArmedComposerEvidence({
      enabled: false,
      context: { provider: 'google.flow', ladderOutcome: 'unresolved' },
      recorder: recorder(() => {
        writes += 1;
      }),
      port: {
        probe: probe(),
        locatePrompt: async () => {
          locates += 1;
          return {
            fill: async () => {
              fills += 1;
            },
          };
        },
      },
    });
    expect(result).toEqual({ outcome: 'disabled' });
    expect({ locates, fills, clicks, writes }).toEqual({
      locates: 0,
      fills: 0,
      clicks: 0,
      writes: 0,
    });
  });

  it('captures compose_armed_before and compose_armed_after around the fixed fill, then clears', async () => {
    const fills: string[] = [];
    const surfaces: string[] = [];
    const events: string[] = [];
    const result = await captureArmedComposerEvidence({
      enabled: true,
      context: { provider: 'google.flow', ladderOutcome: 'unresolved' },
      recorder: recorder((context) => {
        surfaces.push(context.surface);
        events.push(`capture:${context.surface}`);
      }),
      port: {
        probe: probe(),
        locatePrompt: async () => ({
          fill: async (value) => {
            fills.push(value);
            events.push(`fill:${value}`);
          },
        }),
      },
    });
    expect(result).toEqual({
      outcome: 'captured',
      filePaths: { before: 'evidence.json', after: 'evidence.json' },
    });
    expect(fills).toEqual([COMPOSER_DIAGNOSTIC_TEXT, '']);
    expect(surfaces).toEqual(['compose_armed_before', 'compose_armed_after']);
    expect(events).toEqual([
      'capture:compose_armed_before',
      `fill:${COMPOSER_DIAGNOSTIC_TEXT}`,
      'capture:compose_armed_after',
      'fill:',
    ]);
  });

  it('still clears the composer when the second capture throws after the diagnostic fill', async () => {
    const fills: string[] = [];
    let captures = 0;
    const result = await captureArmedComposerEvidence({
      enabled: true,
      context: { provider: 'google.flow', ladderOutcome: 'surface_changed' },
      recorder: recorder(() => {
        captures += 1;
        if (captures === 2) throw new Error('second capture failed');
      }),
      port: {
        probe: probe(),
        locatePrompt: async () => ({
          fill: async (value) => {
            fills.push(value);
          },
        }),
      },
    });
    expect(result).toMatchObject({ outcome: 'skipped', reason: 'interaction_failed' });
    expect(captures).toBe(2);
    expect(fills).toEqual([COMPOSER_DIAGNOSTIC_TEXT, '']);
  });

  it('records a prompt_not_found skip and never fills when exact prompt lookup fails', async () => {
    const fills = 0;
    let skipReason = '';
    const result = await captureArmedComposerEvidence({
      enabled: true,
      context: { provider: 'google.flow', ladderOutcome: 'surface_changed' },
      recorder: recorder(
        () => undefined,
        (reason) => {
          skipReason = reason;
        },
      ),
      port: {
        probe: probe(),
        locatePrompt: async () => undefined,
      },
    });
    expect(result).toEqual({
      outcome: 'skipped',
      reason: 'prompt_not_found',
      filePath: 'skip.json',
    });
    expect(fills).toBe(0);
    expect(skipReason).toBe('prompt_not_found');
  });
});

function probe() {
  return {
    pageUrl: () => 'https://labs.google/fx/tools/flow/project/opaque',
    observe: async () => ({
      elements: [],
      totalInteractiveElements: 0,
      shadowRootsTraversed: 0,
      shadowDepthBoundReached: false,
    }),
  };
}

function recorder(
  onRecord: (context: SurfaceEvidenceContext) => void = () => undefined,
  onArmSkip: (reason: string) => void = () => undefined,
): SurfaceEvidenceRecorder {
  return {
    record: async (context) => {
      onRecord(context);
      return 'evidence.json';
    },
    recordSettingsSkip: async () => 'settings-skip.json',
    recordComposerArmSkip: async (_context, _url, reason) => {
      onArmSkip(reason);
      return 'skip.json';
    },
  };
}
