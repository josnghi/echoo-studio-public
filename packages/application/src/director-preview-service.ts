import { DirectorBlueprintError } from '../../contracts/src/director-blueprint';
import type { DirectorBlueprintSidecarV1 } from '../../contracts/src/director-blueprint';
import {
  DIRECTOR_PREVIEW_LIBRARY_CAP,
  DIRECTOR_PREVIEW_MAX_VIEW_BYTES,
  DIRECTOR_PREVIEW_TARGET_MEDIA,
  type DirectorPreviewDirectorSection,
  type DirectorPreviewMaterialSection,
  type DirectorPreviewPromptSection,
  type DirectorPreviewTarget,
  type DirectorPreviewView,
} from '../../contracts/src/director-preview';
import type {
  KocReferenceView,
  ProviderCapabilityView,
  StudioCharacterView,
  StudioProjectLibraryAssetView,
} from '../../contracts/src/index';
import { MaterialEngineError, type MaterialMatchV1 } from '../../contracts/src/material-manifest';
import { PromptEngineError } from '../../contracts/src/prompt-package';
import { isShotSpecUsable } from '../../domain/src/director-linter';
import { directorIntake } from './director-intake-service';
import { materialEnginePlan, type MaterialEngineResult } from './material-engine-service';
import { promptEngineCompile } from './prompt-engine-service';
import { parseStudioScriptImport } from './studio-script-import';

/*
 * WS-M09-I1 — the stateless Director preview (report §4 I-1, §5). Composition only.
 *
 * The M06 import is the gate and runs first with the inputs `studioScriptImport` uses, so its
 * refusals propagate exactly as M06 raised them. Then WS-M09A builds the sidecar, WS-M09B plans the
 * materials against the caller's real catalog, and WS-M09C compiles prompt text when a person chose
 * a target route. Every engine re-validates what it reads. This module reads no store, writes
 * nothing, calls no supplier, provider, approval, draft or enqueue path, and never composes the
 * prompt assist (KI-287/251/258). An engine's refusal becomes its section's named state; it never
 * blocks the M06 preview or the commit (D-228 D4).
 */

export type DirectorPreviewInputs = {
  sourceText: string;
  characters: readonly StudioCharacterView[];
  providers: readonly ProviderCapabilityView[];
  existingSceneCount: number;
  projectId: string;
  /** At most `DIRECTOR_PREVIEW_LIBRARY_CAP` rows; `libraryComplete` says whether that is all. */
  library: readonly StudioProjectLibraryAssetView[];
  references: readonly KocReferenceView[];
  libraryComplete: boolean;
  target: DirectorPreviewTarget | null;
};

const reasonsOf = (error: unknown) =>
  error instanceof DirectorBlueprintError ||
  error instanceof MaterialEngineError ||
  error instanceof PromptEngineError
    ? error.reasons.map((r) => ({ reason: r.reason, ids: [...r.ids] }))
    : null;

function directorSection(sidecar: DirectorBlueprintSidecarV1): DirectorPreviewDirectorSection {
  return {
    state: 'ready',
    sourceDigest: sidecar.sourceDigest,
    sourceSchemaVersion: sidecar.sourceSchemaVersion,
    blueprintDigest: sidecar.blueprintDigest,
    shots: sidecar.scenes.flatMap((scene) =>
      scene.shots.map((shot) => ({
        shotSpecId: shot.shotSpecId,
        sceneOrder: shot.sceneOrder,
        shotOrder: shot.shotOrder,
        implicit: shot.implicit,
        durationSeconds: shot.durationSeconds,
        usable: isShotSpecUsable(sidecar.findings, shot.shotSpecId),
        camera: {
          shotSize: shot.camera.shotSize,
          movement: shot.camera.movement,
          angle: shot.camera.angle,
        },
      })),
    ),
    findings: sidecar.findings.map((f) => ({
      code: f.code,
      severity: f.severity,
      originalSeverity: f.originalSeverity,
      downgradedByFlag: f.downgradedByFlag,
      sceneOrder: f.sceneOrder,
      shotOrder: f.shotOrder,
      shotSpecId: f.shotSpecId,
      facts: { ...f.facts },
    })),
  };
}

export function materialSection(
  result: MaterialEngineResult,
  inputs: DirectorPreviewInputs,
): DirectorPreviewMaterialSection {
  const entries = new Map(result.catalog.entries.map((e) => [e.catalogEntryId, e]));
  const matches = new Map(result.plan.matches.map((m) => [m.requirementId, m]));
  // A requirement without a match record is not evidence that its material is missing, and
  // `missing` is the state that offers a paid `generate_*` alternative: refuse the section by name.
  const unmatched = result.plan.requirements
    .filter((r) => !matches.has(r.requirementId))
    .map((r) => r.requirementId);
  if (unmatched.length > 0)
    return { state: 'refused', reasons: [{ reason: 'MATERIAL_UNAVAILABLE', ids: unmatched }] };
  return {
    state: 'ready',
    libraryComplete: result.catalog.libraryComplete,
    libraryCap: DIRECTOR_PREVIEW_LIBRARY_CAP,
    libraryRowsRead: inputs.library.length,
    referenceRowsRead: inputs.references.length,
    catalogDigest: result.catalog.catalogDigest,
    planDigest: result.plan.planDigest,
    requirements: result.plan.requirements.map((r) => {
      const match = matches.get(r.requirementId) as MaterialMatchV1;
      const selected = match.selectedEntryId ? entries.get(match.selectedEntryId) : undefined;
      return {
        requirementId: r.requirementId,
        shotSpecId: r.shotSpecId,
        sceneOrder: r.sceneOrder,
        shotOrder: r.shotOrder,
        kind: r.kind,
        subjectLabel: r.subjectLabel,
        necessity: r.necessity,
        matchState: match.state,
        evidence: match.evidence,
        selectedLabel: selected?.label ?? null,
        selectedEligibility: match.selectedEligibility ?? null,
        candidateCount: match.candidateEntryIds.length,
      };
    }),
    items: result.plan.items.map((item) => ({
      planItemId: item.planItemId,
      action: item.action,
      requirementIds: [...item.requirementIds],
      shotSpecIds: [...item.shotSpecIds],
      proposedAssetRole: item.proposedAssetRole,
      dependsOn: [...item.dependsOn],
      alternativeTo: item.alternativeTo,
      paid: item.paid,
      approval: item.approval,
      capabilityKnown: item.capabilityKnown,
      executionBoundary: item.executionBoundary,
    })),
    findings: result.plan.findings.map((f) => ({
      code: f.code,
      severity: f.severity,
      shotSpecIds: [...f.shotSpecIds],
      requirementIds: [...f.requirementIds],
      facts: { ...f.facts },
    })),
  };
}

function promptSection(
  sidecar: DirectorBlueprintSidecarV1,
  material: MaterialEngineResult,
  inputs: DirectorPreviewInputs,
  target: DirectorPreviewTarget,
): DirectorPreviewPromptSection {
  const result = promptEngineCompile(
    sidecar,
    {
      catalog: material.catalog,
      plan: material.plan,
      manifests: material.manifests,
      fits: material.fits ?? [],
    },
    {
      providers: inputs.providers,
      target: {
        providerId: target.providerId,
        model: target.model,
        targetKind: target.targetKind,
        aspectRatio: target.aspectRatio,
      },
      characters: inputs.characters,
      references: inputs.references,
    },
  );
  const shots = new Map(
    sidecar.scenes.flatMap((scene) => scene.shots.map((shot) => [shot.shotSpecId, shot] as const)),
  );
  return {
    state: 'ready',
    target: { ...target },
    // Only provider-bound text and metadata: `localOnly` (private notes, PO Q-C4), sections and
    // reference bindings stay in the package and never reach the view.
    packages: result.packages.map((p) => ({
      shotSpecId: p.lineage.shotSpecId,
      sceneOrder: p.lineage.sceneOrder,
      shotOrder: p.lineage.shotOrder,
      renderedText: p.renderedText,
      usedChars: p.budget.usedChars,
      maxChars: p.budget.maxChars,
      duration: p.target.duration,
      droppedSections: [...p.budget.droppedSections],
      findings: p.findings.map((f) => ({
        code: f.code,
        severity: f.severity,
        facts: { ...f.facts },
      })),
      packageDigest: p.packageDigest,
    })),
    refusals: result.refusals.map((r) => {
      const shot = r.shotSpecId === null ? undefined : shots.get(r.shotSpecId);
      return {
        shotSpecId: r.shotSpecId,
        sceneOrder: shot?.sceneOrder ?? null,
        shotOrder: shot?.shotOrder ?? null,
        reasons: r.reasons.map((reason) => ({ reason: reason.reason, ids: [...reason.ids] })),
      };
    }),
  };
}

/**
 * Throws only what M06 throws (`StudioScriptImportValidationError`), so a refused source is refused
 * exactly as `studioScriptImport` refuses it. Every later problem is a named section state.
 */
export function directorPreview(inputs: DirectorPreviewInputs): DirectorPreviewView {
  const preview = parseStudioScriptImport(
    inputs.sourceText,
    inputs.characters,
    inputs.providers,
    inputs.existingSceneCount,
  );

  let sidecar: DirectorBlueprintSidecarV1 | null = null;
  let director: DirectorPreviewDirectorSection;
  try {
    sidecar = directorIntake(inputs.sourceText, {
      characters: inputs.characters,
      providers: inputs.providers,
      existingSceneCount: inputs.existingSceneCount,
    }).sidecar;
    director = directorSection(sidecar);
  } catch (error) {
    const reasons = reasonsOf(error);
    if (!reasons) throw error;
    director = { state: 'refused', reasons };
  }

  const target = inputs.target;
  let materialResult: MaterialEngineResult | null = null;
  let material: DirectorPreviewMaterialSection;
  if (!sidecar) material = { state: 'blocked', reason: 'DIRECTOR_UNAVAILABLE' };
  else
    try {
      materialResult = materialEnginePlan(
        sidecar,
        {
          projectId: inputs.projectId,
          libraryComplete: inputs.libraryComplete,
          characters: inputs.characters,
          library: inputs.library,
          references: inputs.references,
          // Before commit there is no shot frame (KI-277): every video shot plans a start frame.
          shotFrames: [],
        },
        target
          ? {
              fit: {
                providers: inputs.providers,
                providerId: target.providerId,
                model: target.model,
                mediaType: DIRECTOR_PREVIEW_TARGET_MEDIA[target.targetKind],
              },
            }
          : {},
      );
      material = materialSection(materialResult, inputs);
    } catch (error) {
      const reasons = reasonsOf(error);
      if (!reasons) throw error;
      material = { state: 'refused', reasons };
    }

  let prompt: DirectorPreviewPromptSection;
  if (!target) prompt = { state: 'no_target' };
  else if (!sidecar) prompt = { state: 'blocked', reason: 'DIRECTOR_UNAVAILABLE' };
  else if (!materialResult) prompt = { state: 'blocked', reason: 'MATERIAL_UNAVAILABLE' };
  else
    try {
      prompt = promptSection(sidecar, materialResult, inputs, target);
    } catch (error) {
      const reasons = reasonsOf(error);
      if (!reasons) throw error;
      prompt = { state: 'refused', reasons };
    }

  const view: DirectorPreviewView = {
    contractVersion: 1,
    previewKind: 'director_preview',
    executionBoundary: 'm09_preview_only',
    preview,
    director,
    material,
    prompt,
  };
  return boundView(view);
}

/** The view's own bound: above it every engine section is refused by name; the preview stays. */
export function boundView(
  view: DirectorPreviewView,
  maxBytes: number = DIRECTOR_PREVIEW_MAX_VIEW_BYTES,
): DirectorPreviewView {
  if (new TextEncoder().encode(JSON.stringify(view)).length <= maxBytes) return view;
  const tooLarge = {
    state: 'refused' as const,
    reasons: [{ reason: 'DIRECTOR_PREVIEW_TOO_LARGE', ids: [String(maxBytes)] }],
  };
  return { ...view, director: tooLarge, material: tooLarge, prompt: tooLarge };
}
