import { createHash } from 'node:crypto';
import {
  DIRECTOR_CAMERA_ANGLES,
  DIRECTOR_CAMERA_MOVEMENTS,
  DIRECTOR_INTENT_FLAGS,
  DIRECTOR_MAX_LIST_ITEMS,
  DIRECTOR_MAX_SCENES,
  DIRECTOR_MAX_SHOTS,
  DIRECTOR_MAX_SHOTS_PER_SCENE,
  DIRECTOR_MAX_SIDECAR_BYTES,
  DIRECTOR_MAX_TEXT,
  DIRECTOR_SHOT_SIZES,
  DIRECTOR_TICKS_PER_SECOND,
  DirectorBlueprintError,
  directorBlueprintSidecarV1Schema,
  type DirectorBlueprintReason,
  type DirectorBlueprintSidecarV1,
  type DirectorIntentFlag,
  type DirectorNoteIssueV1,
  type DirectorNotesV1,
  type SceneSpecV1,
  type ShotSpecV1,
} from '../../contracts/src/director-blueprint';
import type {
  ProductionScopeRefV1,
  ShotIntentSnapshotRefV1,
} from '../../contracts/src/production-boundary';
import {
  MAX_SCRIPT_IMPORT_TEXT_BYTES,
  type StudioScriptImportPreview,
  type StudioScriptImportScenePreview,
} from '../../contracts/src/studio';
import { lintDirectorBlueprint, readCameraText } from './director-linter';
import { canonicalEditorJson, editorSha256 } from './editor-canonical';
import {
  shotIntentSnapshotDigest,
  validateProductionScopeRef,
  validateShotIntentSnapshotRef,
} from './production-boundary';

/*
 * WS-M09A in-memory director sidecar. Built beside the M06 import preview from the same parsed
 * value; it never changes that preview. "Lossless" is exactly: `sourceDigest` hashes the source
 * bytes, `reconstructSourceValue` is canonical-JSON-equal to the parsed value (unknown keys
 * included), and `projectPreview` equals the M06 preview. Key order, whitespace, duplicate keys and
 * durability are not claimed.
 */

function refuse(reason: DirectorBlueprintReason, ...ids: string[]): never {
  throw new DirectorBlueprintError([{ reason, ids }]);
}

type JsonObject = Record<string, unknown>;
const isObject = (value: unknown): value is JsonObject =>
  !!value && typeof value === 'object' && !Array.isArray(value);
const own = (node: JsonObject, key: string): unknown =>
  Object.hasOwn(node, key) ? node[key] : undefined;
const detach = <T>(value: T): T => JSON.parse(canonicalEditorJson(value)) as T;

/* ---------------------------------------------------------------------------------------------
 * Source text. M09A-local equivalent of the M06 importer's private fence/BOM unwrapping (PO Q4),
 * kept in parity by test: one outer Markdown JSON fence and a BOM are accepted, nothing else.
 * ------------------------------------------------------------------------------------------- */

export function unwrapDirectorSourceText(sourceText: string): string {
  if (new TextEncoder().encode(sourceText).byteLength > MAX_SCRIPT_IMPORT_TEXT_BYTES)
    refuse('SOURCE_TOO_LARGE');
  let value = sourceText.replace(/^\uFEFF/u, '').trim();
  const fenced = /^```(?:json)?\s*([\s\S]*?)\s*```$/iu.exec(value);
  if (fenced) value = fenced[1]?.trim() ?? '';
  return value;
}

export function parseDirectorSourceValue(sourceText: string): unknown {
  const unwrapped = unwrapDirectorSourceText(sourceText);
  try {
    return JSON.parse(unwrapped) as unknown;
  } catch {
    return refuse('SOURCE_NOT_JSON');
  }
}

/** SHA-256 of the exact UTF-8 source bytes, before the BOM or fence is stripped. */
export const directorSourceDigest = (sourceText: string): string =>
  createHash('sha256').update(sourceText, 'utf8').digest('hex');

// The keys each M06 schema knows; everything else is an extension the preview only counts.
const ROOT_KEYS = ['schema_version', 'content', 'scenes'];
const CONTENT_KEYS = [
  'title',
  'summary',
  'media_type',
  'default_aspect_ratio',
  'target_duration_sec',
];
const V1_SCENE_KEYS = [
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
];
const V2_SCENE_KEYS = [
  'order',
  'title',
  'narrative',
  'character_hints',
  'reference_requirements',
  'audio_notes',
  'shots',
];
const SHOT_KEYS = [
  'order',
  'duration_sec',
  'visual_description',
  'camera',
  'dialogue',
  'voice_over',
  'on_screen_text',
  'storyboard_prompt',
  'generation_notes',
];
const REQUIREMENT_KEYS = ['type', 'label', 'description'];

function split(node: JsonObject, known: readonly string[]) {
  return {
    presentKeys: Object.keys(node)
      .filter((key) => known.includes(key))
      .sort(),
    // Object.fromEntries defines own properties, so even a `__proto__` key stays plain data.
    extensions: Object.fromEntries(Object.entries(node).filter(([key]) => !known.includes(key))),
  };
}

const sourceText = (node: JsonObject, key: string, path: string): string => {
  const value = own(node, key);
  if (value === undefined) return '';
  return typeof value === 'string' ? value : refuse('SOURCE_SHAPE_INVALID', `${path}.${key}`);
};
const sourceInteger = (node: JsonObject, key: string, path: string): number => {
  const value = own(node, key);
  return typeof value === 'number' && Number.isInteger(value)
    ? value
    : refuse('SOURCE_SHAPE_INVALID', `${path}.${key}`);
};
const sourceStrings = (node: JsonObject, key: string, path: string): string[] => {
  const value = own(node, key);
  if (value === undefined) return [];
  return Array.isArray(value) && value.every((item) => typeof item === 'string')
    ? [...value]
    : refuse('SOURCE_SHAPE_INVALID', `${path}.${key}`);
};

function refuseNonFinite(value: unknown, path = '$'): void {
  // `1e400` parses to Infinity: valid JSON text that no JSON value can carry back out.
  if (typeof value === 'number' && !Number.isFinite(value)) refuse('NON_FINITE_NUMBER', path);
  else if (Array.isArray(value))
    value.forEach((item, index) => refuseNonFinite(item, `${path}[${String(index)}]`));
  else if (isObject(value))
    for (const [key, item] of Object.entries(value)) refuseNonFinite(item, `${path}.${key}`);
}

/* ---------------------------------------------------------------------------------------------
 * `director` objects (PO Q3): an optional namespaced object on a scene or a shot. M06 counts it
 * as one unknown key; M09A reads it here and keeps the raw value in `extensions`.
 * ------------------------------------------------------------------------------------------- */

const NOTE_TEXT = {
  subject: 'subject',
  action: 'action',
  blocking: 'blocking',
  location: 'location',
} as const;
const NOTE_LISTS = {
  characters: 'characters',
  props: 'props',
  wardrobe: 'wardrobe',
  continuity: 'continuity',
} as const;
const NOTE_ENUMS = {
  shot_size: ['shotSize', DIRECTOR_SHOT_SIZES],
  camera_movement: ['cameraMovement', DIRECTOR_CAMERA_MOVEMENTS],
  camera_angle: ['cameraAngle', DIRECTOR_CAMERA_ANGLES],
} as const;
const token = (value: string) =>
  value
    .trim()
    .toLowerCase()
    .replace(/[\s-]+/gu, '_');

export function readDirectorNotes(raw: unknown): {
  notes: DirectorNotesV1 | null;
  issues: DirectorNoteIssueV1[];
} {
  if (!isObject(raw)) return { notes: null, issues: [{ key: 'director', issue: 'not_an_object' }] };
  const notes: DirectorNotesV1 = {
    intentFlags: [],
    shotSize: null,
    cameraMovement: null,
    cameraAngle: null,
    subject: '',
    action: '',
    blocking: '',
    location: '',
    characters: [],
    props: [],
    wardrobe: [],
    continuity: [],
  };
  const issues = new Map<string, DirectorNoteIssueV1>();
  const issue = (key: string, kind: DirectorNoteIssueV1['issue']) =>
    issues.set(`${kind}\u0000${key}`, { key: `director.${key}`, issue: kind });
  for (const [key, value] of Object.entries(raw)) {
    if (Object.hasOwn(NOTE_TEXT, key)) {
      if (typeof value === 'string' && value.length <= DIRECTOR_MAX_TEXT)
        notes[NOTE_TEXT[key as keyof typeof NOTE_TEXT]] = value;
      else issue(key, 'invalid_value');
    } else if (Object.hasOwn(NOTE_LISTS, key)) {
      if (
        Array.isArray(value) &&
        value.length <= DIRECTOR_MAX_LIST_ITEMS &&
        value.every(
          (item) =>
            typeof item === 'string' && item.trim() !== '' && item.length <= DIRECTOR_MAX_TEXT,
        )
      )
        notes[NOTE_LISTS[key as keyof typeof NOTE_LISTS]] = [...(value as string[])];
      else issue(key, 'invalid_value');
    } else if (Object.hasOwn(NOTE_ENUMS, key)) {
      const [field, values] = NOTE_ENUMS[key as keyof typeof NOTE_ENUMS];
      if (typeof value !== 'string') issue(key, 'invalid_value');
      else {
        const read = token(value);
        const known = (values as readonly string[]).includes(read);
        (notes as Record<typeof field, string | null>)[field] = known ? read : 'unknown';
        if (!known) issue(key, 'unrecognized_value');
      }
    } else if (key === 'intent_flags') {
      if (!Array.isArray(value) || !value.every((item) => typeof item === 'string'))
        issue(key, 'invalid_value');
      else {
        const flags = new Set<DirectorIntentFlag>();
        for (const item of value) {
          const read = token(item);
          if ((DIRECTOR_INTENT_FLAGS as readonly string[]).includes(read))
            flags.add(read as DirectorIntentFlag);
          else issue(key, 'unrecognized_value');
        }
        notes.intentFlags = [...flags].sort();
      }
    } else issue(key, 'unknown_key');
  }
  // Sorted, so two documents that differ only in key order read identically.
  const sorted = [...issues.entries()].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return { notes, issues: sorted.map(([, value]) => value) };
}

function uniqueTrimmed(values: readonly string[]): string[] {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const value of values) {
    const trimmed = value.trim();
    const key = trimmed.toLocaleLowerCase();
    if (trimmed === '' || seen.has(key)) continue;
    seen.add(key);
    result.push(trimmed);
  }
  return result;
}
const firstNonEmpty = (...values: Array<string | undefined>) =>
  values.find((value) => value !== undefined && value.trim() !== '') ?? '';

type SceneContext = {
  prefix: string;
  sceneOrder: number;
  characterHints: string[];
  requirements: SceneSpecV1['referenceRequirements'];
  sceneNotes: DirectorNotesV1 | null;
};
type ShotSource = {
  implicit: boolean;
  shotOrder: number;
  sourceIndex: number | null;
  durationSeconds: number;
  durationCompatibility: ShotSpecV1['durationCompatibility'];
  visualDescription: string;
  cameraText: string;
  dialogue: string;
  voiceOver: string;
  onScreenText: string;
  storyboardPrompt: string;
  generationNotes: string;
  shotNotes: DirectorNotesV1 | null;
  shotNoteIssues: DirectorNoteIssueV1[];
  presentKeys: string[];
  extensions: Record<string, unknown>;
};

/** A shot's direction: its own `director` object over its scene's, then the free text. */
function buildShot(source: ShotSource, scene: SceneContext): ShotSpecV1 {
  const { shotNotes } = source;
  const { sceneNotes } = scene;
  const reading = readCameraText(source.cameraText);
  // Written but unreadable text is `unknown` on every axis no `director` object states.
  const fromText = <A extends 'shotSize' | 'movement' | 'angle'>(axis: A) =>
    reading.unparseable ? ('unknown' as const) : reading[axis];
  const labels = (type: SceneSpecV1['referenceRequirements'][number]['type']) =>
    scene.requirements.filter((requirement) => requirement.type === type).map((r) => r.label);
  const body: Omit<ShotSpecV1, 'shotSpecDigest'> = {
    shotSpecId: `shs_${scene.prefix}_${String(scene.sceneOrder)}_${String(source.shotOrder)}`,
    shotSpecRevision: 1,
    studioShotId: null,
    implicit: source.implicit,
    sceneOrder: scene.sceneOrder,
    shotOrder: source.shotOrder,
    sourceIndex: source.sourceIndex,
    durationSeconds: source.durationSeconds,
    durationCompatibility: source.durationCompatibility,
    visualDescription: source.visualDescription,
    dialogue: source.dialogue,
    voiceOver: source.voiceOver,
    onScreenText: source.onScreenText,
    storyboardPrompt: source.storyboardPrompt,
    generationNotes: source.generationNotes,
    camera: {
      text: source.cameraText,
      shotSize: shotNotes?.shotSize ?? sceneNotes?.shotSize ?? fromText('shotSize'),
      movement: shotNotes?.cameraMovement ?? sceneNotes?.cameraMovement ?? fromText('movement'),
      angle: shotNotes?.cameraAngle ?? sceneNotes?.cameraAngle ?? fromText('angle'),
    },
    subject: firstNonEmpty(shotNotes?.subject, sceneNotes?.subject),
    action: firstNonEmpty(shotNotes?.action, sceneNotes?.action),
    blocking: firstNonEmpty(shotNotes?.blocking, sceneNotes?.blocking),
    continuityHints: uniqueTrimmed([
      ...(sceneNotes?.continuity ?? []),
      ...(shotNotes?.continuity ?? []),
    ]),
    needs: {
      characters: uniqueTrimmed(
        [shotNotes?.characters ?? [], sceneNotes?.characters ?? [], scene.characterHints].find(
          (list) => list.length > 0,
        ) ?? [],
      ),
      locations: uniqueTrimmed([
        firstNonEmpty(shotNotes?.location, sceneNotes?.location),
        ...labels('location'),
      ]),
      props: uniqueTrimmed([
        ...(shotNotes?.props ?? []),
        ...(sceneNotes?.props ?? []),
        ...labels('product'),
      ]),
      wardrobe: uniqueTrimmed([
        ...(shotNotes?.wardrobe ?? []),
        ...(sceneNotes?.wardrobe ?? []),
        ...labels('character_look'),
      ]),
    },
    directorIntentFlags: [
      ...new Set([...(sceneNotes?.intentFlags ?? []), ...(shotNotes?.intentFlags ?? [])]),
    ].sort(),
    directorNotes: shotNotes,
    directorNoteIssues: source.shotNoteIssues,
    presentKeys: source.presentKeys,
    extensions: source.extensions as ShotSpecV1['extensions'],
  };
  return { ...body, shotSpecDigest: editorSha256(body) };
}

function readRequirements(node: JsonObject, path: string): SceneSpecV1['referenceRequirements'] {
  const value = own(node, 'reference_requirements');
  if (value === undefined) return [];
  if (!Array.isArray(value))
    return refuse('SOURCE_SHAPE_INVALID', `${path}.reference_requirements`);
  return value.map((requirement, index) => {
    const at = `${path}.reference_requirements[${String(index)}]`;
    if (!isObject(requirement)) return refuse('SOURCE_SHAPE_INVALID', at);
    const type = own(requirement, 'type');
    if (
      type !== 'character_look' &&
      type !== 'product' &&
      type !== 'location' &&
      type !== 'style' &&
      type !== 'other'
    )
      return refuse('SOURCE_SHAPE_INVALID', `${at}.type`);
    const { presentKeys, extensions } = split(requirement, REQUIREMENT_KEYS);
    return {
      type,
      label: sourceText(requirement, 'label', at),
      description: sourceText(requirement, 'description', at),
      presentKeys,
      extensions: extensions as SceneSpecV1['extensions'],
    };
  });
}

function readNotes(node: JsonObject) {
  return Object.hasOwn(node, 'director')
    ? readDirectorNotes(node.director)
    : { notes: null, issues: [] };
}

function buildScene(
  raw: unknown,
  sourceIndex: number,
  previewScene: StudioScriptImportScenePreview | undefined,
  v2: boolean,
  prefix: string,
): SceneSpecV1 {
  const path = `$.scenes[${String(sourceIndex)}]`;
  if (!isObject(raw)) return refuse('SOURCE_SHAPE_INVALID', path);
  const sceneOrder = sourceInteger(raw, 'order', path);
  if (previewScene?.sceneOrder !== sceneOrder) refuse('PREVIEW_MISMATCH', path);
  const { presentKeys, extensions } = split(raw, v2 ? V2_SCENE_KEYS : V1_SCENE_KEYS);
  const sceneNotes = readNotes(raw);
  const characterHints = sourceStrings(raw, 'character_hints', path);
  const requirements = readRequirements(raw, path);
  const context: SceneContext = {
    prefix,
    sceneOrder,
    characterHints,
    requirements,
    sceneNotes: sceneNotes.notes,
  };
  const shotFields = (node: JsonObject, at: string) => ({
    durationSeconds: sourceInteger(node, 'duration_sec', at),
    visualDescription: sourceText(node, 'visual_description', at),
    cameraText: sourceText(node, 'camera', at),
    dialogue: sourceText(node, 'dialogue', at),
    voiceOver: sourceText(node, 'voice_over', at),
    onScreenText: sourceText(node, 'on_screen_text', at),
    storyboardPrompt: sourceText(node, 'storyboard_prompt', at),
    generationNotes: sourceText(node, 'generation_notes', at),
  });
  let shots: ShotSpecV1[];
  if (!v2) {
    // v1 upgrade on read: one implicit shot holding the scene's own columns (D-195).
    shots = [
      buildShot(
        {
          implicit: true,
          shotOrder: 1,
          sourceIndex: null,
          durationCompatibility: previewScene.durationCompatibility,
          ...shotFields(raw, path),
          shotNotes: null,
          shotNoteIssues: [],
          presentKeys: [],
          extensions: {},
        },
        context,
      ),
    ];
  } else {
    const rawShots = own(raw, 'shots');
    if (!Array.isArray(rawShots)) return refuse('SOURCE_SHAPE_INVALID', `${path}.shots`);
    shots = rawShots
      .map((rawShot, shotIndex) => {
        const at = `${path}.shots[${String(shotIndex)}]`;
        if (!isObject(rawShot)) return refuse('SOURCE_SHAPE_INVALID', at);
        const shotOrder = sourceInteger(rawShot, 'order', at);
        const previewShot = previewScene.shots?.find((shot) => shot.shotOrder === shotOrder);
        if (!previewShot) return refuse('PREVIEW_MISMATCH', at);
        const notes = readNotes(rawShot);
        return buildShot(
          {
            implicit: false,
            shotOrder,
            sourceIndex: shotIndex,
            durationCompatibility: previewShot.durationCompatibility,
            ...shotFields(rawShot, at),
            shotNotes: notes.notes,
            shotNoteIssues: notes.issues,
            ...split(rawShot, SHOT_KEYS),
          },
          context,
        );
      })
      .sort((left, right) => left.shotOrder - right.shotOrder);
  }
  const body: Omit<SceneSpecV1, 'sceneSpecDigest'> = {
    sceneSpecId: `scs_${prefix}_${String(sceneOrder)}`,
    implicit: !v2,
    sceneOrder,
    sourceIndex,
    title: sourceText(raw, 'title', path),
    narrative: sourceText(raw, v2 ? 'narrative' : 'visual_description', path),
    audioNotes: sourceText(raw, 'audio_notes', path),
    characterHints,
    characterSuggestions: previewScene.characterSuggestions.map((suggestion) => ({
      ...suggestion,
    })),
    referenceRequirements: requirements,
    directorNotes: sceneNotes.notes,
    directorNoteIssues: sceneNotes.issues,
    presentKeys,
    extensions: extensions as SceneSpecV1['extensions'],
    shots,
  };
  return { ...body, sceneSpecDigest: editorSha256(body) };
}

const withoutKey = (value: object, key: string) =>
  Object.fromEntries(Object.entries(value).filter(([k]) => k !== key));
export const computeShotSpecDigest = (spec: ShotSpecV1): string =>
  editorSha256(withoutKey(spec, 'shotSpecDigest'));
export const computeSceneSpecDigest = (scene: SceneSpecV1): string =>
  editorSha256(withoutKey(scene, 'sceneSpecDigest'));
export const computeBlueprintDigest = (sidecar: DirectorBlueprintSidecarV1): string =>
  editorSha256(withoutKey(sidecar, 'blueprintDigest'));

/** Schema, every digest and the byte bound; returns a detached copy. */
export function validateDirectorBlueprintSidecar(value: unknown): DirectorBlueprintSidecarV1 {
  const parsed = directorBlueprintSidecarV1Schema.safeParse(value);
  if (!parsed.success)
    refuse(
      'SCHEMA_INVALID',
      ...parsed.error.issues.slice(0, 16).map((issue) => issue.path.map(String).join('.')),
    );
  const sidecar = parsed.data;
  const canonical = canonicalEditorJson(sidecar);
  if (new TextEncoder().encode(canonical).byteLength > DIRECTOR_MAX_SIDECAR_BYTES)
    refuse('SIDECAR_TOO_LARGE');
  for (const scene of sidecar.scenes) {
    for (const shot of scene.shots)
      if (computeShotSpecDigest(shot) !== shot.shotSpecDigest)
        refuse('DIGEST_MISMATCH', shot.shotSpecId);
    if (computeSceneSpecDigest(scene) !== scene.sceneSpecDigest)
      refuse('DIGEST_MISMATCH', scene.sceneSpecId);
  }
  if (computeBlueprintDigest(sidecar) !== sidecar.blueprintDigest) refuse('DIGEST_MISMATCH');
  return JSON.parse(canonical) as DirectorBlueprintSidecarV1;
}

export type DirectorSidecarSource = {
  /** The text exactly as received; hashed for `sourceDigest`. */
  sourceText: string;
  /** The JSON value parsed from it. */
  value: unknown;
  /** `parseStudioScriptImport`'s preview of the same text. */
  preview: StudioScriptImportPreview;
};

/**
 * Builds and seals the sidecar, then proves it: reconstructing the source and projecting the
 * preview must both reproduce their inputs, or the build is refused by name.
 */
export function buildDirectorBlueprintSidecar(
  input: DirectorSidecarSource,
): DirectorBlueprintSidecarV1 {
  const { value, preview } = input;
  if (!isObject(value)) return refuse('SOURCE_SHAPE_INVALID', '$');
  refuseNonFinite(value);
  const version = own(value, 'schema_version');
  if (version !== 'echoo-script-v1' && version !== 'echoo-script-v2')
    return refuse('SOURCE_SHAPE_INVALID', '$.schema_version');
  const v2 = version === 'echoo-script-v2';
  const rawContent = own(value, 'content');
  const rawScenes = own(value, 'scenes');
  if (!isObject(rawContent) || !Array.isArray(rawScenes) || rawScenes.length === 0)
    return refuse('SOURCE_SHAPE_INVALID', '$');
  if (rawScenes.length > DIRECTOR_MAX_SCENES) refuse('TOO_MANY_SCENES', '$.scenes');
  let shotCount = 0;
  rawScenes.forEach((scene, index) => {
    const shots = !v2 ? 1 : isObject(scene) && Array.isArray(scene.shots) ? scene.shots.length : 0;
    if (shots > DIRECTOR_MAX_SHOTS_PER_SCENE)
      refuse('TOO_MANY_SHOTS_IN_SCENE', `$.scenes[${String(index)}]`);
    shotCount += shots;
  });
  if (shotCount > DIRECTOR_MAX_SHOTS) refuse('TOO_MANY_SHOTS', '$.scenes');
  if (preview.schemaVersion !== version || preview.scenes.length !== rawScenes.length)
    refuse('PREVIEW_MISMATCH');

  const sourceDigest = directorSourceDigest(input.sourceText);
  const prefix = sourceDigest.slice(0, 16);
  const contentKeys = split(rawContent, CONTENT_KEYS);
  const mediaType = own(rawContent, 'media_type');
  const aspect = own(rawContent, 'default_aspect_ratio');
  const target = own(rawContent, 'target_duration_sec');
  const content: DirectorBlueprintSidecarV1['content'] = {
    title: sourceText(rawContent, 'title', '$.content'),
    summary: sourceText(rawContent, 'summary', '$.content'),
    mediaType: mediaType === 'image' || mediaType === 'video' ? mediaType : null,
    defaultAspectRatio: typeof aspect === 'string' ? aspect : null,
    targetDurationSeconds: typeof target === 'number' ? target : null,
    presentKeys: contentKeys.presentKeys,
    extensions: contentKeys.extensions as DirectorBlueprintSidecarV1['rootExtensions'],
  };
  const scenes = rawScenes
    .map((scene, index) => buildScene(scene, index, preview.scenes[index], v2, prefix))
    .sort((left, right) => left.sceneOrder - right.sceneOrder);
  const body: Omit<DirectorBlueprintSidecarV1, 'blueprintDigest'> = {
    schemaVersion: 1,
    sidecarKind: 'director_blueprint',
    sourceDigest,
    sourceSchemaVersion: version,
    rootExtensions: split(value, ROOT_KEYS)
      .extensions as DirectorBlueprintSidecarV1['rootExtensions'],
    content,
    previewContext: { existingSceneCount: preview.existingSceneCount },
    scenes,
    findings: lintDirectorBlueprint({
      targetDurationSeconds: content.targetDurationSeconds,
      scenes,
    }),
  };
  const sidecar = validateDirectorBlueprintSidecar({
    ...body,
    blueprintDigest: editorSha256(body),
  });
  if (canonicalEditorJson(reconstructSourceValue(sidecar)) !== canonicalEditorJson(value))
    refuse('LOSSLESS_CHECK_FAILED');
  if (canonicalEditorJson(projectPreview(sidecar)) !== canonicalEditorJson(preview))
    refuse('PREVIEW_MISMATCH');
  return sidecar;
}

/* ---------------------------------------------------------------------------------------------
 * Projections. Both return detached JSON and read nothing but the sidecar.
 * ------------------------------------------------------------------------------------------- */

function pick(present: readonly string[], entries: Record<string, unknown>) {
  return Object.fromEntries(Object.entries(entries).filter(([key]) => present.includes(key)));
}

/** The parsed source value, unknown keys included, as canonical-equal JSON. */
export function reconstructSourceValue(sidecar: DirectorBlueprintSidecarV1): unknown {
  const v1 = sidecar.sourceSchemaVersion === 'echoo-script-v1';
  const requirements = (scene: SceneSpecV1) =>
    scene.referenceRequirements.map((requirement) => ({
      ...pick(requirement.presentKeys, {
        type: requirement.type,
        label: requirement.label,
        description: requirement.description,
      }),
      ...requirement.extensions,
    }));
  const scenes = [...sidecar.scenes]
    .sort((left, right) => left.sourceIndex - right.sourceIndex)
    .map((scene) => {
      const first = scene.shots[0];
      if (v1 && first)
        return {
          ...pick(scene.presentKeys, {
            order: scene.sceneOrder,
            title: scene.title,
            duration_sec: first.durationSeconds,
            visual_description: first.visualDescription,
            character_hints: scene.characterHints,
            reference_requirements: requirements(scene),
            dialogue: first.dialogue,
            voice_over: first.voiceOver,
            on_screen_text: first.onScreenText,
            camera: first.camera.text,
            audio_notes: scene.audioNotes,
            storyboard_prompt: first.storyboardPrompt,
            generation_notes: first.generationNotes,
          }),
          ...scene.extensions,
        };
      const shots = [...scene.shots]
        .sort((left, right) => (left.sourceIndex ?? 0) - (right.sourceIndex ?? 0))
        .map((shot) => ({
          ...pick(shot.presentKeys, {
            order: shot.shotOrder,
            duration_sec: shot.durationSeconds,
            visual_description: shot.visualDescription,
            camera: shot.camera.text,
            dialogue: shot.dialogue,
            voice_over: shot.voiceOver,
            on_screen_text: shot.onScreenText,
            storyboard_prompt: shot.storyboardPrompt,
            generation_notes: shot.generationNotes,
          }),
          ...shot.extensions,
        }));
      return {
        ...pick(scene.presentKeys, {
          order: scene.sceneOrder,
          title: scene.title,
          narrative: scene.narrative,
          character_hints: scene.characterHints,
          reference_requirements: requirements(scene),
          audio_notes: scene.audioNotes,
          shots,
        }),
        ...scene.extensions,
      };
    });
  const { content } = sidecar;
  return detach({
    schema_version: sidecar.sourceSchemaVersion,
    content: {
      ...pick(content.presentKeys, {
        title: content.title,
        summary: content.summary,
        media_type: content.mediaType,
        default_aspect_ratio: content.defaultAspectRatio,
        target_duration_sec: content.targetDurationSeconds,
      }),
      ...content.extensions,
    },
    scenes,
    ...sidecar.rootExtensions,
  });
}

/** The M05 compile column holds 500 characters; cut without splitting a surrogate pair (M06). */
function compileDescription(value: string): { text: string; truncated: boolean } {
  if (value.length <= 500) return { text: value, truncated: false };
  let result = '';
  for (const character of value) {
    if (result.length + character.length > 500) break;
    result += character;
  }
  return { text: result, truncated: true };
}

/** Exactly the preview `parseStudioScriptImport` returns for the same source and context. */
export function projectPreview(sidecar: DirectorBlueprintSidecarV1): StudioScriptImportPreview {
  let unknownKeyCount =
    Object.keys(sidecar.rootExtensions).length + Object.keys(sidecar.content.extensions).length;
  const scenes = [...sidecar.scenes]
    .sort((left, right) => left.sourceIndex - right.sourceIndex)
    .map((scene): StudioScriptImportScenePreview => {
      unknownKeyCount +=
        Object.keys(scene.extensions).length +
        scene.referenceRequirements.reduce((n, r) => n + Object.keys(r.extensions).length, 0) +
        scene.shots.reduce((n, shot) => n + Object.keys(shot.extensions).length, 0);
      const referenceRequirements = scene.referenceRequirements.map((requirement, index) => ({
        order: index + 1,
        type: requirement.type,
        label: requirement.label,
        description: requirement.description,
        resolvedReferenceId: null,
      }));
      const first = scene.shots[0];
      if (!first) return refuse('SCHEMA_INVALID', scene.sceneSpecId);
      const common = {
        sceneOrder: scene.sceneOrder,
        title: scene.title,
        characterHints: [...scene.characterHints],
        characterSuggestions: scene.characterSuggestions.map((suggestion) => ({ ...suggestion })),
        audioNotes: scene.audioNotes,
        referenceRequirements,
        storyboardFrame: null,
      };
      if (scene.implicit)
        return {
          ...common,
          durationSeconds: first.durationSeconds,
          visualDescription: first.visualDescription,
          dialogue: first.dialogue,
          voiceOver: first.voiceOver,
          onScreenText: first.onScreenText,
          camera: first.camera.text,
          storyboardPrompt: first.storyboardPrompt,
          generationNotes: first.generationNotes,
          durationCompatibility: first.durationCompatibility,
        };
      const shots = scene.shots.map((shot) => ({
        shotOrder: shot.shotOrder,
        visualDescription: shot.visualDescription,
        durationSeconds: shot.durationSeconds,
        camera: shot.camera.text,
        dialogue: shot.dialogue,
        voiceOver: shot.voiceOver,
        onScreenText: shot.onScreenText,
        storyboardPrompt: shot.storyboardPrompt,
        generationNotes: shot.generationNotes,
        durationCompatibility: shot.durationCompatibility,
      }));
      const compiled = compileDescription(
        scene.narrative.trim() !== '' ? scene.narrative : first.visualDescription,
      );
      return {
        ...common,
        durationSeconds: shots.reduce((sum, shot) => sum + shot.durationSeconds, 0),
        visualDescription: compiled.text,
        dialogue: '',
        voiceOver: '',
        onScreenText: '',
        camera: '',
        storyboardPrompt: '',
        generationNotes: '',
        durationCompatibility: shots.some((shot) => shot.durationCompatibility === 'unsupported')
          ? 'unsupported'
          : shots.every((shot) => shot.durationCompatibility === 'compatible')
            ? 'compatible'
            : 'unknown',
        narrative: scene.narrative,
        shots,
        ...(compiled.truncated ? { compileDescriptionTruncated: true as const } : {}),
      };
    });
  const { content } = sidecar;
  return {
    contractVersion: 1,
    schemaVersion: sidecar.sourceSchemaVersion,
    title: content.title,
    summary: content.summary,
    mediaType: content.mediaType,
    defaultAspectRatio: content.defaultAspectRatio,
    targetDurationSeconds: content.targetDurationSeconds,
    totalDurationSeconds: scenes.reduce((sum, scene) => sum + scene.durationSeconds, 0),
    unknownKeyCount,
    existingSceneCount: sidecar.previewContext.existingSceneCount,
    scenes,
  };
}

/* ---------------------------------------------------------------------------------------------
 * D-227 handoff. The snapshot carries ids, ticks, closed enums and flags only — never creative
 * text (audit R3) — and references the spec by `shotSpecId` + `shotSpecRevision`.
 * ------------------------------------------------------------------------------------------- */

/**
 * Seconds to D-227 v1 ticks (microseconds, PO Q1) by exact decimal arithmetic. A number is read
 * through its shortest decimal form; anything finer than one microsecond is refused, never rounded.
 */
export function directorSecondsToTicks(seconds: number | string): string {
  const written =
    typeof seconds === 'number'
      ? Number.isFinite(seconds)
        ? String(seconds)
        : ''
      : seconds.trim();
  const match = /^(\d+)(?:\.(\d+))?(?:e([+-]?\d{1,6}))?$/iu.exec(written);
  if (!match) return refuse('DURATION_OUT_OF_RANGE');
  const [, whole = '', fraction = '', exponentText = '0'] = match;
  const digits = BigInt(whole + fraction);
  // Power of ten that turns `digits` into microseconds.
  const scale =
    Number(exponentText) - fraction.length + DIRECTOR_TICKS_PER_SECOND.toString().length - 1;
  if (digits === 0n || scale > 19) return refuse('DURATION_OUT_OF_RANGE');
  let ticks = digits;
  if (scale >= 0) ticks *= 10n ** BigInt(scale);
  else {
    // A divisor longer than the digits cannot divide a non-zero value; skip the huge power.
    if (-scale > whole.length + fraction.length) return refuse('DURATION_NOT_WHOLE_MICROSECONDS');
    const divisor = 10n ** BigInt(-scale);
    if (digits % divisor !== 0n) return refuse('DURATION_NOT_WHOLE_MICROSECONDS');
    ticks /= divisor;
  }
  if (ticks.toString().length > 19) return refuse('DURATION_OUT_OF_RANGE');
  return ticks.toString();
}

function audioConstraint(spec: ShotSpecV1): ShotIntentSnapshotRefV1['audioConstraint'] {
  if (spec.directorIntentFlags.includes('silent_visual_only')) return 'silent_visual_only';
  if (spec.dialogue.trim() !== '') return 'synchronized_dialogue';
  if (spec.voiceOver.trim() !== '') return 'voiceover_driven';
  return 'ambient_bed_allowed';
}

/**
 * Pure `ShotSpecV1` + scope → D-227 `ShotIntentSnapshotRefV1`, validated by
 * `validateShotIntentSnapshotRef`. An implicit spec has no `studio_shots` row to scope and is
 * refused by name (PO Q2); materialization is a later slice.
 */
export function toShotIntentSnapshotRef(
  spec: ShotSpecV1,
  scope: ProductionScopeRefV1,
  options: {
    aspectRatio: ShotIntentSnapshotRefV1['aspectRatio'];
    fps: ShotIntentSnapshotRefV1['fps'];
  },
): ShotIntentSnapshotRefV1 {
  if (spec.implicit) refuse('IMPLICIT_SHOT_NOT_MATERIALIZED', spec.shotSpecId);
  if (computeShotSpecDigest(spec) !== spec.shotSpecDigest)
    refuse('DIGEST_MISMATCH', spec.shotSpecId);
  const checked = validateProductionScopeRef(scope);
  if (
    (checked.scopeKind !== 'shot' && checked.scopeKind !== 'take') ||
    checked.sceneOrder !== spec.sceneOrder ||
    (spec.studioShotId !== null && checked.shotId !== spec.studioShotId)
  )
    refuse('SCOPE_MISMATCH', spec.shotSpecId);
  const body = {
    schemaVersion: 1 as const,
    scope: checked,
    shotSpecId: spec.shotSpecId,
    shotSpecRevision: spec.shotSpecRevision,
    targetDurationTicks: directorSecondsToTicks(spec.durationSeconds),
    aspectRatio: options.aspectRatio,
    fps: options.fps,
    audioConstraint: audioConstraint(spec),
    intentFlags: [...spec.directorIntentFlags],
  };
  return validateShotIntentSnapshotRef({ ...body, intentDigest: shotIntentSnapshotDigest(body) });
}
