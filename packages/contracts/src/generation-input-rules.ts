import type { KocReferenceView } from './index';
import type { StudioCharacterView } from './studio';
/**
 * The semantic source of a provider input. A selected video does not replace the scene keyframe:
 * every attached item reaches the selected model's capability check.
 */
export type ProviderInputSourceRole = 'reference' | 'scene_keyframe';

export type PlannedProviderInput<T extends { mediaType: 'image' | 'video' }> = {
  sourceRole: ProviderInputSourceRole;
  value: T;
};

/**
 * Produce the exact provider reference plan for one generation without mutating scene state.
 *
 * No attachment is silently removed. The selected model's capability matcher checks the complete
 * set, including the start frame, and refuses unsupported media, mixing or capacity.
 */
export function effectiveProviderInputPlan<T extends { mediaType: 'image' | 'video' }>(
  _outputMediaType: 'image' | 'video',
  inputs: readonly PlannedProviderInput<T>[],
): PlannedProviderInput<T>[] {
  return [...inputs];
}

/**
 * Where each automatically attached reference came from (M06-1g §2).
 *
 * A generation surface attaches four independent things without being asked: whatever the script
 * carries, every scene character's canonical image, every resolved reference requirement, and the
 * scene's storyboard frame. Five of those against a provider limit of four produced a surface that
 * stated the limit and offered no control that could lower the count — a refusal a person could
 * read and not act on, which is the same shape as the unresolvable requirement chip M06-1f §5
 * existed to remove.
 *
 * Detaching needs a person to know what each thing *is*, so the origin travels with the id. The
 * order is the existing attachment order and is deliberately unchanged: the provider reads the
 * ingredient list in the order it is attached (M06-1e §3), so reordering here would change what is
 * generated. A reference named by two sources is labelled by the first that names it.
 */
export type AutomaticReferenceOrigin = 'script' | 'character' | 'requirement';

export function automaticReferenceOrigins(input: {
  scriptReferenceIds: readonly string[];
  characterReferenceIds: readonly string[];
  requirementReferenceIds: readonly string[];
  anchorReferenceId?: string | undefined;
}): Array<{ referenceId: string; origin: AutomaticReferenceOrigin }> {
  const ordered: Array<{ referenceId: string; origin: AutomaticReferenceOrigin }> = [];
  const sources: Array<[AutomaticReferenceOrigin, readonly string[]]> = [
    ['script', input.scriptReferenceIds],
    ['character', input.characterReferenceIds],
    ['requirement', input.requirementReferenceIds],
  ];
  for (const [origin, referenceIds] of sources) {
    for (const referenceId of referenceIds) {
      if (referenceId === input.anchorReferenceId) continue;
      if (ordered.some((item) => item.referenceId === referenceId)) continue;
      ordered.push({ referenceId, origin });
    }
  }
  return ordered;
}

/**
 * What a scene's characters bring to a generation, and which of them bring nothing (M06-1f §4).
 *
 * The storyboard surface showed *Đang đính kèm 0/4* for a scene whose script had a character
 * attached, and Flow duly produced a stranger. The character-look surface already did the right
 * thing — attach the canonical image and mark it the anchor — and a scene knows the same thing from
 * its own character list, so the two surfaces were doing different things with identical knowledge.
 *
 * The first resolvable character is the anchor, because the anchor is the face that must survive and
 * the provider reads the ingredient list in order. The rest are attached as ordinary scene
 * references. A character whose canonical image this project cannot resolve is **named**, not
 * dropped: attaching nothing silently is exactly how the stranger got made.
 */
export function sceneCharacterAttachments(
  characterIds: readonly string[],
  characters: readonly StudioCharacterView[],
  references: readonly KocReferenceView[],
): {
  anchorReferenceId?: string;
  referenceIds: string[];
  withoutCanonicalImage: string[];
  traits: Array<{ name: string; traits: string }>;
} {
  const referenceIds: string[] = [];
  const withoutCanonicalImage: string[] = [];
  const traits: Array<{ name: string; traits: string }> = [];
  for (const characterId of characterIds) {
    const character = characters.find((item) => item.id === characterId);
    if (!character) continue;
    // Collected for every character the scene carries, including one with no canonical image: what
    // the character invariably looks like is still true when there is no picture of it (§8).
    if (character.invariantTraits.trim())
      traits.push({ name: character.name, traits: character.invariantTraits.trim() });
    const resolvable =
      character.canonicalReferenceId &&
      references.some((item) => item.id === character.canonicalReferenceId);
    if (!resolvable) {
      withoutCanonicalImage.push(character.name);
      continue;
    }
    if (!referenceIds.includes(character.canonicalReferenceId))
      referenceIds.push(character.canonicalReferenceId);
  }
  const [anchorReferenceId] = referenceIds;
  return {
    ...(anchorReferenceId === undefined ? {} : { anchorReferenceId }),
    referenceIds,
    withoutCanonicalImage,
    traits,
  };
}

/**
 * The text a generation will carry, assembled from what Echoo already knows (M06-1f §8).
 *
 * The Product Owner's complaint was that the prompt engine *"chỉ lấy y chang nội dung nhập thôi"* —
 * it forwarded the scene description verbatim. He is right that a scene description is not a good
 * provider prompt. But the rule that governs the fix comes first: **Echoo may compose a prompt;
 * Echoo may never silently send something other than what the person approved.** So this function
 * only proposes. What is sent is whatever is in the field on the surface, and the confirmation shows
 * that same text rather than the source it was built from.
 *
 * Deterministic string assembly over data this build already holds — the scene's own words, the
 * invariant traits of the characters the scene carries, and the notes on the references that will be
 * attached. **No model call, no provider, no network**: an AI-written prompt is a separate
 * capability and is deliberately not this.
 *
 * Pure and exported so the composition is tested without a browser.
 */
export function composeGenerationPrompt(input: {
  scene: string;
  characterTraits: ReadonlyArray<{ name: string; traits: string }>;
  references: ReadonlyArray<{
    label: string;
    notes: string;
    orchestratorVisibility?: string | undefined;
  }>;
}): string {
  const lines = [input.scene.trim()];
  for (const character of input.characterTraits)
    lines.push(`Nhân vật ${character.name}: ${character.traits}`);
  for (const reference of input.references)
    if (reference.orchestratorVisibility === 'metadata_only' && reference.notes.trim())
      lines.push(`Tư liệu ${reference.label}: ${reference.notes.trim()}`);
  return lines.filter((line) => line.length > 0).join('\n');
}
