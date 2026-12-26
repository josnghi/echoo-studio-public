import { z } from 'zod';
import type {
  KocReferenceView,
  ProviderCapabilityView,
  StudioCharacterView,
  StudioProjectLibraryAssetView,
} from '../../contracts/src/index';
import { MaterialEngineError } from '../../contracts/src/material-manifest';
import {
  PromptEngineError,
  type PromptTargetV1,
  type PromptPackageV1,
} from '../../contracts/src/prompt-package';
import { isShotSpecUsable } from '../../domain/src/director-linter';
import type { DirectorSourceReadResult } from './director-source-service';
import { materialEnginePlan } from './material-engine-service';
import { promptEngineCompile, promptEngineRepair } from './prompt-engine-service';
import type { ShotIntentSnapshotRefV1 } from '../../contracts/src/production-boundary';
import {
  SegmentIntelligenceError,
  type DirectorRepairBriefV1,
} from '../../contracts/src/segment-intelligence';
import { toShotIntentSnapshotRef } from '../../domain/src/director-sidecar';
import { shotIntentSnapshotDigest } from '../../domain/src/production-boundary';
import { mapGenerationDuration } from '../../domain/src/director-decision';
import {
  computePromptPackageDigest,
  validatePromptPackage,
} from '../../domain/src/prompt-compiler';

/** Internal, read-only persistence port. Never exposed as a route or raw stored document. */
import type { ShotRepairContext } from '../../contracts/src/studio-segment-intelligence';
import { providerDurationValues } from '../../contracts/src/studio';
export type { ShotRepairContext } from '../../contracts/src/studio-segment-intelligence';
export interface ShotRepairContextPort {
  readStudioShotRepairContext(input: { contentId: string; shotId: string }): ShotRepairContext;
}
export type RegenerationBriefView = {
  state: 'active' | 'resolved' | 'stale' | 'exhausted' | 'corrupt';
  evaluationId: string | null;
  briefId: string | null;
  briefDigest: string | null;
  route:
    | 'TRIM_OR_SEGMENT_REPAIR'
    | 'GRAFT_REPAIR'
    | 'REGENERATE_SAME_PROMPT'
    | 'REGENERATE_REVISED_PROMPT'
    | 'ESCALATE_HUMAN'
    | null;
  domainRoute: DirectorRepairBriefV1['route'] | null;
  stopReason: DirectorRepairBriefV1['stopReason'];
  addressedDefects: string[];
  mappedDefects: string[];
  unmappedDefects: string[];
  briefRecordedDuration: string | null;
  proposedProviderDuration: string | null;
  quantity: 1 | null;
  directorBriefQuota: { used: number; limit: number };
  approval: 'rule12_individual';
  executionBoundary: 'm09d_regeneration_brief_only' | 'm09d_repair_brief_only';
  repairPrompt:
    | { state: 'not_applicable' | 'refused'; reasons: string[] }
    | {
        state: 'ready';
        origin: 'deterministic' | 'repair';
        renderedText: string;
        budget: PromptPackageV1['budget'];
        target: PromptTargetV1;
        parentPackageDigest: string | null;
        repairDeltaDigest: string | null;
      };
};

export const directorShotProposalSchema = z
  .object({
    contentId: z.string().min(1).max(200),
    shotId: z.string().min(1).max(200),
    target: z
      .object({
        providerId: z.string().min(1).max(200),
        model: z.string().min(1).max(200),
        targetKind: z.enum(['storyboard_frame', 'shot_video']),
        aspectRatio: z.string().min(1).max(32),
        generationDuration: z.string().min(1).max(32).optional(),
        videoMode: z.enum(['Frames', 'Ingredients']).optional(),
      })
      .strict()
      .optional(),
  })
  .strict();
export type DirectorShotProposalInput = z.infer<typeof directorShotProposalSchema>;
export type DirectorShotProposalView = {
  contractVersion: 1;
  regenerationBrief?: RegenerationBriefView | null;
  shotStatus:
    | 'ready'
    | 'source_absent'
    | 'source_corrupt'
    | 'binding_inconsistent'
    | 'unbound'
    | 'edited'
    | 'moved'
    | 'archived'
    | 'implicit'
    | 'unusable';
  director: null | {
    camera: { shotSize: string | null; movement: string | null; angle: string | null };
    findings: Array<{ code: string; severity: string }>;
  };
  material: null | {
    requirements: Array<{ kind: string; subjectLabel: string; matchState: string }>;
    proposedSlots: Array<{
      role: 'character' | 'product' | 'location' | 'style' | 'other' | 'video';
      key: string;
    }>;
    items: Array<{ action: string; paid: boolean; approval: string; executionBoundary: string }>;
  };
  prompt:
    | { state: 'no_target' | 'refused'; reasons: string[] }
    | {
        state: 'ready';
        renderedText: string;
        budget: PromptPackageV1['budget'];
        target: PromptTargetV1;
      };
};

/** Composition only. Source sidecars and local package metadata never leave this bounded view. */
export function directorShotProposal(
  input: DirectorShotProposalInput,
  context: {
    onPackage?: (pkg: PromptPackageV1) => void;
    source: DirectorSourceReadResult;
    projectId: string;
    characters: readonly StudioCharacterView[];
    providers: readonly ProviderCapabilityView[];
    library: readonly StudioProjectLibraryAssetView[];
    references: readonly KocReferenceView[];
    libraryComplete: boolean;
    repairContext?: ShotRepairContext;
  },
): DirectorShotProposalView {
  const view: DirectorShotProposalView = {
    contractVersion: 1,
    regenerationBrief: null,
    shotStatus: 'unbound',
    director: null,
    material: null,
    prompt: { state: 'no_target', reasons: ['NO_TARGET'] },
  };
  const repair = context.repairContext;
  if (repair) {
    const brief = repair.status === 'corrupt' ? null : repair.brief;
    view.regenerationBrief = {
      state: repair.status === 'corrupt' ? 'corrupt' : 'stale',
      evaluationId: repair.evaluationId,
      briefId: repair.status === 'corrupt' ? null : repair.briefId,
      briefDigest: brief?.briefDigest ?? null,
      route: null,
      domainRoute: brief?.route ?? null,
      stopReason: brief?.stopReason ?? null,
      addressedDefects: brief?.addressedDefects ?? [],
      mappedDefects: [],
      unmappedDefects: brief?.addressedDefects ?? [],
      briefRecordedDuration: brief?.generation?.proposedProviderDuration ?? null,
      proposedProviderDuration: null,
      quantity: brief?.generation?.quantity ?? null,
      directorBriefQuota:
        repair.status === 'corrupt' ? { used: 0, limit: 2 } : repair.directorBriefQuota,
      approval: 'rule12_individual',
      executionBoundary: brief?.generation
        ? 'm09d_regeneration_brief_only'
        : 'm09d_repair_brief_only',
      repairPrompt: {
        state: 'not_applicable',
        reasons: [repair.status === 'corrupt' ? 'REPAIR_BRIEF_CORRUPT' : 'REPAIR_BRIEF_STALE'],
      },
    };
    if (repair.status === 'corrupt') return view;
  }
  const batch = context.source.batches.find((b) => b.specs.some((s) => s.shotId === input.shotId));
  if (batch?.state !== 'ready' || !batch.sidecar) {
    view.shotStatus =
      batch?.state !== undefined && batch.state !== 'ready'
        ? batch.state
        : context.source.state !== 'ready'
          ? context.source.state
          : 'unbound';
    return view;
  }
  const binding = batch.specs.find((s) => s.shotId === input.shotId);
  const spec = batch.sidecar.scenes
    .flatMap((s) => s.shots)
    .find((s) => s.shotSpecId === binding?.shotSpecId);
  if (!spec || !binding) {
    view.shotStatus = 'binding_inconsistent';
    return view;
  }
  view.director = {
    camera: {
      shotSize: spec.camera.shotSize,
      movement: spec.camera.movement,
      angle: spec.camera.angle,
    },
    findings: batch.sidecar.findings
      .filter((f) => f.shotSpecId === spec.shotSpecId || f.shotSpecId === null)
      .map((f) => ({ code: f.code, severity: f.severity })),
  };
  view.shotStatus =
    binding.shotState === 'current'
      ? spec.implicit
        ? 'implicit'
        : isShotSpecUsable(batch.sidecar.findings, spec.shotSpecId)
          ? 'ready'
          : 'unusable'
      : binding.shotState;
  let intentMatches = false;
  let scopedIntent: ShotIntentSnapshotRefV1 | undefined;
  if (repair && repair.pins) {
    const pins = repair.pins;
    const sourceIntent = toShotIntentSnapshotRef(
      spec,
      { ...pins.scope, sceneOrder: spec.sceneOrder },
      { aspectRatio: pins.aspectRatio, fps: pins.fps },
    );
    const body = {
      ...sourceIntent,
      scope: { ...sourceIntent.scope, sceneOrder: pins.shotSceneOrder },
      shotSpecRevision: pins.shotContentRevision,
    };
    scopedIntent = { ...body, intentDigest: shotIntentSnapshotDigest(body) };
    intentMatches = scopedIntent.intentDigest === repair.intentSnapshotDigest;
  }
  const rb = view.regenerationBrief;
  if (rb && repair) {
    if (
      !repair.brief ||
      repair.brief.route === 'm07_select_trim' ||
      repair.brief.route === 'm07_alternate_take'
    ) {
      rb.state =
        view.shotStatus === 'ready' && intentMatches && repair.status === 'resolved'
          ? 'resolved'
          : 'stale';
      rb.route = 'TRIM_OR_SEGMENT_REPAIR';
      rb.domainRoute = 'm07_select_trim';
      rb.repairPrompt = {
        state: 'not_applicable',
        reasons: [
          rb.state === 'resolved' ? 'FOOTAGE_SATISFIED_BY_LATEST_EVALUATION' : 'REPAIR_BRIEF_STALE',
        ],
      };
    } else if (view.shotStatus === 'ready' && intentMatches && repair.status === 'fresh') {
      const b = repair.brief;
      rb.state =
        b.stopReason !== null || !['new_generation_rule12', 'm09c_prompt'].includes(b.route)
          ? 'exhausted'
          : 'active';
      rb.repairPrompt = {
        state: 'not_applicable',
        reasons: [rb.state === 'exhausted' ? (b.stopReason ?? b.route) : 'NO_VIDEO_TARGET'],
      };
    }
  }
  if (view.shotStatus !== 'ready') return view;
  try {
    const target = input.target;
    const material = materialEnginePlan(
      batch.sidecar,
      {
        projectId: context.projectId,
        characters: context.characters,
        references: context.references,
        library: context.library,
        libraryComplete: context.libraryComplete,
        shotFrames: [],
      },
      target
        ? {
            fit: {
              providers: context.providers,
              providerId: target.providerId,
              model: target.model,
              mediaType: target.targetKind === 'shot_video' ? 'video' : 'image',
            },
          }
        : {},
    );
    const requirements = material.plan.requirements.filter((r) => r.shotSpecId === spec.shotSpecId);
    const ids = new Set(requirements.map((r) => r.requirementId));
    const manifest = material.manifests.find((m) => m.shotSpecId === spec.shotSpecId);
    const fits = (material.fits ?? []).filter((f) => f.manifestDigest === manifest?.manifestDigest);
    const fit = fits[0];
    view.material = {
      requirements: requirements.map((r) => ({
        kind: r.kind,
        subjectLabel: r.subjectLabel,
        matchState:
          material.plan.matches.find((m) => m.requirementId === r.requirementId)?.state ??
          'unavailable',
      })),
      proposedSlots: fit ? [...fit.referenceSlots.map((s) => ({ role: s.role, key: s.key }))] : [],
      items: material.plan.items
        .filter((i) => i.requirementIds.some((id) => ids.has(id)))
        .map((i) => ({
          action: i.action,
          paid: i.paid,
          approval: i.approval,
          executionBoundary: i.executionBoundary,
        })),
    };
    if (rb?.state === 'active' && repair && repair.brief) {
      if (target?.targetKind === 'shot_video') {
        const capability = context.providers
          .find((p) => p.id === target.providerId)
          ?.capabilities.find((c) => c.mediaType === 'video' && c.models.includes(target.model));
        try {
          const duration = mapGenerationDuration(
            BigInt(scopedIntent!.targetDurationTicks),
            providerDurationValues(capability, target.videoMode),
            0n,
          );
          rb.proposedProviderDuration = duration;
          rb.quantity = 1;
          const result = promptEngineCompile(
            batch.sidecar,
            {
              catalog: material.catalog,
              plan: material.plan,
              manifests: manifest ? [manifest] : [],
              fits,
            },
            {
              providers: context.providers,
              target: { ...target, generationDuration: duration },
              characters: context.characters,
              references: context.references,
            },
          );
          let pkg = result.packages[0];
          if (!pkg)
            rb.repairPrompt = {
              state: 'refused',
              reasons: result.refusals.flatMap((r) => r.reasons.map((x) => x.reason)),
            };
          else {
            // Same verified runtime scope rebinding as technical QC. The source-local blueprint stays intact.
            const scoped = {
              ...pkg,
              lineage: {
                ...pkg.lineage,
                sceneOrder: scopedIntent!.scope.sceneOrder!,
                intentSnapshotDigest: scopedIntent!.intentDigest,
              },
            };
            pkg = validatePromptPackage({
              ...scoped,
              packageDigest: computePromptPackageDigest(scoped),
            });
            const envelopes = repair.envelopes
              .filter(
                (e) =>
                  (repair.brief!.sourceEnvelopeDigests.length === 0 ||
                    repair.brief!.sourceEnvelopeDigests.includes(e.envelopeDigest)) &&
                  e.recommendedActions.some((a) => a.actionKind === 'prompt_constraint_patch'),
              )
              .sort((a, b) => a.envelopeDigest.localeCompare(b.envelopeDigest));
            const mapped = new Set<string>(),
              unmapped = new Set<string>();
            for (const envelope of envelopes) {
              const result = promptEngineRepair(pkg, envelope);
              pkg = result.package;
              for (const delta of result.deltas)
                for (const defect of delta.targetDefects)
                  (delta.unmappedDefects.includes(defect) ? unmapped : mapped).add(defect);
            }
            rb.mappedDefects = [...mapped].sort();
            rb.unmappedDefects = [
              ...new Set([
                ...repair.brief.addressedDefects.filter((d) => !mapped.has(d)),
                ...unmapped,
              ]),
            ].sort();
            rb.route =
              pkg.origin === 'repair' ? 'REGENERATE_REVISED_PROMPT' : 'REGENERATE_SAME_PROMPT';
            rb.repairPrompt = {
              state: 'ready',
              origin: pkg.origin === 'repair' ? 'repair' : 'deterministic',
              renderedText: pkg.renderedText,
              budget: pkg.budget,
              target: pkg.target,
              parentPackageDigest: pkg.parentPackageDigest,
              repairDeltaDigest: pkg.repairDeltaDigest,
            };
          }
        } catch (error) {
          if (!(error instanceof SegmentIntelligenceError || error instanceof PromptEngineError))
            throw error;
          rb.proposedProviderDuration = null;
          rb.repairPrompt = {
            state: 'refused',
            reasons:
              error instanceof SegmentIntelligenceError
                ? [error.code]
                : error.reasons.map((r) => r.reason),
          };
        }
      }
    }
    if (target) {
      const result = promptEngineCompile(
        batch.sidecar,
        {
          catalog: material.catalog,
          plan: material.plan,
          manifests: manifest ? [manifest] : [],
          fits,
        },
        {
          providers: context.providers,
          target: {
            providerId: target.providerId,
            model: target.model,
            targetKind: target.targetKind,
            aspectRatio: target.aspectRatio,
            ...(target.videoMode === undefined ? {} : { videoMode: target.videoMode }),
            ...(target.generationDuration === undefined
              ? {}
              : { generationDuration: target.generationDuration }),
          },
          characters: context.characters,
          references: context.references,
        },
      );
      const pkg = result.packages[0];
      if (pkg) context.onPackage?.(pkg);
      view.prompt = pkg
        ? { state: 'ready', renderedText: pkg.renderedText, budget: pkg.budget, target: pkg.target }
        : {
            state: 'refused',
            reasons: result.refusals.flatMap((r) => r.reasons.map((x) => x.reason)),
          };
    }
  } catch (error) {
    if (!(error instanceof MaterialEngineError || error instanceof PromptEngineError)) throw error;
    view.prompt = { state: 'refused', reasons: error.reasons.map((r) => r.reason) };
    if (rb?.state === 'active') {
      rb.proposedProviderDuration = null;
      rb.repairPrompt = { state: 'refused', reasons: error.reasons.map((r) => r.reason) };
    }
  }
  if (new TextEncoder().encode(JSON.stringify(view)).length > 256 * 1024)
    return {
      contractVersion: 1,
      shotStatus: 'unusable',
      director: null,
      material: null,
      prompt: { state: 'refused', reasons: ['DIRECTOR_PROPOSAL_TOO_LARGE'] },
    };
  return view;
}
