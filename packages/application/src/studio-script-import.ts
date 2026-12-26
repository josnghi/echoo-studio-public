import { z } from 'zod';
import type {
  ProviderCapabilityView,
  StudioCharacterView,
  StudioPlanDayPreview,
  StudioPlanImportPreview,
  StudioScriptImportPreview,
  StudioScriptImportScenePreview,
  StudioScriptImportShotPreview,
} from '../../contracts/src/index';
import {
  MAX_IMPORTED_CONTENTS_PER_DAY,
  MAX_IMPORTED_PLAN_DAYS,
  MAX_SCRIPT_IMPORT_TEXT_BYTES,
  MAX_SHOTS_PER_CONTENT,
  MAX_SHOTS_PER_SCENE,
  studioReferenceRequirementTypes,
} from '../../contracts/src/index';

export const MAX_IMPORTED_SCENES = 100;
export const MAX_CREATIVE_SCENE_DURATION_SECONDS = 24 * 60 * 60;
const MAX_IMPORTED_STRING = 4_000;
// A plan nests two levels deeper than a script — days, then contents — before it reaches the same
// scene shape, so the bound covers both documents rather than refusing the outer one.
const MAX_TREE_DEPTH = 10;
const forbiddenKeys = new Set([
  '__proto__',
  'prototype',
  'constructor',
  'asset_id',
  'character_id',
  'provider_id',
  'job_id',
  'reference_id',
  'project_id',
  'model',
]);

export class StudioScriptImportValidationError extends Error {
  public constructor(message: string) {
    super(message);
    this.name = 'StudioScriptImportValidationError';
  }
}

const boundedString = z.string().max(MAX_IMPORTED_STRING);
const requirementSchema = z
  .object({
    type: z.enum(studioReferenceRequirementTypes),
    label: boundedString.default(''),
    description: boundedString.default(''),
  })
  .passthrough();
const sceneSchema = z
  .object({
    order: z.number().int().min(1).max(MAX_IMPORTED_SCENES),
    title: boundedString.default(''),
    duration_sec: z.number().int().min(1).max(MAX_CREATIVE_SCENE_DURATION_SECONDS),
    visual_description: boundedString.min(1),
    character_hints: z.array(boundedString.min(1)).max(20).default([]),
    reference_requirements: z.array(requirementSchema).max(20).default([]),
    dialogue: boundedString.default(''),
    voice_over: boundedString.default(''),
    on_screen_text: boundedString.default(''),
    camera: boundedString.default(''),
    audio_notes: boundedString.default(''),
    storyboard_prompt: boundedString.default(''),
    generation_notes: boundedString.default(''),
  })
  .passthrough();
/**
 * One content item's own fields.
 *
 * Declared once and consumed by both documents: `echoo-script-v1` carries a single `content`, and
 * every `contents[]` entry of `echoo-plan-v1` carries the same one. That sharing is the design rule
 * of M06-1c §8.2 — two schemas describing the same shape are two schemas that will disagree.
 */
const contentSchema = z
  .object({
    title: boundedString.min(1),
    summary: boundedString.default(''),
    media_type: z.enum(['image', 'video']).optional(),
    default_aspect_ratio: boundedString.optional(),
    target_duration_sec: z
      .number()
      .int()
      .min(1)
      .max(MAX_CREATIVE_SCENE_DURATION_SECONDS * MAX_IMPORTED_SCENES)
      .optional(),
  })
  .passthrough();

const documentSchema = z
  .object({
    schema_version: z.string(),
    content: contentSchema,
    scenes: z.array(sceneSchema).min(1).max(MAX_IMPORTED_SCENES),
  })
  .passthrough();

function unwrapModelJson(sourceText: string): string {
  if (Buffer.byteLength(sourceText, 'utf8') > MAX_SCRIPT_IMPORT_TEXT_BYTES)
    throw new StudioScriptImportValidationError(
      `Nội dung vượt giới hạn ${String(MAX_SCRIPT_IMPORT_TEXT_BYTES / 1024)} KB.`,
    );
  let value = sourceText.replace(/^\uFEFF/u, '').trim();
  const fenced = /^```(?:json)?\s*([\s\S]*?)\s*```$/iu.exec(value);
  if (fenced) value = fenced[1]?.trim() ?? '';
  return value;
}

const noExtraForbiddenKeys: ReadonlySet<string> = new Set();
/**
 * Identity fields `echoo-script-v2` adds to the refused set (design §1.2.3).
 *
 * Version-scoped on purpose: a v1 document is refused or accepted exactly as it was before M06-2,
 * so these names are refused only once a document has declared itself v2.
 */
const v2ForbiddenKeys: ReadonlySet<string> = new Set(['shot_id', 'scene_id', 'content_id']);

/**
 * Walks an untrusted document before anything is parsed.
 *
 * `maximumArrayLength` is a parameter rather than a constant because a plan legitimately carries
 * more entries than one script's scenes — 366 days, by §8.2's bound — while every other rule here
 * is identical for both documents and must stay identical.
 */
function inspectUntrustedTree(
  value: unknown,
  depth = 0,
  path = '$',
  maximumArrayLength: number = MAX_IMPORTED_SCENES,
  extraForbiddenKeys: ReadonlySet<string> = noExtraForbiddenKeys,
): void {
  if (depth > MAX_TREE_DEPTH)
    throw new StudioScriptImportValidationError(
      `JSON lồng quá sâu tại ${path}; tối đa ${String(MAX_TREE_DEPTH)} cấp.`,
    );
  if (typeof value === 'string') {
    if (value.length > MAX_IMPORTED_STRING)
      throw new StudioScriptImportValidationError(`Chuỗi tại ${path} vượt giới hạn.`);
    if (/^https?:\/\//iu.test(value))
      throw new StudioScriptImportValidationError(`Không được nhập URL media tại ${path}.`);
    return;
  }
  if (Array.isArray(value)) {
    if (value.length > maximumArrayLength)
      throw new StudioScriptImportValidationError(
        `Mảng tại ${path} vượt giới hạn ${String(maximumArrayLength)} mục.`,
      );
    value.forEach((item, index) =>
      inspectUntrustedTree(
        item,
        depth + 1,
        `${path}[${String(index)}]`,
        maximumArrayLength,
        extraForbiddenKeys,
      ),
    );
    return;
  }
  if (!value || typeof value !== 'object') return;
  for (const [key, child] of Object.entries(value)) {
    if (
      forbiddenKeys.has(key.toLowerCase()) ||
      extraForbiddenKeys.has(key.toLowerCase()) ||
      /(?:^|_)(?:asset|character|provider|job|project|reference)_?id$/iu.test(key)
    )
      throw new StudioScriptImportValidationError(`Trường không được phép: ${path}.${key}.`);
    inspectUntrustedTree(
      child,
      depth + 1,
      `${path}.${key}`,
      maximumArrayLength,
      extraForbiddenKeys,
    );
  }
}

const allowedRoot = new Set(['schema_version', 'content', 'scenes']);
const allowedContent = new Set([
  'title',
  'summary',
  'media_type',
  'default_aspect_ratio',
  'target_duration_sec',
]);
const allowedScene = new Set([
  'order',
  'title',
  'duration_sec',
  'visual_description',
  'character_hints',
  'reference_requirements',
  'dialogue',
  'voice_over',
  'on_screen_text',
  'camera',
  'audio_notes',
  'storyboard_prompt',
  'generation_notes',
]);
const allowedRequirement = new Set(['type', 'label', 'description']);

/** The unknown keys inside one `content` + `scenes` pair. Shared by both documents. */
function contentUnknownKeyCount(value: Record<string, unknown>): number {
  let count = 0;
  const content = value.content;
  if (content && typeof content === 'object' && !Array.isArray(content))
    count += Object.keys(content).filter((key) => !allowedContent.has(key)).length;
  const scenes: unknown[] = Array.isArray(value.scenes) ? (value.scenes as unknown[]) : [];
  for (const scene of scenes) {
    if (!scene || typeof scene !== 'object' || Array.isArray(scene)) continue;
    count += Object.keys(scene as Record<string, unknown>).filter(
      (key) => !allowedScene.has(key),
    ).length;
    const requirements = Array.isArray((scene as Record<string, unknown>).reference_requirements)
      ? ((scene as Record<string, unknown>).reference_requirements as unknown[])
      : [];
    for (const requirement of requirements) {
      if (!requirement || typeof requirement !== 'object' || Array.isArray(requirement)) continue;
      count += Object.keys(requirement as Record<string, unknown>).filter(
        (key) => !allowedRequirement.has(key),
      ).length;
    }
  }
  return count;
}

function unknownKeyCount(value: Record<string, unknown>): number {
  return (
    Object.keys(value).filter((key) => !allowedRoot.has(key)).length + contentUnknownKeyCount(value)
  );
}

/**
 * Whether any configured provider can produce one generation of this length (M06-1B §7.3).
 *
 * Exported so a shot saved in the Studio is flagged by exactly the rule an imported one is: flagged,
 * never clamped.
 */
export function durationCompatibility(
  durationSeconds: number,
  providers: readonly ProviderCapabilityView[],
): 'compatible' | 'unsupported' | 'unknown' {
  const limits = providers.flatMap((provider) =>
    provider.capabilities
      .filter((capability) => capability.mediaType === 'video')
      .flatMap((capability) =>
        capability.durations
          .map((duration) => Number.parseInt(duration, 10))
          .filter((duration) => Number.isFinite(duration)),
      ),
  );
  if (limits.length === 0) return 'unknown';
  return limits.some((duration) => durationSeconds <= duration) ? 'compatible' : 'unsupported';
}

/* ------------------------------------------------------------------------------------------------
 * `echoo-script-v2` (M06-2a, design §1.2).
 *
 * Scenes carry narrative and needs; shots carry generation data. v1 is not edited: it is parsed by
 * its own schema exactly as before and upgraded on read to the same scene model with one implicit
 * shot, which is written to the scene's own columns exactly as a v1 import always was.
 * ---------------------------------------------------------------------------------------------- */

/** The keys that moved from the scene to the shot. On a v2 scene each one is refused by name. */
const v2ShotLevelKeys = [
  'visual_description',
  'duration_sec',
  'camera',
  'dialogue',
  'voice_over',
  'on_screen_text',
  'storyboard_prompt',
  'generation_notes',
] as const;

const shotSchema = z
  .object({
    order: z.number().int().min(1).max(MAX_SHOTS_PER_SCENE),
    duration_sec: z.number().int().min(1).max(MAX_CREATIVE_SCENE_DURATION_SECONDS),
    visual_description: boundedString.min(1),
    camera: boundedString.default(''),
    dialogue: boundedString.default(''),
    voice_over: boundedString.default(''),
    on_screen_text: boundedString.default(''),
    storyboard_prompt: boundedString.default(''),
    generation_notes: boundedString.default(''),
  })
  .passthrough();

const sceneV2Schema = z
  .object({
    order: z.number().int().min(1).max(MAX_IMPORTED_SCENES),
    title: boundedString.default(''),
    narrative: boundedString.default(''),
    character_hints: z.array(boundedString.min(1)).max(20).default([]),
    reference_requirements: z.array(requirementSchema).max(20).default([]),
    audio_notes: boundedString.default(''),
    shots: z.array(shotSchema).min(1).max(MAX_SHOTS_PER_SCENE),
  })
  .passthrough();

export const studioScriptV2DocumentSchema = z
  .object({
    schema_version: z.string(),
    content: contentSchema,
    scenes: z.array(sceneV2Schema).min(1).max(MAX_IMPORTED_SCENES),
  })
  .passthrough();

const allowedSceneV2 = new Set([
  'order',
  'title',
  'narrative',
  'character_hints',
  'reference_requirements',
  'audio_notes',
  'shots',
]);
const allowedShot = new Set(['order', ...v2ShotLevelKeys]);

function v2UnknownKeyCount(value: Record<string, unknown>): number {
  let count = Object.keys(value).filter((key) => !allowedRoot.has(key)).length;
  const content = value.content;
  if (content && typeof content === 'object' && !Array.isArray(content))
    count += Object.keys(content).filter((key) => !allowedContent.has(key)).length;
  for (const scene of Array.isArray(value.scenes) ? (value.scenes as unknown[]) : []) {
    if (!scene || typeof scene !== 'object' || Array.isArray(scene)) continue;
    const sceneObject = scene as Record<string, unknown>;
    count += Object.keys(sceneObject).filter((key) => !allowedSceneV2.has(key)).length;
    for (const requirement of Array.isArray(sceneObject.reference_requirements)
      ? (sceneObject.reference_requirements as unknown[])
      : []) {
      if (!requirement || typeof requirement !== 'object' || Array.isArray(requirement)) continue;
      count += Object.keys(requirement as Record<string, unknown>).filter(
        (key) => !allowedRequirement.has(key),
      ).length;
    }
    for (const shot of Array.isArray(sceneObject.shots) ? (sceneObject.shots as unknown[]) : []) {
      if (!shot || typeof shot !== 'object' || Array.isArray(shot)) continue;
      count += Object.keys(shot as Record<string, unknown>).filter(
        (key) => !allowedShot.has(key),
      ).length;
    }
  }
  return count;
}

/** `Cảnh 2`, `Shot 3`: the document's own number when it wrote a usable one, else its position. */
function documentNumber(order: unknown, index: number): number {
  return typeof order === 'number' && Number.isInteger(order) && order >= 1 ? order : index + 1;
}

/**
 * The v2 refusals that must name a scene and a shot (design §1.2.3), checked before the schema so
 * the message says what a person has to fix rather than where a parser stopped.
 */
function refuseV2Structure(document: Record<string, unknown>): void {
  const scenes: unknown[] = Array.isArray(document.scenes) ? (document.scenes as unknown[]) : [];
  let total = 0;
  for (const [sceneIndex, scene] of scenes.entries()) {
    if (!scene || typeof scene !== 'object' || Array.isArray(scene)) continue;
    const sceneObject = scene as Record<string, unknown>;
    const sceneNumber = String(documentNumber(sceneObject.order, sceneIndex));
    // Refused, not counted as unknown: dropping it would silently lose the person's text.
    for (const key of v2ShotLevelKeys)
      if (Object.hasOwn(sceneObject, key))
        throw new StudioScriptImportValidationError(
          `Cảnh ${sceneNumber}: "${key}" thuộc về shot trong echoo-script-v2.`,
        );
    const shots = sceneObject.shots;
    if (!Array.isArray(shots) || shots.length === 0)
      throw new StudioScriptImportValidationError(`Cảnh ${sceneNumber} chưa có shot nào.`);
    if (shots.length > MAX_SHOTS_PER_SCENE)
      throw new StudioScriptImportValidationError(
        `Cảnh ${sceneNumber} có ${String(shots.length)} shot; tối đa ${String(MAX_SHOTS_PER_SCENE)}.`,
      );
    total += shots.length;
    const orders: unknown[] = [];
    for (const [shotIndex, shot] of (shots as unknown[]).entries()) {
      if (!shot || typeof shot !== 'object' || Array.isArray(shot)) {
        orders.push(undefined);
        continue;
      }
      const shotObject = shot as Record<string, unknown>;
      orders.push(shotObject.order);
      const missing: string[] = [];
      if (
        typeof shotObject.visual_description !== 'string' ||
        shotObject.visual_description.trim() === ''
      )
        missing.push('Mô tả hình ảnh');
      if (shotObject.duration_sec === undefined || shotObject.duration_sec === null)
        missing.push('Thời lượng');
      if (missing.length > 0)
        throw new StudioScriptImportValidationError(
          `Cảnh ${sceneNumber} · Shot ${String(documentNumber(shotObject.order, shotIndex))} thiếu: ${missing.join(', ')}`,
        );
    }
    // Ordering is judged only over integer orders; anything else is the schema's refusal below.
    if (orders.every((order) => typeof order === 'number' && Number.isInteger(order))) {
      const numbers = orders as number[];
      if (new Set(numbers).size !== numbers.length)
        throw new StudioScriptImportValidationError(`Cảnh ${sceneNumber}: thứ tự shot bị trùng.`);
      if (
        [...numbers].sort((left, right) => left - right).some((order, index) => order !== index + 1)
      )
        throw new StudioScriptImportValidationError(
          `Cảnh ${sceneNumber}: thứ tự shot phải liên tục từ 1.`,
        );
    }
  }
  if (total > MAX_SHOTS_PER_CONTENT)
    throw new StudioScriptImportValidationError(
      `Tài liệu có ${String(total)} shot; tối đa ${String(MAX_SHOTS_PER_CONTENT)}.`,
    );
}

/** One shot of the scene model both document versions are read into. */
export type ScriptShotModel = {
  order: number;
  duration_sec: number;
  visual_description: string;
  camera: string;
  dialogue: string;
  voice_over: string;
  on_screen_text: string;
  storyboard_prompt: string;
  generation_notes: string;
};

/**
 * One scene, whichever version it was written in.
 *
 * `implicit` is true exactly for an upgraded v1 scene: its single shot is the scene's own columns,
 * and committing it writes no shot row.
 */
export type ScriptSceneModel = {
  order: number;
  title: string;
  narrative: string;
  character_hints: string[];
  reference_requirements: Array<{
    type: (typeof studioReferenceRequirementTypes)[number];
    label: string;
    description: string;
  }>;
  audio_notes: string;
  shots: ScriptShotModel[];
  implicit: boolean;
};

/**
 * v1 upgrade-on-read (design §1.2.2).
 *
 * Runs only after the v1 schema accepted the scene, so v1's meaning, refusals and unknown-key count
 * are unchanged. The scene's visual description is both its narrative and its one shot's
 * description, because for an implicit scene the two are one field.
 */
export function upgradeScriptV1(scene: z.infer<typeof sceneSchema>): ScriptSceneModel {
  return {
    order: scene.order,
    title: scene.title,
    narrative: scene.visual_description,
    character_hints: scene.character_hints,
    reference_requirements: scene.reference_requirements,
    audio_notes: scene.audio_notes,
    shots: [
      {
        order: 1,
        duration_sec: scene.duration_sec,
        visual_description: scene.visual_description,
        camera: scene.camera,
        dialogue: scene.dialogue,
        voice_over: scene.voice_over,
        on_screen_text: scene.on_screen_text,
        storyboard_prompt: scene.storyboard_prompt,
        generation_notes: scene.generation_notes,
      },
    ],
    implicit: true,
  };
}

function sceneModelFromV2(scene: z.infer<typeof sceneV2Schema>): ScriptSceneModel {
  return {
    order: scene.order,
    title: scene.title,
    narrative: scene.narrative,
    character_hints: scene.character_hints,
    reference_requirements: scene.reference_requirements,
    audio_notes: scene.audio_notes,
    shots: [...scene.shots]
      .sort((left, right) => left.order - right.order)
      .map((shot) => ({
        order: shot.order,
        duration_sec: shot.duration_sec,
        visual_description: shot.visual_description,
        camera: shot.camera,
        dialogue: shot.dialogue,
        voice_over: shot.voice_over,
        on_screen_text: shot.on_screen_text,
        storyboard_prompt: shot.storyboard_prompt,
        generation_notes: shot.generation_notes,
      })),
    implicit: false,
  };
}

/** The M05 compile column (`koc_scripts.scenes_json[].description`) holds at most this much. */
const COMPILE_DESCRIPTION_LIMIT = 500;

/** Cuts to the compile column's limit without splitting a surrogate pair. */
function compileDescription(text: string): { text: string; truncated: boolean } {
  if (text.length <= COMPILE_DESCRIPTION_LIMIT) return { text, truncated: false };
  let result = '';
  for (const character of text) {
    if (result.length + character.length > COMPILE_DESCRIPTION_LIMIT) break;
    result += character;
  }
  return { text: result, truncated: true };
}

export function parseStudioScriptImport(
  sourceText: string,
  characters: readonly StudioCharacterView[],
  providers: readonly ProviderCapabilityView[],
  existingSceneCount: number,
): StudioScriptImportPreview {
  let raw: unknown;
  try {
    raw = JSON.parse(unwrapModelJson(sourceText)) as unknown;
  } catch (error) {
    if (error instanceof StudioScriptImportValidationError) throw error;
    throw new StudioScriptImportValidationError('JSON không hợp lệ; Echoo không tự sửa nội dung.');
  }
  const declaresV2 =
    !!raw &&
    typeof raw === 'object' &&
    !Array.isArray(raw) &&
    (raw as Record<string, unknown>).schema_version === 'echoo-script-v2';
  inspectUntrustedTree(
    raw,
    0,
    '$',
    MAX_IMPORTED_SCENES,
    declaresV2 ? v2ForbiddenKeys : noExtraForbiddenKeys,
  );
  if (!raw || typeof raw !== 'object' || Array.isArray(raw))
    throw new StudioScriptImportValidationError('JSON phải là một object.');
  const rawObject = raw as Record<string, unknown>;
  if (rawObject.schema_version !== 'echoo-script-v1' && !declaresV2)
    throw new StudioScriptImportValidationError(
      `schema_version "${String(rawObject.schema_version)}" không được hỗ trợ; bản này nhận "echoo-script-v1" hoặc "echoo-script-v2".`,
    );
  if (declaresV2) refuseV2Structure(rawObject);
  const parsed = declaresV2
    ? studioScriptV2DocumentSchema.safeParse(raw)
    : documentSchema.safeParse(raw);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    const sceneIndex = typeof issue?.path[1] === 'number' ? issue.path[1] + 1 : null;
    const shotIndex =
      issue?.path[2] === 'shots' && typeof issue.path[3] === 'number' ? issue.path[3] + 1 : null;
    const path = issue?.path.join('.') ?? 'JSON';
    throw new StudioScriptImportValidationError(
      sceneIndex
        ? shotIndex
          ? `Cảnh ${String(sceneIndex)} · Shot ${String(shotIndex)} không hợp lệ tại ${path}.`
          : `Cảnh ${String(sceneIndex)} không hợp lệ tại ${path}.`
        : `JSON không hợp lệ tại ${path}.`,
    );
  }
  const models = declaresV2
    ? (parsed.data.scenes as z.infer<typeof sceneV2Schema>[]).map(sceneModelFromV2)
    : (parsed.data.scenes as z.infer<typeof sceneSchema>[]).map(upgradeScriptV1);
  const scenes = scenePreviews(models, characters, providers);
  return {
    contractVersion: 1,
    schemaVersion: declaresV2 ? 'echoo-script-v2' : 'echoo-script-v1',
    title: parsed.data.content.title,
    summary: parsed.data.content.summary,
    mediaType: parsed.data.content.media_type ?? null,
    defaultAspectRatio: parsed.data.content.default_aspect_ratio ?? null,
    targetDurationSeconds: parsed.data.content.target_duration_sec ?? null,
    totalDurationSeconds: scenes.reduce((sum, scene) => sum + scene.durationSeconds, 0),
    unknownKeyCount: declaresV2 ? v2UnknownKeyCount(rawObject) : unknownKeyCount(rawObject),
    existingSceneCount,
    scenes,
  };
}

/**
 * One parsed scene array, mapped to the preview shape a person reads.
 *
 * The **one** mapper every document uses (M06-1c §8.2), now over the scene model both script
 * versions are read into. Character hints resolve to a marked suggestion and never to a binding, a
 * duration no configured provider can produce is flagged and left exactly as written, and a
 * reference requirement stays an unresolved need until a real asset is attached through one of the
 * §4 routes.
 *
 * An implicit scene (every v1 scene) maps to exactly the preview it always produced: its one shot
 * is the scene's own fields. An explicit scene's generation data is its shots, and the scene's six
 * shot-level columns are written empty, because for an explicit scene they are dormant.
 */
function scenePreviews(
  models: ScriptSceneModel[],
  characters: readonly StudioCharacterView[],
  providers: readonly ProviderCapabilityView[],
): StudioScriptImportScenePreview[] {
  // Checked here, so every document inherits it. A plan whose scene ordering was validated
  // separately would be a plan whose ordering rules drifted from the script's.
  const orders = models.map((scene) => scene.order);
  if (new Set(orders).size !== orders.length)
    throw new StudioScriptImportValidationError('Thứ tự cảnh bị trùng.');
  const sortedOrders = [...orders].sort((left, right) => left - right);
  if (sortedOrders.some((order, index) => order !== index + 1))
    throw new StudioScriptImportValidationError('Thứ tự cảnh phải liên tục từ 1.');
  return models.map((scene) => {
    const suggestions = [...new Set(scene.character_hints.map((hint) => hint.trim()))].map(
      (hint) => {
        const matches = characters.filter(
          (character) => character.name.trim().toLocaleLowerCase() === hint.toLocaleLowerCase(),
        );
        return {
          hint,
          characterId: matches.length === 1 ? (matches[0]?.id ?? null) : null,
          characterName: matches.length === 1 ? (matches[0]?.name ?? null) : null,
          state:
            matches.length === 1
              ? ('unique_match' as const)
              : matches.length
                ? ('ambiguous' as const)
                : ('unknown' as const),
        };
      },
    );
    const referenceRequirements = scene.reference_requirements.map((requirement, index) => ({
      order: index + 1,
      type: requirement.type,
      label: requirement.label,
      description: requirement.description,
      resolvedReferenceId: null,
    }));
    const first = scene.shots[0];
    if (!first)
      throw new StudioScriptImportValidationError(`Cảnh ${String(scene.order)} chưa có shot nào.`);
    if (scene.implicit)
      return {
        sceneOrder: scene.order,
        title: scene.title,
        durationSeconds: first.duration_sec,
        visualDescription: first.visual_description,
        characterHints: scene.character_hints,
        characterSuggestions: suggestions,
        dialogue: first.dialogue,
        voiceOver: first.voice_over,
        onScreenText: first.on_screen_text,
        camera: first.camera,
        audioNotes: scene.audio_notes,
        storyboardPrompt: first.storyboard_prompt,
        generationNotes: first.generation_notes,
        durationCompatibility: durationCompatibility(first.duration_sec, providers),
        referenceRequirements,
        storyboardFrame: null,
      };
    const shots: StudioScriptImportShotPreview[] = scene.shots.map((shot) => ({
      shotOrder: shot.order,
      visualDescription: shot.visual_description,
      durationSeconds: shot.duration_sec,
      camera: shot.camera,
      dialogue: shot.dialogue,
      voiceOver: shot.voice_over,
      onScreenText: shot.on_screen_text,
      storyboardPrompt: shot.storyboard_prompt,
      generationNotes: shot.generation_notes,
      durationCompatibility: durationCompatibility(shot.duration_sec, providers),
    }));
    // The M05 compile column needs one description: the scene's narrative, else its first shot's.
    const compiled = compileDescription(
      scene.narrative.trim() !== '' ? scene.narrative : first.visual_description,
    );
    return {
      sceneOrder: scene.order,
      title: scene.title,
      // Derived, never authored: an explicit scene lasts as long as its shots.
      durationSeconds: shots.reduce((sum, shot) => sum + shot.durationSeconds, 0),
      visualDescription: compiled.text,
      characterHints: scene.character_hints,
      characterSuggestions: suggestions,
      dialogue: '',
      voiceOver: '',
      onScreenText: '',
      camera: '',
      audioNotes: scene.audio_notes,
      storyboardPrompt: '',
      generationNotes: '',
      durationCompatibility: shots.some((shot) => shot.durationCompatibility === 'unsupported')
        ? 'unsupported'
        : shots.every((shot) => shot.durationCompatibility === 'compatible')
          ? 'compatible'
          : 'unknown',
      referenceRequirements,
      storyboardFrame: null,
      narrative: scene.narrative,
      shots,
      ...(compiled.truncated ? { compileDescriptionTruncated: true as const } : {}),
    };
  });
}

/* ------------------------------------------------------------------------------------------------
 * `echoo-plan-v1` — the same core, one level up (M06-1c §8.2).
 *
 * A plan's `contents[]` entry is *the same* `content` + `scenes` pair `echoo-script-v1` carries, so
 * it is parsed by the same `contentSchema` and mapped by the same `scenePreviews`. That sharing is
 * the design rule, not an economy: a plan validator of its own would drift from the script one, and
 * the drift would be discovered by a person losing work.
 *
 * Every §7.3 rule of M06-1b therefore applies unchanged — identity fields refused by name, the
 * markdown fence stripped and nothing else repaired, unknown keys counted rather than silently
 * dropped, and a duration no provider can produce imported and flagged rather than clamped.
 * ---------------------------------------------------------------------------------------------- */

const planContentSchema = z
  .object({ content: contentSchema, scenes: z.array(sceneSchema).min(1).max(MAX_IMPORTED_SCENES) })
  .passthrough();

const planDaySchema = z
  .object({
    day: z.number().int().min(1).max(MAX_IMPORTED_PLAN_DAYS),
    date: boundedString.optional(),
    note: boundedString.default(''),
    contents: z.array(planContentSchema).min(1).max(MAX_IMPORTED_CONTENTS_PER_DAY),
  })
  .passthrough();

const planDocumentSchema = z
  .object({
    schema_version: z.string(),
    plan: z
      .object({
        title: boundedString.min(1),
        summary: boundedString.default(''),
        day_count: z.number().int().min(1).max(MAX_IMPORTED_PLAN_DAYS).optional(),
        start_date: boundedString.optional(),
      })
      .passthrough(),
    days: z.array(planDaySchema).min(1).max(MAX_IMPORTED_PLAN_DAYS),
  })
  .passthrough();

const allowedPlanRoot = new Set(['schema_version', 'plan', 'days']);
const allowedPlan = new Set(['title', 'summary', 'day_count', 'start_date']);
const allowedDay = new Set(['day', 'date', 'note', 'contents']);
const allowedDayContent = new Set(['content', 'scenes']);

function planUnknownKeyCount(value: Record<string, unknown>): number {
  let count = Object.keys(value).filter((key) => !allowedPlanRoot.has(key)).length;
  const plan = value.plan;
  if (plan && typeof plan === 'object' && !Array.isArray(plan))
    count += Object.keys(plan).filter((key) => !allowedPlan.has(key)).length;
  for (const day of Array.isArray(value.days) ? value.days : []) {
    if (!day || typeof day !== 'object' || Array.isArray(day)) continue;
    const dayObject = day as Record<string, unknown>;
    count += Object.keys(dayObject).filter((key) => !allowedDay.has(key)).length;
    for (const entry of Array.isArray(dayObject.contents) ? dayObject.contents : []) {
      if (!entry || typeof entry !== 'object' || Array.isArray(entry)) continue;
      const entryObject = entry as Record<string, unknown>;
      count += Object.keys(entryObject).filter((key) => !allowedDayContent.has(key)).length;
      // Exactly the counter the single-content importer uses, over exactly the same shape.
      count += contentUnknownKeyCount(entryObject);
    }
  }
  return count;
}

export function parseStudioPlanImport(
  sourceText: string,
  characters: readonly StudioCharacterView[],
  providers: readonly ProviderCapabilityView[],
  existingContentCount: number,
): StudioPlanImportPreview {
  let raw: unknown;
  try {
    raw = JSON.parse(unwrapModelJson(sourceText)) as unknown;
  } catch (error) {
    if (error instanceof StudioScriptImportValidationError) throw error;
    throw new StudioScriptImportValidationError('JSON không hợp lệ; Echoo không tự sửa nội dung.');
  }
  inspectUntrustedTree(raw, 0, '$', MAX_IMPORTED_PLAN_DAYS);
  if (!raw || typeof raw !== 'object' || Array.isArray(raw))
    throw new StudioScriptImportValidationError('JSON phải là một object.');
  const rawObject = raw as Record<string, unknown>;
  if (rawObject.schema_version !== 'echoo-plan-v1')
    throw new StudioScriptImportValidationError(
      `schema_version "${String(rawObject.schema_version)}" không được hỗ trợ; bản này nhận "echoo-plan-v1".`,
    );
  const parsed = planDocumentSchema.safeParse(raw);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    const dayIndex = typeof issue?.path[1] === 'number' ? issue.path[1] + 1 : null;
    const path = issue?.path.join('.') ?? 'JSON';
    throw new StudioScriptImportValidationError(
      dayIndex
        ? `Ngày thứ ${String(dayIndex)} trong kế hoạch không hợp lệ tại ${path}.`
        : `JSON không hợp lệ tại ${path}.`,
    );
  }
  const dayNumbers = parsed.data.days.map((day) => day.day);
  const duplicate = dayNumbers.find((day, index) => dayNumbers.indexOf(day) !== index);
  if (duplicate !== undefined)
    throw new StudioScriptImportValidationError(
      `Ngày ${String(duplicate)} bị trùng trong kế hoạch.`,
    );

  const days: StudioPlanDayPreview[] = parsed.data.days
    .map((day) => ({
      day: day.day,
      date: day.date ?? null,
      note: day.note,
      contents: day.contents.map((entry) => {
        const scenes = scenePreviews(entry.scenes.map(upgradeScriptV1), characters, providers);
        return {
          title: entry.content.title,
          summary: entry.content.summary,
          mediaType: entry.content.media_type ?? null,
          defaultAspectRatio: entry.content.default_aspect_ratio ?? null,
          targetDurationSeconds: entry.content.target_duration_sec ?? null,
          totalDurationSeconds: scenes.reduce((sum, scene) => sum + scene.durationSeconds, 0),
          scenes,
        };
      }),
    }))
    .sort((left, right) => left.day - right.day);

  const contents = days.flatMap((day) => day.contents);
  return {
    contractVersion: 1,
    schemaVersion: 'echoo-plan-v1',
    title: parsed.data.plan.title,
    summary: parsed.data.plan.summary,
    startDate: parsed.data.plan.start_date ?? null,
    declaredDayCount: parsed.data.plan.day_count ?? null,
    dayCount: days.length,
    contentCount: contents.length,
    sceneCount: contents.reduce((sum, content) => sum + content.scenes.length, 0),
    unknownKeyCount: planUnknownKeyCount(rawObject),
    existingContentCount,
    days,
  };
}
