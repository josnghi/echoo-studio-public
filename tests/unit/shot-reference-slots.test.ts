import { describe, expect, it } from 'vitest';
import { studioGenerationDraftSaveSchema } from '../../packages/contracts/src/index';

const input = {
  contentId: 'studio_content_11111111111111111111111111111111',
  sceneOrder: 1,
  targetKind: 'storyboard',
  expectedRevision: 0,
  configuration: {
    providerId: 'google_flow',
    model: 'Nano Banana 2',
    aspect: '9:16',
    resolution: '',
    duration: '',
    batchCount: 1,
    budget: 40,
    promptOverride: null,
    pickedReferenceKeys: [],
    detachedKeys: [],
  },
};
describe('shot reference slot draft contract', () => {
  it('preserves absence and explicit empty slots without inserting defaults', () => {
    expect(studioGenerationDraftSaveSchema.parse(input).configuration).not.toHaveProperty(
      'referenceSlots',
    );
    expect(
      studioGenerationDraftSaveSchema.parse({
        ...input,
        configuration: { ...input.configuration, referenceSlots: [] },
      }).configuration.referenceSlots,
    ).toEqual([]);
  });
  it('accepts each role and its bounded display note', () => {
    const referenceSlots = ['character', 'location', 'product', 'style', 'video', 'other'].map(
      (role) => ({ role, key: `reference_${role}`, note: 'n'.repeat(200) }),
    );
    expect(
      studioGenerationDraftSaveSchema.parse({
        ...input,
        configuration: { ...input.configuration, referenceSlots },
      }).configuration.referenceSlots,
    ).toEqual(referenceSlots);
  });
  it.each([
    [{ role: 'unknown', key: 'reference_1' }, ['role']],
    [{ role: 'other', key: '' }, ['key']],
    [{ role: 'other', key: 'reference_1', note: 'n'.repeat(201) }, ['note']],
    [{ role: 'other', key: 'reference_1', secret: 'not accepted' }, []],
  ])('refuses malformed slot metadata %#', (slot, field) => {
    const result = studioGenerationDraftSaveSchema.safeParse({
      ...input,
      configuration: { ...input.configuration, referenceSlots: [slot] },
    });
    expect(result.success).toBe(false);
    if (!result.success)
      expect(result.error.issues[0]?.path).toEqual([
        'configuration',
        'referenceSlots',
        0,
        ...(field as string[]),
      ]);
  });
});
