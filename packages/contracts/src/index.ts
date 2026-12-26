import type { DraftBatchPort } from './ai-draft-cut';
import { promptSourceSchema } from './prompt-source';
import type { LiveExposureCeilingWarning, LiveExposurePolicy } from './live-exposure';
import type { StudioEditorPersistencePort } from './studio-editor';
import type { EditorImportStorage } from './editor-import';
export * from './studio-editor';
import { z } from 'zod';
import type { StudioLibraryRenameResult, StudioLibraryAutoNameResult } from './library-naming';
export * from './library-naming';
import type { CostEstimate, JobState, SafeError } from '../../domain/src/index';
// Re-exported below by `export * from './preflight'`; imported here so this module can name them.
import type { PreflightReportFields, PreflightReportView } from './preflight';
// Re-exported below by `export * from './approvals'`; imported here so this module can name them.
import type {
  ApprovalDecisionView,
  ApprovalPrepareFields,
  ApprovalRequestView,
  ApprovalState,
  ApprovalsListOptions,
} from './approvals';
import { approvalDecisions, approvalStates } from './approvals';
// Re-exported below by `export * from './studio'`; imported here so this module can name it.
import { MAX_SHOTS_PER_SCENE, studioLibraryKinds } from './studio';
import type {
  StudioDraftKey,
  StudioGenerationDraft,
  StudioGenerationDraftSaveInput,
  StudioImplicitShotSaveInput,
  StudioImplicitShotWriteResult,
  StudioPlanDayPreview,
  StudioShotOwner,
  StudioShotRemoveInput,
  StudioShotReorderInput,
  StudioShotRestoreInput,
  StudioShotSaveInput,
  StudioShotView,
  StudioShotWriteResult,
} from './studio';
// Re-exported below by `export * from './presence'`; imported here so this module can name them.
import type {
  HumanPresenceProofRecord,
  HumanPresenceProofView,
  JobPresenceAuthorizationView,
  LedgerReconciliationView,
  PresenceAuthorizationMode,
  PresenceDecision,
  PresencePolicyView,
  PresenceProofPurpose,
  PresenceSessionView,
  ReconciliationOutcome,
  ReconciliationsListOptions,
  UncertainRequestDetailView,
  UncertainRequestView,
} from './presence';
import {
  HUMAN_PRESENCE_CODE_LENGTH,
  PRESENCE_SESSION_MAXIMUM_TTL_SECONDS,
  PRESENCE_SESSION_MINIMUM_TTL_SECONDS,
  presenceDecisions,
  presenceProofPurposes,
  reconciliationOutcomes,
} from './presence';
// Re-exported below by `export * from './revisions'`; imported here so this module can name them.
import { FIRST_REVISION } from './revisions';
// Re-exported below by `export * from './client-request'`; imported here so this module can name them.
import type { ClientRequestOperation } from './client-request';
import { CLIENT_REQUEST_ID_PATTERN } from './client-request';
// Re-exported below by `export * from './live-execution'`; imported here so this module can name them.
import type {
  AssetOrigin,
  ExecutionClass,
  JobOrigin,
  JobProvenance,
  GenerationBatchCount,
  LiveAuthorizationReleaseEvidence,
  LiveAuthorizationReleaseView,
  LiveGenerationReservationView,
  LiveJobAuthorizationView,
  LiveProviderProjectBinding,
  ProviderAssetInventoryView,
  GenerationIntent,
  GenerationIntentView,
  ProviderExecutionView,
  ProviderResultView,
} from './live-execution';
import type { PreparationBinding, PreparedSnapshot } from './generation-preparation';
import {
  providerKinds,
  studioContentKinds,
  type ExternalAssetImportView,
  type ExternalManagedAssetView,
  type ProjectProviderLinkView,
  type StudioCharacterView,
  type StudioContentGenerationLinkView,
  type StudioContentView,
  type StudioProjectView,
  type StudioOutputFormat,
  type StudioProjectLibraryAssetView,
  type StudioScriptImportCommit,
  type StudioCharacterLookRemoveResult,
  type StudioProjectLibraryRemoveResult,
  type StudioGenerationPreflightInput,
  MAX_SCRIPT_IMPORT_TEXT_BYTES,
} from './studio';
// Re-exported below by `export * from './batch-candidates'`; imported here so this module can name it.
import type { ProviderCandidateView } from './batch-candidates';
import {
  generationAspectRatios,
  generationBatchCounts,
  generationDurations,
  generationOutputDeliveries,
  generationResolutions,
} from './live-execution';

export const idSchema = z.string().regex(/^[a-z][a-z0-9_]{2,63}$/u, 'Invalid opaque identifier');

/**
 * The optimistic precondition every content update must carry: the revision the writer was shown.
 *
 * It is required on every update schema, with no default. Making it optional would let a caller
 * that never learned about the precondition keep the old last-writer-wins behaviour, which is the
 * exact defect it exists to remove — so a missing `expectedRevision` is an `INVALID_INPUT`
 * rejection naming that path, not a silent overwrite. See `./revisions`.
 */
export const expectedRevisionSchema = z.number().int().min(FIRST_REVISION);
export const isoTimestampSchema = z.iso.datetime({ offset: true });

export const costEstimateSchema = z
  .object({
    kind: z.enum(['free', 'provider_credit', 'currency', 'unknown']),
    amount: z.number().nonnegative().optional(),
    unit: z.string().min(1).max(64).optional(),
    confidence: z.enum(['exact', 'estimated', 'unknown']),
    maximum: z
      .object({ amount: z.number().nonnegative(), unit: z.string().min(1).max(64) })
      .optional(),
    estimatedAt: isoTimestampSchema,
    source: z.string().min(1).max(128),
  })
  .strict();

const graphNodeSchema = z
  .object({
    id: idSchema,
    type: z.enum(['brief', 'scene_plan', 'fake_artifact']),
    inputs: z.record(z.string(), z.enum(['brief', 'scene_plan'])),
    outputs: z.record(z.string(), z.enum(['brief', 'scene_plan', 'artifact'])),
  })
  .strict();

const graphEdgeSchema = z
  .object({
    id: idSchema,
    fromNode: idSchema,
    fromPort: z.string().min(1).max(64),
    toNode: idSchema,
    toPort: z.string().min(1).max(64),
  })
  .strict();

/** A safety bound on creative planning data, independent of every provider's generation limits. */
export const MAX_CREATIVE_SCENE_DURATION_SECONDS = 24 * 60 * 60;
/** Compatible name retained for consumers; it no longer means a provider capability maximum. */
export const MAX_SCENE_DURATION_SECONDS = MAX_CREATIVE_SCENE_DURATION_SECONDS;

const sceneSchema = z
  .object({
    id: idSchema,
    order: z.number().int().positive(),
    durationSeconds: z.number().positive().max(MAX_SCENE_DURATION_SECONDS),
    purpose: z.string().min(1).max(500),
    action: z.string().min(1).max(1000),
    voiceover: z.string().max(1000).optional(),
    continuity: z.string().max(500).optional(),
  })
  .strict();

const opaqueReferenceSchema = z
  .object({
    assetId: idSchema,
    role: z.enum(['product', 'character', 'style', 'environment']),
  })
  .strict();

export const fakeScenarioSchema = z.enum([
  'success',
  'validation_failure',
  'timeout',
  'retryable_failure',
  'non_retryable_failure',
  'crash_interruption',
  'duplicate_callback',
  'uncertain_side_effect',
]);

export const kocWorkflowSchema = z
  .object({
    contractVersion: z.literal(1),
    workflowId: idSchema,
    projectId: idSchema,
    name: z.string().min(1).max(120),
    /**
     * The delivery shape this workflow compiles for.
     *
     * Widened from a single `short_vertical` literal in M05. A KOC channel profile has always been
     * allowed to declare `16:9` — `kocChannelProfileRawShape.aspectRatio` is a bounded string, not a
     * closed enum — so the product let a person create a horizontal profile, write a script against
     * it, run preflight to `ready`, and approve a horizontal generation, and then refused to compile
     * it with a generic `WORKFLOW_INVALID`. That was a latent contradiction between two schemas, and
     * it is what stopped an explicitly authorised paid cell from running (KI-118).
     *
     * The family is derived from the profile's aspect ratio, never chosen by a caller, so the two
     * fields cannot disagree.
     */
    targetFamily: z.enum(['short_vertical', 'short_horizontal']),
    platform: z.literal('TikTok'),
    aspectRatio: z.enum(['9:16', '16:9']),
    language: z.literal('vi'),
    contentBrief: z
      .object({
        product: z.string().min(1).max(300),
        audience: z.string().min(1).max(300),
        valueProposition: z.string().min(1).max(500),
        callToAction: z.string().min(1).max(300),
        tone: z.string().min(1).max(120),
      })
      .strict(),
    channelConstraints: z
      .object({
        voice: z.string().min(1).max(300),
        brandRules: z.array(z.string().min(1).max(300)).max(25),
        prohibitedClaims: z.array(z.string().min(1).max(300)).max(25),
      })
      .strict(),
    identity: z
      .object({
        productKey: z.string().min(1).max(120),
        characterKey: z.string().min(1).max(120).optional(),
        attributes: z.record(z.string(), z.string().max(300)),
      })
      .strict(),
    scenes: z.array(sceneSchema).min(1).max(30),
    promptPlan: z
      .object({
        templateRevision: z.string().min(1).max(64),
        references: z.array(opaqueReferenceSchema).max(8),
        negativeConstraints: z.array(z.string().min(1).max(300)).max(25),
      })
      .strict(),
    graph: z
      .object({ nodes: z.array(graphNodeSchema).min(1), edges: z.array(graphEdgeSchema) })
      .strict(),
    fakeScenario: fakeScenarioSchema.default('success'),
  })
  .strict()
  // The two widened fields describe one fact, so a workflow that pairs them differently describes
  // nothing real. The compiler derives both from the profile and cannot produce a mismatch, but
  // `workflowsValidate` accepts a caller-supplied workflow and this is where that caller is refused.
  .superRefine((workflow, context) => {
    const expected = workflow.aspectRatio === '16:9' ? 'short_horizontal' : 'short_vertical';
    if (workflow.targetFamily !== expected) {
      context.addIssue({
        code: 'custom',
        path: ['targetFamily'],
        message: `targetFamily must be ${expected} for aspectRatio ${workflow.aspectRatio}`,
      });
    }
  });

export type KocWorkflowInput = z.input<typeof kocWorkflowSchema>;
export type KocWorkflow = z.output<typeof kocWorkflowSchema>;
export type FakeScenario = z.output<typeof fakeScenarioSchema>;

export type ProjectView = {
  id: string;
  contractVersion: 1;
  name: string;
  createdAt: string;
  updatedAt: string;
};

export type KocChannelProfileView = {
  id: string;
  contractVersion: 1;
  projectId: string;
  profileName: string;
  platform: string;
  language: string;
  aspectRatio: string;
  speakingVoice: string;
  targetAudience: string;
  channelTopics: string[];
  tone: string;
  callToAction: string;
  brandRules: string[];
  prohibitedClaims: string[];
  revision: number;
  createdAt: string;
  updatedAt: string;
};

export type AssetView = {
  id: string;
  contractVersion: 1;
  projectId: string;
  sha256: string;
  mimeType: string;
  sizeBytes: number;
  /** Derived from the producing job's execution class, never supplied by a caller. */
  origin: AssetOrigin;
  jobId: string;
  runId: string;
  nodeRunId: string;
  actionAttemptId: string;
  createdAt: string;
  resourceUri: string;
  metadata: Record<string, unknown>;
};

export type JobView = {
  id: string;
  contractVersion: 1;
  projectId: string;
  workflowId: string;
  state: JobState;
  /**
   * The immutable execution provenance assigned at creation (D-087). Present on the view because a
   * client showing a job must be able to say which world it belongs to, and because a reviewer
   * reading a job should not have to infer it from which worker happened to pick it up.
   */
  executionClass: ExecutionClass;
  origin: JobOrigin;
  /**
   * The job this one is a retry of, or null for a first attempt — which is every job created before
   * M06-1k (migration 028 added the column additively and no backfill invented a lineage).
   *
   * Lineage only, and never a binding: a retry carries its own approval, its own presence proof and
   * its own reservation. The predecessor is never mutated, so both rows are true at once.
   */
  retryOfJobId: string | null;
  progress: number;
  cancelRequested: boolean;
  inputHash: string;
  estimate: CostEstimate;
  error: SafeError | null;
  createdAt: string;
  updatedAt: string;
  runIds: string[];
  assetIds: string[];
};

export type RunView = {
  id: string;
  contractVersion: 1;
  jobId: string;
  attemptNumber: number;
  retryOfRunId: string | null;
  state: JobState;
  startedAt: string | null;
  finishedAt: string | null;
};

export type JobEventView = {
  contractVersion: 1;
  jobId: string;
  sequence: number;
  eventType: string;
  state: JobState | null;
  progress: number | null;
  correlationId: string;
  payload: Record<string, unknown>;
  createdAt: string;
};

export type JobsListOptions = { projectId?: string; limit?: number };
export type JobEventsOptions = { limit?: number };
export type RunsListOptions = { limit?: number };

export type PersistenceExecutionPlan = {
  workflowId: string;
  orderedNodeIds: string[];
  inputHash: string;
  snapshot: KocWorkflow;
};

export type EnqueuedExecutionIds = {
  jobId: string;
  runId: string;
  nodeRunId: string;
  actionAttemptId: string;
};

/**
 * What one client request identity says it is asking for.
 *
 * `digest` carries identity and content hashes only — never field content — and is compared, never
 * derived from, so the same identity arriving with different work is detectable rather than quietly
 * becoming a second job. See `packages/contracts/src/client-request.ts`.
 */
export type ClientRequestIdentity = {
  clientRequestId: string;
  operation: ClientRequestOperation;
  digest: string;
};

/**
 * The result of an enqueue, as a union rather than a bare set of ids.
 *
 * `deduplicated` is a first-class answer, not an error and not a silent success: the caller has to
 * look at which happened, which is what stops a replay from being mistaken for a fresh job.
 */
export type EnqueueOutcome =
  { outcome: 'created'; ids: EnqueuedExecutionIds } | { outcome: 'deduplicated'; jobId: string };

/**
 * Raised by a persistence implementation when a durable uniqueness rule rejects a write.
 *
 * It lives in `contracts` because both the application layer and the persistence layer import this
 * package, while the application layer must not import the concrete store (D-041). That lets the
 * application map a conflict to a stable typed `ApplicationError` without inspecting driver
 * messages or importing `SqliteStore`.
 */
export class PersistenceConflictError extends Error {
  public constructor(
    public readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = 'PersistenceConflictError';
  }
}

export const KOC_PROFILE_NAME_CONFLICT = 'KOC_PROFILE_NAME_CONFLICT';

export interface ApplicationPersistencePort {
  /** Prepare-bound approval/enqueue validation (WS-B1-GEN E2); absent in non-SQLite fakes. */
  assertGenerationPreparation?(
    binding: PreparationBinding,
    intent?: GenerationIntent,
  ): PreparedSnapshot;
  configurePreparationValidation?(
    validate: (binding: PreparationBinding, intent?: GenerationIntent) => PreparedSnapshot,
  ): void;
  editorCreate?: StudioEditorPersistencePort['editorCreate'];
  editorDraftBatch?: DraftBatchPort['editorDraftBatch'];
  editorRead?: StudioEditorPersistencePort['editorRead'];
  editorReadFilmPaged?: StudioEditorPersistencePort['editorReadFilmPaged'];
  editorCommand?: StudioEditorPersistencePort['editorCommand'];
  editorRootCommand?: StudioEditorPersistencePort['editorRootCommand'];
  editorLibrary?: StudioEditorPersistencePort['editorLibrary'];
  configureLiveExposurePolicy(policy: LiveExposurePolicy): void;
  getStudioGenerationDraft(key: StudioDraftKey): StudioGenerationDraft | null;
  saveStudioGenerationDraft(
    input: StudioGenerationDraftSaveInput,
    correlationId: string,
  ): StudioGenerationDraft;

  migrationVersions(): number[];
  createProject(name: string, correlationId: string): ProjectView;
  listProjects(): ProjectView[];
  getProject(projectId: string): ProjectView | null;
  createStudioProject(
    fields: {
      name: string;
      targetFormat: string;
      channel: KocChannelProfileFields;
      character: {
        characterId: string | null;
        name: string;
        invariantTraits: string;
        canonical: { sha256: string; mimeType: string; sizeBytes: number };
      };
    },
    correlationId: string,
  ): StudioProjectView;
  listStudioProjects(): StudioProjectView[];
  getStudioProject(projectId: string): StudioProjectView | null;
  createStudioWorkspace(
    fields: {
      name: string;
      description: string;
      compatibilityProfile: KocChannelProfileFields;
      providerLink: {
        providerId: string;
        providerProjectId: string;
        providerProjectName: string;
        providerProjectUrl: string;
      } | null;
    },
    correlationId: string,
  ): StudioProjectView;
  createStudioCharacter(
    fields: {
      projectId: string;
      name: string;
      invariantTraits: string;
    },
    stored: {
      assetId: string;
      sha256: string;
      mimeType: string;
      sizeBytes: number;
      internalRelativePath: string;
      createdAt: string;
    },
    correlationId: string,
  ): StudioCharacterView;
  listStudioCharacters(projectId?: string): StudioCharacterView[];
  getStudioCharacter(characterId: string, projectId?: string): StudioCharacterView | null;
  addStudioCharacterLook(
    characterId: string,
    projectId: string,
    referenceId: string,
    correlationId: string,
  ): StudioCharacterView;
  importStudioScript(fields: StudioScriptImportCommit, correlationId: string): KocScriptView;
  createStudioContent(
    fields: { projectId: string; contentDate: string; title: string; kind: 'image' | 'video' },
    correlationId: string,
  ): StudioContentView;
  createStudioWorkspaceContent(
    fields: { projectId: string; contentDate: string; title: string; format: StudioOutputFormat },
    correlationId: string,
  ): StudioContentView;
  setStudioSceneCharacters(
    contentId: string,
    scenes: Array<{ sceneOrder: number; characterIds: string[] }>,
    correlationId: string,
  ): StudioContentView;
  listStudioContents(projectId: string): StudioContentView[];
  getStudioContent(contentId: string): StudioContentView | null;
  linkStudioContentGeneration(
    fields: { contentId: string; jobId: string; sceneOrder: number },
    correlationId: string,
  ): StudioContentGenerationLinkView;
  listStudioContentGenerationLinks(contentId: string): StudioContentGenerationLinkView[];
  /** Every durable scene link, in the same order the per-content read uses (M06-1k §3.1). */
  listAllStudioContentGenerationLinks(): StudioContentGenerationLinkView[];
  /** Every Studio generation target, so a job with no scene link can still be placed. */
  listStudioGenerationTargets(): Array<{
    jobId: string;
    targetKind: 'storyboard' | 'content_result' | 'character_look' | 'library';
    projectId: string;
    contentId: string | null;
    sceneOrder: number | null;
  }>;
  /** How many durable jobs exist, so a bounded read can say that it was bounded. */
  countJobs(): number;
  getStudioGenerationTargetKind(
    jobId: string,
  ): 'storyboard' | 'content_result' | 'character_look' | 'library' | null;
  /** M06-2a. Every shot of one scene: active in order, then archived. Empty for an implicit scene. */
  listStudioShots(contentId: string, sceneOrder: number): StudioShotView[];
  /** M06-2a. The one place "which shot" is decided (design §1.3.3). */
  resolveShotOwner(
    contentId: string,
    sceneOrder: number,
    shotId: string | null,
    options?: { forWrite?: boolean },
  ): StudioShotOwner;
  resolvedShot(target: {
    contentId: string;
    sceneOrder: number;
    shotId: string | null;
  }): StudioShotView | null;
  /** The shot a job resolves to and the content revision its target recorded; null off a scene. */
  resolvedShotOfJob(jobId: string): {
    contentId: string;
    sceneOrder: number;
    shot: StudioShotView | null;
    storedShotContentRevision: number | null;
    /** The shot the target named, verbatim; null when it named none (M06-2c1). */
    storedShotId: string | null;
  } | null;
  saveStudioShot(
    input: StudioShotSaveInput & {
      durationCompatibility: 'compatible' | 'unsupported' | 'unknown';
    },
    correlationId: string,
  ): StudioShotWriteResult;
  reorderStudioShots(input: StudioShotReorderInput, correlationId: string): StudioShotWriteResult;
  removeStudioShot(input: StudioShotRemoveInput, correlationId: string): StudioShotWriteResult;
  restoreStudioShot(input: StudioShotRestoreInput, correlationId: string): StudioShotWriteResult;
  saveStudioImplicitShot(
    input: StudioImplicitShotSaveInput & {
      durationCompatibility: 'compatible' | 'unsupported' | 'unknown';
    },
    correlationId: string,
  ): StudioImplicitShotWriteResult;
  setProjectProviderLink(
    fields: {
      projectId: string;
      providerId: string;
      providerProjectId: string;
      providerProjectName: string;
      providerProjectUrl: string;
      expectedRevision: number | null;
    },
    correlationId: string,
  ): ProjectProviderLinkView;
  getProjectProviderLink(projectId: string): ProjectProviderLinkView | null;
  createExternalManagedAsset(
    fields: {
      projectId: string;
      profileId: string;
      label: string;
      kind: string;
      notes: string;
      sourceName: string;
    },
    stored: {
      assetId: string;
      sha256: string;
      mimeType: string;
      sizeBytes: number;
      internalRelativePath: string;
      createdAt: string;
    },
    correlationId: string,
  ): ExternalAssetImportView;
  listExternalManagedAssets(projectId?: string, limit?: number): ExternalManagedAssetView[];
  getExternalManagedAssetStorage(referenceId: string): {
    assetId: string;
    projectId: string;
    sha256: string;
    mimeType: string;
    internalRelativePath: string;
  } | null;
  getExternalManagedAssetStorageByAssetId(assetId: string): {
    referenceId: string;
    projectId: string;
    sha256: string;
    mimeType: string;
    internalRelativePath: string;
  } | null;
  getAssetStorage(
    assetId: string,
  ): { projectId: string; sha256: string; mimeType: string; internalRelativePath: string } | null;
  getImportedManagedAssetStorage?(assetId: string): EditorImportStorage | null;
  getDerivedManagedAssetStorage?(assetId: string): {
    projectId: string;
    sha256: string;
    mimeType: string;
    internalRelativePath: string;
    specDigest: string;
  } | null;
  renameStudioProjectLibraryItem(
    projectId: string,
    assetId: string,
    label: string,
    correlationId: string,
  ): StudioLibraryRenameResult;
  autoNameStudioProjectLibrary(
    projectId: string,
    confirm: boolean,
    correlationId: string,
  ): StudioLibraryAutoNameResult;
  listStudioProjectLibrary(projectId: string, limit?: number): StudioProjectLibraryAssetView[];
  linkStudioProjectLibraryAsset(
    projectId: string,
    assetId: string,
    label: string | undefined,
    correlationId: string,
  ): StudioProjectLibraryAssetView;
  /**
   * Creates the job and, when a binding is supplied, its script binding in the **same**
   * transaction. The binding is never a second commit: a crash between two commits would leave a
   * job whose provenance no recovery path can reconstruct.
   *
   * When a {@link ClientRequestIdentity} is supplied, the intention is deduplicated inside that
   * same transaction: an identity already recorded returns its existing job and creates nothing
   * (KI-107). The check cannot live in the application layer — two overlapping enqueues would both
   * pass it — so it is the durable write itself that is conditional.
   */
  enqueue(
    plan: PersistenceExecutionPlan,
    estimate: CostEstimate,
    correlationId: string,
    binding?: ScriptEnqueueBinding,
    clientRequest?: ClientRequestIdentity,
    provenance?: JobProvenance,
  ): EnqueueOutcome;
  /**
   * The live authorization bound to a job at creation, or `null` for every job that is not live.
   *
   * `null` here means the job never went through the live application service, which is the only
   * thing that writes one of these rows. It is not an absence to be worked around: a live worker
   * that reads `null` refuses, because a job with no bound approval is a job nobody approved.
   */
  getLiveJobAuthorization(jobId: string): LiveJobAuthorizationView | null;
  /** The exact durable Studio↔provider project binding snapshotted with this live job. */
  getLiveProviderProjectBinding(jobId: string): LiveProviderProjectBinding | null;
  /**
   * Files a generated asset against whatever the job targeted.
   *
   * `soleUsableCandidate` is required rather than defaulted (M06-1g §4): it decides whether a
   * storyboard scene adopts the asset automatically, and a caller that omitted it used to adopt.
   * An omission that resolves toward *the machine decided* is the direction that loses a person's
   * decision rather than the one that refuses.
   */
  captureStudioGeneratedAsset(
    jobId: string,
    assetId: string,
    providerId: string,
    model: string,
    options: { soleUsableCandidate: boolean },
  ): void;
  listUsableProviderResults(jobId: string): ProviderResultView[];
  /** Every candidate slot of this job's batch, with the disposition each one reached (M05, §3). */
  listProviderCandidates(jobId: string): ProviderCandidateView[];
  /**
   * Every provider execution this job authorized, oldest first.
   *
   * The retry rule reads reservations from these rather than charges, because Echoo cannot read an
   * actual charge and may not assume a failed generation is refunded.
   */
  listProviderExecutions(jobId: string): ProviderExecutionView[];
  /** Whether a possible live external effect still lacks a definite request outcome. */
  hasAmbiguousLiveExternalOutcome(jobId: string): boolean;
  /** Whether a request of this size would exceed the advisory in-flight ceiling now (D-191). */
  liveExposureCeilingPreview(requested: number): LiveExposureCeilingWarning | null;
  /** The advisory ceiling warning recorded when this job was admitted, if any (D-191). */
  liveExposureCeilingWarning(
    jobId: string,
  ): Pick<LiveExposureCeilingWarning, 'held' | 'requested' | 'ceiling'> | null;
  getGenerationIntent(jobId: string): GenerationIntentView | null;
  /** The reservation a live job spent, or `null` while it still has its one generation. */
  getLiveGenerationReservation(jobId: string): LiveGenerationReservationView | null;
  /**
   * Releases one live authorization whose durable record proves it never reached the provider.
   *
   * Append-only: it writes a new release row and changes nothing belonging to the released job,
   * which stays as the evidence. It starts nothing — there is no job, no lease, and no provider on
   * this path (D-107). Rejects with a {@link PersistenceConflictError} carrying one of
   * {@link liveAuthorizationReleaseRefusalCodes}.
   */
  releaseLiveAuthorization(input: {
    jobId: string;
    releasedBy: string;
    correlationId: string;
  }): LiveAuthorizationReleaseView;
  /** The counts a release decision would be made on. Counts only; never content. */
  liveAuthorizationReleaseEvidence(jobId: string): LiveAuthorizationReleaseEvidence;
  /** Every release recorded against one approval, oldest first. Append-only history, never a state. */
  listLiveAuthorizationReleases(approvalRequestId: string): LiveAuthorizationReleaseView[];
  /**
   * The presence proof that was actually **consumed** to approve this request, or `null`.
   *
   * Read from `human_presence_proof_consumptions`, so it reports evidence that was spent rather
   * than evidence that was merely issued. An approval decided before M03F, or by any path that did
   * not burn a proof, reports `null` — and the live gate refuses on that, which is the correct
   * answer for "we cannot show a person was there".
   */
  getConsumedApprovalPresenceProof(requestId: string): HumanPresenceProofView | null;
  /** Whether a promoted last-known-good locator exists for one interaction target. */
  hasPromotedLocator(provider: string, surface: string, targetKey: string): boolean;
  listProviderAssetInventory(): ProviderAssetInventoryView[];
  createKocReference(
    projectId: string,
    fields: KocReferenceFields,
    stored: { sha256: string; mimeType: string; sizeBytes: number },
    correlationId: string,
  ): KocReferenceView;
  listKocReferences(options?: KocReferencesListOptions): KocReferenceView[];
  getKocReference(referenceId: string): KocReferenceView | null;
  /**
   * Rejects with a {@link PersistenceConflictError} carrying `KOC_REFERENCE_REVISION_CONFLICT`
   * when `expectedRevision` is not the stored revision. The comparison happens inside the update
   * transaction, so it is the write itself that is conditional — an application-layer check could
   * never be the authority here.
   */
  updateKocReference(
    referenceId: string,
    fields: KocReferenceFields,
    expectedRevision: number,
    correlationId: string,
  ): KocReferenceView | null;
  deleteKocReference(referenceId: string, correlationId: string): boolean;
  setKocReferenceArchived(
    referenceId: string,
    archived: boolean,
    expectedRevision: number,
    correlationId: string,
  ): KocReferenceView | null;
  getJobScriptBinding(jobId: string): JobScriptBindingView | null;
  listScriptBindings(scriptId: string, limit?: number): JobScriptBindingView[];
  createApprovalRequest(
    fields: ApprovalPrepareFields,
    ttlMilliseconds: number,
    correlationId: string,
  ): ApprovalRequestView;
  getApprovalRequest(requestId: string): ApprovalRequestView | null;
  listApprovalRequests(options?: ApprovalsListOptions): ApprovalRequestView[];
  listApprovalDecisions(requestId: string): ApprovalDecisionView[];
  /**
   * Applies one state transition and appends its ledger row in a single transaction. Returns the
   * updated request, or a typed refusal reason when the precondition does not hold — never a
   * silent no-op, and never an overwrite of an earlier decision.
   */
  decideApprovalRequest(input: {
    requestId: string;
    expectedRevision: number;
    toState: ApprovalState;
    decidedBy: string;
    decisionNote: string;
    /**
     * The presence proof this decision spends (KI-105).
     *
     * Consumed inside the same transaction as the request row and the ledger row, so a decision
     * that commits always burned its proof and a burned proof always produced a decision. Single
     * use is a primary key in `human_presence_proof_consumptions`, not a read-then-write in
     * application code, for the same reason the revision precondition is checked by the write
     * itself: a check that happens outside the transaction is a check two callers can both pass.
     */
    presenceProofId: string;
    /**
     * How this decision proved a person was present (M06-1c §6).
     *
     * Written in the same transaction as the decision, and copied rather than joined, so flipping
     * the presence switch afterwards never rewrites what an old decision required.
     */
    authorization: {
      mode: PresenceAuthorizationMode;
      presenceRequired: boolean;
      sessionId: string | null;
      subjectRevision: number;
      snapshotDigest: string;
    };
    correlationId: string;
  }): { ok: true; request: ApprovalRequestView } | { ok: false; reason: string };
  /* --------------------------------------------------------------------------------------------
   * The presence switch and the presence session (M06-1c §6; D-121, D-122).
   * ----------------------------------------------------------------------------------------- */
  /** The durable switch, or the safe default (required, eight hours) when nothing has set one. */
  getPresencePolicy(): PresencePolicyView;
  setPresencePolicy(
    input: { presenceRequired: boolean; sessionTtlSeconds: number; expectedRevision: number },
    correlationId: string,
  ): PresencePolicyView;
  /** The session that is current for this runtime instance right now, or nothing. */
  getCurrentPresenceSession(runtimeInstanceId: string): PresenceSessionView | null;
  /** One named session in whatever state it is in, so "locked" and "expired" stay distinguishable. */
  getPresenceSessionState(
    sessionId: string,
  ): { id: string; runtimeInstanceId: string; expiresAt: string; endedAt: string | null } | null;
  openPresenceSession(
    input: { runtimeInstanceId: string; presenceProofId: string; ttlSeconds: number },
    correlationId: string,
  ): PresenceSessionView;
  endPresenceSession(sessionId: string, correlationId: string): boolean;
  getApprovalPresenceAuthorization(requestId: string): {
    approvalRequestId: string;
    authorizationMode: PresenceAuthorizationMode;
    presenceRequired: boolean;
    presenceSessionId: string | null;
    presenceProofId: string;
    subjectRevision: number;
    snapshotDigest: string;
  } | null;
  getJobPresenceAuthorization(jobId: string): JobPresenceAuthorizationView | null;
  /** Records the candidate a person chose as a scene's media (M06-1f §3). */
  chooseStudioSceneFrame(
    input: { contentId: string; sceneOrder: number; assetId: string; shotId?: string },
    correlationId: string,
  ): StudioContentView;
  /** Answers one of a scene's declared reference requirements (M06-1f §5). */
  resolveStudioSceneReferenceRequirement(
    input: {
      contentId: string;
      sceneOrder: number;
      requirementOrder: number;
      referenceId: string;
    },
    correlationId: string,
  ): StudioContentView;
  /** Removes one project library link; never an asset, a reference or bytes (M06-1h §5). */
  removeStudioProjectLibraryItem(
    input: { projectId: string; assetId: string },
    correlationId: string,
  ): StudioProjectLibraryRemoveResult;
  /** Removes one generated look from one character; never the asset or its uses (M06-1i §7). */
  removeStudioCharacterLookAsset(
    input: { characterId: string; projectId: string; assetId: string },
    correlationId: string,
  ): StudioCharacterLookRemoveResult;
  /** Creates a whole plan's content in one transaction, or none of it (M06-1c §8.2). */
  importStudioPlan(
    fields: {
      projectId: string;
      strategy: 'replace' | 'append';
      days: StudioPlanDayPreview[];
      startDate: string | null;
      acceptedCharacterIdsByContentKey: Record<string, string[]>;
    },
    correlationId: string,
  ): string[];
  /** Transitions every overdue pending request to `expired`. Returns how many moved. */
  expireOverdueApprovals(correlationId: string): number;
  /** Records an issued presence proof. Append-only: the row is never updated or deleted. */
  createHumanPresenceProof(
    fields: {
      purpose: PresenceProofPurpose;
      subjectId: string;
      subjectRevision: number;
      decision: PresenceDecision;
      snapshotDigest: string;
      codeHash: string;
      nonce: string;
      expiresAt: string;
      channel: string;
    },
    correlationId: string,
  ): HumanPresenceProofView;
  /**
   * Reads an issued proof for the verifier, including the stored code hash.
   *
   * The code itself is not stored anywhere, so it can never be read back out — only compared
   * against. The hash rides on {@link HumanPresenceProofRecord} rather than on the view so no
   * transport result can carry it by accident.
   */
  getHumanPresenceProof(proofId: string): HumanPresenceProofRecord | null;
  /** Every ledger row a person still has to settle, newest first. */
  listUncertainRequests(options?: ReconciliationsListOptions): UncertainRequestView[];
  getLedgerRequest(idempotencyKey: string): UncertainRequestView | null;
  listLedgerReconciliations(idempotencyKey: string): LedgerReconciliationView[];
  /**
   * Records one human conclusion about an `uncertain` row and moves the row to match, in a single
   * transaction that also consumes the presence proof.
   *
   * There is deliberately no automatic counterpart. D-073 stands unchanged: no sweep, heuristic, or
   * inference may close one of these rows, and this is the only method that can.
   */
  reconcileUncertainRequest(input: {
    idempotencyKey: string;
    expectedRevision: number;
    outcome: ReconciliationOutcome;
    note: string;
    reconciledBy: string;
    presenceProofId: string;
    correlationId: string;
  }): { ok: true; request: UncertainRequestDetailView } | { ok: false; reason: string };
  createPreflightReport(
    scriptId: string,
    fields: PreflightReportFields,
    correlationId: string,
  ): PreflightReportView;
  getPreflightReport(reportId: string): PreflightReportView | null;
  getLatestPreflightReport(scriptId: string): PreflightReportView | null;
  listPreflightReports(scriptId: string, limit?: number): PreflightReportView[];
  requestCancellation(jobId: string, correlationId: string): JobView | null;
  getJob(jobId: string): JobView | null;
  listJobs(options?: JobsListOptions): JobView[];
  listJobEvents(jobId: string, options?: JobEventsOptions): JobEventView[];
  getRun(runId: string): RunView | null;
  listRuns(jobId: string, options?: RunsListOptions): RunView[];
  getAsset(assetId: string): AssetView | null;
  listAssets(projectId?: string, limit?: number): AssetView[];
  createKocProfile(
    projectId: string,
    fields: KocChannelProfileFields,
    correlationId: string,
  ): KocChannelProfileView;
  listKocProfiles(options?: KocProfilesListOptions): KocChannelProfileView[];
  getKocProfile(profileId: string): KocChannelProfileView | null;
  /**
   * Rejects with a {@link PersistenceConflictError} carrying `KOC_PROFILE_REVISION_CONFLICT` when
   * `expectedRevision` is not the stored revision. See {@link updateKocReference}.
   */
  updateKocProfile(
    profileId: string,
    fields: KocChannelProfileFields,
    expectedRevision: number,
    correlationId: string,
  ): KocChannelProfileView | null;
  createKocScript(projectId: string, fields: KocScriptFields, correlationId: string): KocScriptView;
  listKocScripts(options?: KocScriptsListOptions): KocScriptView[];
  getKocScript(scriptId: string): KocScriptView | null;
  /**
   * Rejects with a {@link PersistenceConflictError} carrying `KOC_SCRIPT_REVISION_CONFLICT` when
   * `expectedRevision` is not the stored revision. See {@link updateKocReference}.
   */
  updateKocScript(
    scriptId: string,
    fields: KocScriptFields,
    expectedRevision: number,
    correlationId: string,
  ): KocScriptView | null;

  recordAudit(
    correlationId: string,
    operation: string,
    subjectId: string | null,
    payload?: Record<string, unknown>,
  ): void;
}

export const createProjectSchema = z.object({ name: z.string().min(1).max(120) }).strict();
export const getByIdSchema = z.object({ id: idSchema }).strict();
export const listAssetsSchema = z
  .object({ projectId: idSchema.optional(), limit: z.number().int().min(1).max(100).default(50) })
  .strict();

/** The loopback JSON body carries base64 media and is bounded before decoding. */
export const MAX_REFERENCE_BASE64_LENGTH = 35_000_000;

export const studioProjectProviderLinkSetSchema = z
  .object({
    projectId: idSchema,
    providerId: idSchema,
    providerProjectId: z.string().trim().min(1).max(200),
    providerProjectName: z.string().trim().min(1).max(160),
    providerProjectUrl: z.url().max(2_000),
    expectedRevision: expectedRevisionSchema.nullable(),
  })
  .strict();

export const externalManagedAssetImportSchema = z
  .object({
    projectId: idSchema,
    profileId: idSchema,
    label: z.string().trim().min(1).max(120),
    kind: z
      .string()
      .trim()
      .min(1)
      .max(40)
      .regex(/^[a-z][a-z0-9_]*$/u),
    sourceName: z.string().trim().min(1).max(120),
    notes: z.string().trim().max(1_000),
    mimeType: z.enum(['image/png', 'image/jpeg', 'image/webp']),
    bytesBase64: z.string().min(1).max(MAX_REFERENCE_BASE64_LENGTH),
  })
  .strict();

export const studioProjectCreateSchema = z
  .object({
    name: z.string().trim().min(1).max(120),
    targetFormat: z
      .string()
      .trim()
      .regex(/^[1-9][0-9]{0,2}:[1-9][0-9]{0,2}$/u, 'Invalid target format'),
    channel: z.discriminatedUnion('mode', [
      z.object({ mode: z.literal('existing'), sourceProfileId: idSchema }).strict(),
      z.object({ mode: z.literal('new'), profileName: z.string().trim().min(1).max(120) }).strict(),
    ]),
    character: z.discriminatedUnion('mode', [
      z.object({ mode: z.literal('existing'), sourceCharacterId: idSchema }).strict(),
      z
        .object({
          mode: z.literal('new'),
          name: z.string().trim().min(1).max(120),
          invariantTraits: z.string().trim().min(1).max(2_000),
          mimeType: z.enum(['image/png', 'image/jpeg', 'image/webp']),
          bytesBase64: z.string().min(1).max(MAX_REFERENCE_BASE64_LENGTH),
        })
        .strict(),
    ]),
  })
  .strict();

export const studioWorkspaceCreateSchema = z
  .object({
    name: z.string().trim().min(1).max(120),
    description: z.string().trim().max(2_000),
    providerLink: z
      .object({
        providerId: idSchema,
        value: z.string().trim().min(1).max(2_000),
      })
      .strict()
      .nullable(),
  })
  .strict();

export const studioCharacterCreateSchema = z
  .object({
    projectId: idSchema,
    name: z.string().trim().min(1).max(120),
    invariantTraits: z.string().trim().min(1).max(2_000),
    mimeType: z.enum(['image/png', 'image/jpeg', 'image/webp']),
    bytesBase64: z.string().min(1).max(MAX_REFERENCE_BASE64_LENGTH),
  })
  .strict();

export const studioContentCreateSchema = z
  .object({
    projectId: idSchema,
    contentDate: z.iso.date(),
    title: z.string().trim().min(1).max(120),
    kind: z.enum(studioContentKinds),
  })
  .strict();

export const studioWorkspaceContentCreateSchema = z
  .object({
    projectId: idSchema,
    contentDate: z.iso.date(),
    title: z.string().trim().min(1).max(120),
    format: z
      .object({
        kind: z.enum(studioContentKinds),
        aspect: z
          .string()
          .trim()
          .regex(/^[1-9][0-9]{0,2}:[1-9][0-9]{0,2}$/u),
        duration: z.string().trim().min(1).max(20).nullable(),
        resolution: z.string().trim().min(1).max(20).nullable(),
      })
      .strict(),
  })
  .strict();

export const studioSceneCharactersSetSchema = z
  .object({
    contentId: idSchema,
    scenes: z
      .array(
        z
          .object({
            sceneOrder: z.number().int().min(1).max(30),
            characterIds: z.array(idSchema).max(20),
          })
          .strict(),
      )
      .max(30),
  })
  .strict();

export const studioProjectLibraryLinkSchema = z
  .object({
    projectId: idSchema,
    assetId: idSchema,
    label: z.string().trim().min(1).max(120).optional(),
  })
  .strict();

/**
 * Putting a real file into a project's library (M06-1c §7).
 *
 * `kind` is the library's own `Loại` axis — Nhân vật · Sản phẩm · Bối cảnh · Video mẫu — chosen by
 * the person, because what kind of thing an image is is something only they know.
 *
 * There is deliberately **no** `sourceName`. Provenance is something Echoo knows — uploaded by the
 * user, or produced by a named provider and model — so it is recorded, not typed. A free-text box
 * asking a person where an image came from invites an answer nothing can rely on.
 */
export const studioProjectLibraryUploadSchema = z
  .object({
    projectId: idSchema,
    label: z.string().trim().min(1).max(120),
    kind: z.enum(studioLibraryKinds),
    mimeType: z.enum(['image/png', 'image/jpeg', 'image/webp', 'video/mp4', 'video/webm']),
    bytesBase64: z.string().min(1).max(MAX_REFERENCE_BASE64_LENGTH),
  })
  .strict();

/**
 * Choosing which candidate a scene uses (M06-1f §3).
 *
 * An asset id rather than a candidate ordinal, because an ordinal is only meaningful inside one
 * generation and a person choosing across two generations of the same scene is the ordinary case.
 * The store still refuses an asset that did not come from a generation of this content item.
 */
export const studioSceneFrameChooseSchema = z
  .object({
    contentId: idSchema,
    sceneOrder: z.number().int().min(1).max(100),
    assetId: idSchema,
    // M06-2b. The shot the frame is chosen for; absent means the scene's primary or implicit shot.
    shotId: idSchema.optional(),
  })
  .strict();

/**
 * Answering one of a scene's declared reference requirements (M06-1f §5).
 *
 * A KOC reference id rather than an asset id: the requirement's durable column holds a reference,
 * and a reference is the identity a generation can attach with its own revision and hash.
 */
export const studioSceneReferenceRequirementResolveSchema = z
  .object({
    contentId: idSchema,
    sceneOrder: z.number().int().min(1).max(100),
    requirementOrder: z.number().int().min(1).max(100),
    referenceId: idSchema,
  })
  .strict();

/** Taking an item out of one project's library, and nothing else (M06-1h §5). */
export const studioProjectLibraryRemoveSchema = z
  .object({ projectId: idSchema, assetId: idSchema })
  .strict();

export const studioContentGenerationLinkSchema = z
  .object({ contentId: idSchema, jobId: idSchema, sceneOrder: z.number().int().min(1).max(30) })
  .strict();

/** Taking one generated look off one character, and nothing else (M06-1i §7). */
export const studioCharacterLookRemoveSchema = z
  .object({ characterId: idSchema, projectId: idSchema, assetId: idSchema })
  .strict();

export const studioCharacterLookAddSchema = z
  .object({ characterId: idSchema, projectId: idSchema, referenceId: idSchema })
  .strict();

/** The UTF-8 byte limit is rechecked by the application after decoding this bounded JSON string. */
export const studioScriptImportSchema = z.discriminatedUnion('mode', [
  z
    .object({
      mode: z.literal('preview'),
      contentId: idSchema,
      sourceText: z.string().min(1).max(MAX_SCRIPT_IMPORT_TEXT_BYTES),
    })
    .strict(),
  z
    .object({
      mode: z.literal('commit'),
      contentId: idSchema,
      sourceText: z.string().min(1).max(MAX_SCRIPT_IMPORT_TEXT_BYTES),
      strategy: z.enum(['replace', 'append']),
      expectedScriptRevision: expectedRevisionSchema,
      acceptedCharacterIdsBySceneOrder: z.record(
        z.string().regex(/^[1-9][0-9]{0,2}$/u),
        z.array(idSchema).max(20),
      ),
    })
    .strict(),
]);

/**
 * Importing a whole plan (M06-1c §8.2).
 *
 * Two modes, exactly as the single-script importer has: `preview` writes nothing and answers "what
 * would this do", and `commit` performs the one atomic write. `strategy` is the project-level
 * Replace/Append answer, and it is required on commit so nothing happens without it.
 */
export const studioPlanImportSchema = z.discriminatedUnion('mode', [
  z
    .object({
      mode: z.literal('preview'),
      projectId: idSchema,
      sourceText: z.string().min(1).max(MAX_SCRIPT_IMPORT_TEXT_BYTES),
    })
    .strict(),
  z
    .object({
      mode: z.literal('commit'),
      projectId: idSchema,
      sourceText: z.string().min(1).max(MAX_SCRIPT_IMPORT_TEXT_BYTES),
      strategy: z.enum(['replace', 'append']),
      /** Keyed `day:contentOrdinal:sceneOrder`, so a suggestion binds to exactly one scene. */
      acceptedCharacterIdsByContentKey: z.record(
        z.string().regex(/^[1-9][0-9]{0,2}:[1-9][0-9]{0,1}:[1-9][0-9]{0,2}$/u),
        z.array(idSchema).max(20),
      ),
    })
    .strict(),
]);

export const providerKindSchema = z.enum(providerKinds);
export const cancelJobSchema = z.object({ jobId: idSchema }).strict();
export const enqueueFakeJobSchema = z.object({ workflow: kocWorkflowSchema }).strict();
export const validateWorkflowSchema = z.object({ workflow: z.unknown() }).strict();

/**
 * KOC channel profile input.
 *
 * `platform`, `language`, and `aspectRatio` are deliberately bounded strings rather than closed
 * enums. `kocWorkflowSchema` above already pins `z.literal('TikTok')`, `z.literal('vi')`, and
 * `z.literal('9:16')`; a second closed enum here would create a competing source of truth for the
 * same concept, so the open decision on initial KOC target platforms would then have to be applied
 * in two places. Closing these values belongs to the capability registry in a later milestone.
 *
 * The defaults must stay equal to those current workflow literals —
 * `kocProfileDefaultsMatchWorkflow` in the unit tests asserts exactly that. This is historical
 * short-vertical configuration, not a KOC-wide or provider-wide rule: KI-117 owns the later
 * contract that will carry configurable generation settings such as both `9:16` and `16:9`.
 */
const trimmedText = (max: number) => z.string().trim().max(max);

const profileStringList = z
  .array(z.string().trim().min(1).max(200))
  .max(20)
  .refine((items) => new Set(items).size === items.length, {
    message: 'List entries must be unique',
  });

export const KOC_PROFILE_DEFAULT_PLATFORM = 'TikTok';
export const KOC_PROFILE_DEFAULT_LANGUAGE = 'vi';
export const KOC_PROFILE_DEFAULT_ASPECT_RATIO = '9:16';

/**
 * The eleven profile fields, without defaults. This is the single source for the validation rules;
 * both the create and the update schema are built from it, so a rule can never be tightened on one
 * side and left stale on the other.
 */
const kocChannelProfileRawShape = {
  profileName: z.string().trim().min(1).max(120),
  platform: z
    .string()
    .trim()
    .min(1)
    .max(40)
    .regex(/^[A-Za-z0-9][A-Za-z0-9 _-]*$/u, 'Invalid platform'),
  language: z
    .string()
    .trim()
    .min(2)
    .max(35)
    .regex(/^[a-z]{2}(-[A-Za-z0-9]{2,8})*$/u, 'Invalid language tag'),
  aspectRatio: z
    .string()
    .trim()
    .regex(/^[1-9][0-9]{0,2}:[1-9][0-9]{0,2}$/u, 'Invalid aspect ratio'),
  speakingVoice: trimmedText(300),
  targetAudience: trimmedText(300),
  channelTopics: profileStringList,
  tone: trimmedText(300),
  callToAction: trimmedText(300),
  brandRules: profileStringList,
  prohibitedClaims: profileStringList,
};

/**
 * Create accepts a partial payload and fills the documented defaults (D-055).
 */
export const kocChannelProfileFieldsSchema = z
  .object({
    profileName: kocChannelProfileRawShape.profileName,
    platform: kocChannelProfileRawShape.platform.default(KOC_PROFILE_DEFAULT_PLATFORM),
    language: kocChannelProfileRawShape.language.default(KOC_PROFILE_DEFAULT_LANGUAGE),
    aspectRatio: kocChannelProfileRawShape.aspectRatio.default(KOC_PROFILE_DEFAULT_ASPECT_RATIO),
    speakingVoice: kocChannelProfileRawShape.speakingVoice.default(''),
    targetAudience: kocChannelProfileRawShape.targetAudience.default(''),
    channelTopics: kocChannelProfileRawShape.channelTopics.default([]),
    tone: kocChannelProfileRawShape.tone.default(''),
    callToAction: kocChannelProfileRawShape.callToAction.default(''),
    brandRules: kocChannelProfileRawShape.brandRules.default([]),
    prohibitedClaims: kocChannelProfileRawShape.prohibitedClaims.default([]),
  })
  .strict();

export type KocChannelProfileFields = z.output<typeof kocChannelProfileFieldsSchema>;

export const createKocProfileSchema = z
  .object({ projectId: idSchema })
  .extend(kocChannelProfileFieldsSchema.shape)
  .strict();

/**
 * Update is a **full replacement**, so it requires all eleven fields and applies no defaults.
 *
 * Reusing the create shape here would have made a payload of `{ profileId, profileName }` succeed,
 * bump `revision`, and silently blank the other ten fields. `revision` exists so a later task can
 * bind an immutable profile snapshot to a job (D-056); an update that can erase most of a profile
 * while looking valid would make those snapshots untrustworthy. A partial-update operation, if it
 * is ever wanted, must be a separate explicitly designed operation.
 */
export const updateKocProfileSchema = z
  .object({ profileId: idSchema, expectedRevision: expectedRevisionSchema })
  .extend(kocChannelProfileRawShape)
  .strict();

/** A script may plan at most this many scenes, matching the bounded versioned importer. */
export const MAX_SCRIPT_SCENES = 100;

export const kocScriptSceneSchema = z
  .object({
    order: z.number().int().min(1),
    description: z.string().trim().min(1).max(500),
    durationSeconds: z.number().int().min(1).max(MAX_SCENE_DURATION_SECONDS),
  })
  .strict();

export type KocScriptScene = z.output<typeof kocScriptSceneSchema>;

/**
 * Scene order must be contiguous from 1 with no gaps and no duplicates. The compiler sorts by
 * `order` before hashing, so an ambiguous order would make the input hash ambiguous too (D-042).
 */
const kocScriptScenesSchema = z
  .array(kocScriptSceneSchema)
  .max(MAX_SCRIPT_SCENES)
  .superRefine((scenes, context) => {
    const orders = scenes.map((scene) => scene.order).sort((left, right) => left - right);
    for (const [index, order] of orders.entries()) {
      if (order !== index + 1) {
        context.addIssue({
          code: 'custom',
          message: `Scene order must be contiguous from 1 to ${String(scenes.length)}`,
        });
        return;
      }
    }
  });

/**
 * The script fields, without defaults — the single source for both create and update, exactly as
 * the channel profile does it (D-056).
 */
const kocScriptRawShape = {
  profileId: idSchema,
  title: z.string().trim().min(1).max(120),
  brief: z.string().trim().max(2000),
  /**
   * Opt-in burned-in subtitles. The deterministic fake runtime cannot burn anything, so a script
   * that asks for them preflights as `blocked` (D-064). It defaults to `false`, so no existing
   * script changes behaviour.
   */
  burnSubtitles: z.boolean(),
  scenes: kocScriptScenesSchema,
  referenceIds: z
    .array(idSchema)
    .max(10)
    .refine((items) => new Set(items).size === items.length, {
      message: 'Reference ids must be unique',
    }),
};

export const kocScriptFieldsSchema = z
  .object({
    profileId: kocScriptRawShape.profileId,
    title: kocScriptRawShape.title,
    brief: kocScriptRawShape.brief.default(''),
    burnSubtitles: kocScriptRawShape.burnSubtitles.default(false),
    scenes: kocScriptRawShape.scenes.default([]),
    referenceIds: kocScriptRawShape.referenceIds.default([]),
  })
  .strict();

export type KocScriptFields = z.output<typeof kocScriptFieldsSchema>;

export const createKocScriptSchema = z
  .object({ projectId: idSchema })
  .extend(kocScriptFieldsSchema.shape)
  .strict();

/** Update is a full replacement and applies no defaults. Same rule as the profile (D-056). */
export const updateKocScriptSchema = z
  .object({ scriptId: idSchema, expectedRevision: expectedRevisionSchema })
  .extend(kocScriptRawShape)
  .strict();

export const KOC_SCRIPT_TITLE_CONFLICT = 'KOC_SCRIPT_TITLE_CONFLICT';
export const KOC_REFERENCE_LABEL_CONFLICT = 'KOC_REFERENCE_LABEL_CONFLICT';
export const KOC_REFERENCE_IN_USE = 'KOC_REFERENCE_IN_USE';
export const KOC_REFERENCE_PROFILE_NOT_FOUND = 'KOC_REFERENCE_PROFILE_NOT_FOUND';
export const KOC_REFERENCE_NOT_IN_PROFILE = 'KOC_REFERENCE_NOT_IN_PROFILE';
export const KOC_REFERENCE_STORE_UNAVAILABLE = 'KOC_REFERENCE_STORE_UNAVAILABLE';
export const KOC_REFERENCE_ASSET_NOT_FOUND = 'KOC_REFERENCE_ASSET_NOT_FOUND';

/** A script may attach at most this many reference images. */
export const MAX_SCRIPT_REFERENCES = 10;

/**
 * The transport is JSON with a 1 MiB body cap, so reference bytes arrive base64 encoded and are
 * bounded well below it. A larger upload would need a separate binary endpoint (KI-091).
 */
/**
 * Reference bytes never live in SQLite. This narrow port lets the application hand them to the
 * managed asset store without importing it, keeping the layer boundary intact.
 */
export type ReferenceBytesStore = {
  putReferenceBytes(
    bytes: Uint8Array,
    mimeType: string,
    timestamp: string,
  ): Promise<{ sha256: string; sizeBytes: number; mimeType: string; createdAt: string }>;
  putExternalImageBytes?(
    bytes: Uint8Array,
    mimeType: string,
    timestamp: string,
  ): Promise<{
    assetId: string;
    sha256: string;
    sizeBytes: number;
    mimeType: string;
    internalRelativePath: string;
    createdAt: string;
  }>;
  putExternalMediaBytes?(
    bytes: Uint8Array,
    mimeType: string,
    timestamp: string,
  ): Promise<{
    assetId: string;
    sha256: string;
    sizeBytes: number;
    mimeType: string;
    internalRelativePath: string;
    createdAt: string;
  }>;
  readReferenceBytes?(sha256: string): Promise<Uint8Array>;
  readManagedAssetBytes?(internalRelativePath: string): Promise<Uint8Array>;
};

export type KocReferenceView = {
  id: string;
  contractVersion: 1;
  projectId: string;
  profileId: string;
  label: string;
  kind: string;
  assetSha256: string;
  mimeType: string;
  sizeBytes: number;
  orchestratorVisibility: string;
  notes: string;
  revision: number;
  archived?: boolean;
  createdAt: string;
  updatedAt: string;
};

export type KocReferenceFields = {
  profileId: string;
  label: string;
  kind: string;
  notes: string;
  orchestratorVisibility: string;
};

export type KocReferencesListOptions = {
  profileId?: string;
  projectId?: string;
  includeArchived?: boolean;
  limit?: number;
};

/**
 * `kind` and `orchestratorVisibility` are bounded strings rather than closed enums, following
 * D-055: closing a value set belongs to the capability registry, not to this task.
 */
const kocReferenceRawShape = {
  profileId: idSchema,
  label: z.string().trim().min(1).max(120),
  kind: z
    .string()
    .trim()
    .min(1)
    .max(40)
    .regex(/^[a-z][a-z0-9_]*$/u, 'Invalid reference kind'),
  notes: z.string().trim().max(1000),
  orchestratorVisibility: z.enum(['private', 'metadata_only']),
};

const kocReferenceCreateMetadataShape = {
  projectId: idSchema,
  profileId: kocReferenceRawShape.profileId,
  label: kocReferenceRawShape.label,
  kind: kocReferenceRawShape.kind.default('product'),
  notes: kocReferenceRawShape.notes.default(''),
  orchestratorVisibility: kocReferenceRawShape.orchestratorVisibility.default('private'),
};

export const createKocReferenceSchema = z
  .object({
    ...kocReferenceCreateMetadataShape,
    mimeType: z
      .string()
      .trim()
      .regex(/^image\/(png|jpeg|webp)$/u, 'Unsupported reference media type')
      .optional(),
    bytesBase64: z.string().min(1).max(MAX_REFERENCE_BASE64_LENGTH).optional(),
    /** Reuse an existing project-owned managed asset without copying its media bytes. */
    assetId: idSchema.optional(),
  })
  .strict()
  .superRefine((value, context) => {
    if (value.assetId !== undefined) {
      if (value.mimeType !== undefined || value.bytesBase64 !== undefined)
        context.addIssue({
          code: 'custom',
          path: ['assetId'],
          message: 'Choose either an existing asset or uploaded bytes',
        });
      return;
    }
    if (value.mimeType === undefined)
      context.addIssue({ code: 'custom', path: ['mimeType'], message: 'Required' });
    if (value.bytesBase64 === undefined)
      context.addIssue({ code: 'custom', path: ['bytesBase64'], message: 'Required' });
  });

/**
 * Update is a full replacement of the metadata; bytes are immutable once stored.
 *
 * A reference carries the precondition for the same reason a profile and a script do, and for one
 * more: its `revision` is part of the preflight reference fingerprint (D-061), so it already
 * participates in the identity of an execution snapshot. Leaving it as the one editable snapshot
 * input without a precondition would keep the lost-update defect alive on that input alone.
 */
export const updateKocReferenceSchema = z
  .object({ referenceId: idSchema, expectedRevision: expectedRevisionSchema })
  .extend(kocReferenceRawShape)
  .strict();

export const archiveKocReferenceSchema = z
  .object({
    referenceId: idSchema,
    expectedRevision: expectedRevisionSchema,
    archived: z.boolean(),
  })
  .strict();

export const KOC_SCRIPT_PROFILE_NOT_FOUND = 'KOC_SCRIPT_PROFILE_NOT_FOUND';

export type KocScriptView = {
  id: string;
  contractVersion: 1;
  projectId: string;
  profileId: string;
  title: string;
  brief: string;
  burnSubtitles: boolean;
  scenes: KocScriptScene[];
  referenceIds: string[];
  revision: number;
  createdAt: string;
  updatedAt: string;
};

/**
 * One row per enqueue. The compiled workflow belongs to the job that ran it, not to the script:
 * a script may be enqueued many times, and each execution keeps its own immutable snapshot.
 */
export type JobScriptBindingView = {
  contractVersion: 1;
  jobId: string;
  scriptId: string;
  workflow: KocWorkflow;
  profileRevision: number;
  referenceIds: string[];
  /**
   * `null` means exactly one thing: this binding was written before migration `006` introduced the
   * preflight gate. No code path can produce a `null` afterwards — `kocScriptsEnqueue` refuses
   * without a valid report id — so it is a historical marker, not a "not yet written" sentinel.
   */
  preflightReportId: string | null;
  createdAt: string;
};

export type ScriptEnqueueBinding = {
  scriptId: string;
  workflow: KocWorkflow;
  profileRevision: number;
  referenceIds: string[];
  preflightReportId: string;
  /**
   * What the preflight gate observed when it allowed this enqueue. The persistence layer
   * re-checks these **inside** the job transaction and aborts with `PREFLIGHT_STALE` if anything
   * moved (D-066). The application-layer check stays for a clear early error, but it is no longer
   * the only thing deciding.
   */
  expectation: {
    scriptRevision: number;
    profileRevision: number;
    referenceFingerprint: string;
  };
};

export type KocScriptsListOptions = { projectId?: string; limit?: number };

export const boundedLimitSchema = z.number().int().min(1).max(100);
export const kocReferencesListOptionsSchema = z
  .object({
    profileId: idSchema.optional(),
    projectId: idSchema.optional(),
    includeArchived: z.boolean().default(false),
    limit: boundedLimitSchema.default(50),
  })
  .strict();
export const kocScriptsListOptionsSchema = z
  .object({ projectId: idSchema.optional(), limit: boundedLimitSchema.default(50) })
  .strict();
export const kocProfilesListOptionsSchema = z
  .object({ projectId: idSchema.optional(), limit: boundedLimitSchema.default(50) })
  .strict();
export type KocProfilesListOptions = { projectId?: string; limit?: number };
export const jobsListOptionsSchema = z
  .object({ projectId: idSchema.optional(), limit: boundedLimitSchema.default(50) })
  .strict();
export const jobEventsOptionsSchema = z.object({ limit: boundedLimitSchema.default(100) }).strict();
export const runsListOptionsSchema = z.object({ limit: boundedLimitSchema.default(50) }).strict();

export * from './revisions';

export * from './execution';

export * from './idempotency';

export * from './client-request';

/**
 * The client request identity as a schema. Its own shape rather than `idSchema`: this id is minted
 * by a client, not allocated by the store, and the transport must be able to tell the two apart.
 */
export const clientRequestIdSchema = z
  .string()
  .regex(CLIENT_REQUEST_ID_PATTERN, 'Invalid client request identity');

export * from './locators';

export * from './preflight';

export type PreflightListOptions = { limit?: number };
export const preflightListOptionsSchema = z
  .object({ limit: boundedLimitSchema.default(50) })
  .strict();

export * from './approvals';

export * from './presence';

/**
 * A `request_ledger.idempotency_key`, which is not an `idSchema` identifier.
 *
 * It is derived as `req:${jobId}:${scope}` (D-071) and therefore contains colons, so validating it
 * with `idSchema` would reject every real key. Bounded and character-restricted rather than free
 * text, because it arrives from a client and is used as a lookup key.
 */
export const idempotencyKeySchema = z
  .string()
  .min(5)
  .max(200)
  .regex(/^req:[a-z][a-z0-9_]{2,63}:[A-Za-z0-9_-]{1,100}$/u, 'Invalid idempotency key');

/**
 * A spent presence proof: the identifier the Studio was given, and the code it was not.
 *
 * The code's shape is checked but its value is never logged, never persisted, and never returned.
 * Only its SHA-256 with the proof id ever reaches a durable row.
 */
const presenceCodeSchema = z
  .string()
  .trim()
  .min(HUMAN_PRESENCE_CODE_LENGTH)
  .max(2 * HUMAN_PRESENCE_CODE_LENGTH);

export const presenceProofSubmissionSchema = z
  .object({ proofId: idSchema, code: presenceCodeSchema })
  .strict();

/**
 * Requesting a proof. Deliberately carries no content: the snapshot the proof binds to is read from
 * durable state by the issuer, so a caller cannot describe the content it wants to be judged on.
 */
export const presenceChallengeCreateSchema = z
  .object({
    purpose: z.enum(presenceProofPurposes),
    subjectId: z.string().min(3).max(200),
    subjectRevision: z.number().int().min(FIRST_REVISION),
    decision: z.enum(presenceDecisions),
  })
  .strict();

export const reconciliationsListOptionsSchema = z
  .object({ limit: boundedLimitSchema.default(50) })
  .strict();

export const reconciliationsGetSchema = z.object({ idempotencyKey: idempotencyKeySchema }).strict();

const generationBatchCountSchema = z
  .number()
  .int()
  .refine(
    (value): value is GenerationBatchCount =>
      (generationBatchCounts as readonly number[]).includes(value),
    'Unsupported generation batch count',
  );

/**
 * The transport half of the media-typed settings union (M06-1c §1c).
 *
 * Both branches are `.strict()`, so an image request carrying `duration` or `resolution` is refused
 * by the schema and named by `issues[0].path` rather than being tolerated and passed on. That
 * refusal is the point: the type stops a local caller writing one, and this stops a remote one.
 */
export const generationSettingsSchema = z.discriminatedUnion('mediaType', [
  z
    .object({
      mediaType: z.literal('image'),
      model: z.string().trim().min(1).max(120),
      aspectRatio: z.enum(generationAspectRatios),
      batchCount: generationBatchCountSchema,
    })
    .strict(),
  z
    .object({
      mediaType: z.literal('video'),
      model: z.string().trim().min(1).max(120),
      aspectRatio: z.enum(generationAspectRatios),
      resolution: z.enum(generationResolutions),
      duration: z.enum(generationDurations),
      batchCount: generationBatchCountSchema,
      videoMode: z.enum(['Frames', 'Ingredients']).optional(),
    })
    .strict(),
]);

export const studioGenerationPreflightSchema: z.ZodType<StudioGenerationPreflightInput> = z
  .object({
    projectId: idSchema,
    providerId: idSchema,
    request: generationSettingsSchema,
    authorizedBudget: z.number().int().nonnegative().max(1_000_000),
  })
  .strict();

export const generationIntentSchema = z
  .object({
    prompt: z.string().trim().min(1).max(4000),
    settings: generationSettingsSchema,
    references: z
      .array(
        z.discriminatedUnion('kind', [
          z
            .object({
              kind: z.literal('local_managed_asset'),
              referenceId: idSchema,
              referenceRevision: z.number().int().min(1),
              sha256: z.string().regex(/^[0-9a-f]{64}$/u),
              mediaType: z.enum(['image', 'video']),
              role: z.literal('reference'),
            })
            .strict(),
          z
            .object({
              kind: z.literal('provider_asset'),
              providerAssetId: z.string().trim().min(1).max(500),
              mediaType: z.enum(['image', 'video']),
              role: z.literal('reference'),
            })
            .strict(),
          z
            .object({
              kind: z.literal('managed_asset'),
              assetId: idSchema,
              sha256: z.string().regex(/^[0-9a-f]{64}$/u),
              mediaType: z.enum(['image', 'video']),
              role: z.literal('reference'),
            })
            .strict(),
        ]),
      )
      .max(MAX_SCRIPT_REFERENCES)
      .default([]),
    outputDelivery: z.enum(generationOutputDeliveries).default('provider_original'),
    authorizedCreditBudget: z.number().int().min(0).max(100_000).default(0),
  })
  .strict();

/**
 * Recording a human conclusion about an `uncertain` ledger row.
 *
 * `expectedRevision` is the same optimistic precondition every content write carries, and
 * `presence` is optional here for exactly the reason it is optional on `approvalDecideSchema`.
 */
export const reconciliationsRecordSchema = z
  .object({
    idempotencyKey: idempotencyKeySchema,
    expectedRevision: expectedRevisionSchema,
    outcome: z.enum(reconciliationOutcomes),
    note: z.string().trim().max(1000).default(''),
    presence: presenceProofSubmissionSchema.optional(),
  })
  .strict();

/**
 * The approval summary schema is closed and numeric. Anything that is not an identifier, a count, a
 * verdict, or an estimate is rejected outright rather than stripped, because a caller that tried to
 * attach prose to an approval summary has misunderstood what the record is for.
 */
export const approvalSummarySchema = z
  .object({
    scriptRevision: z.number().int().min(1),
    profileRevision: z.number().int().min(1),
    sceneCount: z.number().int().min(0),
    referenceCount: z.number().int().min(0),
    capabilityCount: z.number().int().min(0),
    estimatedCredits: z.number().int().min(0),
    preflightVerdict: z.enum(['ready', 'blocked']),
    preflightReportId: idSchema,
    generationIntentDigest: z
      .string()
      .regex(/^[0-9a-f]{64}$/u)
      .nullable()
      .default(null),
    requestedModel: z.string().trim().min(1).max(120).nullable().default(null),
    requestedAspectRatio: z.enum(generationAspectRatios).nullable().default(null),
    requestedResolution: z.enum(generationResolutions).nullable().default(null),
    requestedDuration: z.enum(generationDurations).nullable().default(null),
    requestedBatchCount: z.number().int().min(1).max(4).nullable().default(null),
    requestedOutputDelivery: z.enum(generationOutputDeliveries).nullable().default(null),
    authorizedCreditBudget: z.number().int().min(0).max(100_000).nullable().default(null),
    /** Snapshotted by the application from the durable Studio project link. */
    providerProjectId: z.string().trim().min(1).max(200).nullable().default(null),
    /** Optimistic revision of the durable Studio project link used for this approval. */
    providerLinkRevision: z.number().int().min(1).nullable().default(null),
    /**
     * How many provider attempts this one authorisation covers, and the budget above covers all of
     * them together.
     *
     * `1` — the default and the meaning of every authorisation written before this existed — is "one
     * Create, ever". A higher number authorises the §3a retry: a batch whose candidates **all**
     * failed explicitly may be submitted again, up to this many attempts in total, and only while
     * the remaining budget still covers the next quote read from the provider.
     *
     * It lives on the approval rather than in the generation intent because it is a property of what
     * a person authorised, not of what is being generated: the same prompt and settings may be
     * approved once for one attempt and another time for three. That also keeps the immutable intent
     * digest exactly what it was.
     */
    authorizedMaxAttempts: z.number().int().min(1).max(5).nullable().default(null),
    requestedVideoMode: z.enum(['Frames', 'Ingredients']).optional(),
    preparation: z
      .object({
        version: z.literal(1),
        id: idSchema,
        digest: z.string().regex(/^[0-9a-f]{64}$/u),
        exactQuote: z.number().int().min(0).max(100_000),
        expiresAt: z.string().datetime({ precision: 3 }),
      })
      .strict()
      .optional(),
  })
  .strict();

export const approvalPrepareSchema = z
  .object({
    scriptId: idSchema,
    jobId: idSchema.nullable().default(null),
    kind: z
      .string()
      .trim()
      .min(1)
      .max(40)
      .regex(/^[a-z][a-z0-9_]*$/u, 'Invalid approval kind'),
    summary: approvalSummarySchema,
    generationIntent: generationIntentSchema.optional(),
    preparation: z
      .object({ id: idSchema, digest: z.string().regex(/^[0-9a-f]{64}$/u) })
      .strict()
      .optional(),
  })
  .strict();

/**
 * `expectedRevision` makes a decision idempotent against the revision it was shown. A second
 * submission of the same decision carries a revision that no longer matches and is refused with
 * `APPROVAL_REVISION_CONFLICT` rather than appending a second ledger row.
 */
/**
 * How a consequential decision proves a person is present (M06-1c §6).
 *
 * Two shapes, discriminated, and neither is "nothing". A caller either spends a code it was handed
 * out of band, or names a session a person already unlocked on this exact runtime instance. When
 * the switch is off, the field is simply absent and the application records that the policy — not
 * the caller — is what made presence unnecessary.
 */
export const presenceSessionReferenceSchema = z.object({ sessionId: idSchema }).strict();
export const presenceAuthorizationSchema = z.union([
  presenceProofSubmissionSchema,
  presenceSessionReferenceSchema,
]);

/** Opening a session. The proof was minted for the runtime instance; the code arrives out of band. */
export const presenceSessionOpenSchema = z
  .object({ proofId: idSchema, code: presenceCodeSchema })
  .strict();

/** Ending one — Khoá lại. Naming the session so a stale tab cannot lock a newer one. */
export const presenceSessionEndSchema = z.object({ sessionId: idSchema }).strict();

/**
 * Flipping the switch.
 *
 * `expectedRevision` is required for the same reason every other update in this system requires
 * one: a person deciding to lower a gate must be deciding about the gate they were shown. The
 * session id is required in both directions — turning presence off needs an unlocked session by the
 * Product Owner's decision, and turning it back on is refused without one too, so the switch is not
 * a control anybody who can reach the page may toggle.
 */
export const presencePolicySetSchema = z
  .object({
    presenceRequired: z.boolean(),
    expectedRevision: z.number().int().min(FIRST_REVISION),
    sessionId: idSchema,
    sessionTtlSeconds: z
      .number()
      .int()
      .min(PRESENCE_SESSION_MINIMUM_TTL_SECONDS)
      .max(PRESENCE_SESSION_MAXIMUM_TTL_SECONDS)
      .optional(),
  })
  .strict();

export const approvalDecideSchema = z
  .object({
    requestId: idSchema,
    expectedRevision: z.number().int().min(1),
    decision: z.enum(approvalDecisions),
    note: z.string().trim().max(1000).default(''),
    /**
     * Optional **in the schema only**, and required by the verifier.
     *
     * A required field here would collapse "you sent no presence proof" into the generic
     * `INVALID_INPUT` every malformed body produces, and the whole point of the KI-105 refusal is
     * that it has its own stable code a caller and a test can name. So the shape is optional and
     * `HumanDecisionApplication` refuses a missing proof with `HUMAN_PRESENCE_PROOF_REQUIRED`.
     */
    presence: presenceAuthorizationSchema.optional(),
  })
  .strict();

export const approvalsListOptionsSchema = z
  .object({ state: z.enum(approvalStates).optional(), limit: boundedLimitSchema.default(50) })
  .strict();

export const approvalsGetSchema = z.object({ requestId: idSchema }).strict();

export * from './live-execution';
export * from './batch-candidates';
export * from './system-settings';
export * from './media-tooling';
export * from './studio';
export * from './studio-lifecycle';
export * from './studio-job-center';

/**
 * Creating the one live job (M04A, D-087).
 *
 * There is deliberately no execution-class field and no provider field. The class is written by the
 * service this schema belongs to, as a literal; letting a caller name it would recreate exactly the
 * runtime flag D-087 forbids, one layer further out. What the caller supplies is which script and
 * which approval, plus the same client request identity every other job-creation path requires
 * (KI-107) — so a double-click on the live button is one job, not two charges.
 */
/**
 * Releasing one live authorization. It names a job and nothing else.
 *
 * Deliberately minimal: there is no reason, no override, no force, and no evidence field. Every
 * fact the decision turns on is read from the durable record inside the transaction, so nothing a
 * caller could assert can widen what a release is permitted to do (D-107).
 */
export const liveAuthorizationReleaseSchema = z.object({ jobId: idSchema }).strict();

export const liveJobsEnqueueSchema = z
  .object({
    scriptId: idSchema,
    approvalRequestId: idSchema,
    clientRequestId: clientRequestIdSchema,
    intent: generationIntentSchema,
    preparation: z
      .object({ id: idSchema, digest: z.string().regex(/^[0-9a-f]{64}$/u) })
      .strict()
      .optional(),
    studioTarget: z
      .discriminatedUnion('kind', [
        z
          .object({
            kind: z.enum(['storyboard', 'content_result']),
            projectId: idSchema,
            contentId: idSchema,
            sceneOrder: z.number().int().min(1).max(100),
            /*
             * M06-2c1. The shot this generation is for, and the content revision its request was
             * built from (design §1.4.2; M06-2a review L1). Declared **last** and optional: the
             * parsed key order is what `JSON.stringify` writes into the request digest, so a target
             * without them serializes byte for byte as it always did. Absent means the scene's
             * primary or implicit shot, resolved by its flag inside the enqueue transaction.
             */
            shotId: idSchema.optional(),
            expectedShotContentRevision: z.number().int().min(1).optional(),
          })
          .strict(),
        z
          .object({
            kind: z.literal('character_look'),
            projectId: idSchema,
            characterId: idSchema,
          })
          .strict(),
        z.object({ kind: z.literal('library'), projectId: idSchema }).strict(),
      ])
      .optional(),
    /**
     * The job this one retries, and the snapshot its card displayed (M06-1k §5).
     *
     * Both or neither. The digest is what makes "the Retry click is the confirmation" true: the
     * service recomputes the canonical snapshot from current durable state and refuses when it
     * differs, so the person cannot confirm A and have B run. Neither field weakens a gate — the
     * approval, the presence proof, the preflight and the reservation are all still required, and
     * the lineage binds nothing.
     */
    retry: z
      .object({ ofJobId: idSchema, snapshotDigest: z.string().length(64) })
      .strict()
      .optional(),
  })
  .strict();

export const liveJobsGetSchema = z.object({ jobId: idSchema }).strict();

export const studioGenerationDraftKeySchema = z
  .object({
    contentId: idSchema,
    sceneOrder: z.number().int().min(1).max(100),
    targetKind: z.enum(['storyboard', 'content_result']),
    // M06-2b. Declared last and optional: a key without it is the scene's primary or implicit shot.
    shotId: idSchema.optional(),
  })
  .strict();
export const studioGenerationDraftSaveSchema = studioGenerationDraftKeySchema
  .extend({
    expectedRevision: z.number().int().nonnegative(),
    configuration: z
      .object({
        providerId: z.string().max(128),
        model: z.string().max(256),
        aspect: z.string().max(32),
        resolution: z.string().max(32),
        duration: z.string().max(32),
        videoMode: z.enum(['Frames', 'Ingredients']).optional(),
        batchCount: z.number().int().min(1).max(100),
        budget: z.number().int().nonnegative(),
        productionEstimate: z.int().positive().max(100_000).optional(),
        promptOverride: z.string().max(16000).nullable(),
        promptSource: promptSourceSchema.optional(),
        pickedReferenceKeys: z.array(z.string().max(256)).max(100),
        detachedKeys: z.array(z.string().max(256)).max(100),
        referenceSlots: z
          .array(
            z
              .object({
                role: z.enum(['character', 'location', 'product', 'style', 'video', 'other']),
                key: z.string().min(1).max(256),
                note: z.string().max(200).optional(),
              })
              .strict(),
          )
          .max(100)
          .optional(),
      })
      .strict(),
  })
  .strict();

/* ------------------------------------------------------------------------------------------------
 * M06-2a scene shots: the four Studio loopback routes (design §1.4.3). Browser ↔ control plane only;
 * no MCP tool takes or returns a shot.
 * ---------------------------------------------------------------------------------------------- */

const shotTextSchema = z.string().max(4_000);
const studioShotSceneKeySchema = {
  contentId: idSchema,
  sceneOrder: z.number().int().min(1).max(100),
};

export const studioShotFieldsSchema = z
  .object({
    visualDescription: shotTextSchema.refine((value) => value.trim().length > 0, {
      message: 'A shot needs a visual description',
    }),
    durationSeconds: z
      .number()
      .int()
      .min(1)
      .max(24 * 60 * 60),
    camera: shotTextSchema,
    dialogue: shotTextSchema,
    voiceOver: shotTextSchema,
    onScreenText: shotTextSchema,
    storyboardPrompt: shotTextSchema,
    generationNotes: shotTextSchema,
  })
  .strict();

/** A new shot names no `shotId` and no revision; an edit names both. */
export const studioShotSaveSchema = z.union([
  z.object({ ...studioShotSceneKeySchema, fields: studioShotFieldsSchema }).strict(),
  z
    .object({
      ...studioShotSceneKeySchema,
      shotId: idSchema,
      expectedRevision: z.number().int().min(1),
      fields: studioShotFieldsSchema,
    })
    .strict(),
]);

export const studioShotReorderSchema = z
  .object({
    ...studioShotSceneKeySchema,
    shotIds: z.array(idSchema).min(1).max(MAX_SHOTS_PER_SCENE),
  })
  .strict();

export const studioShotRemoveSchema = z
  .object({
    ...studioShotSceneKeySchema,
    shotId: idSchema,
    expectedRevision: z.number().int().min(1),
  })
  .strict();

export const studioShotRestoreSchema = studioShotRemoveSchema;

/**
 * An implicit shot's save (M06-2b). Its visual description and duration are the M05 script scene's,
 * so they keep that scene's bounds: the description is at most 500 characters.
 */
export const studioImplicitShotSaveSchema = z
  .object({
    ...studioShotSceneKeySchema,
    expectedScriptRevision: z.number().int().min(1),
    fields: studioShotFieldsSchema.extend({
      visualDescription: kocScriptSceneSchema.shape.description,
      durationSeconds: kocScriptSceneSchema.shape.durationSeconds,
    }),
  })
  .strict();

export const studioUiEvidenceSchema = z
  .object({
    projectId: idSchema,
    contentId: idSchema,
    phase: z.enum([
      'moving_set_departure',
      'result_refresh_requested',
      'results_request_sent',
      'results_request_failed',
      'results_response_received',
      'state_update_requested',
      'state_update_applied',
      'projection_contains_result',
    ]),
    jobId: idSchema.optional(),
    sceneOrder: z.number().int().min(1).max(100).optional(),
    resultCount: z.number().int().nonnegative().max(400),
    resultIds: z.array(idSchema).max(100),
    jobIds: z.array(idSchema).max(100),
  })
  .strict();
export type StudioUiEvidenceInput = z.infer<typeof studioUiEvidenceSchema>;

export * from './generation-preparation';
import { createPreparationSchemas } from './generation-preparation-schema';
export const {
  generationPreparationRequestSchema,
  generationPreparationGetSchema,
  generationPreparationCancelSchema,
  generationPreparationViewSchema,
  preparedSnapshotSchema,
  verifiedReferenceReceiptSchema,
  frozenPreparationRequestSchema,
  referenceUploadIntentSchema,
} = createPreparationSchemas(idSchema, clientRequestIdSchema, generationIntentSchema);
