import { z } from 'zod';
import { idSchema } from './index';
import { MAX_SCRIPT_IMPORT_TEXT_BYTES, type StudioScriptImportPreview } from './studio';

/*
 * WS-M09-I1 — the stateless Director preview at script import.
 *
 * One read operation: the M06 import gate, then the WS-M09A sidecar, the WS-M09B material plan and,
 * when a person picks a target route, the WS-M09C prompt text, shown beside the import preview for
 * review. Nothing here is persisted, approved, generated or sent; the view is a projection that
 * carries no private reference note, no `localOnly` data and no executable action.
 *
 * This contract imports no M09 module: its closed sets restate the engines' own (pinned equal by
 * `tests/unit/director-preview-view.test.ts`), so the transport and the browser never load an engine.
 */

/** PO Q7: the application reads at most this many library (and reference) rows for the catalog. */
export const DIRECTOR_PREVIEW_LIBRARY_CAP = 2_000;
/** The serialized view's own bound; above it every engine section is refused by name. */
export const DIRECTOR_PREVIEW_MAX_VIEW_BYTES = 4 * 1024 * 1024;
/** Same values as WS-M09C `PROMPT_TARGET_KINDS`. */
export const DIRECTOR_PREVIEW_TARGET_KINDS = ['storyboard_frame', 'shot_video'] as const;
export type DirectorPreviewTargetKind = (typeof DIRECTOR_PREVIEW_TARGET_KINDS)[number];
export const DIRECTOR_PREVIEW_TARGET_MEDIA = {
  storyboard_frame: 'image',
  shot_video: 'video',
} as const satisfies Record<DirectorPreviewTargetKind, 'image' | 'video'>;

/** Section-level refusals of this composition (the engines' own reasons pass through by name). */
export const DIRECTOR_PREVIEW_REASONS = [
  'DIRECTOR_UNAVAILABLE',
  'MATERIAL_UNAVAILABLE',
  'DIRECTOR_PREVIEW_TOO_LARGE',
] as const;

export const directorPreviewTargetSchema = z
  .object({
    providerId: z.string().trim().min(1).max(200),
    model: z.string().trim().min(1).max(200),
    aspectRatio: z.string().trim().min(1).max(32),
    targetKind: z.enum(DIRECTOR_PREVIEW_TARGET_KINDS),
  })
  .strict();
export type DirectorPreviewTarget = z.infer<typeof directorPreviewTargetSchema>;

/** The `contentId` and `sourceText` bounds are exactly `studioScriptImportSchema`'s preview mode. */
export const studioDirectorPreviewSchema = z
  .object({
    contentId: idSchema,
    sourceText: z.string().min(1).max(MAX_SCRIPT_IMPORT_TEXT_BYTES),
    target: directorPreviewTargetSchema.nullable().default(null),
  })
  .strict();
export type StudioDirectorPreviewInput = z.input<typeof studioDirectorPreviewSchema>;

export type DirectorPreviewReason = { reason: string; ids: string[] };
export type DirectorPreviewFacts = Record<string, string | number>;
/** An engine refused the whole section; its reasons are named, never summarized. */
export type DirectorPreviewRefused = { state: 'refused'; reasons: DirectorPreviewReason[] };
/** The section could not run because the one before it did not. */
export type DirectorPreviewBlocked = {
  state: 'blocked';
  reason: 'DIRECTOR_UNAVAILABLE' | 'MATERIAL_UNAVAILABLE';
};

export type DirectorPreviewFinding = {
  code: string;
  severity: 'ERROR' | 'WARNING' | 'ADVISORY' | 'UNCERTAIN';
  originalSeverity: 'ERROR' | 'WARNING' | 'ADVISORY' | 'UNCERTAIN';
  downgradedByFlag: string | null;
  sceneOrder: number | null;
  shotOrder: number | null;
  shotSpecId: string | null;
  facts: DirectorPreviewFacts;
};
export type DirectorPreviewShot = {
  shotSpecId: string;
  sceneOrder: number;
  shotOrder: number;
  implicit: boolean;
  durationSeconds: number;
  /** No `ERROR` finding on this spec (WS-M09A `isShotSpecUsable`). */
  usable: boolean;
  camera: { shotSize: string | null; movement: string | null; angle: string | null };
};
export type DirectorPreviewDirectorSection =
  | {
      state: 'ready';
      sourceDigest: string;
      sourceSchemaVersion: 'echoo-script-v1' | 'echoo-script-v2';
      blueprintDigest: string;
      shots: DirectorPreviewShot[];
      findings: DirectorPreviewFinding[];
    }
  | DirectorPreviewRefused;

export type DirectorPreviewRequirement = {
  requirementId: string;
  shotSpecId: string;
  sceneOrder: number;
  shotOrder: number;
  kind: string;
  subjectLabel: string;
  necessity: 'required' | 'preferred';
  matchState: string;
  evidence: string;
  /** The library label of the selected catalog entry, as the person named it. */
  selectedLabel: string | null;
  selectedEligibility: string | null;
  candidateCount: number;
};
export type DirectorPreviewPlanItem = {
  planItemId: string;
  action: string;
  requirementIds: string[];
  shotSpecIds: string[];
  proposedAssetRole: string | null;
  dependsOn: string[];
  alternativeTo: string | null;
  paid: boolean;
  approval: 'none' | 'rule12_individual';
  capabilityKnown: boolean;
  /** Always the WS-M09B plan-only literal: an item is a proposal, never an action. */
  executionBoundary: 'm09b_plan_only';
};
export type DirectorPreviewMaterialFinding = {
  code: string;
  severity: 'ERROR' | 'WARNING' | 'ADVISORY' | 'UNCERTAIN';
  shotSpecIds: string[];
  requirementIds: string[];
  facts: DirectorPreviewFacts;
};
export type DirectorPreviewMaterialSection =
  | {
      state: 'ready';
      /** PO Q7: `true` only when neither the library nor the reference read reached the cap. */
      libraryComplete: boolean;
      libraryCap: number;
      libraryRowsRead: number;
      referenceRowsRead: number;
      catalogDigest: string;
      planDigest: string;
      requirements: DirectorPreviewRequirement[];
      items: DirectorPreviewPlanItem[];
      findings: DirectorPreviewMaterialFinding[];
    }
  | DirectorPreviewRefused
  | DirectorPreviewBlocked;

export type DirectorPreviewPackage = {
  shotSpecId: string;
  sceneOrder: number;
  shotOrder: number;
  /** WS-M09C `renderedText`: the proposal for the prompt field, never sent from here. */
  renderedText: string;
  usedChars: number;
  maxChars: number;
  duration: string | null;
  droppedSections: string[];
  findings: Array<{
    code: string;
    severity: 'ERROR' | 'WARNING' | 'ADVISORY' | 'UNCERTAIN';
    facts: DirectorPreviewFacts;
  }>;
  packageDigest: string;
};
export type DirectorPreviewPromptRefusal = {
  shotSpecId: string | null;
  sceneOrder: number | null;
  shotOrder: number | null;
  reasons: DirectorPreviewReason[];
};
export type DirectorPreviewPromptSection =
  /** PO Q8: no route chosen; a named state, not an error. */
  | { state: 'no_target' }
  | {
      state: 'ready';
      target: DirectorPreviewTarget;
      packages: DirectorPreviewPackage[];
      refusals: DirectorPreviewPromptRefusal[];
    }
  | DirectorPreviewRefused
  | DirectorPreviewBlocked;

export type DirectorPreviewView = {
  contractVersion: 1;
  previewKind: 'director_preview';
  /** Nothing in this view is saved, approved, generated or sent. */
  executionBoundary: 'm09_preview_only';
  /** M06's own preview, equal to `studioScriptImport` in preview mode for the same input. */
  preview: StudioScriptImportPreview;
  director: DirectorPreviewDirectorSection;
  material: DirectorPreviewMaterialSection;
  prompt: DirectorPreviewPromptSection;
};
