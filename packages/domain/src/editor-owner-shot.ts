import type { StudioShotView } from '../../contracts/src/studio';

type ShotIdentity = Pick<StudioShotView, 'shotId' | 'contentId' | 'sceneOrder' | 'isPrimary'>;
type Resolution<T> = { state: 'bound'; shot: T } | { state: 'missing' | 'invalid' };

/** Migration 035 owner identity: primary by flag, never by position or a null-id heuristic. */
export function resolveEditorOwnerShot<T extends ShotIdentity>(
  binding: Readonly<Record<string, unknown>>,
  shots: readonly T[],
): Resolution<T> {
  const id = binding.stored_shot_id;
  if (
    binding.scope !== 'shot' ||
    typeof binding.content_id !== 'string' ||
    !Number.isSafeInteger(binding.scene_order) ||
    Number(binding.scene_order) < 1 ||
    (id === null
      ? binding.canonical_discriminator !== 'legacy_primary'
      : typeof id !== 'string' || !id || binding.canonical_discriminator !== id)
  )
    return { state: 'invalid' };
  const matching = shots.filter(
    (s) =>
      s.contentId === binding.content_id &&
      s.sceneOrder === binding.scene_order &&
      (id === null ? s.isPrimary : !s.isPrimary && s.shotId === id),
  );
  const shot = matching[0];
  return matching.length === 1 && shot
    ? { state: 'bound', shot }
    : { state: matching.length === 0 ? 'missing' : 'invalid' };
}
