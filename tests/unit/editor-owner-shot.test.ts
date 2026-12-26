import { describe, expect, it } from 'vitest';
import { resolveEditorOwnerShot } from '../../packages/domain/src/editor-owner-shot';

const primary = {
  shotId: 'primary',
  contentId: 'content',
  sceneOrder: 1,
  isPrimary: true,
  shotOrder: 2,
};
const second = { ...primary, shotId: 'second', isPrimary: false, shotOrder: 1 };
const binding = {
  scope: 'shot',
  content_id: 'content',
  scene_order: 1,
  stored_shot_id: null,
  canonical_discriminator: 'legacy_primary',
};
describe('editor owner shot resolution', () => {
  it('uses the primary flag despite reordered positions and preserves named non-primary identity', () => {
    expect(resolveEditorOwnerShot(binding, [second, primary])).toEqual({
      state: 'bound',
      shot: primary,
    });
    expect(
      resolveEditorOwnerShot(
        { ...binding, stored_shot_id: 'second', canonical_discriminator: 'second' },
        [primary, second],
      ),
    ).toEqual({ state: 'bound', shot: second });
  });
  it('refuses missing/ambiguous primary rows, wrong content/scene, inconsistent discriminators and a named primary', () => {
    expect(resolveEditorOwnerShot(binding, [second])).toEqual({ state: 'missing' });
    expect(resolveEditorOwnerShot(binding, [primary, { ...primary, shotId: 'another' }])).toEqual({
      state: 'invalid',
    });
    for (const bad of [
      { ...binding, content_id: 'other' },
      { ...binding, scene_order: 2 },
    ])
      expect(resolveEditorOwnerShot(bad, [primary]).state).toBe('missing');
    for (const bad of [
      { ...binding, canonical_discriminator: 'second' },
      { ...binding, stored_shot_id: 'second' },
      { ...binding, scope: 'scene' },
    ])
      expect(resolveEditorOwnerShot(bad, [primary, second]).state).toBe('invalid');
    expect(
      resolveEditorOwnerShot(
        { ...binding, stored_shot_id: 'primary', canonical_discriminator: 'primary' },
        [primary, second],
      ).state,
    ).toBe('missing');
  });
});
