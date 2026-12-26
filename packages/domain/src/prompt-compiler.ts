import {
  DirectorBlueprintError,
  type DirectorBlueprintSidecarV1,
  type SceneSpecV1,
  type ShotSpecV1,
} from '../../contracts/src/director-blueprint';
import type { KocReferenceView } from '../../contracts/src/index';
import {
  MaterialEngineError,
  type MaterialCatalogV1,
  type MaterialManifestEntryV1,
  type MaterialManifestV1,
  type MaterialPlanV1,
  type MaterialSlotFitV1,
} from '../../contracts/src/material-manifest';
import type {
  ProductionScopeRefV1,
  ShotIntentSnapshotRefV1,
} from '../../contracts/src/production-boundary';
import {
  PROMPT_COMPILER_VERSION,
  PROMPT_CONSTRAINT_MAX_CHARS,
  PROMPT_MAX_PACKAGE_BYTES,
  PROMPT_SECTION_KINDS,
  PROMPT_TARGET_MEDIA,
  PROMPT_TARGET_PROFILES,
  PROMPT_UNTRUNCATABLE_SECTIONS,
  PromptEngineError,
  promptPackageV1Schema,
  type PromptConstraintV1,
  type PromptEngineReason,
  type PromptFindingV1,
  type PromptPackageV1,
  type PromptReferenceBindingV1,
  type PromptSectionKind,
  type PromptSectionV1,
  type PromptTargetKind,
  type PromptTargetV1,
} from '../../contracts/src/prompt-package';
import {
  providerDurationValues,
  type ProviderCapabilityView,
  type StudioCharacterView,
} from '../../contracts/src/studio';
import { isShotSpecUsable } from './director-linter';
import { toShotIntentSnapshotRef, validateDirectorBlueprintSidecar } from './director-sidecar';
import { canonicalEditorJson, editorSha256 } from './editor-canonical';
import { normalizePromptLineBreaks } from './prompt-line-breaks';
import {
  validateMaterialCatalog,
  validateMaterialManifest,
  validateMaterialPlan,
  validateMaterialSlotFit,
} from './material-planner';

/*
 * WS-M09C Slice 1 — the deterministic Prompt Engine compiler (layer 1). Pure, in memory and
 * model-free: the same inputs give a byte-identical package. It imports no supplier contract,
 * reads no store, writes no draft and starts nothing; a package is a proposal for the prompt field
 * (PO Q-C2, AGENTS.md Rule 12). Text names subjects by script or catalog label, never by ordinal or
 * slot role (PO Q-C3); a reference note reaches the text only when its visibility is
 * `metadata_only` (PO Q-C4).
 */

export function refuse(reason: PromptEngineReason, ...ids: string[]): never {
  throw new PromptEngineError([{ reason, ids }]);
}
export const detach = <T>(value: T): T => JSON.parse(canonicalEditorJson(value)) as T;
export const withoutKey = (value: object, key: string) =>
  Object.fromEntries(Object.entries(value).filter(([k]) => k !== key));
const byString = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

/* ---------------------------------------------------------------------------------------------
 * Fixed Vietnamese phrases (PO Q-C5). The two composer prefixes `Nhân vật ` and `Tư liệu ` match
 * `composeGenerationPrompt` (`apps/studio-web/src/studio-rules.ts`), pinned by a text test.
 * ------------------------------------------------------------------------------------------- */

export const PROMPT_PHRASES = {
  character: 'Nhân vật ',
  reference: 'Tư liệu ',
  camera: 'Máy quay: ',
  subject: 'Chủ thể: ',
  action: 'Hành động: ',
  blocking: 'Bố cục: ',
  dialogue: 'Lời thoại: ',
  voiceOver: 'Lời dẫn: ',
  onScreenText: 'Chữ trên màn hình: ',
  continuity: 'Liên tục: ',
  require: 'Yêu cầu: ',
  avoid: 'Tránh: ',
} as const;

const SHOT_SIZE_PHRASES: Record<string, string> = {
  extreme_wide: 'toàn cảnh rất rộng',
  wide: 'toàn cảnh',
  full: 'toàn thân',
  medium_wide: 'trung cảnh rộng',
  medium: 'trung cảnh',
  medium_close_up: 'cận trung',
  close_up: 'cận cảnh',
  extreme_close_up: 'đặc tả',
  insert: 'cận cảnh chi tiết',
};
const MOVEMENT_PHRASES: Record<string, string> = {
  static: 'máy đứng yên',
  pan: 'lia ngang',
  tilt: 'lia dọc',
  dolly: 'máy dolly',
  tracking: 'máy bám theo chủ thể',
  handheld: 'máy cầm tay',
  crane: 'máy cẩu',
  zoom: 'zoom',
  orbit: 'máy quay vòng quanh chủ thể',
  aerial: 'góc quay trên không',
};
const ANGLE_PHRASES: Record<string, string> = {
  eye_level: 'góc ngang tầm mắt',
  low: 'góc thấp',
  high: 'góc cao',
  overhead: 'góc từ trên xuống',
  dutch: 'góc nghiêng',
  pov: 'góc nhìn chủ quan',
  over_shoulder: 'góc qua vai',
};
export const PROMPT_CAMERA_PHRASES = {
  shotSize: SHOT_SIZE_PHRASES,
  movement: MOVEMENT_PHRASES,
  angle: ANGLE_PHRASES,
} as const;

const CONSTRAINT_TEMPLATES = {
  identity_lock: (label: string) => `giữ nguyên nhận diện của ${label}`,
  continuity_lock: (label: string) => `giữ ${label} nhất quán với các cảnh quay liền kề`,
} as const;

/* ---------------------------------------------------------------------------------------------
 * Small builders shared with repair and assist.
 * ------------------------------------------------------------------------------------------- */

export function finding(
  code: PromptFindingV1['code'],
  severity: PromptFindingV1['severity'],
  facts: PromptFindingV1['facts'] = {},
): PromptFindingV1 {
  return { code, severity, facts };
}

export function buildConstraint(
  polarity: PromptConstraintV1['polarity'],
  text: string,
  source: PromptConstraintV1['source'],
  sourceRef: string | null,
): PromptConstraintV1 {
  const words = text.trim();
  if (!words || words.length > PROMPT_CONSTRAINT_MAX_CHARS) refuse('UNBOUNDED', 'constraint');
  const body = {
    constraintId: `pcn_${editorSha256({ polarity, text: words }).slice(0, 32)}`,
    polarity,
    text: words,
    source,
    locked: source !== 'assist_proposed',
    sourceRef,
  };
  return { ...body, constraintDigest: editorSha256(body) };
}

/** Union by `constraintId` (same polarity and words), first wins; sorted by id. */
export function mergeConstraints(
  ...lists: ReadonlyArray<readonly PromptConstraintV1[]>
): PromptConstraintV1[] {
  const seen = new Map<string, PromptConstraintV1>();
  for (const list of lists)
    for (const c of list) if (!seen.has(c.constraintId)) seen.set(c.constraintId, c);
  return [...seen.values()].sort((a, b) => byString(a.constraintId, b.constraintId));
}

/** The constraint section: one `Yêu cầu:` line and one `Tránh:` line (inline negatives). */
export function renderConstraintSection(constraints: readonly PromptConstraintV1[]): string {
  const of = (polarity: PromptConstraintV1['polarity']) =>
    constraints.filter((c) => c.polarity === polarity).map((c) => c.text);
  const lines: string[] = [];
  const require = of('require'),
    avoid = of('avoid');
  if (require.length) lines.push(`${PROMPT_PHRASES.require}${require.join('; ')}.`);
  if (avoid.length) lines.push(`${PROMPT_PHRASES.avoid}${avoid.join('; ')}.`);
  return lines.join('\n');
}

/**
 * Deterministic budget: include every section, then drop whole sections from the lowest priority
 * upward until the text fits. `base_text` and `locked_constraints` are never dropped; if they alone
 * exceed the cap, refuse. Length is counted in UTF-16 units, as zod counts `prompt`.
 */
export function applyBudget(
  sections: ReadonlyArray<Omit<PromptSectionV1, 'included'>>,
  maxChars: number,
): {
  sections: PromptSectionV1[];
  renderedText: string;
  droppedSections: PromptSectionKind[];
} {
  const ordered = [...sections].sort(
    (a, b) => PROMPT_SECTION_KINDS.indexOf(a.kind) - PROMPT_SECTION_KINDS.indexOf(b.kind),
  );
  const included = new Set(ordered.map((s) => s.kind));
  const render = () =>
    ordered
      .filter((s) => included.has(s.kind))
      .map((s) => s.text)
      .join('\n')
      .trim();
  const dropped: PromptSectionKind[] = [];
  let text = render();
  for (let i = ordered.length - 1; text.length > maxChars && i >= 0; i--) {
    const section = ordered[i];
    if (!section || PROMPT_UNTRUNCATABLE_SECTIONS.includes(section.kind)) continue;
    included.delete(section.kind);
    dropped.push(section.kind);
    text = render();
  }
  if (text.length > maxChars || text.length === 0) refuse('PROMPT_BUDGET_EXCEEDED');
  return {
    sections: ordered.map((s) => ({ ...s, included: included.has(s.kind) })),
    renderedText: text,
    droppedSections: dropped,
  };
}

export const computePromptPackageDigest = (
  pkg: Omit<PromptPackageV1, 'packageDigest'> | PromptPackageV1,
) => editorSha256(withoutKey(pkg, 'packageDigest'));

export function sealPackage(body: Omit<PromptPackageV1, 'packageDigest'>): PromptPackageV1 {
  return validatePromptPackage({ ...body, packageDigest: computePromptPackageDigest(body) });
}

/** Schema, bounds, digests and the internal consistency of the rendered text. */
export function validatePromptPackage(value: unknown): PromptPackageV1 {
  const parsed = promptPackageV1Schema.safeParse(value);
  if (!parsed.success)
    refuse(
      'SCHEMA_INVALID',
      ...parsed.error.issues.slice(0, 16).map((issue) => issue.path.map(String).join('.')),
    );
  const pkg = detach(parsed.data);
  if (new TextEncoder().encode(canonicalEditorJson(pkg)).byteLength > PROMPT_MAX_PACKAGE_BYTES)
    refuse('UNBOUNDED', 'package');
  if (computePromptPackageDigest(pkg) !== pkg.packageDigest) refuse('DIGEST_MISMATCH', 'package');
  for (const c of pkg.constraints) {
    if (c.constraintDigest !== editorSha256(withoutKey(c, 'constraintDigest')))
      refuse('DIGEST_MISMATCH', c.constraintId);
    if (
      c.constraintId !== `pcn_${editorSha256({ polarity: c.polarity, text: c.text }).slice(0, 32)}`
    )
      refuse('DIGEST_MISMATCH', c.constraintId);
  }
  const kinds = pkg.sections.map((s) => s.kind);
  const constraintText = renderConstraintSection(pkg.constraints);
  const constraintSection = pkg.sections.find((s) => s.kind === 'locked_constraints');
  const sectionText = pkg.sections
    .filter((s) => s.included)
    .map((s) => s.text)
    .join('\n')
    .trim();
  // New assist outputs are single-line. Existing multiline v1 artifacts remain valid.
  const rendered =
    pkg.origin === 'assisted' && !/[\r\n]/u.test(pkg.renderedText)
      ? normalizePromptLineBreaks(sectionText)
      : sectionText;
  if (
    new Set(kinds).size !== kinds.length ||
    kinds.some(
      (k, i) =>
        i > 0 && PROMPT_SECTION_KINDS.indexOf(k) < PROMPT_SECTION_KINDS.indexOf(kinds[i - 1] ?? k),
    ) ||
    pkg.sections.some((s) => !s.included && PROMPT_UNTRUNCATABLE_SECTIONS.includes(s.kind)) ||
    (constraintText === ''
      ? constraintSection !== undefined
      : constraintSection?.text !== constraintText) ||
    rendered !== pkg.renderedText ||
    pkg.renderedText.length > pkg.target.maxChars ||
    pkg.budget.usedChars !== pkg.renderedText.length ||
    pkg.budget.maxChars !== pkg.target.maxChars ||
    pkg.referenceBindings.some((b, i) => b.ordinal !== i + 1)
  )
    refuse('SCHEMA_INVALID', 'consistency');
  return pkg;
}

/* ---------------------------------------------------------------------------------------------
 * Compilation.
 * ------------------------------------------------------------------------------------------- */

export type PromptCompileTarget = {
  generationDuration?: string;
  videoMode?: 'Frames' | 'Ingredients' | undefined;
  providerId: string;
  model: string;
  targetKind: PromptTargetKind;
  aspectRatio: string;
};

export type PromptShotMaterial = {
  manifest: unknown;
  fit: unknown;
  /** Present when the caller can scope the shot (a materialized `studio_shots` row). */
  snapshot?: { scope: ProductionScopeRefV1; fps: ShotIntentSnapshotRefV1['fps'] };
};

export type PromptCompileInput = {
  sidecar: unknown;
  plan: unknown;
  catalog: unknown;
  shots: readonly PromptShotMaterial[];
  providers: readonly ProviderCapabilityView[];
  target: PromptCompileTarget;
  characters: readonly StudioCharacterView[];
  references: readonly KocReferenceView[];
};

export type PromptCompileRefusal = {
  shotSpecId: string | null;
  reasons: PromptEngineError['reasons'];
};

export type PromptCompileResult = {
  packages: PromptPackageV1[];
  refusals: PromptCompileRefusal[];
};

type Validated = {
  sidecar: DirectorBlueprintSidecarV1;
  plan: MaterialPlanV1;
  catalog: MaterialCatalogV1;
};

function validateInputs(input: PromptCompileInput): Validated {
  let sidecar: DirectorBlueprintSidecarV1;
  try {
    sidecar = validateDirectorBlueprintSidecar(input.sidecar);
  } catch (error) {
    if (error instanceof DirectorBlueprintError)
      refuse('BLUEPRINT_INVALID', ...error.reasons.map((r) => r.reason));
    throw error;
  }
  const plan = material(() => validateMaterialPlan(input.plan));
  const catalog = material(() => validateMaterialCatalog(input.catalog));
  if (
    plan.blueprintDigest !== sidecar.blueprintDigest ||
    plan.catalogDigest !== catalog.catalogDigest
  )
    refuse('LINEAGE_MISMATCH', 'plan');
  return { sidecar, plan, catalog };
}

function material<T>(read: () => T): T {
  try {
    return read();
  } catch (error) {
    if (error instanceof MaterialEngineError)
      refuse('MATERIAL_INVALID', ...error.reasons.map((r) => r.reason));
    throw error;
  }
}

/** The capability exactly as the Studio chooses it: this media type's route offering the model. */
export function resolvePromptTarget(
  providers: readonly ProviderCapabilityView[],
  target: PromptCompileTarget,
  spec: ShotSpecV1,
): PromptTargetV1 {
  const profile = (
    PROMPT_TARGET_PROFILES as Record<string, (typeof PROMPT_TARGET_PROFILES)['google_flow']>
  )[target.providerId];
  if (!profile || !Object.hasOwn(PROMPT_TARGET_PROFILES, target.providerId))
    refuse('CAPABILITY_REFUSED', 'provider_profile:unknown');
  const mediaType = PROMPT_TARGET_MEDIA[target.targetKind];
  if (!mediaType) refuse('CAPABILITY_REFUSED', 'target_kind:unknown');
  const capability = providers
    .find((p) => p.id === target.providerId)
    ?.capabilities.filter((c) => c.mediaType === mediaType)
    .find((c) => c.models.includes(target.model));
  if (!capability) refuse('CAPABILITY_REFUSED', 'model_route:unknown');
  if (!capability.aspectRatios.includes(target.aspectRatio))
    refuse('ASPECT_UNSUPPORTED', target.aspectRatio);
  let duration: string | null = null;
  if (mediaType === 'video') {
    // Exact only: a shot is never rounded to a nearby supported duration.
    duration = target.generationDuration ?? `${String(spec.durationSeconds)}s`;
    if (
      !/^[1-9][0-9]*s$/u.test(duration) ||
      !providerDurationValues(capability, target.videoMode).includes(duration) ||
      Number(duration.slice(0, -1)) < spec.durationSeconds
    )
      refuse('DURATION_UNSUPPORTED', duration);
  }
  return {
    providerId: target.providerId,
    model: target.model,
    ...(mediaType === 'video' && target.videoMode !== undefined
      ? { videoMode: target.videoMode }
      : {}),
    mediaType,
    targetKind: target.targetKind,
    aspectRatio: target.aspectRatio,
    duration,
    editorialDurationSeconds: mediaType === 'video' ? spec.durationSeconds : null,
    capabilityDigest: editorSha256(JSON.parse(JSON.stringify(capability)) as unknown),
    maxChars: profile.maxChars,
    negative: profile.negative,
    locale: profile.locale,
  };
}

/** Same precedence as the Studio: storyboard `storyboardShotPrompt`, video `createSceneGenerationInputs`. */
export function promptBaseText(
  spec: ShotSpecV1,
  targetKind: PromptTargetKind,
): {
  text: string;
  sourceFields: string[];
} {
  if (targetKind === 'storyboard_frame')
    return spec.storyboardPrompt !== ''
      ? { text: spec.storyboardPrompt, sourceFields: ['storyboardPrompt'] }
      : { text: spec.visualDescription, sourceFields: ['visualDescription'] };
  const parts = [
    ['visualDescription', spec.visualDescription],
    ['generationNotes', spec.generationNotes],
  ].filter(([, value]) => Boolean(value));
  return { text: parts.map(([, v]) => v).join('\n'), sourceFields: parts.map(([k]) => k ?? '') };
}

function findSpec(sidecar: DirectorBlueprintSidecarV1, shotSpecId: string) {
  for (const scene of sidecar.scenes)
    for (const shot of scene.shots) if (shot.shotSpecId === shotSpecId) return { scene, shot };
  return refuse('SHOT_SPEC_NOT_FOUND', shotSpecId);
}

const slotKeyOf = (entry: MaterialManifestEntryV1) =>
  entry.binding.kind === 'local_managed_asset' ? entry.binding.referenceId : entry.assetRef.assetId;

function compileShot(
  v: Validated,
  shot: PromptShotMaterial,
  input: PromptCompileInput,
): PromptPackageV1 {
  const manifest: MaterialManifestV1 = material(() => validateMaterialManifest(shot.manifest));
  const fit: MaterialSlotFitV1 = material(() => validateMaterialSlotFit(shot.fit));
  if (
    manifest.blueprintDigest !== v.sidecar.blueprintDigest ||
    manifest.planDigest !== v.plan.planDigest ||
    manifest.catalogDigest !== v.catalog.catalogDigest ||
    fit.manifestDigest !== manifest.manifestDigest
  )
    refuse('LINEAGE_MISMATCH', manifest.shotSpecId);
  const { scene, shot: spec } = findSpec(v.sidecar, manifest.shotSpecId);
  if (
    spec.shotSpecRevision !== manifest.shotSpecRevision ||
    spec.shotSpecDigest !== manifest.shotSpecDigest
  )
    refuse('LINEAGE_MISMATCH', manifest.shotSpecId);
  if (!isShotSpecUsable(v.sidecar.findings, spec.shotSpecId))
    refuse('SHOT_SPEC_UNUSABLE', spec.shotSpecId);
  if (manifest.status === 'blocked') refuse('MANIFEST_BLOCKED', spec.shotSpecId);
  const target = resolvePromptTarget(input.providers, input.target, spec);
  if (fit.refusal !== null) refuse('CAPABILITY_REFUSED', `fit:${fit.refusal.reason}`);
  if (
    fit.providerId !== target.providerId ||
    fit.model !== target.model ||
    fit.mediaType !== target.mediaType
  )
    refuse('LINEAGE_MISMATCH', 'fit_target');

  const findings: PromptFindingV1[] = [];
  const requirements = new Map(v.plan.requirements.map((r) => [r.requirementId, r]));
  const entries = new Map(v.catalog.entries.map((e) => [e.catalogEntryId, e]));
  const subjectOf = (entry: MaterialManifestEntryV1) => {
    const label = [...entry.requirementIds]
      .sort(byString)
      .map((id) => requirements.get(id)?.subjectLabel ?? '')
      .find((l) => l.trim() !== '');
    return (label ?? entries.get(entry.catalogEntryId)?.label ?? '').trim();
  };

  // Bindings: the fit's request order (start frame, then D-196 slots), mapped back to entries.
  const unused = [...manifest.entries];
  const take = (role: string, key: string) => {
    const index = unused.findIndex((e) => e.slotRole === role && slotKeyOf(e) === key);
    if (index < 0 && role === 'start_frame') {
      const frame = unused.findIndex(
        (e) => e.slotRole === 'start_frame' && e.assetRef.assetId === key,
      );
      const [entry] = frame >= 0 ? unused.splice(frame, 1) : [];
      if (entry) return entry;
    }
    if (index < 0) return refuse('LINEAGE_MISMATCH', `fit_slot:${role}`);
    const [entry] = unused.splice(index, 1);
    return entry ?? refuse('LINEAGE_MISMATCH', `fit_slot:${role}`);
  };
  const bound = [
    ...(fit.startFrameKey === null ? [] : [take('start_frame', fit.startFrameKey)]),
    ...fit.referenceSlots.map((slot) => take(slot.role, slot.key)),
  ];
  const referenceBindings: PromptReferenceBindingV1[] = bound.map((entry, i) => ({
    ordinal: i + 1,
    slotRole: entry.slotRole,
    key: slotKeyOf(entry),
    catalogEntryId: entry.catalogEntryId,
    assetRole: entry.assetRef.assetRole,
    sha256: entry.assetRef.sha256,
    subjectLabel: subjectOf(entry),
    characterId: entries.get(entry.catalogEntryId)?.characterId ?? null,
    lock: entry.lock,
  }));
  for (const d of fit.dropped)
    findings.push(
      finding('REFERENCE_DROPPED_BY_FIT', 'WARNING', { catalogEntryId: d.catalogEntryId }),
    );
  for (const id of manifest.unresolvedRequirementIds)
    findings.push(
      finding('MATERIAL_UNRESOLVED', 'WARNING', {
        requirementId: id,
        kind: requirements.get(id)?.kind ?? 'unknown',
      }),
    );
  for (const id of manifest.unsupportedRequirementIds)
    findings.push(
      finding('MATERIAL_UNRESOLVED', 'WARNING', { requirementId: id, kind: 'no_role' }),
    );
  for (const r of v.plan.requirements)
    if (r.shotSpecId === spec.shotSpecId && r.kind === 'end_keyframe')
      findings.push(
        finding('END_KEYFRAME_NO_SLOT', 'UNCERTAIN', { requirementId: r.requirementId }),
      );

  // Locked constraints: bound entries with an identity or continuity lock (PO Q-C6). Entries the
  // fit dropped are not in the request, so they lock nothing.
  const constraints = mergeConstraints(
    referenceBindings.flatMap((b, i) => {
      const entry = bound[i];
      if (!entry) return [];
      if (b.lock === 'none' || !b.subjectLabel) return [];
      const source = b.lock === 'identity' ? 'identity_lock' : 'continuity_lock';
      const ref = [...entry.requirementIds].sort(byString)[0] ?? null;
      return [
        buildConstraint('require', CONSTRAINT_TEMPLATES[source](b.subjectLabel), source, ref),
      ];
    }),
  );

  const sections: Array<Omit<PromptSectionV1, 'included'>> = [];
  const add = (kind: PromptSectionKind, lines: string[], sourceFields: string[]) => {
    const text = lines
      .filter((l) => l.trim() !== '')
      .join('\n')
      .trim();
    if (text) sections.push({ kind, text, sourceFields });
  };
  const base = promptBaseText(spec, target.targetKind);
  if (!base.text.trim()) refuse('BASE_TEXT_EMPTY', spec.shotSpecId);
  add('base_text', [base.text], base.sourceFields);
  add('locked_constraints', [renderConstraintSection(constraints)], ['manifest.entries.lock']);

  // Character identity: every character the shot's identity requirements resolved to, with or
  // without a picture, exactly as the composer collects traits.
  const characterIds: string[] = [];
  for (const r of v.plan.requirements)
    if (r.shotSpecId === spec.shotSpecId && r.kind === 'character_identity')
      for (const id of v.plan.matches.find((m) => m.requirementId === r.requirementId)
        ?.characterIds ?? [])
        if (!characterIds.includes(id)) characterIds.push(id);
  const traitLines: string[] = [];
  for (const id of characterIds) {
    const character = input.characters.find((c) => c.id === id);
    if (!character) continue;
    if (character.invariantTraits.trim())
      traitLines.push(
        `${PROMPT_PHRASES.character}${character.name}: ${character.invariantTraits.trim()}`,
      );
    else findings.push(finding('CHARACTER_TRAITS_MISSING', 'ADVISORY', { characterId: id }));
  }
  add('character_identity', traitLines, ['characters.invariantTraits']);

  const cameraPhrases: string[] = [];
  for (const [axis, value] of [
    ['shotSize', spec.camera.shotSize],
    ['movement', spec.camera.movement],
    ['angle', spec.camera.angle],
  ] as const) {
    if (value === null) continue; // nothing was said about this axis
    const phrase = PROMPT_CAMERA_PHRASES[axis][value];
    if (phrase) cameraPhrases.push(phrase);
    else findings.push(finding('CAMERA_UNRESOLVED', 'UNCERTAIN', { axis, value }));
  }
  add(
    'camera',
    cameraPhrases.length ? [`${PROMPT_PHRASES.camera}${cameraPhrases.join(', ')}`] : [],
    ['camera'],
  );

  const silent = spec.directorIntentFlags.includes('silent_visual_only');
  if (target.targetKind === 'shot_video' && !silent)
    add(
      'speech',
      [
        spec.dialogue.trim() ? `${PROMPT_PHRASES.dialogue}${spec.dialogue}` : '',
        spec.voiceOver.trim() ? `${PROMPT_PHRASES.voiceOver}${spec.voiceOver}` : '',
      ],
      ['dialogue', 'voiceOver'],
    );
  add(
    'onscreen_text',
    spec.onScreenText.trim() ? [`${PROMPT_PHRASES.onScreenText}${spec.onScreenText}`] : [],
    ['onScreenText'],
  );

  // Reference notes: only `metadata_only` notes are provider-bound; every other visibility (the
  // default `private`, and any unknown value) stays in local metadata (PO Q-C4).
  const noteLines: string[] = [];
  const privateReferenceNotes: PromptPackageV1['localOnly']['privateReferenceNotes'] = [];
  for (const [i, entry] of bound.entries()) {
    if (entry.binding.kind !== 'local_managed_asset') continue;
    const referenceId = entry.binding.referenceId;
    const reference = input.references.find((r) => r.id === referenceId);
    const notes = reference?.notes.trim() ?? '';
    if (!notes) continue;
    const label = (
      entries.get(entry.catalogEntryId)?.label ??
      referenceBindings[i]?.subjectLabel ??
      ''
    ).trim();
    if (reference?.orchestratorVisibility === 'metadata_only')
      noteLines.push(`${PROMPT_PHRASES.reference}${label}: ${notes}`);
    else {
      privateReferenceNotes.push({ catalogEntryId: entry.catalogEntryId, label, notes });
      findings.push(
        finding('REFERENCE_NOTE_PRIVATE', 'ADVISORY', { catalogEntryId: entry.catalogEntryId }),
      );
    }
  }
  add('reference_notes', noteLines, ['references.notes']);
  add(
    'subject_action',
    [
      spec.subject.trim() ? `${PROMPT_PHRASES.subject}${spec.subject.trim()}` : '',
      spec.action.trim() ? `${PROMPT_PHRASES.action}${spec.action.trim()}` : '',
    ],
    ['subject', 'action'],
  );
  add(
    'blocking',
    spec.blocking.trim() ? [`${PROMPT_PHRASES.blocking}${spec.blocking.trim()}`] : [],
    ['blocking'],
  );
  const hints = spec.continuityHints.map((h) => h.trim()).filter(Boolean);
  if (hints.length)
    findings.push(finding('CONTINUITY_UNCHECKED', 'ADVISORY', { count: hints.length }));
  add('continuity', hints.length ? [`${PROMPT_PHRASES.continuity}${hints.join('; ')}`] : [], [
    'continuityHints',
  ]);

  const budget = applyBudget(sections, target.maxChars);
  for (const kind of budget.droppedSections)
    findings.push(finding('SECTION_DROPPED_FOR_BUDGET', 'WARNING', { section: kind }));

  const intentSnapshotDigest = snapshotDigest(spec, shot, target, findings);
  return sealPackage({
    schemaVersion: 1,
    packageKind: 'shot_prompt',
    compilerVersion: PROMPT_COMPILER_VERSION,
    origin: 'deterministic',
    lineage: lineageOf(v, scene, spec, manifest, fit, intentSnapshotDigest),
    target,
    sections: budget.sections,
    constraints,
    referenceBindings,
    localOnly: { privateReferenceNotes },
    renderedText: budget.renderedText,
    budget: {
      maxChars: target.maxChars,
      usedChars: budget.renderedText.length,
      droppedSections: budget.droppedSections,
    },
    findings,
    parentPackageDigest: null,
    repairDeltaDigest: null,
    assist: null,
    executionBoundary: 'm09c_proposal_only',
  });
}

function lineageOf(
  v: Validated,
  scene: SceneSpecV1,
  spec: ShotSpecV1,
  manifest: MaterialManifestV1,
  fit: MaterialSlotFitV1,
  intentSnapshotDigest: string | null,
): PromptPackageV1['lineage'] {
  return {
    blueprintDigest: v.sidecar.blueprintDigest,
    sceneSpecId: scene.sceneSpecId,
    sceneSpecDigest: scene.sceneSpecDigest,
    shotSpecId: spec.shotSpecId,
    shotSpecRevision: spec.shotSpecRevision,
    shotSpecDigest: spec.shotSpecDigest,
    sceneOrder: spec.sceneOrder,
    shotOrder: spec.shotOrder,
    planDigest: v.plan.planDigest,
    catalogDigest: v.catalog.catalogDigest,
    manifestDigest: manifest.manifestDigest,
    fitDigest: fit.fitDigest,
    intentSnapshotDigest,
  };
}

/** The D-227 snapshot digest QC envelopes refer to; `null` without a scope or for an implicit shot. */
function snapshotDigest(
  spec: ShotSpecV1,
  shot: PromptShotMaterial,
  target: PromptTargetV1,
  findings: PromptFindingV1[],
): string | null {
  if (!shot.snapshot) return null;
  if (spec.implicit) {
    findings.push(finding('INTENT_SNAPSHOT_UNAVAILABLE', 'ADVISORY', { reason: 'implicit_shot' }));
    return null;
  }
  try {
    return toShotIntentSnapshotRef(spec, shot.snapshot.scope, {
      aspectRatio: target.aspectRatio as ShotIntentSnapshotRefV1['aspectRatio'],
      fps: shot.snapshot.fps,
    }).intentDigest;
  } catch {
    return refuse('SNAPSHOT_INVALID', spec.shotSpecId);
  }
}

/**
 * Compiles one package per shot material. Whole-input problems (sidecar, plan, catalog, their
 * lineage) throw; a problem with one shot is that shot's named refusal and the others continue.
 */
export function compilePromptPackages(input: PromptCompileInput): PromptCompileResult {
  const v = validateInputs(input);
  const packages: PromptPackageV1[] = [];
  const refusals: PromptCompileRefusal[] = [];
  for (const shot of input.shots) {
    try {
      packages.push(compileShot(v, shot, input));
    } catch (error) {
      if (!(error instanceof PromptEngineError)) throw error;
      const id = (shot.manifest as { shotSpecId?: unknown } | null)?.shotSpecId;
      refusals.push({ shotSpecId: typeof id === 'string' ? id : null, reasons: error.reasons });
    }
  }
  return { packages, refusals };
}

/** Single-shot form: throws the shot's refusal. */
export function compilePromptPackage(
  input: Omit<PromptCompileInput, 'shots'> & { shot: PromptShotMaterial },
): PromptPackageV1 {
  const v = validateInputs({ ...input, shots: [input.shot] });
  return compileShot(v, input.shot, { ...input, shots: [input.shot] });
}

/* ---------------------------------------------------------------------------------------------
 * Freshness and field checks (for a later UI slice; pure).
 * ------------------------------------------------------------------------------------------- */

/** Whether the package was built from inputs other than these (any lineage or capability change). */
export function isPromptPackageStale(
  pkg: PromptPackageV1,
  current: {
    blueprintDigest: string;
    planDigest: string;
    catalogDigest: string;
    manifestDigest: string;
    fitDigest: string;
    capabilityDigest: string;
  },
): boolean {
  const l = pkg.lineage;
  return (
    l.blueprintDigest !== current.blueprintDigest ||
    l.planDigest !== current.planDigest ||
    l.catalogDigest !== current.catalogDigest ||
    l.manifestDigest !== current.manifestDigest ||
    l.fitDigest !== current.fitDigest ||
    pkg.target.capabilityDigest !== current.capabilityDigest
  );
}

/**
 * The person's text wins: this never blocks or rewrites it. It reports each locked constraint whose
 * words are no longer in the field.
 */
export function checkFieldAgainstPackage(
  fieldText: string,
  pkg: PromptPackageV1,
): PromptFindingV1[] {
  return pkg.constraints
    .filter((c) => c.locked && !fieldText.includes(c.text))
    .map((c) =>
      finding('LOCKED_CONSTRAINT_ABSENT_FROM_FIELD', 'ADVISORY', { constraintId: c.constraintId }),
    );
}
