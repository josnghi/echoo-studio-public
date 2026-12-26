import { describe, expect, it } from 'vitest';
import {
  createKocScriptSchema,
  kocScriptFieldsSchema,
  kocScriptsListOptionsSchema,
  updateKocScriptSchema,
  MAX_SCENE_DURATION_SECONDS,
  MAX_SCRIPT_SCENES,
} from '../../packages/contracts/src/index';

const projectId = 'project_11111111111111111111111111111111';
const profileId = 'koc_profile_11111111111111111111111111111111';
const scriptId = 'koc_script_11111111111111111111111111111111';

const scene = (order: number) => ({
  order,
  description: `Scene ${String(order)}`,
  durationSeconds: 5,
});

function minimalInput(overrides: Record<string, unknown> = {}) {
  return { projectId, profileId, title: 'Launch script', ...overrides };
}

describe('KOC script contracts', () => {
  it('applies documented defaults on create', () => {
    const parsed = kocScriptFieldsSchema.parse({ profileId, title: '  Launch script  ' });
    expect(parsed).toEqual({
      profileId,
      title: 'Launch script',
      brief: '',
      burnSubtitles: false,
      scenes: [],
      referenceIds: [],
    });
  });

  it('accepts a contiguous scene order and the maximum scene count', () => {
    const scenes = Array.from({ length: MAX_SCRIPT_SCENES }, (_, index) => scene(index + 1));
    expect(createKocScriptSchema.safeParse(minimalInput({ scenes })).success).toBe(true);
    expect(MAX_SCENE_DURATION_SECONDS).toBe(24 * 60 * 60);
    expect(
      createKocScriptSchema.safeParse(
        minimalInput({ scenes: [{ ...scene(1), durationSeconds: 24 }] }),
      ).success,
    ).toBe(true);
  });

  describe('negative controls', () => {
    const rejected: Array<[string, Record<string, unknown>, string, string?]> = [
      ['unknown field', minimalInput({ unexpectedField: 1 }), '', 'unrecognized_keys'],
      ['missing title', { projectId, profileId }, 'title', 'invalid_type'],
      ['empty title', minimalInput({ title: '   ' }), 'title'],
      ['oversized title', minimalInput({ title: 'a'.repeat(121) }), 'title'],
      ['missing profile id', { projectId, title: 'x' }, 'profileId', 'invalid_type'],
      ['invalid profile id', minimalInput({ profileId: 'Not An Id' }), 'profileId'],
      ['oversized brief', minimalInput({ brief: 'a'.repeat(2001) }), 'brief'],
      [
        'scene description empty',
        minimalInput({ scenes: [{ ...scene(1), description: '' }] }),
        'scenes.0.description',
      ],
      [
        'scene description oversized',
        minimalInput({ scenes: [{ ...scene(1), description: 'a'.repeat(501) }] }),
        'scenes.0.description',
      ],
      [
        'scene duration above the shared maximum',
        minimalInput({
          scenes: [{ ...scene(1), durationSeconds: MAX_SCENE_DURATION_SECONDS + 1 }],
        }),
        'scenes.0.durationSeconds',
      ],
      [
        'scene duration zero',
        minimalInput({ scenes: [{ ...scene(1), durationSeconds: 0 }] }),
        'scenes.0.durationSeconds',
      ],
      [
        'scene duration fractional',
        minimalInput({ scenes: [{ ...scene(1), durationSeconds: 2.5 }] }),
        'scenes.0.durationSeconds',
      ],
      [
        'scene unknown field',
        minimalInput({ scenes: [{ ...scene(1), extra: true }] }),
        'scenes.0',
        'unrecognized_keys',
      ],
      // Scene ordering — the rule that keeps the compiled input hash unambiguous.
      ['duplicate scene order', minimalInput({ scenes: [scene(1), scene(1)] }), 'scenes'],
      ['gapped scene order', minimalInput({ scenes: [scene(1), scene(3)] }), 'scenes'],
      ['scene order not starting at 1', minimalInput({ scenes: [scene(2), scene(3)] }), 'scenes'],
      ['scene order zero', minimalInput({ scenes: [{ ...scene(1), order: 0 }] }), 'scenes.0.order'],
      [
        'too many scenes',
        minimalInput({
          scenes: Array.from({ length: MAX_SCRIPT_SCENES + 1 }, (_, index) => scene(index + 1)),
        }),
        'scenes',
      ],
    ];

    for (const [label, input, expectedPath, expectedCode] of rejected) {
      it(`rejects ${label} on the expected field`, () => {
        const result = createKocScriptSchema.safeParse(input);
        expect(result.success, `${label} should not have been accepted`).toBe(false);
        if (result.success) throw new Error('unreachable');
        const paths = result.error.issues.map((issue) => issue.path.join('.'));
        expect(paths, `${label} must fail on ${expectedPath || '<root>'}`).toContain(expectedPath);
        if (expectedCode) {
          expect(result.error.issues.map((issue) => issue.code)).toContain(expectedCode);
        }
      });
    }

    /** Update is a full replacement, exactly as the channel profile is (D-056). */
    it('rejects a partial update payload and names every missing field', () => {
      const result = updateKocScriptSchema.safeParse({ scriptId, title: 'Only the title' });
      expect(result.success).toBe(false);
      if (result.success) throw new Error('unreachable');
      const missing = result.error.issues
        .filter((issue) => issue.code === 'invalid_type')
        .map((issue) => issue.path.join('.'))
        .sort();
      expect(missing).toEqual([
        'brief',
        'burnSubtitles',
        'expectedRevision',
        'profileId',
        'referenceIds',
        'scenes',
      ]);
    });

    /**
     * M03A. `expectedRevision` is required, not optional: a caller that omits it must be refused
     * rather than defaulted into the last-writer-wins behaviour the precondition exists to remove.
     */
    it('rejects an otherwise complete update that omits expectedRevision, naming that path', () => {
      const result = updateKocScriptSchema.safeParse({
        scriptId,
        profileId,
        title: 'Complete',
        brief: 'A brief',
        burnSubtitles: false,
        scenes: [scene(1)],
        referenceIds: [],
      });
      expect(result.success, 'an update without expectedRevision must not be accepted').toBe(false);
      if (result.success) throw new Error('unreachable');
      expect(result.error.issues.map((issue) => issue.path.join('.'))).toEqual([
        'expectedRevision',
      ]);
    });

    it('rejects a revision below the first revision an entity can have', () => {
      for (const expectedRevision of [0, -1, 1.5]) {
        const result = updateKocScriptSchema.safeParse({
          scriptId,
          expectedRevision,
          profileId,
          title: 'Complete',
          brief: 'A brief',
          burnSubtitles: false,
          scenes: [scene(1)],
          referenceIds: [],
        });
        expect(
          result.success,
          `expectedRevision ${String(expectedRevision)} must be rejected`,
        ).toBe(false);
        if (result.success) throw new Error('unreachable');
        expect(result.error.issues.map((issue) => issue.path.join('.'))).toContain(
          'expectedRevision',
        );
      }
    });

    it('accepts a complete update payload, so the rejection above proves the rule', () => {
      expect(
        updateKocScriptSchema.safeParse({
          scriptId,
          expectedRevision: 1,
          profileId,
          title: 'Complete',
          brief: 'A brief',
          burnSubtitles: false,
          scenes: [scene(1)],
          referenceIds: [],
        }).success,
      ).toBe(true);
    });

    it('covers the same content fields on create and update', () => {
      const createFields = Object.keys(createKocScriptSchema.shape)
        .filter((key) => key !== 'projectId')
        .sort();
      // `expectedRevision` is a precondition, not content, so it is excluded from the comparison
      // for the same reason `scriptId` is. The assertion below pins that it is actually present.
      const updateFields = Object.keys(updateKocScriptSchema.shape)
        .filter((key) => key !== 'scriptId' && key !== 'expectedRevision')
        .sort();
      expect(createFields).toEqual(updateFields);
      expect(createFields).toEqual([
        'brief',
        'burnSubtitles',
        'profileId',
        'referenceIds',
        'scenes',
        'title',
      ]);
      expect(Object.keys(updateKocScriptSchema.shape)).toContain('expectedRevision');
      expect(Object.keys(createKocScriptSchema.shape)).not.toContain('expectedRevision');
    });

    it('bounds list limits exactly as jobsList does', () => {
      expect(kocScriptsListOptionsSchema.parse({}).limit).toBe(50);
      for (const limit of [0, -1, 101, 1.5]) {
        expect(
          kocScriptsListOptionsSchema.safeParse({ limit }).success,
          `limit ${String(limit)} must be rejected`,
        ).toBe(false);
      }
      expect(kocScriptsListOptionsSchema.safeParse({ unexpectedField: 1 }).success).toBe(false);
    });
  });
});
