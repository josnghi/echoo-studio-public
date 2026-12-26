import { z } from 'zod';
import { editorDigest, editorId, editorRevision } from './studio-editor';

/*
 * WS-M09A Slice 1 — the director blueprint read beside an `echoo-script-v1`/`v2` import.
 *
 * Everything here is in-memory: a sidecar is built next to `StudioScriptImportPreview`, never
 * persisted, and never changes what the M06 import shows or commits. Creative text stays in these
 * M09-owned specs; a D-227 envelope references a spec only by `shotSpecId` + `shotSpecRevision`.
 * Nothing here redefines a D-227 envelope.
 */

/** D-227 v1 ticks are microseconds (PO coordination note Q1, WORKSTREAMS.md). */
export const DIRECTOR_TICKS_PER_SECOND = 1_000_000n;

// The M06 import bounds, restated so this contract imports only zod and editor primitives. A test
// pins them to `MAX_IMPORTED_SCENES`, `MAX_SHOTS_PER_SCENE` and `MAX_SHOTS_PER_CONTENT`.
export const DIRECTOR_MAX_SCENES = 100;
export const DIRECTOR_MAX_SHOTS_PER_SCENE = 20;
export const DIRECTOR_MAX_SHOTS = 400;
export const DIRECTOR_MAX_TEXT = 4_000;
export const DIRECTOR_MAX_LIST_ITEMS = 20;
/**
 * Canonical JSON bytes of one sidecar: the one bound on findings and note issues, whose count grows
 * with what a document writes. Ordinary documents stay far below it.
 */
export const DIRECTOR_MAX_SIDECAR_BYTES = 4 * 1024 * 1024;

export const DIRECTOR_LINT_SEVERITIES = ['ERROR', 'WARNING', 'ADVISORY', 'UNCERTAIN'] as const;
export type DirectorLintSeverity = (typeof DIRECTOR_LINT_SEVERITIES)[number];

/**
 * Closed v1 intent flags. Same shape as `ShotIntentSnapshotRefV1.intentFlags`
 * (`^[a-z0-9_]{2,64}$`, at most 32), so a spec's flags copy into a snapshot 1:1.
 */
export const DIRECTOR_INTENT_FLAGS = [
  'freeform_camera',
  'intentional_crowd',
  'intentional_dense_speech',
  'intentional_duration_mismatch',
  'intentional_jump_cut',
  'intentional_text_flash',
  'location_flexible',
  'offscreen_speaker',
  'silent_visual_only',
] as const;
export type DirectorIntentFlag = (typeof DIRECTOR_INTENT_FLAGS)[number];

// Closed v1 camera vocabularies. `unknown` = something was written but could not be resolved;
// `null` = nothing was said about that axis.
export const DIRECTOR_SHOT_SIZES = [
  'extreme_wide',
  'wide',
  'full',
  'medium_wide',
  'medium',
  'medium_close_up',
  'close_up',
  'extreme_close_up',
  'insert',
] as const;
export const DIRECTOR_CAMERA_MOVEMENTS = [
  'static',
  'pan',
  'tilt',
  'dolly',
  'tracking',
  'handheld',
  'crane',
  'zoom',
  'orbit',
  'aerial',
] as const;
export const DIRECTOR_CAMERA_ANGLES = [
  'eye_level',
  'low',
  'high',
  'overhead',
  'dutch',
  'pov',
  'over_shoulder',
] as const;

export const DIRECTOR_LINT_CODES = [
  'DURATION_SUM_MISMATCH',
  'DURATION_PROVIDER_UNSUPPORTED',
  'SPEECH_DENSITY_HIGH',
  'SPEAKER_NOT_IN_HINTS',
  'CONSECUTIVE_IDENTICAL_FRAMING',
  'CAMERA_UNPARSEABLE',
  'CAMERA_AMBIGUOUS',
  'ONSCREEN_TEXT_SHORT_SHOT',
  'LOCATION_REQUIREMENT_MISSING',
  'MANY_CHARACTERS',
  'DIRECTOR_NOTES_INVALID',
  'DIRECTOR_NOTE_UNRECOGNIZED',
] as const;
export type DirectorLintCode = (typeof DIRECTOR_LINT_CODES)[number];

export const DIRECTOR_BLUEPRINT_REASONS = [
  'SCHEMA_INVALID',
  'SOURCE_TOO_LARGE',
  'SOURCE_NOT_JSON',
  'SOURCE_SHAPE_INVALID',
  'NON_FINITE_NUMBER',
  'TOO_MANY_SCENES',
  'TOO_MANY_SHOTS_IN_SCENE',
  'TOO_MANY_SHOTS',
  'SIDECAR_TOO_LARGE',
  'PREVIEW_MISMATCH',
  'LOSSLESS_CHECK_FAILED',
  'DIGEST_MISMATCH',
  'IMPLICIT_SHOT_NOT_MATERIALIZED',
  'SCOPE_MISMATCH',
  'DURATION_NOT_WHOLE_MICROSECONDS',
  'DURATION_OUT_OF_RANGE',
] as const;
export type DirectorBlueprintReason = (typeof DIRECTOR_BLUEPRINT_REASONS)[number];
export class DirectorBlueprintError extends Error {
  public readonly code = 'DIRECTOR_BLUEPRINT_INVALID';
  public constructor(
    public readonly reasons: Array<{ reason: DirectorBlueprintReason; ids: string[] }>,
  ) {
    super(`DIRECTOR_BLUEPRINT_INVALID: ${reasons.map((r) => r.reason).join(', ')}`);
    this.name = 'DirectorBlueprintError';
  }
}

const text = z.string().max(DIRECTOR_MAX_TEXT);
const textList = z.array(text).max(DIRECTOR_MAX_LIST_ITEMS);
// M06 bounds document values, not key names; any JSON key (even "") is kept.
const sourceKey = z.string();
/** Keys an M06 schema knows, as written in the document (`duration_sec`, not `durationSeconds`). */
const presentKeys = z.array(sourceKey).max(32);
/** Unknown keys exactly as the document carried them; the preview only counts them. */
const extensions = z.record(sourceKey, z.json());
const durationCompatibility = z.enum(['compatible', 'unsupported', 'unknown']);
const intentFlag = z.enum(DIRECTOR_INTENT_FLAGS);
const sceneOrder = z.number().int().min(1).max(DIRECTOR_MAX_SCENES);
const shotOrder = z.number().int().min(1).max(DIRECTOR_MAX_SHOTS_PER_SCENE);

export const directorNotesV1Schema = z
  .object({
    intentFlags: z.array(intentFlag).max(DIRECTOR_INTENT_FLAGS.length),
    shotSize: z.enum([...DIRECTOR_SHOT_SIZES, 'unknown']).nullable(),
    cameraMovement: z.enum([...DIRECTOR_CAMERA_MOVEMENTS, 'unknown']).nullable(),
    cameraAngle: z.enum([...DIRECTOR_CAMERA_ANGLES, 'unknown']).nullable(),
    subject: text,
    action: text,
    blocking: text,
    location: text,
    characters: textList,
    props: textList,
    wardrobe: textList,
    continuity: textList,
  })
  .strict();
export type DirectorNotesV1 = z.infer<typeof directorNotesV1Schema>;

export const directorNoteIssueV1Schema = z
  .object({
    key: sourceKey,
    issue: z.enum(['not_an_object', 'unknown_key', 'invalid_value', 'unrecognized_value']),
  })
  .strict();
export type DirectorNoteIssueV1 = z.infer<typeof directorNoteIssueV1Schema>;

export const directorCameraV1Schema = z
  .object({
    text,
    shotSize: z.enum([...DIRECTOR_SHOT_SIZES, 'unknown']).nullable(),
    movement: z.enum([...DIRECTOR_CAMERA_MOVEMENTS, 'unknown']).nullable(),
    angle: z.enum([...DIRECTOR_CAMERA_ANGLES, 'unknown']).nullable(),
  })
  .strict();
export type DirectorCameraV1 = z.infer<typeof directorCameraV1Schema>;

export const shotSpecV1Schema = z
  .object({
    shotSpecId: editorId,
    shotSpecRevision: editorRevision,
    shotSpecDigest: editorDigest,
    /** Binding to a materialized `studio_shots` row; always `null` in Slice 1. */
    studioShotId: editorId.nullable(),
    /** An upgraded v1 scene's one shot: it has no `studio_shots` row (D-195). */
    implicit: z.boolean(),
    sceneOrder,
    shotOrder,
    /** Position in the document's `shots` array; `null` for an implicit shot. */
    sourceIndex: z.number().int().min(0).max(DIRECTOR_MAX_SHOTS_PER_SCENE).nullable(),
    durationSeconds: z
      .number()
      .int()
      .min(1)
      .max(24 * 60 * 60),
    durationCompatibility,
    visualDescription: text,
    dialogue: text,
    voiceOver: text,
    onScreenText: text,
    storyboardPrompt: text,
    generationNotes: text,
    camera: directorCameraV1Schema,
    subject: text,
    action: text,
    blocking: text,
    continuityHints: z.array(text).max(DIRECTOR_MAX_LIST_ITEMS * 2),
    /** Needs, not bindings: names and labels a later Material Engine resolves. */
    needs: z
      .object({
        characters: z.array(text).max(DIRECTOR_MAX_LIST_ITEMS * 2),
        locations: z.array(text).max(DIRECTOR_MAX_LIST_ITEMS * 2),
        props: z.array(text).max(DIRECTOR_MAX_LIST_ITEMS * 3),
        wardrobe: z.array(text).max(DIRECTOR_MAX_LIST_ITEMS * 3),
      })
      .strict(),
    directorIntentFlags: z.array(intentFlag).max(32),
    /** The shot's own `director` object, read; the raw value stays in `extensions`. */
    directorNotes: directorNotesV1Schema.nullable(),
    directorNoteIssues: z.array(directorNoteIssueV1Schema),
    presentKeys,
    extensions,
  })
  .strict();
export type ShotSpecV1 = z.infer<typeof shotSpecV1Schema>;

export const sceneSpecV1Schema = z
  .object({
    sceneSpecId: editorId,
    sceneSpecDigest: editorDigest,
    implicit: z.boolean(),
    sceneOrder,
    /** Position in the document's `scenes` array (the preview's order). */
    sourceIndex: z
      .number()
      .int()
      .min(0)
      .max(DIRECTOR_MAX_SCENES - 1),
    title: text,
    /** v2: the scene's own story; v1: its visual description, as M06 reads it. */
    narrative: text,
    audioNotes: text,
    characterHints: z.array(text).max(DIRECTOR_MAX_LIST_ITEMS),
    /** Copied from the M06 preview: suggestions, never bindings. */
    characterSuggestions: z
      .array(
        z
          .object({
            hint: text,
            characterId: z.string().min(1).max(256).nullable(),
            characterName: text.nullable(),
            state: z.enum(['unique_match', 'unknown', 'ambiguous']),
          })
          .strict(),
      )
      .max(DIRECTOR_MAX_LIST_ITEMS),
    referenceRequirements: z
      .array(
        z
          .object({
            type: z.enum(['character_look', 'product', 'location', 'style', 'other']),
            label: text,
            description: text,
            presentKeys,
            extensions,
          })
          .strict(),
      )
      .max(DIRECTOR_MAX_LIST_ITEMS),
    directorNotes: directorNotesV1Schema.nullable(),
    directorNoteIssues: z.array(directorNoteIssueV1Schema),
    presentKeys,
    extensions,
    /** Playback order (by `shotOrder`). */
    shots: z.array(shotSpecV1Schema).min(1).max(DIRECTOR_MAX_SHOTS_PER_SCENE),
  })
  .strict();
export type SceneSpecV1 = z.infer<typeof sceneSpecV1Schema>;

export const directorLintFindingV1Schema = z
  .object({
    code: z.enum(DIRECTOR_LINT_CODES),
    severity: z.enum(DIRECTOR_LINT_SEVERITIES),
    /** The rule's own severity; differs from `severity` only after a flag downgrade. */
    originalSeverity: z.enum(DIRECTOR_LINT_SEVERITIES),
    downgradedByFlag: intentFlag.nullable(),
    sceneOrder: sceneOrder.nullable(),
    shotOrder: shotOrder.nullable(),
    shotSpecId: editorId.nullable(),
    facts: z.record(
      z.string().regex(/^[a-z][A-Za-z]{0,39}$/u),
      z.union([z.string().max(200), z.number().int()]),
    ),
  })
  .strict()
  .superRefine((v, ctx) => {
    // A flag never deletes a finding: it lowers it to ADVISORY and stays on record.
    if (v.downgradedByFlag === null ? v.severity !== v.originalSeverity : v.severity !== 'ADVISORY')
      ctx.addIssue({ code: 'custom', path: ['severity'], message: 'downgrade mismatch' });
  });
export type DirectorLintFindingV1 = z.infer<typeof directorLintFindingV1Schema>;

export const directorBlueprintSidecarV1Schema = z
  .object({
    schemaVersion: z.literal(1),
    sidecarKind: z.literal('director_blueprint'),
    /** SHA-256 of the exact UTF-8 source bytes, before the BOM or fence is stripped. */
    sourceDigest: editorDigest,
    sourceSchemaVersion: z.enum(['echoo-script-v1', 'echoo-script-v2']),
    rootExtensions: extensions,
    content: z
      .object({
        title: text,
        summary: text,
        mediaType: z.enum(['image', 'video']).nullable(),
        defaultAspectRatio: text.nullable(),
        targetDurationSeconds: z.number().int().min(1).nullable(),
        presentKeys,
        extensions,
      })
      .strict(),
    /** The one preview input that is not in the document. */
    previewContext: z
      .object({ existingSceneCount: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER) })
      .strict(),
    /** Playback order (by `sceneOrder`). */
    scenes: z.array(sceneSpecV1Schema).min(1).max(DIRECTOR_MAX_SCENES),
    findings: z.array(directorLintFindingV1Schema),
    blueprintDigest: editorDigest,
  })
  .strict()
  .superRefine((v, ctx) => {
    const shots = v.scenes.reduce((sum, scene) => sum + scene.shots.length, 0);
    if (shots > DIRECTOR_MAX_SHOTS)
      ctx.addIssue({ code: 'custom', path: ['scenes'], message: 'TOO_MANY_SHOTS' });
    const v1 = v.sourceSchemaVersion === 'echoo-script-v1';
    for (const scene of v.scenes)
      if (
        scene.implicit !== v1 ||
        scene.shots.some((shot) => shot.implicit !== v1) ||
        (v1 && scene.shots.length !== 1)
      )
        ctx.addIssue({ code: 'custom', path: ['scenes'], message: 'implicit mismatch' });
  });
export type DirectorBlueprintSidecarV1 = z.infer<typeof directorBlueprintSidecarV1Schema>;
