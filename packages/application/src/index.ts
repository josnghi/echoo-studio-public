import { z } from 'zod';
import type { AiQcSourceKey, AiQcTakeFacts } from '../../contracts/src/studio-ai-qc';
import type { ResultRecoveryPort } from '../../contracts/src/result-recovery';
import { normalizePromptLineBreaks } from '../../domain/src/prompt-line-breaks';
import { prepareCurrentShotPrompt } from './current-shot-prompt';
import type {
  PromptAssistPreset,
  PromptBatchRequest,
  StudioPromptAssistRequest,
} from '../../contracts/src/studio-prompt-assist';
import type { PromptPackageV1 } from '../../contracts/src/prompt-package';
import type { PromptSource } from '../../contracts/src/prompt-source';
import {
  directorShotProposal,
  directorShotProposalSchema,
  type DirectorShotProposalView,
  type ShotRepairContextPort,
} from './director-shot-proposal-service';
import { isFilmRenderSpec } from '../../contracts/src/editor-render';
import { StudioEditorService } from './studio-editor';
import type { AiDraftCutService } from './ai-draft-cut';
import type { GenerationPreparationApplication } from './generation-preparation-service';
import {
  PREPARATION_BINDING_INVALID,
  PREPARATION_UNAVAILABLE,
  PreparationError,
  type PreparationBinding,
  type PreparedSnapshot,
} from '../../contracts/src/generation-preparation';
import type { GenerationIntent } from '../../contracts/src/live-execution';
import type { StudioRenderService } from './studio-render';
import {
  strongAssetEtag,
  type ManagedAssetFilePort,
  type ManagedAssetOpenResult,
} from './media-delivery';
export {
  planByteRange,
  strongAssetEtag,
  type ByteRangePlan,
  type ManagedAssetDelivery,
  type ManagedAssetFilePort,
  type ManagedAssetOpenResult,
} from './media-delivery';
import {
  EditorError,
  editorLibraryInputSchema,
  editorRootCommandSchema,
  type EditorCreationResult,
  type EditorRecord,
  type EditorCommandResult,
  type EditorLibraryView,
} from '../../contracts/src/studio-editor';
import {
  studioProjectLibraryRenameSchema,
  studioProjectLibraryAutoNameSchema,
  type StudioLibraryRenameResult,
  type StudioLibraryAutoNameResult,
} from '../../contracts/src/library-naming';
import {
  studioGenerationDraftKeySchema,
  studioGenerationDraftSaveSchema,
  studioUiEvidenceSchema,
} from '../../contracts/src/index';
import { createHash, randomUUID } from 'node:crypto';
import { LiveExecutionAccountingService } from './live-exposure';
import {
  type ApplicationPersistencePort,
  type AssetView,
  enqueueFakeJobSchema,
  type JobView,
  type JobEventView,
  type JobEventsOptions,
  jobsListOptionsSchema,
  type JobsListOptions,
  kocWorkflowSchema,
  type ProjectView,
  type RunView,
  type RunsListOptions,
  jobEventsOptionsSchema,
  runsListOptionsSchema,
  type KocWorkflow,
  createKocProfileSchema,
  kocChannelProfileFieldsSchema,
  updateKocProfileSchema,
  kocProfilesListOptionsSchema,
  type KocChannelProfileView,
  type KocProfilesListOptions,
  KOC_PROFILE_NAME_CONFLICT,
  KOC_PROFILE_REVISION_CONFLICT,
  KOC_SCRIPT_REVISION_CONFLICT,
  KOC_REFERENCE_REVISION_CONFLICT,
  REVISION_CONFLICT_MESSAGE,
  type RevisionConflictCode,
  PersistenceConflictError,
  createKocScriptSchema,
  updateKocScriptSchema,
  kocScriptsListOptionsSchema,
  type KocScriptView,
  type KocScriptsListOptions,
  KOC_SCRIPT_TITLE_CONFLICT,
  KOC_SCRIPT_PROFILE_NOT_FOUND,
  type JobScriptBindingView,
  type ScriptEnqueueBinding,
  type ClientRequestIdentity,
  type ClientRequestOperation,
  type PersistenceExecutionPlan,
  CLIENT_REQUEST_DIGEST_MISMATCH,
  isClientRequestId,
  createKocReferenceSchema,
  updateKocReferenceSchema,
  archiveKocReferenceSchema,
  kocReferencesListOptionsSchema,
  type KocReferenceView,
  type KocReferencesListOptions,
  type ReferenceBytesStore,
  KOC_REFERENCE_IN_USE,
  KOC_REFERENCE_LABEL_CONFLICT,
  KOC_REFERENCE_PROFILE_NOT_FOUND,
  KOC_REFERENCE_NOT_IN_PROFILE,
  KOC_REFERENCE_STORE_UNAVAILABLE,
  KOC_REFERENCE_ASSET_NOT_FOUND,
  evaluatePreflight,
  requiredCapabilitiesFor,
  CAPABILITY_REGISTRY_VERSION,
  preflightListOptionsSchema,
  referenceFingerprint,
  LIVE_PROVIDER_CAPABILITY_ID,
  evaluateLiveAuthorizationRelease,
  projectStudioJob,
  evaluateStudioRetry,
  canonicalStudioRetrySnapshot,
  studioRetryShotState,
  type StudioRetryShotState,
  STUDIO_RETRY_SNAPSHOT_MOVED,
  STUDIO_RETRY_PREDECESSOR_INVALID,
  STUDIO_JOB_CENTER_JOB_LIMIT,
  type StudioJobCenterView,
  type StudioRetryPlanView,
  type GenerationReferenceIntent,
  type PreflightListOptions,
  type PreflightReportView,
  type ReferenceFingerprintEntry,
  DETERMINISTIC_FAKE,
  isInCurrentProviderSlice,
  liveAuthorizationReleaseSchema,
  liveJobsEnqueueSchema,
  LIVE_REFERENCE_IDENTITY_NOT_DURABLE,
  LIVE_REFERENCE_CAPABILITY_UNAVAILABLE,
  providerAssetIdentityDurability,
  LIVE_APPROVAL_ALREADY_SPENT,
  LIVE_APPROVAL_REQUIRED,
  LIVE_APPROVAL_SNAPSHOT_MISMATCH,
  LIVE_CAPABILITY_OUT_OF_SLICE,
  LIVE_GENERATIONS_PER_JOB,
  LIVE_GOOGLE_FLOW,
  LIVE_ORIGIN_FORBIDDEN,
  LIVE_PRESENCE_PROOF_REQUIRED,
  LIVE_PROVIDER,
  LIVE_SURFACE,
  LIVE_TARGET_SUBMIT,
  mayOriginateLiveAction,
  canonicalGenerationIntent,
  videoGenerationSettings,
  type JobOrigin,
  type LiveAuthorizationReleaseView,
  type LiveJobAuthorizationView,
  type LiveSliceStatusView,
  APPROVAL_PENDING_STATE,
  PREFLIGHT_BLOCKED,
  PREFLIGHT_REQUIRED,
  PREFLIGHT_STALE,
  approvalDecideSchema,
  approvalPrepareSchema,
  approvalsGetSchema,
  approvalsListOptionsSchema,
  decisionTargetState,
  APPROVAL_LOCAL_USER_PRINCIPAL,
  APPROVAL_NOT_FOUND,
  APPROVAL_NOT_PENDING,
  APPROVAL_REQUEST_TTL_MILLISECONDS,
  APPROVAL_REVISION_CONFLICT,
  type ApprovalRequestDetailView,
  type ApprovalRequestView,
  type ApprovalsListOptions,
  HUMAN_PRESENCE_CHANNEL_UNAVAILABLE,
  HUMAN_PRESENCE_PROOF_ALREADY_CONSUMED,
  HUMAN_PRESENCE_PROOF_REQUIRED,
  PRESENCE_NO_CODE_ISSUED_CHANNEL,
  PRESENCE_POLICY_SESSION_REQUIRED,
  PRESENCE_SESSION_EXPIRED,
  PRESENCE_SESSION_NOT_OPEN,
  PRESENCE_SESSION_REQUIRED,
  PRESENCE_SESSION_RUNTIME_MISMATCH,
  presencePolicySetSchema,
  presenceSessionEndSchema,
  presenceSessionOpenSchema,
  presenceSessionRemaining,
  HUMAN_PRESENCE_PROOF_TTL_MILLISECONDS,
  HUMAN_PRESENCE_SUBJECT_CHANGED,
  presenceChallengeCreateSchema,
  presenceDecisionsFor,
  presenceSubjectIdentity,
  RECONCILIATION_LOCAL_USER_PRINCIPAL,
  RECONCILIATION_NOT_FOUND,
  RECONCILIATION_NOT_UNCERTAIN,
  RECONCILIATION_REVISION_CONFLICT,
  reconciliationsGetSchema,
  reconciliationsListOptionsSchema,
  reconciliationsRecordSchema,
  type ApprovalPresenceSubject,
  type HumanPresenceChallengeView,
  type HumanPresenceChannel,
  type HumanPresenceProofSubmission,
  type PresenceDecision,
  type PresenceProofPurpose,
  type PresenceAuthorizationMode,
  type PresencePolicyView,
  type PresenceSessionSubject,
  type PresenceSessionView,
  type PresenceStateView,
  type PresenceSubject,
  type ReconciliationPresenceSubject,
  type ReconciliationsListOptions,
  type UncertainRequestDetailView,
  type UncertainRequestView,
  externalManagedAssetImportSchema,
  studioCharacterLookAddSchema,
  studioContentCreateSchema,
  studioContentGenerationLinkSchema,
  studioGenerationPreflightSchema,
  studioProjectCreateSchema,
  studioWorkspaceCreateSchema,
  studioCharacterCreateSchema,
  studioWorkspaceContentCreateSchema,
  studioSceneCharactersSetSchema,
  studioProjectLibraryLinkSchema,
  studioProjectLibraryUploadSchema,
  studioProjectProviderLinkSetSchema,
  studioPlanImportSchema,
  studioSceneFrameChooseSchema,
  studioSceneReferenceRequirementResolveSchema,
  studioProjectLibraryRemoveSchema,
  studioCharacterLookRemoveSchema,
  type StudioProjectLibraryRemoveResult,
  type StudioCharacterLookRemoveResult,
  studioScriptImportSchema,
  studioShotRemoveSchema,
  studioShotReorderSchema,
  studioShotRestoreSchema,
  studioShotSaveSchema,
  studioImplicitShotSaveSchema,
  type StudioShotWriteResult,
  type StudioImplicitShotWriteResult,
  type ExternalAssetImportView,
  type ExternalManagedAssetView,
  type ProviderCapabilityView,
  type GenerationPreflightView,
  type GenerationCapabilityRequest,
  providerCapabilityMatch,
  providerDurationValues,
  evaluateProviderGenerationGate,
  providerReferenceCapabilityMatch,
  projectLibraryImportLimitBytes,
  studioMediaTypeFromMime,
  type ProviderReadiness,
  type StudioProjectView,
  type ProjectProviderLinkView,
  EXTERNAL_ASSET_MEDIA_INVALID,
  PROJECT_PROVIDER_LINK_REVISION_CONFLICT,
  type StudioGenerationResultView,
  type StudioGenerationDraft,
  type StudioCharacterView,
  type StudioContentGenerationLinkView,
  type StudioContentView,
  type StudioSceneResultView,
  type StudioProjectLibraryAssetView,
  type StudioPlanImportResult,
  type StudioScriptImportResult,
  STUDIO_CHARACTER_NOT_FOUND,
  STUDIO_UPLOAD_PROVENANCE,
  STUDIO_CONTENT_NOT_FOUND,
  STUDIO_CONTENT_TITLE_CONFLICT,
  STUDIO_PLAN_IMPORT_INVALID,
  STUDIO_PROJECT_INCOMPLETE,
  STUDIO_SHOT_TARGET_CONFLICT,
} from '../../contracts/src/index';
import {
  freeEstimate,
  isTerminalState,
  providerCreditEstimate,
  type SafeError,
} from '../../domain/src/index';
import { correlationId as newCorrelationId } from '../../observability/src/index';
import { validateWorkflow, type WorkflowValidationResult } from '../../workflow/src/index';
import {
  newPresenceCode,
  newPresenceNonce,
  presenceCodeHash,
  presenceSnapshotDigest,
  verifyPresenceProof,
} from './presence';
import {
  durationCompatibility,
  parseStudioPlanImport,
  parseStudioScriptImport,
  StudioScriptImportValidationError,
} from './studio-script-import';
import {
  DIRECTOR_PREVIEW_LIBRARY_CAP,
  studioDirectorPreviewSchema,
  type DirectorPreviewView,
} from '../../contracts/src/director-preview';
import { directorPreview } from './director-preview-service';
import { directorSourceRead, type DirectorSourcePersistencePort } from './director-source-service';
import {
  TechnicalQcRequestService,
  TechnicalQcError,
  type TechnicalQcRuntimePort,
  type TechnicalQcReadPort,
  type TechnicalQcView,
} from './technical-qc-request-service';
import { WorkflowRuntimeError, type WorkflowRunView } from '../../contracts/src/workflow-runtime';
import { SegmentIntelligenceServiceError } from '../../contracts/src/studio-editor';
import {
  StudioSegmentIntelligenceService,
  type SegmentIntelligencePersistencePort,
  type SegmentIntelligenceView,
} from './studio-segment-intelligence-service';
import type { StudioShotView } from '../../contracts/src/studio';

export * from './presence';

/**
 * The channel a runtime gets when nobody configured one.
 *
 * It refuses rather than no-opping. A silent no-op would mint a proof whose code went nowhere,
 * which looks identical to a working system right up to the moment a person cannot find the code —
 * and would look identical to a *bypassed* system if the verifier were ever loosened. Throwing
 * makes "no channel" a visible failure at the moment a proof is requested.
 */
const unavailablePresenceChannel: HumanPresenceChannel = {
  label: 'unavailable',
  publish() {
    throw new ApplicationError(
      HUMAN_PRESENCE_CHANNEL_UNAVAILABLE,
      'No human-presence channel is configured, so no decision can be authorized',
      'internal',
      false,
    );
  },
};

export type ApplicationErrorCategory = SafeError['category'];

/**
 * A lost-update refusal, expressed the same way for all three editable content types.
 *
 * `conflict` is the same category `approvalsDecide` uses for `APPROVAL_REVISION_CONFLICT`, and
 * `retryable` is `false` on purpose: a blind retry of the same payload is exactly the write that
 * would destroy the other writer's edit. Recovering means a person reloading and deciding, not a
 * client trying again.
 */
function revisionConflict(code: RevisionConflictCode): ApplicationError {
  return new ApplicationError(code, REVISION_CONFLICT_MESSAGE, 'conflict', false);
}

export class ApplicationError extends Error {
  public constructor(
    public readonly code: string,
    public readonly publicMessage: string,
    public readonly category: ApplicationErrorCategory,
    public readonly retryable: boolean,
  ) {
    super(publicMessage);
    this.name = 'ApplicationError';
  }
}

/**
 * The request envelope: facts about the request itself rather than about its content.
 *
 * `clientRequestId` is the identity of one *intention* (KI-107). It is optional here and mandatory
 * on the wire — every loopback job-creation schema requires it — because a client request identity
 * is a property of a **client**, and the control plane calling its own application layer in process
 * is not one. It is never derived from the payload; see `packages/contracts/src/client-request.ts`.
 */
export type RequestContext = {
  correlationId?: string;
  clientRequestId?: string;
  /**
   * Which client this request arrived from (M04A, D-088).
   *
   * Set by the **transport** from the principal it authenticated, never by the caller supplying it
   * in a body: the loopback server knows whether it saw a session cookie or a bearer token, and the
   * MCP router knows it is MCP. It is optional here for the same reason `clientRequestId` is — the
   * control plane calling its own application layer in process is not a client — and defaults to
   * `control_plane`, which is not an originator the live gate admits.
   *
   * It is recorded provenance rather than the live gate itself. The gate is which interface the
   * call arrived on; this is what lets a durable row say who asked.
   */
  origin?: JobOrigin;
};
export type MilestoneVersion = `M${number}${string}`;

/**
 * The one place the current milestone is written down. `systemStatus` reports it and the
 * control-plane startup line prints it; the Studio chrome reads it back off `systemStatus` rather
 * than holding its own copy. A second literal is how the shell came to show `M02b` on the metric
 * card and `M02a` in the eyebrow and the footer at the same time.
 */
export const CURRENT_MILESTONE: MilestoneVersion = 'M06';
export type SystemStatus = {
  contractVersion: 1;
  status: 'ready';
  milestone: MilestoneVersion;
  executionMode: 'deterministic_fake_only' | 'live_provider_capable';
  liveProviderSupported: boolean;
  billableActionsSupported: boolean;
  networkProvidersEnabled: boolean;
  billableActionsEnabled: boolean;
  providerReadiness: Array<{ providerId: string; readiness: ProviderReadiness }>;
  approvalToolsExposed: false;
  databaseMigrations: number[];
  liveWorkerIssue?: 'chrome_unavailable' | 'chrome_not_owned' | null;
};

export type RuntimeTruth = {
  liveProviderSupported: boolean;
  billableActionsSupported: boolean;
  networkProvidersEnabled: boolean;
  billableActionsEnabled: boolean;
  providerCapabilities: ProviderCapabilityView[];
  liveWorkerIssue?: () => 'chrome_unavailable' | 'chrome_not_owned' | null;
};

export type StudioReferenceImage = { mimeType: string; bytes: Uint8Array };

const FAKE_ONLY_RUNTIME_TRUTH: RuntimeTruth = {
  liveProviderSupported: false,
  billableActionsSupported: false,
  networkProvidersEnabled: false,
  billableActionsEnabled: false,
  providerCapabilities: [],
};

/** Load current server-side facts at each read or execution boundary. */
function currentProviderGenerationRefusal(
  store: ApplicationPersistencePort,
  runtimeTruth: RuntimeTruth,
  projectId: string,
  providerId: string,
  request: GenerationCapabilityRequest,
): string | null {
  return evaluateProviderGenerationGate({
    provider: runtimeTruth.providerCapabilities.find((item) => item.id === providerId),
    providerId,
    request,
    projectLink: store.getProjectProviderLink(projectId),
    networkProvidersEnabled: runtimeTruth.networkProvidersEnabled,
    billableActionsEnabled: runtimeTruth.billableActionsEnabled,
  });
}

/**
 * The shot facts of a Retry (M06-2a, Amendment A02 §2), read through the one resolver.
 *
 * `snapshot` is present only when the predecessor resolves to an explicit shot, so the Retry
 * snapshot of an implicit scene — and of a job with no scene — is the string it always was. The plan
 * and the enqueue both call this, so the card and the click compare the same facts.
 */
function retryShotFacts(
  store: ApplicationPersistencePort,
  jobId: string,
): {
  state: StudioRetryShotState;
  snapshot: { shotId: string; contentRevision: number; archived: boolean } | null;
} {
  const resolved = store.resolvedShotOfJob(jobId);
  const shot = resolved?.shot ?? null;
  return {
    state: studioRetryShotState({
      resolved: shot,
      storedShotContentRevision: resolved?.storedShotContentRevision ?? null,
    }),
    snapshot: shot
      ? { shotId: shot.shotId, contentRevision: shot.contentRevision, archived: shot.archived }
      : null,
  };
}

export interface ControlPlaneServices {
  studioTechnicalQcStart?(input: unknown, context?: RequestContext): Promise<WorkflowRunView>;
  studioTechnicalQcRead?(input: unknown, context?: RequestContext): Promise<TechnicalQcView>;
  studioSegmentIntelligenceEvaluate?(
    input: unknown,
    context?: RequestContext,
  ): Promise<SegmentIntelligenceView>;
  studioSegmentIntelligenceRead?(
    input: unknown,
    context?: RequestContext,
  ): Promise<SegmentIntelligenceView>;
  studioEditorCreate?(input: unknown, context?: RequestContext): Promise<EditorCreationResult>;
  studioEditorCommand?(input: unknown, context?: RequestContext): Promise<EditorCommandResult>;
  studioEditorRootCommand?(input: unknown, context?: RequestContext): Promise<EditorCommandResult>;
  studioEditorRead?(input: unknown, context?: RequestContext): Promise<EditorRecord | null>;
  studioEditorLibrary?(input: unknown, context?: RequestContext): Promise<EditorLibraryView>;
  studioGenerationDraftGet(
    input: unknown,
    context?: RequestContext,
  ): Promise<StudioGenerationDraft | null>;
  studioGenerationDraftSave(
    input: unknown,
    context?: RequestContext,
  ): Promise<StudioGenerationDraft>;
  studioUiEvidence(input: unknown, context?: RequestContext): Promise<{ recorded: true }>;

  systemStatus(context?: RequestContext): Promise<SystemStatus>;
  providerCapabilitiesList(context?: RequestContext): Promise<ProviderCapabilityView[]>;
  studioProjectsGet(projectId: string, context?: RequestContext): Promise<StudioProjectView | null>;
  studioProjectsList(context?: RequestContext): Promise<StudioProjectView[]>;
  studioProjectsCreate(input: unknown, context?: RequestContext): Promise<StudioProjectView>;
  studioWorkspacesCreate(input: unknown, context?: RequestContext): Promise<StudioProjectView>;
  studioCharactersCreate(input: unknown, context?: RequestContext): Promise<StudioCharacterView>;
  studioCharactersList(
    projectId?: string,
    context?: RequestContext,
  ): Promise<StudioCharacterView[]>;
  studioCharactersGet(
    characterId: string,
    projectId?: string,
    context?: RequestContext,
  ): Promise<StudioCharacterView | null>;
  studioCharacterLooksAdd(input: unknown, context?: RequestContext): Promise<StudioCharacterView>;
  studioCharacterLookRemove(
    input: unknown,
    context?: RequestContext,
  ): Promise<StudioCharacterLookRemoveResult>;
  studioContentsCreate(input: unknown, context?: RequestContext): Promise<StudioContentView>;
  studioWorkspaceContentsCreate(
    input: unknown,
    context?: RequestContext,
  ): Promise<StudioContentView>;
  studioSceneCharactersSet(input: unknown, context?: RequestContext): Promise<StudioContentView>;
  studioContentsList(projectId: string, context?: RequestContext): Promise<StudioContentView[]>;
  studioContentsGet(contentId: string, context?: RequestContext): Promise<StudioContentView | null>;
  studioScriptImport(input: unknown, context?: RequestContext): Promise<StudioScriptImportResult>;
  /** WS-M09-I1: the read-only Director preview beside the import preview; writes only its audit row. */
  // Optional, as the editor methods are, so a composition or test double without it stays valid;
  // the transport refuses the operation by name when it is absent.
  studioDirectorShotProposal?(
    input: unknown,
    context?: RequestContext,
  ): Promise<DirectorShotProposalView>;
  studioDirectorPreview?(input: unknown, context?: RequestContext): Promise<DirectorPreviewView>;
  studioPlanImport(input: unknown, context?: RequestContext): Promise<StudioPlanImportResult>;
  studioContentResults(
    contentId: string,
    context?: RequestContext,
  ): Promise<StudioSceneResultView[]>;
  /** Every durable job this account holds, with what places it (M06-1k §3). */
  studioJobCenter(context?: RequestContext): Promise<StudioJobCenterView>;
  /** What a Retry of one job would carry, and whether it may run (M06-1k §5). Creates nothing. */
  studioJobRetryPlan(jobId: string, context?: RequestContext): Promise<StudioRetryPlanView | null>;
  studioGenerationPreflight(
    input: unknown,
    context?: RequestContext,
  ): Promise<GenerationPreflightView>;
  studioContentGenerationLink(
    input: unknown,
    context?: RequestContext,
  ): Promise<StudioContentGenerationLinkView>;
  studioSceneFrameChoose(input: unknown, context?: RequestContext): Promise<StudioContentView>;
  /** M06-2a. Adds a shot (materializing an implicit scene first) or edits one. */
  studioShotSave(input: unknown, context?: RequestContext): Promise<StudioShotWriteResult>;
  /** M06-2a. Display positions only; nothing a shot owns moves. */
  studioShotReorder(input: unknown, context?: RequestContext): Promise<StudioShotWriteResult>;
  /** M06-2a. Deletes a history-less non-primary shot, archives any other. */
  studioShotRemove(input: unknown, context?: RequestContext): Promise<StudioShotWriteResult>;
  /** M06-2a. Returns an archived shot to the end of the active list. */
  studioShotRestore(input: unknown, context?: RequestContext): Promise<StudioShotWriteResult>;
  /** Saves the one implicit shot of a scene with no shot rows, without materializing it (M06-2b). */
  studioImplicitShotSave(
    input: unknown,
    context?: RequestContext,
  ): Promise<StudioImplicitShotWriteResult>;
  studioSceneReferenceRequirementResolve(
    input: unknown,
    context?: RequestContext,
  ): Promise<StudioContentView>;
  studioProjectLibraryRemove(
    input: unknown,
    context?: RequestContext,
  ): Promise<StudioProjectLibraryRemoveResult>;
  studioReferenceImage(
    referenceId: string,
    context?: RequestContext,
  ): Promise<StudioReferenceImage | null>;
  /** M07 2a: one bounded, digest-verified read handle; the transport plans ranges and closes it. */
  studioManagedAssetOpen?(
    assetId: string,
    context?: RequestContext,
  ): Promise<ManagedAssetOpenResult>;
  studioProjectProviderLinkSet(
    input: unknown,
    context?: RequestContext,
  ): Promise<ProjectProviderLinkView>;
  externalManagedAssetsImport(
    input: unknown,
    context?: RequestContext,
  ): Promise<ExternalAssetImportView>;
  externalManagedAssetsList(
    projectId: string | undefined,
    limit: number,
    context?: RequestContext,
  ): Promise<ExternalManagedAssetView[]>;
  studioProjectLibraryRename(
    input: unknown,
    context?: RequestContext,
  ): Promise<StudioLibraryRenameResult>;
  studioProjectLibraryAutoName(
    input: unknown,
    context?: RequestContext,
  ): Promise<StudioLibraryAutoNameResult>;
  studioProjectLibraryList(
    projectId: string,
    context?: RequestContext,
  ): Promise<StudioProjectLibraryAssetView[]>;
  studioProjectLibraryUpload(
    input: unknown,
    context?: RequestContext,
  ): Promise<StudioProjectLibraryAssetView>;
  studioProjectLibraryLink(
    input: unknown,
    context?: RequestContext,
  ): Promise<StudioProjectLibraryAssetView>;
  studioProjectResults(
    projectId: string,
    context?: RequestContext,
  ): Promise<StudioGenerationResultView[]>;
  projectsList(context?: RequestContext): Promise<ProjectView[]>;
  projectsGet(id: string, context?: RequestContext): Promise<ProjectView | null>;
  projectsCreate(name: string, context?: RequestContext): Promise<ProjectView>;
  workflowsValidate(workflow: unknown, context?: RequestContext): Promise<WorkflowValidationResult>;
  fakeJobsEnqueue(workflow: unknown, context?: RequestContext): Promise<JobView>;
  fakeJobsCancel(jobId: string, context?: RequestContext): Promise<JobView | null>;
  jobsGetStatus(jobId: string, context?: RequestContext): Promise<JobView | null>;
  jobsList(options?: JobsListOptions, context?: RequestContext): Promise<JobView[]>;
  jobEvents(
    jobId: string,
    options?: JobEventsOptions,
    context?: RequestContext,
  ): Promise<JobEventView[]>;
  runsGetStatus(runId: string, context?: RequestContext): Promise<RunView | null>;
  runsList(jobId: string, options?: RunsListOptions, context?: RequestContext): Promise<RunView[]>;
  assetsList(
    projectId: string | undefined,
    limit: number,
    context?: RequestContext,
  ): Promise<AssetView[]>;
  assetsGet(assetId: string, context?: RequestContext): Promise<AssetView | null>;
  kocProfilesCreate(input: unknown, context?: RequestContext): Promise<KocChannelProfileView>;
  kocProfilesList(
    options?: KocProfilesListOptions,
    context?: RequestContext,
  ): Promise<KocChannelProfileView[]>;
  kocProfilesGet(
    profileId: string,
    context?: RequestContext,
  ): Promise<KocChannelProfileView | null>;
  kocProfilesUpdate(
    input: unknown,
    context?: RequestContext,
  ): Promise<KocChannelProfileView | null>;
  kocScriptsCreate(input: unknown, context?: RequestContext): Promise<KocScriptView>;
  kocScriptsList(
    options?: KocScriptsListOptions,
    context?: RequestContext,
  ): Promise<KocScriptView[]>;
  kocScriptsGet(scriptId: string, context?: RequestContext): Promise<KocScriptView | null>;
  kocScriptsUpdate(input: unknown, context?: RequestContext): Promise<KocScriptView | null>;
  kocScriptsBuildWorkflow(scriptId: string, context?: RequestContext): Promise<KocWorkflow>;
  kocScriptsEnqueue(scriptId: string, context?: RequestContext): Promise<JobView>;
  kocScriptsJobBinding(
    jobId: string,
    context?: RequestContext,
  ): Promise<JobScriptBindingView | null>;
  kocScriptsBindings(scriptId: string, context?: RequestContext): Promise<JobScriptBindingView[]>;
  kocReferencesCreate(input: unknown, context?: RequestContext): Promise<KocReferenceView>;
  kocReferencesList(
    options?: KocReferencesListOptions,
    context?: RequestContext,
  ): Promise<KocReferenceView[]>;
  kocReferencesGet(referenceId: string, context?: RequestContext): Promise<KocReferenceView | null>;
  kocReferencesUpdate(input: unknown, context?: RequestContext): Promise<KocReferenceView | null>;
  kocReferencesDelete(referenceId: string, context?: RequestContext): Promise<boolean>;
  kocReferencesArchive(input: unknown, context?: RequestContext): Promise<KocReferenceView | null>;
  preflightRun(scriptId: string, context?: RequestContext): Promise<PreflightReportView>;
  preflightLatest(scriptId: string, context?: RequestContext): Promise<PreflightReportView | null>;
  preflightList(
    scriptId: string,
    options?: PreflightListOptions,
    context?: RequestContext,
  ): Promise<PreflightReportView[]>;
  /**
   * Prepares a consequential action for a human to decide. Preparation is deliberately on this
   * interface and not on {@link HumanDecisionServices}: AGENTS.md permits an orchestrator to
   * prepare a consequential action and forbids it from confirming one (D-022). Preparing creates a
   * `pending` row and authorizes nothing.
   */
  approvalsPrepare(input: unknown, context?: RequestContext): Promise<ApprovalRequestView>;
}

/**
 * The human-decision surface, deliberately a **separate interface with a separate transport route
 * and a separate principal** (D-062).
 *
 * Nothing here is reachable with the MCP service token. If approving lived on
 * `ControlPlaneServices`, any client holding that token — which is exactly what the MCP adapter
 * holds — could approve a consequential action, and the "MCP may prepare but never confirm"
 * boundary would exist only as a convention about which tools were registered. Splitting the
 * interface makes it a property of the transport instead.
 */
export interface HumanDecisionServices {
  approvalsList(
    options?: ApprovalsListOptions,
    context?: RequestContext,
  ): Promise<ApprovalRequestView[]>;
  approvalsGet(
    requestId: string,
    context?: RequestContext,
  ): Promise<ApprovalRequestDetailView | null>;
  approvalsDecide(input: unknown, context?: RequestContext): Promise<ApprovalRequestView>;
  /**
   * Asks the issuance channel to put a fresh single-use code in front of a person (M03F, D-080).
   *
   * The response deliberately carries everything **except** the code. A caller that can reach this
   * method learns that a proof exists, what it is bound to, and when it dies; it does not learn the
   * one value that makes the proof spendable, because that value goes out over a channel the
   * browser does not control. An agent in full control of the Studio page can therefore start this
   * flow and still not finish it.
   */
  presenceChallengeCreate(
    input: unknown,
    context?: RequestContext,
  ): Promise<HumanPresenceChallengeView>;
  /**
   * The presence session and the presence switch (M06-1c §6; D-121, D-122).
   *
   * Declared on this interface and on no other, so the only transport that can reach them is the
   * one that refuses a bearer credential before it reads the body. Neither mechanism is reachable
   * from `ControlPlaneServices`, and therefore neither is reachable from MCP.
   */
  presenceState(context?: RequestContext): Promise<PresenceStateView>;
  presenceSessionOpen(input: unknown, context?: RequestContext): Promise<PresenceSessionView>;
  presenceSessionEnd(input: unknown, context?: RequestContext): Promise<PresenceStateView>;
  presencePolicySet(input: unknown, context?: RequestContext): Promise<PresenceStateView>;
  /**
   * The `uncertain` ledger rows waiting for a person (M03F, KI-104).
   *
   * This is a read on the human-decision surface rather than the control plane for the same reason
   * approvals are: the row is evidence for a decision only a person may make, and putting it on
   * `ControlPlaneServices` would hand it to every client holding the service token.
   */
  reconciliationsList(
    options?: ReconciliationsListOptions,
    context?: RequestContext,
  ): Promise<UncertainRequestView[]>;
  reconciliationsGet(
    idempotencyKey: string,
    context?: RequestContext,
  ): Promise<UncertainRequestDetailView | null>;
  /** Records what a person found. The only path by which an `uncertain` row is ever closed. */
  reconciliationsRecord(
    input: unknown,
    context?: RequestContext,
  ): Promise<UncertainRequestDetailView>;
}

export class EchooApplication implements ControlPlaneServices {
  /** Browser-only capability, deliberately absent from ControlPlaneServices/MCP. */
  public preparations: GenerationPreparationApplication | undefined;
  public configurePreparations(service: GenerationPreparationApplication): void {
    this.preparations = service;
    this.store.configurePreparationValidation?.((binding, intent) =>
      service.assertBinding(binding, intent),
    );
  }
  private segmentIntelligenceService() {
    const store = this.store as ApplicationPersistencePort &
      Partial<SegmentIntelligencePersistencePort & TechnicalQcReadPort> & {
        getStudioShot?: (id: string) => StudioShotView | null;
      };
    if (
      !store.editorRead ||
      !store.editorLibrary ||
      !store.getStudioShot ||
      !store.evaluateSegmentIntelligence ||
      !store.readSegmentIntelligence ||
      !store.readTechnicalQcResults
    )
      throw new ApplicationError(
        'SEGMENT_INTELLIGENCE_UNAVAILABLE',
        'Segment intelligence unavailable',
        'validation',
        false,
      );
    return new StudioSegmentIntelligenceService(
      {
        editorRead: store.editorRead.bind(store),
        editorLibrary: store.editorLibrary.bind(store),
        getContent: store.getStudioContent.bind(store),
        getScript: store.getKocScript.bind(store),
        getShot: store.getStudioShot.bind(store),
        getAsset: store.getAsset.bind(store),
        directorSourceRead: (id) => this.directorSourceRead(id),
        readTechnicalQcResults: store.readTechnicalQcResults.bind(store),
      },
      {
        evaluateSegmentIntelligence: store.evaluateSegmentIntelligence.bind(store),
        readSegmentIntelligence: store.readSegmentIntelligence.bind(store),
      },
      (assetId) => {
        const asset = store.getAsset(assetId);
        const intent = asset ? store.getGenerationIntent(asset.jobId) : null;
        const link = asset ? store.getProjectProviderLink(asset.projectId) : null;
        if (intent?.settings.mediaType !== 'video' || !link) return [];
        const settings = intent.settings;
        const provider = this.runtimeTruth.providerCapabilities.find(
          (p) => p.id === link.providerId,
        );
        return [
          ...new Set(
            provider?.capabilities
              .filter(
                (c) =>
                  c.mediaType === 'video' &&
                  c.models.includes(settings.model) &&
                  c.aspectRatios.includes(settings.aspectRatio) &&
                  c.resolutions.includes(settings.resolution),
              )
              .flatMap((c) => c.durations) ?? [],
          ),
        ];
      },
    );
  }
  public async studioSegmentIntelligenceEvaluate(input: unknown) {
    try {
      return await this.segmentIntelligenceService().evaluate(input);
    } catch (error) {
      if (error instanceof SegmentIntelligenceServiceError || error instanceof WorkflowRuntimeError)
        throw new ApplicationError(
          error.code,
          error instanceof TechnicalQcError ? error.message : error.code,
          'validation',
          false,
        );
      throw error;
    }
  }
  public async studioSegmentIntelligenceRead(input: unknown) {
    try {
      return this.segmentIntelligenceService().read(input);
    } catch (error) {
      if (error instanceof SegmentIntelligenceServiceError)
        throw new ApplicationError(error.code, error.code, 'validation', false);
      throw error;
    }
  }
  private technicalQcRuntime: TechnicalQcRuntimePort | undefined;
  public configureTechnicalQc(runtime: TechnicalQcRuntimePort) {
    this.technicalQcRuntime = runtime;
  }
  private technicalQcService() {
    const store = this.store as ApplicationPersistencePort &
      Partial<TechnicalQcReadPort> & { getStudioShot?: (id: string) => StudioShotView | null };
    if (
      !this.technicalQcRuntime ||
      !store.editorRead ||
      !store.editorLibrary ||
      !store.readTechnicalQcResults ||
      !store.getStudioShot
    )
      throw new ApplicationError(
        'TECHNICAL_QC_UNAVAILABLE',
        'Local technical QC unavailable',
        'validation',
        false,
      );
    return new TechnicalQcRequestService(
      {
        editorRead: store.editorRead.bind(store),
        editorLibrary: store.editorLibrary.bind(store),
        getContent: store.getStudioContent.bind(store),
        getScript: store.getKocScript.bind(store),
        getShot: store.getStudioShot.bind(store),
        getAsset: store.getAsset.bind(store),
        directorSourceRead: (id) => this.directorSourceRead(id),
        readTechnicalQcResults: store.readTechnicalQcResults.bind(store),
      },
      this.technicalQcRuntime,
    );
  }
  public async studioTechnicalQcStart(input: unknown) {
    try {
      return await this.technicalQcService().start(input);
    } catch (error) {
      if (error instanceof WorkflowRuntimeError)
        throw new ApplicationError(
          error.code,
          error instanceof TechnicalQcError ? error.message : error.code,
          'validation',
          false,
        );
      throw error;
    }
  }
  public async studioTechnicalQcRead(input: unknown) {
    try {
      return this.technicalQcService().read(input);
    } catch (error) {
      if (error instanceof WorkflowRuntimeError)
        throw new ApplicationError(
          error.code,
          error instanceof TechnicalQcError ? error.message : error.code,
          'validation',
          false,
        );
      throw error;
    }
  }
  private localRender: StudioRenderService | undefined;
  public configureRender(service: StudioRenderService) {
    this.localRender = service;
  }
  private editorService(): StudioEditorService {
    if (
      !this.store.editorCreate ||
      !this.store.editorRead ||
      !this.store.editorCommand ||
      !this.store.editorRootCommand
    )
      throw new ApplicationError(
        'EDITOR_FEATURE_UNSUPPORTED',
        'Editor data foundation unavailable',
        'validation',
        false,
      );
    return new StudioEditorService({
      editorCreate: this.store.editorCreate.bind(this.store),
      editorRead: this.store.editorRead.bind(this.store),
      ...(this.store.editorReadFilmPaged
        ? { editorReadFilmPaged: this.store.editorReadFilmPaged.bind(this.store) }
        : {}),
      editorCommand: this.store.editorCommand.bind(this.store),
      editorRootCommand: this.store.editorRootCommand.bind(this.store),
    });
  }
  public async studioEditorCreate(input: unknown, context: RequestContext = {}) {
    try {
      return await this.editorService().create(input, this.correlation(context));
    } catch (error) {
      if (error instanceof EditorError)
        throw new ApplicationError(error.code, error.code, 'validation', false);
      throw error;
    }
  }
  public async studioEditorRead(input: unknown) {
    try {
      return await this.editorService().read(input);
    } catch (error) {
      if (error instanceof EditorError)
        throw new ApplicationError(error.code, error.code, 'validation', false);
      throw error;
    }
  }
  /** M07 2b-i: the content editor's library read model (Cảnh → Shot → Take / Bản dựng shot). */
  public async studioEditorLibrary(input: unknown) {
    const parsed = editorLibraryInputSchema.safeParse(input);
    if (!parsed.success)
      throw new ApplicationError('EDITOR_DOCUMENT_INVALID', 'Invalid input', 'validation', false);
    if (!this.store.editorLibrary)
      throw new ApplicationError(
        'EDITOR_FEATURE_UNSUPPORTED',
        'Editor data foundation unavailable',
        'validation',
        false,
      );
    try {
      return this.store.editorLibrary(parsed.data.contentId);
    } catch (error) {
      if (error instanceof EditorError)
        throw new ApplicationError(error.code, error.code, 'validation', false);
      throw error;
    }
  }
  public async studioEditorCommand(input: unknown, context: RequestContext = {}) {
    try {
      return await this.editorService().command(input, this.correlation(context));
    } catch (error) {
      if (error instanceof EditorError)
        throw new ApplicationError(error.code, error.message, 'validation', false);
      throw error;
    }
  }
  public async studioEditorRootCommand(input: unknown, context: RequestContext = {}) {
    try {
      if (input && typeof input === 'object' && 'kind' in input && input.kind === 'createAiDraft') {
        const parsed = editorRootCommandSchema.parse(input);
        if (parsed.kind !== 'createAiDraft' || !this.aiDraftCut)
          throw new EditorError('EDITOR_FEATURE_UNSUPPORTED');
        return await this.aiDraftCut.create(parsed, this.correlation(context));
      }
      return await this.editorService().rootCommand(input, this.correlation(context));
    } catch (error) {
      if (error instanceof EditorError)
        throw new ApplicationError(error.code, error.message, 'validation', false);
      throw error;
    }
  }
  private aiDraftCut: AiDraftCutService | undefined;
  public configureAiDraftCut(service: AiDraftCutService) {
    this.aiDraftCut = service;
  }
  public constructor(
    private readonly store: ApplicationPersistencePort,
    /**
     * Reference bytes never enter SQLite. The store is optional so every existing composition and
     * test fixture keeps working; without it, creating a reference fails with a typed error rather
     * than silently dropping the bytes.
     */
    private readonly referenceBytes?: ReferenceBytesStore,
    private readonly runtimeTruth: RuntimeTruth = FAKE_ONLY_RUNTIME_TRUTH,
    /** M07 2a bounded asset reads; absent compositions deliver nothing rather than whole buffers. */
    private readonly assetFiles?: ManagedAssetFilePort,
  ) {}

  /** Last verified (size, mtime, digest) per asset id; in memory only, never a trust store. */
  private readonly verifiedAssetFiles = new Map<
    string,
    { size: number; modifiedMs: number; sha256: string }
  >();

  public async systemStatus(context: RequestContext = {}): Promise<SystemStatus> {
    this.audit('system_status', null, context);
    return {
      contractVersion: 1,
      status: 'ready',
      milestone: CURRENT_MILESTONE,
      executionMode: this.runtimeTruth.liveProviderSupported
        ? 'live_provider_capable'
        : 'deterministic_fake_only',
      liveProviderSupported: this.runtimeTruth.liveProviderSupported,
      billableActionsSupported: this.runtimeTruth.billableActionsSupported,
      networkProvidersEnabled: this.runtimeTruth.networkProvidersEnabled,
      billableActionsEnabled: this.runtimeTruth.billableActionsEnabled,
      providerReadiness: this.runtimeTruth.providerCapabilities.map((provider) => ({
        providerId: provider.id,
        readiness: provider.readiness,
      })),
      approvalToolsExposed: false,
      databaseMigrations: this.store.migrationVersions(),
      ...(this.runtimeTruth.liveWorkerIssue
        ? { liveWorkerIssue: this.runtimeTruth.liveWorkerIssue() }
        : {}),
    };
  }

  public async providerCapabilitiesList(
    context: RequestContext = {},
  ): Promise<ProviderCapabilityView[]> {
    this.audit('provider_capabilities_list', null, context);
    return this.runtimeTruth.providerCapabilities.map((provider) => structuredClone(provider));
  }

  public async studioGenerationPreflight(
    input: unknown,
    context: RequestContext = {},
  ): Promise<GenerationPreflightView> {
    const parsed = studioGenerationPreflightSchema.safeParse(input);
    if (!parsed.success) throw this.invalidStudioInput('Generation preflight');
    const { projectId, providerId, request, authorizedBudget } = parsed.data;
    this.audit('studio_generation_preflight', projectId, context);
    const refusalReason = currentProviderGenerationRefusal(
      this.store,
      this.runtimeTruth,
      projectId,
      providerId,
      request,
    );
    return {
      contractVersion: 1,
      providerId,
      request,
      quote: {
        state: 'not_requested',
        reason: 'provider_quote_is_read_by_the_guarded_execution_path',
      },
      authorizedBudget: { amount: authorizedBudget, unit: 'credit' },
      canSubmit: refusalReason === null,
      refusalReason,
      // Advisory (D-191): shown on the confirmation card, never a reason to refuse. Absent when
      // the request stays within the threshold, so existing readers see the same shape as before.
      ...(() => {
        const warning = this.store.liveExposureCeilingPreview(authorizedBudget);
        return warning
          ? {
              creditCeilingWarning: {
                held: warning.held,
                requested: warning.requested,
                ceiling: warning.ceiling,
              },
            }
          : {};
      })(),
    };
  }

  public async studioProjectsGet(
    projectId: string,
    context: RequestContext = {},
  ): Promise<StudioProjectView | null> {
    this.audit('studio_projects_get', projectId, context);
    return this.enrichStudioProject(this.store.getStudioProject(projectId));
  }

  public async studioProjectsList(context: RequestContext = {}): Promise<StudioProjectView[]> {
    this.audit('studio_projects_list', null, context);
    return this.store
      .listStudioProjects()
      .map((project) => this.enrichStudioProject(project))
      .filter((project): project is StudioProjectView => project !== null);
  }

  public async studioProjectsCreate(
    input: unknown,
    context: RequestContext = {},
  ): Promise<StudioProjectView> {
    const parsed = studioProjectCreateSchema.safeParse(input);
    if (!parsed.success)
      throw new ApplicationError(
        'INVALID_INPUT',
        'Studio project input failed versioned schema validation',
        'validation',
        false,
      );
    const sourceProfile =
      parsed.data.channel.mode === 'existing'
        ? this.store.getKocProfile(parsed.data.channel.sourceProfileId)
        : null;
    if (parsed.data.channel.mode === 'existing' && !sourceProfile)
      throw new ApplicationError(
        KOC_SCRIPT_PROFILE_NOT_FOUND,
        'The selected channel no longer exists',
        'not_found',
        false,
      );
    const channel = kocChannelProfileFieldsSchema.parse(
      sourceProfile
        ? {
            profileName: sourceProfile.profileName,
            platform: sourceProfile.platform,
            language: sourceProfile.language,
            aspectRatio: parsed.data.targetFormat,
            speakingVoice: sourceProfile.speakingVoice,
            targetAudience: sourceProfile.targetAudience,
            channelTopics: sourceProfile.channelTopics,
            tone: sourceProfile.tone,
            callToAction: sourceProfile.callToAction,
            brandRules: sourceProfile.brandRules,
            prohibitedClaims: sourceProfile.prohibitedClaims,
          }
        : {
            profileName: parsed.data.channel.mode === 'new' ? parsed.data.channel.profileName : '',
            aspectRatio: parsed.data.targetFormat,
          },
    );
    let character: Parameters<ApplicationPersistencePort['createStudioProject']>[0]['character'];
    if (parsed.data.character.mode === 'existing') {
      const selected = this.store.getStudioCharacter(parsed.data.character.sourceCharacterId);
      const canonical = selected ? this.store.getKocReference(selected.canonicalReferenceId) : null;
      if (!selected || !canonical)
        throw new ApplicationError(
          STUDIO_CHARACTER_NOT_FOUND,
          'The selected character no longer exists',
          'not_found',
          false,
        );
      character = {
        characterId: selected.id,
        name: selected.name,
        invariantTraits: selected.invariantTraits,
        canonical: {
          sha256: canonical.assetSha256,
          mimeType: canonical.mimeType,
          sizeBytes: canonical.sizeBytes,
        },
      };
    } else {
      if (!this.referenceBytes)
        throw new ApplicationError(
          KOC_REFERENCE_STORE_UNAVAILABLE,
          'This runtime cannot store character media',
          'internal',
          false,
        );
      const bytes = Buffer.from(parsed.data.character.bytesBase64, 'base64');
      if (!studioImageMatchesMime(bytes, parsed.data.character.mimeType))
        throw new ApplicationError(
          EXTERNAL_ASSET_MEDIA_INVALID,
          'The canonical character image is not a valid supported image',
          'validation',
          false,
        );
      const stored = await this.referenceBytes.putReferenceBytes(
        bytes,
        parsed.data.character.mimeType,
        new Date().toISOString(),
      );
      character = {
        characterId: null,
        name: parsed.data.character.name,
        invariantTraits: parsed.data.character.invariantTraits,
        canonical: {
          sha256: stored.sha256,
          mimeType: stored.mimeType,
          sizeBytes: stored.sizeBytes,
        },
      };
    }
    const created = this.enrichStudioProject(
      this.store.createStudioProject(
        {
          name: parsed.data.name,
          targetFormat: parsed.data.targetFormat,
          channel,
          character,
        },
        this.correlation(context),
      ),
    );
    if (!created)
      throw new ApplicationError(
        STUDIO_PROJECT_INCOMPLETE,
        'The Studio project could not be read back',
        'internal',
        false,
      );
    return created;
  }

  public async studioWorkspacesCreate(
    input: unknown,
    context: RequestContext = {},
  ): Promise<StudioProjectView> {
    const parsed = studioWorkspaceCreateSchema.safeParse(input);
    if (!parsed.success) throw this.invalidStudioInput('Workspace');
    const providerLink = parsed.data.providerLink
      ? (() => {
          const value = parsed.data.providerLink.value;
          let providerProjectId = value;
          try {
            const url = new URL(value);
            providerProjectId = url.pathname.split('/').filter(Boolean).at(-1) ?? value;
          } catch {
            // Provider-side ids are valid durable links even when no URL was supplied.
          }
          return {
            providerId: parsed.data.providerLink.providerId,
            providerProjectId,
            providerProjectName: providerProjectId,
            providerProjectUrl: value,
          };
        })()
      : null;
    const compatibilityProfile = kocChannelProfileFieldsSchema.parse({
      profileName: `${parsed.data.name} · Studio`,
    });
    return this.store.createStudioWorkspace(
      {
        name: parsed.data.name,
        description: parsed.data.description,
        compatibilityProfile,
        providerLink,
      },
      this.correlation(context),
    );
  }

  public async studioCharactersCreate(
    input: unknown,
    context: RequestContext = {},
  ): Promise<StudioCharacterView> {
    const parsed = studioCharacterCreateSchema.safeParse(input);
    if (!parsed.success) throw this.invalidStudioInput('Character');
    if (!this.referenceBytes?.putExternalImageBytes)
      throw new ApplicationError(
        KOC_REFERENCE_STORE_UNAVAILABLE,
        'This runtime cannot store character media',
        'internal',
        false,
      );
    const bytes = Buffer.from(parsed.data.bytesBase64, 'base64');
    if (!studioImageMatchesMime(bytes, parsed.data.mimeType))
      throw new ApplicationError(
        EXTERNAL_ASSET_MEDIA_INVALID,
        'The canonical character image is not a valid supported image',
        'validation',
        false,
      );
    const stored = await this.referenceBytes.putExternalImageBytes(
      bytes,
      parsed.data.mimeType,
      new Date().toISOString(),
    );
    return this.store.createStudioCharacter(
      {
        projectId: parsed.data.projectId,
        name: parsed.data.name,
        invariantTraits: parsed.data.invariantTraits,
      },
      stored,
      this.correlation(context),
    );
  }

  public async studioCharactersList(
    projectId?: string,
    context: RequestContext = {},
  ): Promise<StudioCharacterView[]> {
    this.audit('studio_characters_list', projectId ?? null, context);
    return this.store.listStudioCharacters(projectId);
  }

  public async studioCharactersGet(
    characterId: string,
    projectId?: string,
    context: RequestContext = {},
  ): Promise<StudioCharacterView | null> {
    this.audit('studio_characters_get', characterId, context);
    return this.store.getStudioCharacter(characterId, projectId);
  }

  public async studioCharacterLooksAdd(
    input: unknown,
    context: RequestContext = {},
  ): Promise<StudioCharacterView> {
    const parsed = studioCharacterLookAddSchema.safeParse(input);
    if (!parsed.success) throw this.invalidStudioInput('Character look');
    try {
      return this.store.addStudioCharacterLook(
        parsed.data.characterId,
        parsed.data.projectId,
        parsed.data.referenceId,
        this.correlation(context),
      );
    } catch (error) {
      if (error instanceof PersistenceConflictError && error.code === STUDIO_CHARACTER_NOT_FOUND)
        throw new ApplicationError(error.code, error.message, 'not_found', false);
      throw error;
    }
  }

  /**
   * Takes one generated look off one character (M06-1i §7).
   *
   * The same treatment as a library removal: the link goes, and the asset, its library entry and
   * everything that uses it stay. The result says how many other things still use it.
   */
  public async studioCharacterLookRemove(
    input: unknown,
    context: RequestContext = {},
  ): Promise<StudioCharacterLookRemoveResult> {
    const parsed = studioCharacterLookRemoveSchema.safeParse(input);
    if (!parsed.success) throw this.invalidStudioInput('Character look removal');
    try {
      return this.store.removeStudioCharacterLookAsset(parsed.data, this.correlation(context));
    } catch (error) {
      if (error instanceof PersistenceConflictError)
        throw new ApplicationError(error.code, error.message, 'not_found', false);
      throw error;
    }
  }

  public async studioContentsCreate(
    input: unknown,
    context: RequestContext = {},
  ): Promise<StudioContentView> {
    const parsed = studioContentCreateSchema.safeParse(input);
    if (!parsed.success) throw this.invalidStudioInput('Content');
    try {
      return this.enrichStudioContent(
        this.store.createStudioContent(parsed.data, this.correlation(context)),
      );
    } catch (error) {
      if (error instanceof PersistenceConflictError) {
        if (error.code === STUDIO_PROJECT_INCOMPLETE)
          throw new ApplicationError(error.code, error.message, 'validation', false);
        if (error.code === STUDIO_CONTENT_TITLE_CONFLICT)
          throw new ApplicationError(error.code, error.message, 'conflict', false);
      }
      throw error;
    }
  }

  public async studioWorkspaceContentsCreate(
    input: unknown,
    context: RequestContext = {},
  ): Promise<StudioContentView> {
    const parsed = studioWorkspaceContentCreateSchema.safeParse(input);
    if (!parsed.success) throw this.invalidStudioInput('Content');
    try {
      return this.enrichStudioContent(
        this.store.createStudioWorkspaceContent(parsed.data, this.correlation(context)),
      );
    } catch (error) {
      if (error instanceof PersistenceConflictError) {
        const category = error.code === STUDIO_CONTENT_TITLE_CONFLICT ? 'conflict' : 'validation';
        throw new ApplicationError(error.code, error.message, category, false);
      }
      throw error;
    }
  }

  public async studioSceneCharactersSet(
    input: unknown,
    context: RequestContext = {},
  ): Promise<StudioContentView> {
    const parsed = studioSceneCharactersSetSchema.safeParse(input);
    if (!parsed.success) throw this.invalidStudioInput('Scene characters');
    try {
      return this.enrichStudioContent(
        this.store.setStudioSceneCharacters(
          parsed.data.contentId,
          parsed.data.scenes,
          this.correlation(context),
        ),
      );
    } catch (error) {
      if (error instanceof PersistenceConflictError)
        throw new ApplicationError(error.code, error.message, 'validation', false);
      throw error;
    }
  }

  public async studioContentsList(
    projectId: string,
    context: RequestContext = {},
  ): Promise<StudioContentView[]> {
    this.audit('studio_contents_list', projectId, context);
    return this.store
      .listStudioContents(projectId)
      .map((content) => this.enrichStudioContent(content));
  }

  public async studioContentsGet(
    contentId: string,
    context: RequestContext = {},
  ): Promise<StudioContentView | null> {
    this.audit('studio_contents_get', contentId, context);
    const content = this.store.getStudioContent(contentId);
    return content ? this.enrichStudioContent(content) : null;
  }

  public async studioScriptImport(
    input: unknown,
    context: RequestContext = {},
  ): Promise<StudioScriptImportResult> {
    return this.importStudioScript(input, context);
  }

  public importProductionScript(input: unknown, context: RequestContext): StudioScriptImportResult {
    return this.importStudioScript(input, context);
  }

  private importStudioScript(input: unknown, context: RequestContext): StudioScriptImportResult {
    const parsed = studioScriptImportSchema.safeParse(input);
    if (!parsed.success)
      throw new ApplicationError(
        'STUDIO_SCRIPT_IMPORT_INVALID',
        'Nội dung nhập vượt giới hạn hoặc thiếu thông tin bắt buộc.',
        'validation',
        false,
      );
    const content = this.store.getStudioContent(parsed.data.contentId);
    const script = content ? this.store.getKocScript(content.scriptId) : null;
    if (!content || !script)
      throw new ApplicationError(
        STUDIO_CONTENT_NOT_FOUND,
        'Không tìm thấy kịch bản của nội dung này.',
        'not_found',
        false,
      );
    let preview;
    try {
      preview = parseStudioScriptImport(
        parsed.data.sourceText,
        this.store.listStudioCharacters(content.projectId),
        this.runtimeTruth.providerCapabilities,
        script.scenes.length,
      );
    } catch (error) {
      if (error instanceof StudioScriptImportValidationError)
        throw new ApplicationError(
          'STUDIO_SCRIPT_IMPORT_INVALID',
          error.message,
          'validation',
          false,
        );
      throw error;
    }
    if (parsed.data.mode === 'preview')
      return { contractVersion: 1, preview, committed: false, scriptRevision: null };
    for (const scene of preview.scenes) {
      const allowed = new Set(
        scene.characterSuggestions.flatMap((suggestion) =>
          suggestion.state === 'unique_match' && suggestion.characterId
            ? [suggestion.characterId]
            : [],
        ),
      );
      const accepted = parsed.data.acceptedCharacterIdsBySceneOrder[String(scene.sceneOrder)] ?? [];
      if (accepted.some((characterId) => !allowed.has(characterId)))
        throw new ApplicationError(
          'STUDIO_SCRIPT_IMPORT_CHARACTER_INVALID',
          `Gợi ý nhân vật ở cảnh ${String(scene.sceneOrder)} không còn khớp duy nhất.`,
          'validation',
          false,
        );
    }
    try {
      const imported = this.store.importStudioScript(
        {
          contentId: content.id,
          scriptId: script.id,
          sourceText: parsed.data.sourceText,
          expectedScriptRevision: parsed.data.expectedScriptRevision,
          strategy: parsed.data.strategy,
          title: preview.title,
          summary: preview.summary,
          scenes: preview.scenes,
          acceptedCharacterIdsBySceneOrder: parsed.data.acceptedCharacterIdsBySceneOrder,
        },
        this.correlation(context),
      );
      return {
        contractVersion: 1,
        preview,
        committed: true,
        scriptRevision: imported.revision,
      };
    } catch (error) {
      if (error instanceof PersistenceConflictError)
        throw new ApplicationError(error.code, error.message, 'conflict', false);
      throw error;
    }
  }

  /** Internal application read only; deliberately absent from ControlPlaneServices and transports. */
  public async directorSourceRead(contentId: string) {
    const content = this.store.getStudioContent(contentId);
    const script = content ? this.store.getKocScript(content.scriptId) : null;
    if (!content || !script)
      throw new ApplicationError(STUDIO_CONTENT_NOT_FOUND, 'Content not found', 'not_found', false);
    const store = this.store as ApplicationPersistencePort & Partial<DirectorSourcePersistencePort>;
    if (!store.readDirectorSourceBatches)
      throw new ApplicationError(
        'DIRECTOR_SOURCE_UNSUPPORTED',
        'Director source read unavailable',
        'validation',
        false,
      );
    return directorSourceRead({
      contentId: content.id,
      scriptId: script.id,
      scriptRevision: script.revision,
      snapshot: store.readDirectorSourceBatches(content.id),
      intake: {
        characters: this.store.listStudioCharacters(content.projectId),
        providers: this.runtimeTruth.providerCapabilities,
      },
    });
  }

  /** Read current shot facts through the M09C compiler, plus the take's immutable saved prompt. */
  public async studioAiQcTakeFacts(
    input: AiQcSourceKey,
  ): Promise<Omit<AiQcTakeFacts, 'promptSource' | 'pass0'>> {
    const content = this.store.getStudioContent(input.contentId);
    if (!content) throw new Error('AI_QC_CONTENT_MISSING');
    const library = this.store.editorLibrary?.(input.contentId);
    const item = library?.scenes
      .flatMap((scene) => scene.shots.map((shot) => ({ scene, shot })))
      .find(({ shot }) => shot.takes.some((take) => take.assetId === input.assetId));
    const asset = this.store.getAsset(input.assetId);
    const link = asset
      ? this.store
          .listStudioContentGenerationLinks(input.contentId)
          .find((link) => link.jobId === asset.jobId)
      : undefined;
    const imported =
      !asset &&
      library?.importedSources?.some(
        (source) => source.importedAssetId === input.assetId && !source.archivedAt,
      );
    const importedShot =
      imported && input.shot
        ? library?.scenes
            .flatMap((scene) => scene.shots.map((shot) => ({ scene, shot })))
            .find(
              ({ scene, shot }) =>
                scene.sceneOrder === input.shot?.sceneOrder &&
                !shot.archived &&
                (shot.shotId ?? 'implicit:' + String(scene.sceneOrder)) === input.shot?.shotId,
            )
        : undefined;
    if (imported && !importedShot) throw new Error('AI_QC_SHOT_CONTEXT_REQUIRED');
    const sceneOrder = item?.scene.sceneOrder ?? link?.sceneOrder ?? importedShot?.scene.sceneOrder;
    if (sceneOrder === undefined || (asset && asset.projectId !== content.projectId))
      throw new Error('AI_QC_TAKE_MISSING');
    const shotId =
      item?.shot.shotId ?? importedShot?.shot.shotId ?? 'implicit:' + String(sceneOrder);
    const intent = asset ? this.store.getGenerationIntent(asset.jobId) : null;
    const draft = this.store.getStudioGenerationDraft({
      contentId: content.id,
      sceneOrder,
      targetKind: 'content_result',
      ...(shotId.startsWith('implicit:') ? {} : { shotId }),
    });
    const model = intent?.settings.model ?? draft?.configuration.model ?? null;
    const videoModels = this.runtimeTruth.providerCapabilities
      .flatMap((p) => p.capabilities)
      .filter((c) => c.mediaType === 'video')
      .flatMap((c) => c.models);
    // Archived takes remain reviewable after their generation model is retired.
    // This target only compiles current shot context; facts retain the actual take model.
    const contextModel = model && videoModels.includes(model) ? model : videoModels[0];
    if (!contextModel) throw new Error('AI_QC_MODEL_CONTEXT_MISSING');
    const keys =
      intent?.references.flatMap((reference) =>
        reference.kind === 'local_managed_asset'
          ? [reference.referenceId]
          : reference.kind === 'managed_asset'
            ? [reference.assetId]
            : [],
      ) ?? [];
    const prepared = await this.studioPromptAssistContext({
      projectId: content.projectId,
      contentId: content.id,
      shotId,
      preset: 'film',
      note: '',
      currentPrompt: intent?.prompt ?? draft?.configuration.promptOverride ?? '',
      attachedReferenceKeys: keys,
      target: {
        providerId: 'google_flow',
        model: contextModel,
        targetKind: 'shot_video',
        aspectRatio: intent?.settings.aspectRatio ?? draft?.configuration.aspect ?? '9:16',
        ...(intent?.settings.mediaType === 'video' && contextModel === model
          ? {
              generationDuration: intent.settings.duration,
              ...(intent.settings.videoMode ? { videoMode: intent.settings.videoMode } : {}),
            }
          : {}),
      },
    });
    return {
      projectId: content.projectId,
      contentId: content.id,
      shotId,
      sceneOrder,
      assetId: input.assetId,
      jobId: asset?.jobId ?? null,
      takeOrigin: imported ? 'imported' : 'generated',
      model,
      savedPrompt:
        intent?.prompt ?? draft?.configuration.promptOverride ?? prepared.package.renderedText,
      maxPromptChars: prepared.package.target.maxChars,
      context: prepared.context,
    };
  }

  public studioPromptBatchInputs(input: PromptBatchRequest): StudioPromptAssistRequest[] {
    const content = this.store.getStudioContent(input.contentId);
    const script = content ? this.store.getKocScript(content.scriptId) : null;
    if (!content || content.projectId !== input.projectId || !script || content.kind !== 'video')
      throw new Error('INVALID_INPUT');
    const routes = this.runtimeTruth.providerCapabilities.flatMap((provider) =>
      provider.capabilities
        .filter((cap) => cap.mediaType === 'video' && cap.models.length > 0)
        .map((cap) => ({ providerId: provider.id, cap })),
    );
    const fallback = routes[0];
    if (!fallback) throw new Error('INVALID_INPUT');
    return script.scenes.flatMap((scene) => {
      const detail = content.sceneDetails?.[String(scene.order)];
      const active = (detail?.shots ?? [])
        .filter((shot) => !shot.archived)
        .sort((a, b) => (a.shotOrder ?? 0) - (b.shotOrder ?? 0));
      return (active.length ? active : [undefined]).map((shot) => {
        const draft = this.store.getStudioGenerationDraft({
          contentId: content.id,
          sceneOrder: scene.order,
          targetKind: 'content_result',
          ...(shot && !shot.isPrimary ? { shotId: shot.shotId } : {}),
        })?.configuration;
        const durations = fallback.cap.durations;
        const requested = shot?.durationSeconds ?? scene.durationSeconds;
        const fallbackDuration = [...durations].sort(
          (a, b) =>
            Math.abs(Number.parseInt(a) - requested) - Math.abs(Number.parseInt(b) - requested),
        )[0];
        const duration = draft?.duration || fallbackDuration;
        const slots = draft?.referenceSlots;
        return {
          ...input,
          shotId: shot?.shotId ?? 'implicit:' + String(scene.order),
          note: '',
          currentPrompt: draft?.promptOverride ?? '',
          attachedReferenceKeys: slots?.map((slot) => slot.key) ?? draft?.pickedReferenceKeys ?? [],
          ...(slots ? { attachedReferences: slots } : {}),
          sourceRevision: {
            scriptRevision: script.revision,
            shotContentRevision: shot?.contentRevision ?? null,
          },
          target: {
            providerId: draft?.providerId || fallback.providerId,
            model: draft?.model || fallback.cap.models[0]!,
            targetKind: 'shot_video' as const,
            aspectRatio:
              draft?.aspect ||
              content.defaultFormat?.aspect ||
              fallback.cap.aspectRatios[0] ||
              '9:16',
            ...(duration ? { generationDuration: duration } : {}),
            ...(draft?.videoMode ? { videoMode: draft.videoMode } : {}),
          },
        };
      });
    });
  }

  public studioPromptRepairInput(
    facts: Omit<AiQcTakeFacts, 'promptSource' | 'pass0'>,
    qcPreset: PromptAssistPreset,
    savedShotPreset?: (source: PromptSource) => PromptAssistPreset | undefined,
  ): StudioPromptAssistRequest {
    const intent = facts.jobId ? this.store.getGenerationIntent(facts.jobId) : null;
    const content = this.store.getStudioContent(facts.contentId);
    if (!content || content.projectId !== facts.projectId) throw new Error('INVALID_INPUT');
    const draft = this.store.getStudioGenerationDraft({
      contentId: content.id,
      sceneOrder: facts.sceneOrder,
      targetKind: 'content_result',
      ...(facts.shotId.startsWith('implicit:') ||
      content.sceneDetails?.[String(facts.sceneOrder)]?.shots?.some(
        (shot) => shot.shotId === facts.shotId && shot.isPrimary,
      )
        ? {}
        : { shotId: facts.shotId }),
    })?.configuration;
    const capability = this.runtimeTruth.providerCapabilities.flatMap((provider) =>
      provider.capabilities
        .filter((item) => item.mediaType === 'video')
        .map((item) => ({ provider, item })),
    );
    const model = intent?.settings.model ?? draft?.model;
    const route =
      capability.find(({ item }) => model && item.models.includes(model)) ?? capability[0];
    if (!route) throw new Error('INVALID_INPUT');
    const video = intent?.settings.mediaType === 'video' ? intent.settings : null;
    const videoMode = video?.videoMode ?? draft?.videoMode;
    const duration = video?.duration ?? draft?.duration;
    return {
      projectId: facts.projectId,
      contentId: facts.contentId,
      shotId: facts.shotId,
      preset: (draft?.promptSource && savedShotPreset?.(draft.promptSource)) ?? qcPreset,
      note: '',
      currentPrompt: facts.savedPrompt,
      attachedReferenceKeys:
        intent?.references.flatMap((reference) =>
          reference.kind === 'local_managed_asset'
            ? [reference.referenceId]
            : reference.kind === 'managed_asset'
              ? [reference.assetId]
              : [],
        ) ??
        draft?.referenceSlots?.map((slot) => slot.key) ??
        draft?.pickedReferenceKeys ??
        [],
      target: {
        providerId: route.provider.id,
        model: model && route.item.models.includes(model) ? model : route.item.models[0]!,
        targetKind: 'shot_video',
        aspectRatio: video?.aspectRatio ?? draft?.aspect ?? facts.context.fixed.aspectRatio,
        ...(model && route.item.models.includes(model) && duration
          ? { generationDuration: duration }
          : {}),
        ...(model && route.item.models.includes(model) && videoMode ? { videoMode } : {}),
      },
    };
  }

  public async studioPromptAssistPackage(
    input: StudioPromptAssistRequest,
  ): Promise<PromptPackageV1> {
    return (await this.studioPromptAssistContext(input)).package;
  }

  public async studioPromptAssistContext(input: StudioPromptAssistRequest) {
    const content = this.store.getStudioContent(input.contentId);
    if (content?.projectId !== input.projectId) throw new Error('INVALID_INPUT');
    const script = this.store.getKocScript(content.scriptId);
    if (!script) throw new Error('INVALID_INPUT');
    let shot = Object.values(content.sceneDetails ?? {})
      .flatMap((detail) => detail.shots ?? [])
      .find((item) => item.shotId === input.shotId && !item.archived);
    const sceneOrder = shot?.sceneOrder ?? Number(input.shotId.replace('implicit:', ''));
    if (!shot && input.shotId === 'implicit:' + String(sceneOrder))
      shot = content.sceneDetails?.[String(sceneOrder)]?.shots?.find(
        (s) => s.isPrimary && !s.archived,
      );
    const scene = script?.scenes.find((item) => item.order === sceneOrder);
    const characterIds = content.sceneCharacterIds?.[String(sceneOrder)];
    if (!scene || (!shot && input.shotId !== 'implicit:' + String(sceneOrder)))
      throw new Error('INVALID_INPUT');
    const ordered = (script?.scenes ?? []).flatMap((s) => {
      const shots = content.sceneDetails?.[String(s.order)]?.shots
        ?.filter((x) => !x.archived)
        .sort((a, b) => (a.shotOrder ?? 0) - (b.shotOrder ?? 0));
      return shots?.length
        ? shots.map((x) => ({ id: x.shotId, text: x.visualDescription }))
        : [{ id: 'implicit:' + String(s.order), text: s.description }];
    });
    const position = ordered.findIndex((s) => s.id === (shot?.shotId ?? input.shotId));
    let director: Record<string, unknown> | undefined;
    if (shot) {
      const source = await this.directorSourceRead(content.id);
      const batch = source.batches.find(
        (b) => b.state === 'ready' && b.specs.some((s) => s.shotId === shot.shotId),
      );
      const binding = batch?.specs.find((s) => s.shotId === shot.shotId);
      const spec = batch?.sidecar?.scenes
        .flatMap((s) => s.shots)
        .find((s) => s.shotSpecId === binding?.shotSpecId);
      const original = spec?.extensions.director;
      if (
        binding?.shotState === 'current' &&
        original &&
        typeof original === 'object' &&
        !Array.isArray(original)
      )
        director = original;
    }
    return prepareCurrentShotPrompt({
      request: input,
      scriptRevision: script.revision,
      ...(director ? { director } : {}),
      continuity: {
        previous: ordered[position - 1]?.text.slice(0, 800) ?? null,
        next: ordered[position + 1]?.text.slice(0, 800) ?? null,
      },
      scene,
      shot,
      detail: content.sceneDetails?.[String(sceneOrder)],
      ...(characterIds ? { characterIds } : {}),
      characters: this.store.listStudioCharacters(input.projectId),
      providers: this.runtimeTruth.providerCapabilities,
      ...this.directorPreviewMaterials(input.projectId),
    });
  }

  public async studioDirectorShotProposal(input: unknown): Promise<DirectorShotProposalView> {
    return this.directorShotProposalWithPackage(input);
  }

  private async directorShotProposalWithPackage(
    input: unknown,
    onPackage?: (pkg: PromptPackageV1) => void,
  ): Promise<DirectorShotProposalView> {
    const parsed = directorShotProposalSchema.safeParse(input);
    if (!parsed.success)
      throw new ApplicationError(
        'STUDIO_DIRECTOR_SHOT_PROPOSAL_INVALID',
        'Invalid shot proposal input',
        'validation',
        false,
      );
    const content = this.store.getStudioContent(parsed.data.contentId);
    if (!content)
      throw new ApplicationError(STUDIO_CONTENT_NOT_FOUND, 'Content not found', 'not_found', false);
    return directorShotProposal(parsed.data, {
      ...(onPackage ? { onPackage } : {}),
      repairContext:
        (
          this.store as ApplicationPersistencePort & Partial<ShotRepairContextPort>
        ).readStudioShotRepairContext?.(parsed.data) ?? null,
      source: await this.directorSourceRead(content.id),
      projectId: content.projectId,
      characters: this.store.listStudioCharacters(content.projectId),
      providers: this.runtimeTruth.providerCapabilities,
      ...this.directorPreviewMaterials(content.projectId),
    });
  }

  /**
   * WS-M09-I1 — the stateless Director preview (report §4 I-1). Read-only: the M06 gate with the
   * same inputs as `studioScriptImport` preview mode, then the M09A/B/C engines over the project's
   * real characters, library and references. It writes its one audit row and nothing else; no draft,
   * slot, approval, job, library, script or shot is touched, and nothing is generated or sent.
   */
  public async studioDirectorPreview(
    input: unknown,
    context: RequestContext = {},
  ): Promise<DirectorPreviewView> {
    const parsed = studioDirectorPreviewSchema.safeParse(input);
    if (!parsed.success) {
      if (parsed.error.issues.some((issue) => issue.path[0] === 'target'))
        throw new ApplicationError(
          'STUDIO_DIRECTOR_PREVIEW_INVALID',
          'Tuyến tạo đã chọn không hợp lệ.',
          'validation',
          false,
        );
      // The same refusal `studioScriptImport` gives for the same source and content id.
      throw new ApplicationError(
        'STUDIO_SCRIPT_IMPORT_INVALID',
        'Nội dung nhập vượt giới hạn hoặc thiếu thông tin bắt buộc.',
        'validation',
        false,
      );
    }
    const content = this.store.getStudioContent(parsed.data.contentId);
    const script = content ? this.store.getKocScript(content.scriptId) : null;
    if (!content || !script)
      throw new ApplicationError(
        STUDIO_CONTENT_NOT_FOUND,
        'Không tìm thấy kịch bản của nội dung này.',
        'not_found',
        false,
      );
    this.audit('studio_director_preview', content.id, context);
    const materials = this.directorPreviewMaterials(content.projectId);
    try {
      return directorPreview({
        sourceText: parsed.data.sourceText,
        characters: this.store.listStudioCharacters(content.projectId),
        providers: this.runtimeTruth.providerCapabilities,
        existingSceneCount: script.scenes.length,
        projectId: content.projectId,
        ...materials,
        target: parsed.data.target,
      });
    } catch (error) {
      if (error instanceof StudioScriptImportValidationError)
        throw new ApplicationError(
          'STUDIO_SCRIPT_IMPORT_INVALID',
          error.message,
          'validation',
          false,
        );
      throw error;
    }
  }

  /**
   * PO Q7: the catalog read behind the Director preview. One row past the cap tells a complete
   * read from a truncated one; a truncated read is honestly incomplete, so an absent material is
   * `catalog_incomplete` and never `missing` (D-229). References are read the same way, archived
   * included, so an archived reference is named as archived rather than missing.
   */
  private directorPreviewMaterials(projectId: string) {
    const cap = DIRECTOR_PREVIEW_LIBRARY_CAP;
    const library = this.store.listStudioProjectLibrary(projectId, cap + 1);
    const references = this.store.listKocReferences({
      projectId,
      includeArchived: true,
      limit: cap + 1,
    });
    return {
      library: library.slice(0, cap),
      references: references.slice(0, cap),
      libraryComplete: library.length <= cap && references.length <= cap,
    };
  }

  /**
   * Imports a whole campaign in one action (M06-1c §8.2).
   *
   * Preview writes nothing and states the size of what would be written — day count, content count,
   * total scenes, and a per-day list — because importing thirty days creates thirty days' worth of
   * content items and a person is entitled to see that before confirming. Commit is one atomic
   * write in the store: everything, or nothing.
   */
  public async studioPlanImport(
    input: unknown,
    context: RequestContext = {},
  ): Promise<StudioPlanImportResult> {
    const parsed = studioPlanImportSchema.safeParse(input);
    if (!parsed.success)
      throw new ApplicationError(
        STUDIO_PLAN_IMPORT_INVALID,
        'Nội dung nhập vượt giới hạn hoặc thiếu thông tin bắt buộc.',
        'validation',
        false,
      );
    const project = this.store.getStudioProject(parsed.data.projectId);
    if (!project)
      throw new ApplicationError(
        STUDIO_PROJECT_INCOMPLETE,
        'Không tìm thấy dự án này.',
        'not_found',
        false,
      );
    const existing = this.store.listStudioContents(parsed.data.projectId);
    let preview;
    try {
      preview = parseStudioPlanImport(
        parsed.data.sourceText,
        this.store.listStudioCharacters(parsed.data.projectId),
        this.runtimeTruth.providerCapabilities,
        existing.length,
      );
    } catch (error) {
      if (error instanceof StudioScriptImportValidationError)
        throw new ApplicationError(STUDIO_PLAN_IMPORT_INVALID, error.message, 'validation', false);
      throw error;
    }
    if (parsed.data.mode === 'preview')
      return { contractVersion: 1, preview, committed: false, createdContentIds: [] };
    // A suggestion binds only on the person's confirm, and only where it was actually unique. A
    // caller naming any other character is refused rather than quietly ignored.
    for (const day of preview.days) {
      for (const [contentIndex, content] of day.contents.entries()) {
        for (const scene of content.scenes) {
          const allowed = new Set(
            scene.characterSuggestions.flatMap((suggestion) =>
              suggestion.state === 'unique_match' && suggestion.characterId
                ? [suggestion.characterId]
                : [],
            ),
          );
          const key = `${String(day.day)}:${String(contentIndex + 1)}:${String(scene.sceneOrder)}`;
          const accepted = parsed.data.acceptedCharacterIdsByContentKey[key] ?? [];
          if (accepted.some((characterId) => !allowed.has(characterId)))
            throw new ApplicationError(
              'STUDIO_PLAN_IMPORT_CHARACTER_INVALID',
              `Gợi ý nhân vật ở ngày ${String(day.day)}, cảnh ${String(scene.sceneOrder)} không còn khớp duy nhất.`,
              'validation',
              false,
            );
        }
      }
    }
    try {
      const createdContentIds = this.store.importStudioPlan(
        {
          projectId: parsed.data.projectId,
          strategy: parsed.data.strategy,
          days: preview.days,
          startDate: preview.startDate,
          acceptedCharacterIdsByContentKey: parsed.data.acceptedCharacterIdsByContentKey,
        },
        this.correlation(context),
      );
      return { contractVersion: 1, preview, committed: true, createdContentIds };
    } catch (error) {
      if (error instanceof PersistenceConflictError)
        throw new ApplicationError(error.code, error.message, 'conflict', false);
      throw error;
    }
  }

  /**
   * Records the candidate a person chose as a scene's media (M06-1f §3).
   *
   * The Studio never decides this. Where a generation returned one usable candidate the store
   * recorded it as `generation` because there was nothing to choose; where it returned several,
   * nothing is recorded until somebody says which, and the surface that consumes it refuses in the
   * meantime rather than silently taking the first.
   */
  public async studioSceneFrameChoose(
    input: unknown,
    context: RequestContext = {},
  ): Promise<StudioContentView> {
    const parsed = studioSceneFrameChooseSchema.safeParse(input);
    if (!parsed.success) throw this.invalidStudioInput('Scene frame choice');
    try {
      const { shotId, ...choice } = parsed.data;
      return this.store.chooseStudioSceneFrame(
        { ...choice, ...(shotId === undefined ? {} : { shotId }) },
        this.correlation(context),
      );
    } catch (error) {
      if (error instanceof PersistenceConflictError)
        throw new ApplicationError(error.code, error.message, 'conflict', false);
      throw error;
    }
  }

  /**
   * The four shot writers (M06-2a, design §1.4.3).
   *
   * Application services the Studio — and any future MCP tool — share (AGENTS.md rule 9); no MCP tool
   * is added. A saved shot's duration is flagged by the same rule an imported one is: flagged against
   * the configured providers, never clamped.
   */
  public async studioShotSave(
    input: unknown,
    context: RequestContext = {},
  ): Promise<StudioShotWriteResult> {
    const parsed = studioShotSaveSchema.safeParse(input);
    if (!parsed.success) throw this.invalidStudioInput('Scene shot');
    return this.studioShotWrite(() =>
      this.store.saveStudioShot(
        {
          ...parsed.data,
          durationCompatibility: durationCompatibility(
            parsed.data.fields.durationSeconds,
            this.runtimeTruth.providerCapabilities,
          ),
        },
        this.correlation(context),
      ),
    );
  }

  public async studioShotReorder(
    input: unknown,
    context: RequestContext = {},
  ): Promise<StudioShotWriteResult> {
    const parsed = studioShotReorderSchema.safeParse(input);
    if (!parsed.success) throw this.invalidStudioInput('Scene shot order');
    return this.studioShotWrite(() =>
      this.store.reorderStudioShots(parsed.data, this.correlation(context)),
    );
  }

  public async studioShotRemove(
    input: unknown,
    context: RequestContext = {},
  ): Promise<StudioShotWriteResult> {
    const parsed = studioShotRemoveSchema.safeParse(input);
    if (!parsed.success) throw this.invalidStudioInput('Scene shot removal');
    return this.studioShotWrite(() =>
      this.store.removeStudioShot(parsed.data, this.correlation(context)),
    );
  }

  public async studioShotRestore(
    input: unknown,
    context: RequestContext = {},
  ): Promise<StudioShotWriteResult> {
    const parsed = studioShotRestoreSchema.safeParse(input);
    if (!parsed.success) throw this.invalidStudioInput('Scene shot restore');
    return this.studioShotWrite(() =>
      this.store.restoreStudioShot(parsed.data, this.correlation(context)),
    );
  }

  /**
   * The implicit shot's save (M06-2b). Its duration is flagged by the same rule a shot's is; its
   * visual description and duration land in the M05 script scene exactly as a scene edit does.
   */
  public async studioImplicitShotSave(
    input: unknown,
    context: RequestContext = {},
  ): Promise<StudioImplicitShotWriteResult> {
    const parsed = studioImplicitShotSaveSchema.safeParse(input);
    if (!parsed.success) throw this.invalidStudioInput('Scene shot');
    try {
      return this.store.saveStudioImplicitShot(
        {
          ...parsed.data,
          durationCompatibility: durationCompatibility(
            parsed.data.fields.durationSeconds,
            this.runtimeTruth.providerCapabilities,
          ),
        },
        this.correlation(context),
      );
    } catch (error) {
      if (error instanceof PersistenceConflictError)
        throw new ApplicationError(error.code, error.message, 'conflict', false);
      throw error;
    }
  }

  private studioShotWrite(write: () => StudioShotWriteResult): StudioShotWriteResult {
    try {
      return write();
    } catch (error) {
      if (error instanceof PersistenceConflictError)
        throw new ApplicationError(error.code, error.message, 'conflict', false);
      throw error;
    }
  }

  /**
   * Answers one of a scene's declared reference requirements (M06-1f §5).
   *
   * The requirement stays on the scene afterwards; what changes is that it now names the reference
   * that satisfies it, so the surface can show what resolved it and the generation can stop
   * refusing. Resolving it again with a different reference replaces the answer.
   */
  public async studioSceneReferenceRequirementResolve(
    input: unknown,
    context: RequestContext = {},
  ): Promise<StudioContentView> {
    const parsed = studioSceneReferenceRequirementResolveSchema.safeParse(input);
    if (!parsed.success) throw this.invalidStudioInput('Scene reference requirement');
    try {
      return this.store.resolveStudioSceneReferenceRequirement(
        parsed.data,
        this.correlation(context),
      );
    } catch (error) {
      if (error instanceof PersistenceConflictError)
        throw new ApplicationError(error.code, error.message, 'conflict', false);
      throw error;
    }
  }

  /**
   * Takes an item out of a project's library (M06-1h §5).
   *
   * The collection changes and nothing else does: the asset, its reference and everything that uses
   * them stay exactly as they were, and the result says how many things still use it.
   */
  public async studioProjectLibraryRemove(
    input: unknown,
    context: RequestContext = {},
  ): Promise<StudioProjectLibraryRemoveResult> {
    const parsed = studioProjectLibraryRemoveSchema.safeParse(input);
    if (!parsed.success) throw this.invalidStudioInput('Project library removal');
    try {
      return this.store.removeStudioProjectLibraryItem(parsed.data, this.correlation(context));
    } catch (error) {
      if (error instanceof PersistenceConflictError)
        throw new ApplicationError(error.code, error.message, 'not_found', false);
      throw error;
    }
  }

  public async studioGenerationDraftGet(input: unknown, context: RequestContext = {}) {
    const parsed = studioGenerationDraftKeySchema.safeParse(input);
    if (!parsed.success) throw this.invalidStudioInput('Generation draft');
    this.audit('studio_generation_draft_get', parsed.data.contentId, context);
    const { shotId, ...key } = parsed.data;
    try {
      return this.store.getStudioGenerationDraft({
        ...key,
        ...(shotId === undefined ? {} : { shotId }),
      });
    } catch (error) {
      // M06-2b: a key naming a shot outside its scene is a named refusal, not a raw failure.
      if (error instanceof PersistenceConflictError)
        throw new ApplicationError(error.code, error.message, 'conflict', false);
      throw error;
    }
  }
  public async studioGenerationDraftSave(input: unknown, context: RequestContext = {}) {
    return this.saveStudioGenerationDraft(input, context);
  }

  public saveProductionPromptDraft(input: unknown, context: RequestContext): StudioGenerationDraft {
    return this.saveStudioGenerationDraft(input, context);
  }

  private saveStudioGenerationDraft(
    input: unknown,
    context: RequestContext,
  ): StudioGenerationDraft {
    const parsed = studioGenerationDraftSaveSchema.safeParse(input);
    if (!parsed.success) throw this.invalidStudioInput('Generation draft');
    const configuration = parsed.data.configuration;
    if (configuration.providerId === 'google_flow' && configuration.promptOverride !== null)
      configuration.promptOverride = normalizePromptLineBreaks(configuration.promptOverride);
    const videoRoute = this.runtimeTruth.providerCapabilities
      .find((provider) => provider.id === configuration.providerId)
      ?.capabilities.find(
        (capability) =>
          capability.mediaType === 'video' && capability.models.includes(configuration.model),
      );
    if (
      videoRoute &&
      !providerDurationValues(videoRoute, configuration.videoMode).includes(configuration.duration)
    ) {
      throw new ApplicationError(
        'GENERATION_DURATION_UNSUPPORTED',
        'Duration is unsupported for the selected model and mode',
        'validation',
        false,
      );
    }
    try {
      const { shotId, ...draft } = parsed.data;
      return this.store.saveStudioGenerationDraft(
        { ...draft, ...(shotId === undefined ? {} : { shotId }) },
        this.correlation(context),
      );
    } catch (error) {
      if (error instanceof PersistenceConflictError)
        throw new ApplicationError(error.code, error.message, 'conflict', false);
      throw error;
    }
  }

  public async studioContentResults(
    contentId: string,
    context: RequestContext = {},
  ): Promise<StudioSceneResultView[]> {
    const requestedAt = new Date().toISOString();
    const recordRead = (results: StudioSceneResultView[]) => {
      const generations = results.flatMap((scene) => scene.generations);
      const resultBearing = generations
        .map((generation) => ({
          jobId: generation.jobId,
          resultIds: generation.candidates.flatMap((candidate) => candidate.resultId ?? []),
        }))
        .filter((generation) => generation.resultIds.length > 0);
      const resultIds = [...new Set(resultBearing.flatMap((generation) => generation.resultIds))];
      this.store.recordAudit(this.correlation(context), 'studio_content_results', contentId, {
        contentId,
        requestedAt,
        completedAt: new Date().toISOString(),
        resultCount: resultIds.length,
        resultIds,
        jobIds: [...new Set(resultBearing.map((generation) => generation.jobId))],
      });
    };
    const content = this.store.getStudioContent(contentId);
    if (!content) {
      recordRead([]);
      return [];
    }
    const script = this.store.getKocScript(content.scriptId);
    if (!script) {
      recordRead([]);
      return [];
    }
    const linkedByScene = new Map<number, string[]>();
    for (const link of this.store.listStudioContentGenerationLinks(contentId)) {
      const ids = linkedByScene.get(link.sceneOrder) ?? [];
      ids.push(link.jobId);
      linkedByScene.set(link.sceneOrder, ids);
    }
    const results = script.scenes.map((scene) => {
      const generations = (linkedByScene.get(scene.order) ?? []).flatMap((jobId) => {
        const job = this.store.getJob(jobId);
        return job ? [this.studioGenerationResult(job)] : [];
      });
      return {
        sceneOrder: scene.order,
        sceneLabel: scene.description,
        requestedOutputCount: generations.reduce(
          (total, generation) => total + generation.requestedOutputCount,
          0,
        ),
        usableOutputCount: generations.reduce(
          (total, generation) => total + generation.usableOutputCount,
          0,
        ),
        generations,
      };
    });
    recordRead(results);
    return results;
  }

  /**
   * The global Job Center read (M06-1k §3).
   *
   * One question this surface answers that no per-project read can: *across everything I have, what
   * needs me?* It returns every durable job with the three facts that place it — project, content,
   * scene — and the projection is applied in `contracts`, shared with Kết quả and Hoạt động. Nothing
   * here computes a status, a bucket or an ordinal.
   *
   * **No job is dropped for want of metadata.** A job with a scene link is placed by that link, in
   * the same order the local surfaces read it, so the ordinal matches. A job with only a target row
   * is placed under its project as untargeted. A job with neither is placed by its own `project_id`.
   * Only a job with no project at all reaches `Chưa phân loại`, and that is the population most
   * likely to be the problem, so it is the easiest to find rather than the hardest.
   */
  public async studioJobCenter(context: RequestContext = {}): Promise<StudioJobCenterView> {
    this.audit('studio_job_center', null, context);
    const studioProjects = this.store.listStudioProjects();
    const contents = studioProjects.flatMap((project) =>
      this.store.listStudioContents(project.projectId).map((content) => ({
        contentId: content.id,
        projectId: project.projectId,
        contentTitle: content.title,
        scriptId: content.scriptId,
      })),
    );
    const sceneLabels = contents.flatMap((content) =>
      (this.store.getKocScript(content.scriptId)?.scenes ?? []).map((scene) => ({
        contentId: content.contentId,
        sceneOrder: scene.order,
        sceneLabel: scene.description,
      })),
    );
    // The scene link is the authority on placement, because it is what the content surfaces read and
    // therefore what the scene-local ordinal is derived from. The target row is the fallback, and it
    // is the only placement a character look or a library generation ever has.
    const linkByJob = new Map(
      this.store
        .listAllStudioContentGenerationLinks()
        .map((link) => [link.jobId, { contentId: link.contentId, sceneOrder: link.sceneOrder }]),
    );
    const targetByJob = new Map(
      this.store.listStudioGenerationTargets().map((target) => [target.jobId, target]),
    );
    const contentProject = new Map(
      contents.map((content) => [content.contentId, content.projectId]),
    );
    const total = this.store.countJobs();
    const jobs = this.store.listJobs({ limit: STUDIO_JOB_CENTER_JOB_LIMIT });
    const entries = jobs.map((job) => {
      const link = linkByJob.get(job.id);
      const target = targetByJob.get(job.id);
      const contentId = link?.contentId ?? target?.contentId ?? null;
      return {
        generation: this.studioGenerationResult(job),
        // A job's own row is the strongest claim to a project; the target and the content it is
        // linked to are read only when the row carries none. `jobs.project_id` is `NOT NULL` today,
        // so `Chưa phân loại` is empty on this database — and it still exists, because a projection
        // that has nowhere to put a job is how a job disappears.
        projectId:
          (job.projectId || null) ??
          target?.projectId ??
          (contentId ? (contentProject.get(contentId) ?? null) : null),
        contentId,
        sceneOrder: link?.sceneOrder ?? target?.sceneOrder ?? null,
      };
    });
    /*
     * Every project row, named by its own row (M06-1k2 §4).
     *
     * `listStudioProjects` inner-joins `studio_project_metadata`, so a project created before that
     * table existed — or by any path that does not write it — is absent from it entirely. Two of the
     * Product Owner's projects are exactly that: "M05 Paid Acceptance 2026-09-04" with 19 jobs and
     * "M01 Host Verification" with 1, both with a perfectly good `projects.name`, both rendering as
     * *Dự án chưa đặt tên* because the projection had no name to give. No project in that database
     * has a blank name; the label was never about blank names.
     *
     * `listStudioProjects` is left exactly as it is, because its contract — the projects that are
     * Studio workspaces — is what its other callers ask for. This read asks a different question,
     * "which projects do these jobs belong to", and answers it from the project rows themselves,
     * preferring the Studio name where one exists.
     */
    const studioNames = new Map(
      studioProjects.map((project) => [project.projectId, project.projectName]),
    );
    const projects = this.store.listProjects().map((project) => ({
      projectId: project.id,
      // An empty Studio name is absent for this display purpose; keep the base project name.
      // eslint-disable-next-line @typescript-eslint/prefer-nullish-coalescing
      projectName: studioNames.get(project.id) || project.name,
    }));
    return {
      contractVersion: 1,
      projects,
      contents: contents.map(({ contentId, projectId, contentTitle }) => ({
        contentId,
        projectId,
        contentTitle,
      })),
      sceneLabels,
      entries,
      truncated: total > entries.length,
      totalJobCount: total,
    };
  }

  /**
   * What a Retry of one job would carry, and whether it may run (M06-1k §5).
   *
   * This is the card, computed where the durable rows are: the predecessor's own immutable intent,
   * the settings and references it carried, the ceiling it was authorized to spend, and a digest of
   * all of it. The click sends that digest back and the enqueue recomputes it, so a retry either
   * runs the request the person saw or degrades and says which part moved (§5 item 2a).
   *
   * It creates nothing and changes nothing. Every gate — preflight, the approval record, the presence
   * proof, the reservation — still runs afterwards, through the same path a first run takes.
   */
  public async studioJobRetryPlan(
    jobId: string,
    context: RequestContext = {},
  ): Promise<StudioRetryPlanView | null> {
    this.audit('studio_job_retry_plan', jobId, context);
    const job = this.store.getJob(jobId);
    if (!job) return null;
    const projected = projectStudioJob(this.studioGenerationResult(job));
    const intent = this.store.getGenerationIntent(jobId);
    const authorization = this.store.getLiveJobAuthorization(jobId);
    const placement = targetByJobPlacement(this.store.listStudioGenerationTargets(), jobId);
    // M06-2c1. The predecessor's stored shot reference, verbatim, so the Retry lands on its shot.
    const storedShotId = placement
      ? (this.store.resolvedShotOfJob(jobId)?.storedShotId ?? null)
      : null;
    const target =
      placement && storedShotId !== null ? { ...placement, shotId: storedShotId } : placement;
    const providerRefusal = intent
      ? currentProviderGenerationRefusal(
          this.store,
          this.runtimeTruth,
          job.projectId,
          LIVE_PROVIDER_CAPABILITY_ID,
          intent.settings,
        )
      : null;
    // Whether the predecessor's one permitted generation was actually spent. `provider_executions` is
    // written immediately before the Create click and `onConsequentialActionStarting` refuses without
    // one, so no execution row and no submit lifecycle means nothing was sent — which is exactly the
    // case the existing release route was built for (D-107).
    const evidence = authorization ? this.store.liveAuthorizationReleaseEvidence(jobId) : null;
    const submitted = evidence
      ? evidence.providerExecutionCount > 0 || evidence.submitLifecycleCount > 0
      : false;
    const alreadyReleased = authorization
      ? this.store
          .listLiveAuthorizationReleases(authorization.approvalRequestId)
          .some((release) => release.releasedJobId === jobId)
      : false;
    const verdict = evidence ? evaluateLiveAuthorizationRelease(evidence) : null;
    const release = {
      required: Boolean(authorization) && !submitted && !alreadyReleased,
      permitted: alreadyReleased || (verdict?.releasable ?? false),
      refusalCode: verdict && !verdict.releasable ? verdict.code : null,
    };
    const script = authorization ? this.store.getKocScript(authorization.scriptId) : null;
    const profile = script ? this.store.getKocProfile(script.profileId) : null;
    // M06-2a, Amendment A02 §2 (M1). The shot the predecessor resolves to — through the one
    // resolver — and whether it still holds what the predecessor was built from. An implicit scene,
    // or a job with no scene, contributes nothing and the plan is exactly the plan it was.
    const shotFacts = retryShotFacts(this.store, jobId);
    const contentUnchanged =
      Boolean(
        script &&
        authorization &&
        profile &&
        script.revision === authorization.scriptRevision &&
        script.profileId === authorization.profileId &&
        profile.revision === authorization.profileRevision &&
        script.scenes.length === authorization.sceneCount &&
        referenceFingerprint(
          script.referenceIds.map((referenceId) => ({
            id: referenceId,
            revision: this.store.getKocReference(referenceId)?.revision ?? null,
          })),
        ) === authorization.referenceFingerprint,
      ) && shotFacts.state === 'unchanged';
    const snapshotDigest =
      intent && authorization && script && profile
        ? createHash('sha256')
            .update(
              canonicalStudioRetrySnapshot({
                jobId,
                intentDigest: intent.intentDigest,
                scriptId: authorization.scriptId,
                scriptRevision: script.revision,
                profileId: script.profileId,
                profileRevision: profile.revision,
                referenceFingerprint: authorization.referenceFingerprint,
                authorizedCreditBudget: intent.authorizedCreditBudget,
                ...(shotFacts.snapshot ? { shot: shotFacts.snapshot } : {}),
              }),
              'utf8',
            )
            .digest('hex')
        : '';
    // Presence is not decided here. It is a property of the policy and the session at the moment of
    // the click, read by the same presence service a first run reads, so a plan computed a minute ago
    // never claims a person is present (§5 item 3).
    const evaluation = evaluateStudioRetry({
      status: projected.status,
      moving: projected.moving,
      hasIntent: intent !== null,
      snapshotMatches: true,
      shot: shotFacts.state,
      contentUnchanged,
      withinBudget: intent !== null && intent.authorizedCreditBudget > 0,
      providerRefusal,
      presenceSatisfied: true,
      authorizationSettled: !release.required || release.permitted,
    });
    const hasChild =
      (
        this.store as ApplicationPersistencePort &
          Partial<{ hasRetryChild(jobId: string): boolean }>
      ).hasRetryChild?.(job.id) ?? false;
    return {
      contractVersion: 1,
      jobId,
      projectId: job.projectId,
      scriptId: authorization?.scriptId ?? '',
      sceneCount: script?.scenes.length ?? 0,
      target,
      snapshotDigest,
      eligible: !hasChild && evaluation.eligible,
      degrade: hasChild ? 'not_retryable' : evaluation.eligible ? null : evaluation.reason,
      providerRefusal,
      display: intent
        ? {
            prompt: intent.prompt,
            settings: {
              mediaType: intent.settings.mediaType,
              model: intent.settings.model,
              aspectRatio: intent.settings.aspectRatio,
              ...(intent.settings.mediaType === 'video'
                ? { resolution: intent.settings.resolution, duration: intent.settings.duration }
                : {}),
              batchCount: intent.settings.batchCount,
            },
            references: intent.references.map((reference) => ({
              label: studioReferenceIntentLabel(reference),
              kind: reference.kind,
            })),
            authorizedCreditBudget: intent.authorizedCreditBudget,
          }
        : null,
      intent: intent
        ? {
            prompt: intent.prompt,
            settings: intent.settings,
            references: intent.references,
            outputDelivery: intent.outputDelivery,
            authorizedCreditBudget: intent.authorizedCreditBudget,
          }
        : null,
      release,
    };
  }

  public async studioUiEvidence(
    input: unknown,
    context: RequestContext = {},
  ): Promise<{ recorded: true }> {
    const parsed = studioUiEvidenceSchema.safeParse(input);
    if (!parsed.success) throw this.invalidStudioInput('Studio UI evidence');
    this.store.recordAudit(
      this.correlation(context),
      'studio_ui_result_refresh',
      parsed.data.contentId,
      parsed.data,
    );
    return { recorded: true };
  }

  public async studioContentGenerationLink(
    input: unknown,
    context: RequestContext = {},
  ): Promise<StudioContentGenerationLinkView> {
    const parsed = studioContentGenerationLinkSchema.safeParse(input);
    if (!parsed.success) throw this.invalidStudioInput('Content generation');
    try {
      return this.store.linkStudioContentGeneration(parsed.data, this.correlation(context));
    } catch (error) {
      if (error instanceof PersistenceConflictError) {
        const category = error.code === STUDIO_CONTENT_NOT_FOUND ? 'not_found' : 'conflict';
        throw new ApplicationError(error.code, error.message, category, false);
      }
      throw error;
    }
  }

  public async studioReferenceImage(
    referenceId: string,
    context: RequestContext = {},
  ): Promise<StudioReferenceImage | null> {
    this.audit('studio_reference_image', referenceId, context);
    const managedAsset = this.store.getExternalManagedAssetStorage(referenceId);
    if (managedAsset && this.referenceBytes?.readManagedAssetBytes) {
      return {
        mimeType: managedAsset.mimeType,
        bytes: await this.referenceBytes.readManagedAssetBytes(managedAsset.internalRelativePath),
      };
    }
    const reference = this.store.getKocReference(referenceId);
    if (!reference || !this.referenceBytes?.readReferenceBytes) return null;
    return {
      mimeType: reference.mimeType,
      bytes: await this.referenceBytes.readReferenceBytes(reference.assetSha256),
    };
  }
  /**
   * Opens a generated or external managed asset by id for bounded delivery (M07 2a, design §6).
   * The stored digest is re-verified through the opened handle whenever the file's size or
   * modification time differs from the last verified read, so a replaced file is refused rather
   * than served under the old ETag.
   */
  public async studioManagedAssetOpen(
    assetId: string,
    context: RequestContext = {},
  ): Promise<ManagedAssetOpenResult> {
    this.audit('studio_managed_asset', assetId, context);
    const ordinarySource =
      this.store.getAssetStorage(assetId) ??
      this.store.getExternalManagedAssetStorageByAssetId(assetId);
    const imported = ordinarySource ? null : this.store.getImportedManagedAssetStorage?.(assetId);
    const ordinary = ordinarySource ?? imported;
    const derived = ordinary ? null : this.store.getDerivedManagedAssetStorage?.(assetId);
    const asset = ordinary ?? derived;
    if (!asset || !this.assetFiles) return { status: 'not_found' };
    if (derived) {
      if (!this.localRender) return { status: 'unavailable' };
      try {
        const spec = this.localRender.spec(derived.specDigest);
        if (isFilmRenderSpec(spec)) this.localRender.assertCompletedFilm(spec, derived.specDigest);
        else this.localRender.assertSources(spec);
      } catch {
        return { status: 'unavailable' };
      }
    }
    let handle: Awaited<ReturnType<ManagedAssetFilePort['openManagedAsset']>>;
    try {
      handle = await this.assetFiles.openManagedAsset(asset.internalRelativePath);
    } catch {
      return { status: 'unavailable' };
    }
    try {
      if (
        imported &&
        (handle.size !== imported.sizeBytes || (await handle.sha256()) !== imported.sha256)
      ) {
        this.verifiedAssetFiles.delete(assetId);
        await handle.close();
        return { status: 'unavailable' };
      }
      const known = this.verifiedAssetFiles.get(assetId);
      if (
        known?.size !== handle.size ||
        known.modifiedMs !== handle.modifiedMs ||
        known.sha256 !== asset.sha256
      ) {
        if ((await handle.sha256()) !== asset.sha256) {
          this.verifiedAssetFiles.delete(assetId);
          await handle.close();
          return { status: 'unavailable' };
        }
        this.verifiedAssetFiles.set(assetId, {
          size: handle.size,
          modifiedMs: handle.modifiedMs,
          sha256: asset.sha256,
        });
      }
    } catch {
      await handle.close();
      return { status: 'unavailable' };
    }
    return {
      status: 'ok',
      delivery: {
        mimeType: asset.mimeType,
        size: handle.size,
        etag: strongAssetEtag(asset.sha256),
        stream: (start, endInclusive) => handle.stream(start, endInclusive),
        close: () => handle.close(),
      },
    };
  }

  public async studioProjectProviderLinkSet(
    input: unknown,
    context: RequestContext = {},
  ): Promise<ProjectProviderLinkView> {
    const parsed = studioProjectProviderLinkSetSchema.safeParse(input);
    if (!parsed.success)
      throw new ApplicationError(
        'INVALID_INPUT',
        'Provider project link input failed versioned schema validation',
        'validation',
        false,
      );
    try {
      return this.store.setProjectProviderLink(parsed.data, this.correlation(context));
    } catch (error) {
      if (
        error instanceof PersistenceConflictError &&
        error.code === PROJECT_PROVIDER_LINK_REVISION_CONFLICT
      )
        throw new ApplicationError(
          PROJECT_PROVIDER_LINK_REVISION_CONFLICT,
          REVISION_CONFLICT_MESSAGE,
          'conflict',
          false,
        );
      throw error;
    }
  }

  public async externalManagedAssetsImport(
    input: unknown,
    context: RequestContext = {},
  ): Promise<ExternalAssetImportView> {
    const parsed = externalManagedAssetImportSchema.safeParse(input);
    if (!parsed.success)
      throw new ApplicationError(
        'INVALID_INPUT',
        'External asset input failed versioned schema validation',
        'validation',
        false,
      );
    if (!this.referenceBytes?.putExternalImageBytes)
      throw new ApplicationError(
        KOC_REFERENCE_STORE_UNAVAILABLE,
        'This runtime cannot store external media',
        'internal',
        false,
      );
    if (this.store.getKocProfile(parsed.data.profileId)?.projectId !== parsed.data.projectId)
      throw new ApplicationError(
        KOC_REFERENCE_PROFILE_NOT_FOUND,
        'The channel profile was not found in this project',
        'not_found',
        false,
      );
    let bytes: Buffer;
    try {
      bytes = Buffer.from(parsed.data.bytesBase64, 'base64');
      if (bytes.byteLength === 0) throw new Error('empty');
    } catch {
      throw new ApplicationError(
        EXTERNAL_ASSET_MEDIA_INVALID,
        'The external image could not be decoded',
        'validation',
        false,
      );
    }
    let stored: Awaited<ReturnType<NonNullable<ReferenceBytesStore['putExternalImageBytes']>>>;
    try {
      stored = await this.referenceBytes.putExternalImageBytes(
        bytes,
        parsed.data.mimeType,
        new Date().toISOString(),
      );
    } catch {
      throw new ApplicationError(
        EXTERNAL_ASSET_MEDIA_INVALID,
        'The selected file is not a valid supported image',
        'validation',
        false,
      );
    }
    const { projectId, profileId, label, kind, notes, sourceName } = parsed.data;
    return this.store.createExternalManagedAsset(
      { projectId, profileId, label, kind, notes, sourceName },
      stored,
      this.correlation(context),
    );
  }

  public async externalManagedAssetsList(
    projectId: string | undefined,
    limit: number,
    context: RequestContext = {},
  ): Promise<ExternalManagedAssetView[]> {
    this.audit('external_managed_assets_list', projectId ?? null, context);
    return this.store.listExternalManagedAssets(projectId, limit);
  }

  public async studioProjectLibraryRename(
    input: unknown,
    context: RequestContext = {},
  ): Promise<StudioLibraryRenameResult> {
    const parsed = studioProjectLibraryRenameSchema.safeParse(input);
    if (!parsed.success) throw this.invalidStudioInput('Project library rename');
    try {
      return this.store.renameStudioProjectLibraryItem(
        parsed.data.projectId,
        parsed.data.assetId,
        parsed.data.label,
        this.correlation(context),
      );
    } catch (error) {
      if (error instanceof PersistenceConflictError)
        throw new ApplicationError(
          error.code,
          error.message,
          error.code === 'STUDIO_LIBRARY_ITEM_NOT_FOUND' ? 'not_found' : 'validation',
          false,
        );
      throw error;
    }
  }

  public async studioProjectLibraryAutoName(
    input: unknown,
    context: RequestContext = {},
  ): Promise<StudioLibraryAutoNameResult> {
    const parsed = studioProjectLibraryAutoNameSchema.safeParse(input);
    if (!parsed.success) throw this.invalidStudioInput('Project library auto naming');
    return this.store.autoNameStudioProjectLibrary(
      parsed.data.projectId,
      parsed.data.confirm,
      this.correlation(context),
    );
  }

  public async studioProjectLibraryList(
    projectId: string,
    context: RequestContext = {},
  ): Promise<StudioProjectLibraryAssetView[]> {
    this.audit('studio_project_library_list', projectId, context);
    return this.store.listStudioProjectLibrary(projectId, 100);
  }

  public async studioProjectLibraryUpload(
    input: unknown,
    context: RequestContext = {},
  ): Promise<StudioProjectLibraryAssetView> {
    const parsed = studioProjectLibraryUploadSchema.safeParse(input);
    if (!parsed.success) throw this.invalidStudioInput('Project library upload');
    if (!this.referenceBytes?.putExternalMediaBytes)
      throw new ApplicationError(
        KOC_REFERENCE_STORE_UNAVAILABLE,
        'This runtime cannot store project media',
        'internal',
        false,
      );
    const profile = this.store.listKocProfiles({ projectId: parsed.data.projectId, limit: 1 })[0];
    if (!profile)
      throw new ApplicationError(
        STUDIO_PROJECT_INCOMPLETE,
        'The Studio workspace no longer exists',
        'not_found',
        false,
      );
    const bytes = Buffer.from(parsed.data.bytesBase64, 'base64');
    const mediaType = studioMediaTypeFromMime(parsed.data.mimeType);
    if (!mediaType || bytes.byteLength > projectLibraryImportLimitBytes(mediaType))
      throw new ApplicationError(
        EXTERNAL_ASSET_MEDIA_INVALID,
        "The selected media exceeds Echoo's import limit or has an unsupported type",
        'validation',
        false,
      );
    if (!studioMediaMatchesMime(bytes, parsed.data.mimeType))
      throw new ApplicationError(
        EXTERNAL_ASSET_MEDIA_INVALID,
        'The selected media does not match its declared supported type',
        'validation',
        false,
      );
    let stored: Awaited<ReturnType<NonNullable<ReferenceBytesStore['putExternalMediaBytes']>>>;
    try {
      stored = await this.referenceBytes.putExternalMediaBytes(
        bytes,
        parsed.data.mimeType,
        new Date().toISOString(),
      );
    } catch {
      throw new ApplicationError(
        EXTERNAL_ASSET_MEDIA_INVALID,
        'The selected media is not a valid supported image or video',
        'validation',
        false,
      );
    }
    const imported = this.store.createExternalManagedAsset(
      {
        projectId: parsed.data.projectId,
        profileId: profile.id,
        label: parsed.data.label,
        kind: parsed.data.kind,
        notes: '',
        // Provenance is a recorded fact, not an input (M06-1c §7). Every row this route writes has
        // the same one — a person put these bytes here — and the durable column says exactly that
        // rather than repeating whatever they typed into a box.
        sourceName: STUDIO_UPLOAD_PROVENANCE,
      },
      stored,
      this.correlation(context),
    );
    const linked = this.store
      .listStudioProjectLibrary(parsed.data.projectId, 100)
      .find((asset) => asset.assetId === imported.asset.id);
    if (!linked)
      throw new ApplicationError(
        'STUDIO_LIBRARY_LINK_FAILED',
        'The uploaded asset was not linked to the project',
        'internal',
        false,
      );
    return linked;
  }

  public async studioProjectLibraryLink(
    input: unknown,
    context: RequestContext = {},
  ): Promise<StudioProjectLibraryAssetView> {
    const parsed = studioProjectLibraryLinkSchema.safeParse(input);
    if (!parsed.success) throw this.invalidStudioInput('Project library link');
    try {
      return this.store.linkStudioProjectLibraryAsset(
        parsed.data.projectId,
        parsed.data.assetId,
        parsed.data.label,
        this.correlation(context),
      );
    } catch (error) {
      if (error instanceof PersistenceConflictError)
        throw new ApplicationError(error.code, error.message, 'not_found', false);
      throw error;
    }
  }

  public async studioProjectResults(
    projectId: string,
    context: RequestContext = {},
  ): Promise<StudioGenerationResultView[]> {
    this.audit('studio_project_results', projectId, context);
    return this.store
      .listJobs({ projectId, limit: 100 })
      .filter(
        (job) =>
          this.store.getGenerationIntent(job.id) !== null ||
          this.store.listProviderCandidates(job.id).length > 0,
      )
      .map((job) => this.studioGenerationResult(job));
  }

  public async projectsList(context: RequestContext = {}): Promise<ProjectView[]> {
    this.audit('projects_list', null, context);
    return this.store.listProjects();
  }
  public async projectsGet(id: string, context: RequestContext = {}): Promise<ProjectView | null> {
    this.audit('projects_get', id, context);
    return this.store.getProject(id);
  }
  public async projectsCreate(name: string, context: RequestContext = {}): Promise<ProjectView> {
    return this.store.createProject(name, this.correlation(context));
  }
  public async workflowsValidate(
    workflow: unknown,
    context: RequestContext = {},
  ): Promise<WorkflowValidationResult> {
    const result = validateWorkflow(workflow);
    this.store.recordAudit(
      this.correlation(context),
      'workflows_validate',
      result.valid ? result.plan.workflowId : null,
      { valid: result.valid },
    );
    return result;
  }
  public async fakeJobsEnqueue(workflow: unknown, context: RequestContext = {}): Promise<JobView> {
    return this.enqueueValidated(workflow, context, 'fakeJobsEnqueue');
  }

  private async enqueueValidated(
    workflow: unknown,
    context: RequestContext,
    operation: ClientRequestOperation,
    binding?: ScriptEnqueueBinding,
  ): Promise<JobView> {
    const parsed = enqueueFakeJobSchema.safeParse({ workflow });
    if (!parsed.success) {
      throw new ApplicationError(
        'INVALID_INPUT',
        'Fake job input failed versioned schema validation',
        'validation',
        false,
      );
    }
    const project = this.store.getProject(parsed.data.workflow.projectId);
    if (!project) {
      throw new ApplicationError(
        'PROJECT_NOT_FOUND',
        'The workflow project was not found',
        'not_found',
        false,
      );
    }
    const result = validateWorkflow(parsed.data.workflow);
    if (!result.valid) {
      throw new ApplicationError(
        'WORKFLOW_INVALID',
        'Workflow validation failed',
        'validation',
        false,
      );
    }
    let outcome;
    try {
      outcome = this.store.enqueue(
        result.plan,
        freeEstimate(new Date().toISOString()),
        this.correlation(context),
        binding,
        this.clientRequestIdentity(operation, result.plan, binding, context),
        // The literal, not a value from the caller (D-087). There is no parameter on this interface
        // through which any client — the Studio, MCP, or a future one — could ask for another
        // execution class, which is what makes a job created here structurally unable to reach the
        // live path rather than merely refused on the way to it.
        { origin: context.origin ?? 'control_plane', executionClass: DETERMINISTIC_FAKE },
      );
    } catch (error) {
      // The same refusal the application-layer gate produces, raised by the in-transaction
      // re-check. The caller sees one code regardless of which check caught it.
      if (error instanceof PersistenceConflictError && error.code === PREFLIGHT_STALE) {
        throw new ApplicationError(
          PREFLIGHT_STALE,
          'The script, its channel profile, or its references changed since the last preflight',
          'validation',
          false,
        );
      }
      if (
        error instanceof PersistenceConflictError &&
        error.code === CLIENT_REQUEST_DIGEST_MISMATCH
      ) {
        throw new ApplicationError(
          CLIENT_REQUEST_DIGEST_MISMATCH,
          'This request identity was already used for different work; start a new request',
          'conflict',
          false,
        );
      }
      throw error;
    }
    const jobId = outcome.outcome === 'created' ? outcome.ids.jobId : outcome.jobId;
    const job = this.store.getJob(jobId);
    if (!job) {
      throw new ApplicationError(
        'JOB_PERSISTENCE_FAILED',
        'The durable fake job could not be read after enqueue',
        'internal',
        false,
      );
    }
    return job;
  }

  /**
   * The identity this enqueue is answering, or `undefined` when the caller supplied none.
   *
   * The digest is composed of identifiers and content hashes the store already holds — the compiled
   * `inputHash` is itself a hash of the immutable snapshot — so no field content lands in a durable
   * row. It is composed here rather than in the store because the operation name and the binding
   * are what distinguish two intentions that happen to compile to the same workflow.
   *
   * It is deliberately *not* the identity: the identity is minted by the client and this is only
   * compared against it. Deriving one from the other is the mistake KI-107 names, in both
   * directions — see `packages/contracts/src/client-request.ts`.
   */
  private clientRequestIdentity(
    operation: ClientRequestOperation,
    plan: PersistenceExecutionPlan,
    binding: ScriptEnqueueBinding | undefined,
    context: RequestContext,
  ): ClientRequestIdentity | undefined {
    const clientRequestId = context.clientRequestId;
    if (clientRequestId === undefined) return undefined;
    if (!isClientRequestId(clientRequestId)) {
      throw new ApplicationError(
        'INVALID_INPUT',
        'The client request identity failed versioned schema validation',
        'validation',
        false,
      );
    }
    return {
      clientRequestId,
      operation,
      digest: [
        'creq:v1',
        plan.snapshot.projectId,
        plan.workflowId,
        plan.inputHash,
        binding?.scriptId ?? '',
      ].join('|'),
    };
  }
  public async fakeJobsCancel(
    jobId: string,
    context: RequestContext = {},
  ): Promise<JobView | null> {
    return this.store.requestCancellation(jobId, this.correlation(context));
  }
  public async jobsGetStatus(jobId: string, context: RequestContext = {}): Promise<JobView | null> {
    this.audit('jobs_get_status', jobId, context);
    return this.store.getJob(jobId);
  }
  public async jobsList(
    options: JobsListOptions = {},
    context: RequestContext = {},
  ): Promise<JobView[]> {
    const parsed = jobsListOptionsSchema.parse(options);
    this.audit('jobs_list', parsed.projectId ?? null, context);
    return this.store.listJobs({
      ...(parsed.projectId === undefined ? {} : { projectId: parsed.projectId }),
      limit: parsed.limit,
    });
  }
  public async jobEvents(
    jobId: string,
    options: JobEventsOptions = {},
    context: RequestContext = {},
  ): Promise<JobEventView[]> {
    const parsed = jobEventsOptionsSchema.parse(options);
    this.audit('job_events', jobId, context);
    return this.store.listJobEvents(jobId, parsed);
  }
  public async runsGetStatus(runId: string, context: RequestContext = {}): Promise<RunView | null> {
    this.audit('runs_get_status', runId, context);
    return this.store.getRun(runId);
  }
  public async runsList(
    jobId: string,
    options: RunsListOptions = {},
    context: RequestContext = {},
  ): Promise<RunView[]> {
    const parsed = runsListOptionsSchema.parse(options);
    this.audit('runs_list', jobId, context);
    return this.store.listRuns(jobId, parsed);
  }
  public async assetsList(
    projectId: string | undefined,
    limit: number,
    context: RequestContext = {},
  ): Promise<AssetView[]> {
    this.audit('assets_list', projectId ?? null, context);
    return this.store.listAssets(projectId, limit);
  }
  public async assetsGet(assetId: string, context: RequestContext = {}): Promise<AssetView | null> {
    this.audit('assets_get', assetId, context);
    return this.store.getAsset(assetId);
  }

  private correlation(context: RequestContext): string {
    return context.correlationId ?? newCorrelationId();
  }
  public async kocProfilesCreate(
    input: unknown,
    context: RequestContext = {},
  ): Promise<KocChannelProfileView> {
    const parsed = createKocProfileSchema.safeParse(input);
    if (!parsed.success) {
      throw new ApplicationError(
        'INVALID_INPUT',
        'Channel profile input failed versioned schema validation',
        'validation',
        false,
      );
    }
    const { projectId, ...fields } = parsed.data;
    if (!this.store.getProject(projectId)) {
      throw new ApplicationError(
        'PROJECT_NOT_FOUND',
        'The channel profile project was not found',
        'not_found',
        false,
      );
    }
    try {
      return this.store.createKocProfile(projectId, fields, this.correlation(context));
    } catch (error) {
      throw this.profileConflict(error);
    }
  }

  public async kocProfilesList(
    options: KocProfilesListOptions = {},
    context: RequestContext = {},
  ): Promise<KocChannelProfileView[]> {
    const parsed = kocProfilesListOptionsSchema.safeParse(options);
    if (!parsed.success) {
      throw new ApplicationError(
        'INVALID_INPUT',
        'Channel profile list options failed versioned schema validation',
        'validation',
        false,
      );
    }
    this.audit('koc_profiles_list', parsed.data.projectId ?? null, context);
    return this.store.listKocProfiles({
      ...(parsed.data.projectId === undefined ? {} : { projectId: parsed.data.projectId }),
      limit: parsed.data.limit,
    });
  }

  public async kocProfilesGet(
    profileId: string,
    context: RequestContext = {},
  ): Promise<KocChannelProfileView | null> {
    this.audit('koc_profiles_get', profileId, context);
    return this.store.getKocProfile(profileId);
  }

  public async kocProfilesUpdate(
    input: unknown,
    context: RequestContext = {},
  ): Promise<KocChannelProfileView | null> {
    const parsed = updateKocProfileSchema.safeParse(input);
    if (!parsed.success) {
      throw new ApplicationError(
        'INVALID_INPUT',
        'Channel profile input failed versioned schema validation',
        'validation',
        false,
      );
    }
    const { profileId, expectedRevision, ...fields } = parsed.data;
    try {
      return this.store.updateKocProfile(
        profileId,
        fields,
        expectedRevision,
        this.correlation(context),
      );
    } catch (error) {
      throw this.profileConflict(error);
    }
  }

  /**
   * Maps a durable uniqueness rejection to a stable typed error without importing the concrete
   * store or parsing a driver message.
   */
  private profileConflict(error: unknown): ApplicationError {
    if (error instanceof PersistenceConflictError && error.code === KOC_PROFILE_REVISION_CONFLICT) {
      return revisionConflict(KOC_PROFILE_REVISION_CONFLICT);
    }
    if (error instanceof PersistenceConflictError && error.code === KOC_PROFILE_NAME_CONFLICT) {
      return new ApplicationError(
        KOC_PROFILE_NAME_CONFLICT,
        'A channel profile with that name already exists in the project',
        'validation',
        false,
      );
    }
    return error instanceof ApplicationError
      ? error
      : new ApplicationError(
          'REQUEST_REJECTED',
          'The control plane rejected the request',
          'internal',
          false,
        );
  }

  public async kocScriptsCreate(
    input: unknown,
    context: RequestContext = {},
  ): Promise<KocScriptView> {
    const parsed = createKocScriptSchema.safeParse(input);
    if (!parsed.success) throw this.invalidScriptInput();
    const { projectId, ...fields } = parsed.data;
    if (!this.store.getProject(projectId)) {
      throw new ApplicationError(
        'PROJECT_NOT_FOUND',
        'The script project was not found',
        'not_found',
        false,
      );
    }
    this.requireScriptProfile(fields.profileId, projectId);
    try {
      return this.store.createKocScript(projectId, fields, this.correlation(context));
    } catch (error) {
      throw this.scriptConflict(error);
    }
  }

  public async kocScriptsList(
    options: KocScriptsListOptions = {},
    context: RequestContext = {},
  ): Promise<KocScriptView[]> {
    const parsed = kocScriptsListOptionsSchema.safeParse(options);
    if (!parsed.success) throw this.invalidScriptInput();
    this.audit('koc_scripts_list', parsed.data.projectId ?? null, context);
    return this.store.listKocScripts({
      ...(parsed.data.projectId === undefined ? {} : { projectId: parsed.data.projectId }),
      limit: parsed.data.limit,
    });
  }

  public async kocScriptsGet(
    scriptId: string,
    context: RequestContext = {},
  ): Promise<KocScriptView | null> {
    this.audit('koc_scripts_get', scriptId, context);
    return this.store.getKocScript(scriptId);
  }

  public async kocScriptsUpdate(
    input: unknown,
    context: RequestContext = {},
  ): Promise<KocScriptView | null> {
    const parsed = updateKocScriptSchema.safeParse(input);
    if (!parsed.success) throw this.invalidScriptInput();
    const { scriptId, expectedRevision, ...fields } = parsed.data;
    const existing = this.store.getKocScript(scriptId);
    if (!existing) return null;
    this.requireScriptProfile(fields.profileId, existing.projectId);
    try {
      return this.store.updateKocScript(
        scriptId,
        fields,
        expectedRevision,
        this.correlation(context),
      );
    } catch (error) {
      throw this.scriptConflict(error);
    }
  }

  /**
   * Compiles a script plus the channel profile it points at into a workflow. Platform, language,
   * and aspect ratio come from the profile, which is why a profile carrying a value the workflow
   * contract does not accept surfaces here as WORKFLOW_INVALID rather than corrupting a job
   * (KI-088).
   */
  public async kocScriptsBuildWorkflow(
    scriptId: string,
    context: RequestContext = {},
  ): Promise<KocWorkflow> {
    this.audit('koc_scripts_build_workflow', scriptId, context);
    return this.compileScript(scriptId).workflow;
  }

  public async kocScriptsEnqueue(scriptId: string, context: RequestContext = {}): Promise<JobView> {
    // The gate runs before anything is compiled or written. It is the outermost rule on this path:
    // a script that has never been preflighted must be refused for that reason, not for whatever
    // the compiler would have complained about first.
    const report = this.requireCurrentPreflight(scriptId);
    const compiled = this.compileScript(scriptId);
    // The job and its binding are one logical fact and commit together. Enqueueing the job first
    // and recording provenance afterwards would leave an unattributable job if the process died
    // between the two commits.
    return this.enqueueValidated(compiled.workflow, context, 'kocScriptsEnqueue', {
      scriptId,
      workflow: compiled.workflow,
      profileRevision: compiled.profileRevision,
      referenceIds: compiled.referenceIds,
      preflightReportId: report.id,
      // The persistence layer re-checks these inside the job transaction, so the gate holds even
      // if something moves between the check above and the commit (D-066).
      expectation: {
        scriptRevision: report.scriptRevision,
        profileRevision: report.profileRevision,
        referenceFingerprint: report.referenceFingerprint,
      },
    });
  }

  /**
   * Runs preflight and records a new immutable report. Two runs on unchanged input produce
   * identical content and two rows: a report is evidence that a check happened at a moment, not a
   * cached answer.
   */
  public async preflightRun(
    scriptId: string,
    context: RequestContext = {},
  ): Promise<PreflightReportView> {
    const { script, profile } = preflightSubject(this.store, scriptId);
    // A report describes one state of the script. If nothing that state depends on has moved, the
    // existing report is still exactly the answer, so it is returned rather than duplicated: a
    // user holding the button would otherwise append unbounded rows that all say the same thing.
    // A new row is written only when the inputs genuinely changed.
    const latest = this.store.getLatestPreflightReport(scriptId);
    const attachedReferences = this.attachedReferences(script.referenceIds);
    if (latest && preflightMatchesCurrent(latest, script, profile, attachedReferences)) {
      this.store.recordAudit(this.correlation(context), 'preflight_reused', latest.id, {
        scriptRevision: latest.scriptRevision,
        profileRevision: latest.profileRevision,
        verdict: latest.verdict,
      });
      return latest;
    }
    const evaluation = evaluatePreflight({
      scenes: script.scenes,
      hasSpeakingVoice: profile.speakingVoice.trim().length > 0,
      burnSubtitles: script.burnSubtitles,
      attachedReferences,
    });
    return this.store.createPreflightReport(
      scriptId,
      {
        capabilityRegistryVersion: CAPABILITY_REGISTRY_VERSION,
        scriptRevision: script.revision,
        profileRevision: profile.revision,
        referenceFingerprint: evaluation.referenceFingerprint,
        verdict: evaluation.verdict,
        requiredCapabilities: evaluation.requiredCapabilities,
        estimatedCredits: evaluation.estimatedCredits,
        estimateBreakdown: evaluation.estimateBreakdown,
        blockingReasons: evaluation.blockingReasons,
      },
      this.correlation(context),
    );
  }

  public async preflightLatest(
    scriptId: string,
    context: RequestContext = {},
  ): Promise<PreflightReportView | null> {
    this.audit('preflight_latest', scriptId, context);
    return this.store.getLatestPreflightReport(scriptId);
  }

  public async preflightList(
    scriptId: string,
    options: PreflightListOptions = {},
    context: RequestContext = {},
  ): Promise<PreflightReportView[]> {
    const parsed = preflightListOptionsSchema.safeParse(options);
    if (!parsed.success) {
      throw new ApplicationError(
        'INVALID_INPUT',
        'Preflight list options failed versioned schema validation',
        'validation',
        false,
      );
    }
    this.audit('preflight_list', scriptId, context);
    return this.store.listPreflightReports(scriptId, parsed.data.limit);
  }

  private attachedReferences(referenceIds: readonly string[]): ReferenceFingerprintEntry[] {
    return attachedReferences(this.store, referenceIds);
  }

  private requireCurrentPreflight(scriptId: string): PreflightReportView {
    return requireCurrentPreflight(this.store, scriptId);
  }

  public async kocScriptsJobBinding(
    jobId: string,
    context: RequestContext = {},
  ): Promise<JobScriptBindingView | null> {
    this.audit('koc_scripts_job_binding', jobId, context);
    return this.store.getJobScriptBinding(jobId);
  }

  public async kocScriptsBindings(
    scriptId: string,
    context: RequestContext = {},
  ): Promise<JobScriptBindingView[]> {
    this.audit('koc_scripts_bindings', scriptId, context);
    return this.store.listScriptBindings(scriptId);
  }

  private compileScript(scriptId: string): CompiledScript {
    return compileScript(this.store, scriptId);
  }

  private requireScriptProfile(profileId: string, projectId: string): void {
    if (this.store.getKocProfile(profileId)?.projectId !== projectId) {
      throw new ApplicationError(
        KOC_SCRIPT_PROFILE_NOT_FOUND,
        'The channel profile was not found in this project',
        'not_found',
        false,
      );
    }
  }

  private invalidScriptInput(): ApplicationError {
    return new ApplicationError(
      'INVALID_INPUT',
      'Script input failed versioned schema validation',
      'validation',
      false,
    );
  }

  private scriptConflict(error: unknown): ApplicationError {
    if (error instanceof PersistenceConflictError && error.code === KOC_SCRIPT_REVISION_CONFLICT) {
      return revisionConflict(KOC_SCRIPT_REVISION_CONFLICT);
    }
    if (error instanceof PersistenceConflictError && error.code === KOC_SCRIPT_TITLE_CONFLICT) {
      return new ApplicationError(
        KOC_SCRIPT_TITLE_CONFLICT,
        'A script with that title already exists in the project',
        'validation',
        false,
      );
    }
    return error instanceof ApplicationError
      ? error
      : new ApplicationError(
          'REQUEST_REJECTED',
          'The control plane rejected the request',
          'internal',
          false,
        );
  }

  public async kocReferencesCreate(
    input: unknown,
    context: RequestContext = {},
  ): Promise<KocReferenceView> {
    const parsed = createKocReferenceSchema.safeParse(input);
    if (!parsed.success) {
      throw new ApplicationError(
        'INVALID_INPUT',
        'Reference input failed versioned schema validation',
        'validation',
        false,
      );
    }
    const { projectId, profileId, ...inputFields } = parsed.data;
    if (this.store.getKocProfile(profileId)?.projectId !== projectId) {
      throw new ApplicationError(
        KOC_REFERENCE_PROFILE_NOT_FOUND,
        'The channel profile was not found in this project',
        'not_found',
        false,
      );
    }
    const fields = {
      profileId,
      label: inputFields.label,
      kind: inputFields.kind,
      notes: inputFields.notes,
      orchestratorVisibility: inputFields.orchestratorVisibility,
    };
    if (inputFields.assetId !== undefined) {
      const assetId = inputFields.assetId;
      const asset = this.store.getAsset(assetId);
      if (asset?.projectId !== projectId || !/^image\/(png|jpeg|webp)$/u.test(asset.mimeType)) {
        throw new ApplicationError(
          KOC_REFERENCE_ASSET_NOT_FOUND,
          'A reusable image asset was not found in this project',
          'not_found',
          false,
        );
      }
      try {
        return this.store.createKocReference(
          projectId,
          fields,
          { sha256: asset.sha256, mimeType: asset.mimeType, sizeBytes: asset.sizeBytes },
          this.correlation(context),
        );
      } catch (error) {
        throw this.referenceConflict(error);
      }
    }
    if (!this.referenceBytes) {
      throw new ApplicationError(
        KOC_REFERENCE_STORE_UNAVAILABLE,
        'This runtime cannot store reference media',
        'internal',
        false,
      );
    }
    const { bytesBase64, mimeType } = inputFields;
    if (bytesBase64 === undefined || mimeType === undefined) {
      throw new ApplicationError(
        'INVALID_INPUT',
        'Reference media input failed versioned schema validation',
        'validation',
        false,
      );
    }
    let bytes: Buffer;
    try {
      bytes = Buffer.from(bytesBase64, 'base64');
      if (bytes.byteLength === 0) throw new Error('empty');
    } catch {
      throw new ApplicationError(
        'INVALID_INPUT',
        'Reference media could not be decoded',
        'validation',
        false,
      );
    }
    const stored = await this.referenceBytes.putReferenceBytes(
      bytes,
      mimeType,
      new Date().toISOString(),
    );
    try {
      return this.store.createKocReference(
        projectId,
        fields,
        { sha256: stored.sha256, mimeType: stored.mimeType, sizeBytes: stored.sizeBytes },
        this.correlation(context),
      );
    } catch (error) {
      throw this.referenceConflict(error);
    }
  }

  public async kocReferencesList(
    options: KocReferencesListOptions = {},
    context: RequestContext = {},
  ): Promise<KocReferenceView[]> {
    const parsed = kocReferencesListOptionsSchema.safeParse(options);
    if (!parsed.success) {
      throw new ApplicationError(
        'INVALID_INPUT',
        'Reference list options failed versioned schema validation',
        'validation',
        false,
      );
    }
    this.audit(
      'koc_references_list',
      parsed.data.profileId ?? parsed.data.projectId ?? null,
      context,
    );
    return this.store.listKocReferences({
      ...(parsed.data.profileId === undefined ? {} : { profileId: parsed.data.profileId }),
      ...(parsed.data.projectId === undefined ? {} : { projectId: parsed.data.projectId }),
      includeArchived: parsed.data.includeArchived,
      limit: parsed.data.limit,
    });
  }

  public async kocReferencesGet(
    referenceId: string,
    context: RequestContext = {},
  ): Promise<KocReferenceView | null> {
    this.audit('koc_references_get', referenceId, context);
    return this.store.getKocReference(referenceId);
  }

  public async kocReferencesUpdate(
    input: unknown,
    context: RequestContext = {},
  ): Promise<KocReferenceView | null> {
    const parsed = updateKocReferenceSchema.safeParse(input);
    if (!parsed.success) {
      throw new ApplicationError(
        'INVALID_INPUT',
        'Reference input failed versioned schema validation',
        'validation',
        false,
      );
    }
    const { referenceId, expectedRevision, ...fields } = parsed.data;
    const existing = this.store.getKocReference(referenceId);
    if (!existing) return null;
    if (this.store.getKocProfile(fields.profileId)?.projectId !== existing.projectId) {
      throw new ApplicationError(
        KOC_REFERENCE_PROFILE_NOT_FOUND,
        'The channel profile was not found in this project',
        'not_found',
        false,
      );
    }
    try {
      return this.store.updateKocReference(
        referenceId,
        fields,
        expectedRevision,
        this.correlation(context),
      );
    } catch (error) {
      throw this.referenceConflict(error);
    }
  }

  public async kocReferencesDelete(
    referenceId: string,
    context: RequestContext = {},
  ): Promise<boolean> {
    try {
      return this.store.deleteKocReference(referenceId, this.correlation(context));
    } catch (error) {
      throw this.referenceConflict(error);
    }
  }

  public async kocReferencesArchive(
    input: unknown,
    context: RequestContext = {},
  ): Promise<KocReferenceView | null> {
    const parsed = archiveKocReferenceSchema.safeParse(input);
    if (!parsed.success) {
      throw new ApplicationError(
        'INVALID_INPUT',
        'Reference archive input failed versioned schema validation',
        'validation',
        false,
      );
    }
    try {
      return this.store.setKocReferenceArchived(
        parsed.data.referenceId,
        parsed.data.archived,
        parsed.data.expectedRevision,
        this.correlation(context),
      );
    } catch (error) {
      throw this.referenceConflict(error);
    }
  }

  private referenceConflict(error: unknown): ApplicationError {
    if (
      error instanceof PersistenceConflictError &&
      error.code === KOC_REFERENCE_REVISION_CONFLICT
    ) {
      return revisionConflict(KOC_REFERENCE_REVISION_CONFLICT);
    }
    if (error instanceof PersistenceConflictError && error.code === KOC_REFERENCE_LABEL_CONFLICT) {
      return new ApplicationError(
        KOC_REFERENCE_LABEL_CONFLICT,
        'A reference with that label already exists in the profile',
        'validation',
        false,
      );
    }
    if (error instanceof PersistenceConflictError && error.code === KOC_REFERENCE_IN_USE) {
      return new ApplicationError(
        KOC_REFERENCE_IN_USE,
        'This reference was used by a job and cannot be deleted',
        'validation',
        false,
      );
    }
    return error instanceof ApplicationError
      ? error
      : new ApplicationError(
          'REQUEST_REJECTED',
          'The control plane rejected the request',
          'internal',
          false,
        );
  }

  public async approvalsPrepare(
    input: unknown,
    context: RequestContext = {},
  ): Promise<ApprovalRequestView> {
    return this.prepareApproval(input, context, APPROVAL_REQUEST_TTL_MILLISECONDS);
  }

  /** Production builds exact approvals in its synchronous SQLite batch transaction. */
  public prepareProductionApproval(
    input: unknown,
    ttlMilliseconds: number,
    context: RequestContext,
  ): ApprovalRequestView {
    return this.prepareApproval(input, context, ttlMilliseconds, true);
  }

  private prepareApproval(
    input: unknown,
    context: RequestContext,
    ttlMilliseconds: number,
    production = false,
  ): ApprovalRequestView {
    const parsed = approvalPrepareSchema.safeParse(input);
    if (!parsed.success) {
      if (parsed.error.issues.some((issue) => issue.path.at(-1) === 'duration'))
        throw new ApplicationError(
          'GENERATION_DURATION_UNSUPPORTED',
          'Duration is outside the supported value space',
          'validation',
          false,
        );
      throw new ApplicationError(
        'INVALID_INPUT',
        'Approval request input failed versioned schema validation',
        'validation',
        false,
      );
    }
    const script = this.store.getKocScript(parsed.data.scriptId);
    if (!script) {
      throw new ApplicationError(
        'NOT_FOUND',
        'The script the approval request refers to was not found',
        'not_found',
        false,
      );
    }
    let summary = parsed.data.summary;
    if (parsed.data.kind === 'live_google_flow') {
      const intent = parsed.data.generationIntent;
      if (!intent) {
        throw new ApplicationError(
          'LIVE_GENERATION_INTENT_REQUIRED',
          'A live approval must carry the exact generation intent it authorizes',
          'validation',
          false,
        );
      }
      // A Prepare binding is accepted only as the top-level pair; a summary-only value is a client
      // claim and never becomes spend authority (WS-B1-GEN E2 §5).
      if (parsed.data.summary.preparation && !parsed.data.preparation)
        throw preparationBindingInvalid('A preparation summary needs its binding');
      const preparation = parsed.data.preparation
        ? assertPreparationEligible(this.store, parsed.data.preparation, intent)
        : undefined;
      if (
        preparation &&
        (preparation.target.scriptId !== script.id ||
          preparation.target.projectId !== script.projectId ||
          preparation.target.scriptRevision !== script.revision ||
          parsed.data.summary.scriptRevision !== script.revision)
      )
        throw preparationBindingInvalid('Preparation target differs');

      const providerCapability = this.runtimeTruth.providerCapabilities.find(
        (provider) => provider.id === 'google_flow',
      );
      const capabilityMatch = providerCapability
        ? providerCapabilityMatch(providerCapability, intent.settings)
        : null;
      if (!capabilityMatch?.available) {
        throw new ApplicationError(
          capabilityMatch?.reason?.startsWith('duration:')
            ? 'GENERATION_DURATION_UNSUPPORTED'
            : 'LIVE_PROVIDER_CAPABILITY_UNAVAILABLE',
          capabilityMatch?.reason ??
            'The configured provider cannot satisfy this generation intent',
          'validation',
          false,
        );
      }

      const providerLink = this.store.getProjectProviderLink(script.projectId);
      if (providerLink?.providerId !== 'google_flow') {
        throw new ApplicationError(
          'LIVE_PROVIDER_PROJECT_BINDING_REQUIRED',
          'A live Google Flow approval needs this Echoo project to be linked to one Flow project',
          'conflict',
          false,
        );
      }
      const localReferences = intent.references.filter(
        (reference) => reference.kind === 'local_managed_asset',
      );
      const intendedLocalIds = localReferences.map((reference) => reference.referenceId);
      if (
        !script.referenceIds.every((referenceId, index) => intendedLocalIds[index] === referenceId)
      ) {
        throw new ApplicationError(
          'LIVE_REFERENCE_UNRESOLVED',
          'The live intent must carry every script reference in its durable order',
          'validation',
          false,
        );
      }
      for (const reference of localReferences) {
        const current = this.store.getKocReference(reference.referenceId);
        if (
          !current ||
          current.archived ||
          current.projectId !== script.projectId ||
          current.revision !== reference.referenceRevision ||
          current.assetSha256 !== reference.sha256 ||
          studioMediaTypeFromMime(current.mimeType) !== reference.mediaType
        ) {
          throw new ApplicationError(
            'LIVE_REFERENCE_UNRESOLVED',
            'A live intent reference is missing, archived, or no longer at the approved revision',
            'conflict',
            false,
          );
        }
      }
      for (const reference of intent.references.filter((item) => item.kind === 'managed_asset')) {
        const current = this.store.getAssetStorage(reference.assetId);
        if (
          current?.projectId !== script.projectId ||
          current.sha256 !== reference.sha256 ||
          studioMediaTypeFromMime(current.mimeType) !== reference.mediaType
        ) {
          throw new ApplicationError(
            'LIVE_REFERENCE_UNRESOLVED',
            'A managed generation reference is missing, belongs elsewhere, or changed',
            'conflict',
            false,
          );
        }
      }
      // D-112, and this is the placement that matters. A human authorisation may only bind a
      // reference by an identity Echoo owns — an `asset_id` and its SHA-256. A provider-side
      // identity is admitted only when it has been observed to survive re-signing; the rotating
      // session locator that Flow serves for most library thumbnails is refused **here**, while the
      // person is being asked to decide, rather than hours later at submit when the approval has
      // already been spent and the identity it names no longer exists.
      for (const reference of intent.references) {
        if (reference.kind !== 'provider_asset') continue;
        const inventory = this.store
          .listProviderAssetInventory()
          .find((asset) => asset.providerAssetId === reference.providerAssetId);
        const durability = providerAssetIdentityDurability(inventory?.canonicalMediaUrl);
        if (durability !== 'stable_provider_id') {
          throw new ApplicationError(
            LIVE_REFERENCE_IDENTITY_NOT_DURABLE,
            'A live approval may only bind a reference by an identity Echoo owns or a provider identity proven durable',
            'validation',
            false,
          );
        }
        if (inventory?.mediaKind !== reference.mediaType) {
          throw new ApplicationError(
            'LIVE_REFERENCE_UNRESOLVED',
            'The provider reference media type does not match the approved intent',
            'conflict',
            false,
          );
        }
      }
      const selectedRoute = providerCapability?.capabilities.find(
        (capability) =>
          capability.mediaType === intent.settings.mediaType &&
          capability.models.includes(intent.settings.model),
      );
      const referenceMatch = providerReferenceCapabilityMatch(
        selectedRoute,
        intent.references.map(({ mediaType, role }) => ({ mediaType, role })),
      );
      if (!referenceMatch.available && !preparation && !production) {
        throw new ApplicationError(
          LIVE_REFERENCE_CAPABILITY_UNAVAILABLE,
          referenceCapabilityMessage(intent.settings.model, referenceMatch.reason),
          'validation',
          false,
        );
      }
      const digest = createHash('sha256').update(canonicalGenerationIntent(intent)).digest('hex');
      const { preparation: clientPreparation, ...clientSummary } = parsed.data.summary;
      summary = {
        ...clientSummary,
        referenceCount: intent.references.length,
        generationIntentDigest: digest,
        requestedModel: intent.settings.model,
        requestedAspectRatio: intent.settings.aspectRatio,
        // Null for an image, because an image request has neither (M06-1c §1c). The approval
        // summary records what was requested; recording a value the request did not carry would be
        // the same invention the removed placeholder value was.
        requestedResolution: videoGenerationSettings(intent.settings)?.resolution ?? null,
        requestedDuration: videoGenerationSettings(intent.settings)?.duration ?? null,
        requestedBatchCount: intent.settings.batchCount,
        requestedOutputDelivery: intent.outputDelivery,
        authorizedCreditBudget: intent.authorizedCreditBudget,
        providerProjectId: providerLink.providerProjectId,
        providerLinkRevision: providerLink.revision,
        requestedVideoMode: videoGenerationSettings(intent.settings)?.videoMode,
      };
      if (preparation && parsed.data.preparation) {
        const bound = {
          version: 1 as const,
          id: parsed.data.preparation.id,
          digest: parsed.data.preparation.digest,
          exactQuote: preparation.quote.amount,
          expiresAt: preparation.expiresAt,
        };
        // The person reviewed the prepared quote; a different supplied estimate or review copy is
        // a conflict, not something to overwrite silently.
        if (
          clientSummary.estimatedCredits !== preparation.quote.amount ||
          (clientPreparation !== undefined &&
            JSON.stringify(clientPreparation) !== JSON.stringify(bound))
        )
          throw preparationBindingInvalid('Preparation review differs');
        summary = { ...summary, estimatedCredits: preparation.quote.amount, preparation: bound };
      }
    } else if (parsed.data.preparation || parsed.data.summary.preparation)
      throw new ApplicationError(
        PREPARATION_BINDING_INVALID,
        'Preparation requires the prepared live route',
        'validation',
        false,
      );
    return this.store.createApprovalRequest(
      {
        scriptId: parsed.data.scriptId,
        jobId: parsed.data.jobId,
        kind: parsed.data.kind,
        summary,
      },
      ttlMilliseconds,
      this.correlation(context),
    );
  }

  private enrichStudioProject(project: StudioProjectView | null): StudioProjectView | null {
    if (!project) return null;
    const contents = this.store
      .listStudioContents(project.projectId)
      .map((content) => this.enrichStudioContent(content));
    return {
      ...project,
      contentCount: contents.length,
      completedContentCount: contents.filter((content) => content.state === 'completed').length,
    };
  }

  private enrichStudioContent(content: StudioContentView): StudioContentView {
    const script = this.store.getKocScript(content.scriptId);
    const resultsByScene = new Map<number, StudioGenerationResultView[]>();
    for (const link of this.store.listStudioContentGenerationLinks(content.id)) {
      const job = this.store.getJob(link.jobId);
      if (!job) continue;
      const values = resultsByScene.get(link.sceneOrder) ?? [];
      values.push(this.studioGenerationResult(job));
      resultsByScene.set(link.sceneOrder, values);
    }
    const sceneCount = script?.scenes.length ?? 0;
    const completedSceneCount = [...resultsByScene.values()].filter((generations) =>
      generations.some((generation) => generation.usableOutputCount > 0),
    ).length;
    const needsAttention = [...resultsByScene.values()].some((generations) =>
      generations.some(
        (generation) =>
          generation.state === 'failed' ||
          generation.state === 'manual_review' ||
          generation.state === 'uncertain',
      ),
    );
    return {
      ...content,
      sceneCount,
      completedSceneCount: Math.min(completedSceneCount, sceneCount),
      state:
        sceneCount === 0
          ? 'draft'
          : completedSceneCount === sceneCount
            ? 'completed'
            : needsAttention
              ? 'needs_attention'
              : 'in_progress',
    };
  }

  private studioGenerationResult(job: JobView): StudioGenerationResultView {
    // A historical or regressed writer may have ended the job as failed while its provider request
    // still had no outcome. Keep every Studio surface and Retry reader on the safe projection.
    const ambiguousFailure =
      job.executionClass === LIVE_GOOGLE_FLOW &&
      job.state === 'failed' &&
      this.store.hasAmbiguousLiveExternalOutcome(job.id);
    const candidates = this.store.listProviderCandidates(job.id);
    const usableResults = this.store.listUsableProviderResults(job.id);
    const usableByResultId = new Map(
      usableResults.map((result) => [result.id, result.assetId] as const),
    );
    const intent = this.store.getGenerationIntent(job.id);
    const provider =
      job.executionClass === LIVE_GOOGLE_FLOW
        ? this.runtimeTruth.providerCapabilities.find((entry) => entry.id === 'google_flow')
        : undefined;
    const candidateViews = candidates.map((candidate) => {
      const rawProgress =
        candidate.evidence.progress ?? candidate.evidence.loadingPercentage ?? null;
      const rawMessage =
        candidate.evidence.providerMessage ?? candidate.evidence.failureMessage ?? null;
      const usableAssetId = candidate.providerResultId
        ? (usableByResultId.get(candidate.providerResultId) ?? null)
        : null;
      const asset = usableAssetId ? this.store.getAsset(usableAssetId) : null;
      return {
        resultId: candidate.providerResultId,
        ordinal: candidate.candidateOrdinal,
        disposition: candidate.disposition,
        progress:
          typeof rawProgress === 'number' && Number.isFinite(rawProgress) ? rawProgress : null,
        providerMessage: typeof rawMessage === 'string' ? rawMessage : null,
        // Who said it (M06-1i §6). Named only for a message the worker attributed; a message from an
        // older record carries no source and is shown without one rather than with a guessed one.
        providerMessageSource:
          typeof rawMessage === 'string' &&
          candidate.evidence.providerMessageSource === provider?.id
            ? (provider?.displayName ?? null)
            : null,
        assetId: usableAssetId,
        mimeType: asset?.mimeType ?? null,
        usable: candidate.disposition === 'completed' && usableAssetId !== null,
      };
    });
    return {
      contractVersion: 1,
      projectId: job.projectId,
      jobId: job.id,
      providerId: provider?.id ?? null,
      providerDisplayName: provider?.displayName ?? null,
      ...(job.executionClass === LIVE_GOOGLE_FLOW ? { needsLiveBrowser: true as const } : {}),
      targetKind: this.store.getStudioGenerationTargetKind(job.id),
      // M06-2c1. The shot this job resolves to, from the one resolver: its target's own shot, else
      // the explicit scene's primary by flag. Absent on an implicit scene, so that view is unchanged.
      // `shotOrder` is the shot's current position, for the label only — never an identity.
      ...(() => {
        const shot = this.store.resolvedShotOfJob(job.id)?.shot ?? null;
        return shot ? { shotId: shot.shotId, shotOrder: shot.shotOrder } : {};
      })(),
      canDiscard:
        job.state === 'waiting_for_user' &&
        (() => {
          const evidence = this.store.liveAuthorizationReleaseEvidence(job.id);
          return evidence.uncertainSignalCount === 0 && evidence.submitLifecycleCount === 0;
        })(),
      canRecoverResult:
        job.state === 'manual_review' &&
        (() => {
          try {
            return !!(
              this.store as ApplicationPersistencePort & Partial<ResultRecoveryPort>
            ).resultRecoveryTarget?.(job.id);
          } catch {
            return false;
          }
        })(),
      state: ambiguousFailure ? 'uncertain' : job.state,
      terminal: isTerminalState(job.state),
      // Straight from the durable job row. A failure that only exists in a worker log is a failure
      // the person watching the Studio never learns about, which is exactly how a browser closing
      // became the only thing the Product Owner saw (M06-1c §2).
      failure: job.error
        ? { code: job.error.code, detail: job.error.message, retryable: job.error.retryable }
        : null,
      requestedOutputCount: Math.max(intent?.settings.batchCount ?? 0, candidates.length),
      usableOutputCount: candidateViews.filter((candidate) => candidate.usable).length,
      candidates: candidateViews,
      createdAt: job.createdAt,
      // Timestamps only, and only the job's own attempts (M06-1k §7 F1). What they mean is decided
      // by `studioJobDuration`, which shows nothing rather than a number it cannot attribute to
      // execution. No run state name crosses this boundary: the surface shows a duration, not a
      // machine word.
      runs: this.store.listRuns(job.id).map((run) => ({
        attemptNumber: run.attemptNumber,
        startedAt: run.startedAt,
        finishedAt: run.finishedAt,
      })),
      retryOfJobId: job.retryOfJobId,
      ...(() => {
        const warning =
          job.executionClass === LIVE_GOOGLE_FLOW
            ? this.store.liveExposureCeilingWarning(job.id)
            : null;
        return warning ? { creditCeilingWarning: warning } : {};
      })(),
      // Read from the job's own immutable intent, so a historical run keeps describing what it sent
      // after the scene's draft has moved on (M06-1j2 §1.3).
      execution: intent
        ? {
            mediaType: intent.settings.mediaType,
            model: intent.settings.model,
            aspectRatio: intent.settings.aspectRatio,
            ...(intent.settings.mediaType === 'video'
              ? { resolution: intent.settings.resolution, duration: intent.settings.duration }
              : {}),
            batchCount: intent.settings.batchCount,
          }
        : null,
      updatedAt: job.updatedAt,
    };
  }

  private invalidStudioInput(subject: string): ApplicationError {
    return new ApplicationError(
      'INVALID_INPUT',
      `${subject} input failed versioned schema validation`,
      'validation',
      false,
    );
  }

  private audit(operation: string, subjectId: string | null, context: RequestContext): void {
    this.store.recordAudit(this.correlation(context), operation, subjectId);
  }
}

function studioImageMatchesMime(bytes: Uint8Array, mimeType: string): boolean {
  if (mimeType === 'image/png')
    return (
      bytes.length >= 8 &&
      bytes[0] === 0x89 &&
      bytes[1] === 0x50 &&
      bytes[2] === 0x4e &&
      bytes[3] === 0x47
    );
  if (mimeType === 'image/jpeg')
    return bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff;
  if (mimeType === 'image/webp')
    return (
      bytes.length >= 12 &&
      Buffer.from(bytes.subarray(0, 4)).toString('ascii') === 'RIFF' &&
      Buffer.from(bytes.subarray(8, 12)).toString('ascii') === 'WEBP'
    );
  return false;
}

function studioMediaMatchesMime(bytes: Uint8Array, mimeType: string): boolean {
  if (studioImageMatchesMime(bytes, mimeType)) return true;
  if (mimeType === 'video/mp4') {
    return bytes.length >= 12 && Buffer.from(bytes.subarray(4, 8)).toString('ascii') === 'ftyp';
  }
  if (mimeType === 'video/webm') {
    return (
      bytes.length >= 4 &&
      bytes[0] === 0x1a &&
      bytes[1] === 0x45 &&
      bytes[2] === 0xdf &&
      bytes[3] === 0xa3
    );
  }
  return false;
}

/**
 * Implements {@link HumanDecisionServices}. It shares the persistence port with
 * {@link EchooApplication} but is a distinct object reached through a distinct route, so no client
 * gets both surfaces by holding one credential.
 */
export class HumanDecisionApplication implements HumanDecisionServices {
  public constructor(
    private readonly store: ApplicationPersistencePort,
    private readonly clock: { now(): Date } = { now: () => new Date() },
    /**
     * Where a presence code is delivered (D-080).
     *
     * The default refuses. A runtime composed without a channel has no way to put a code in front
     * of a person, and the safe answer to "we cannot ask" is "no" — not "proceed without asking".
     * That is why this is a channel that throws rather than an optional field the issuer skips.
     */
    private readonly presenceChannel: HumanPresenceChannel = unavailablePresenceChannel,
    /**
     * The identity of this running control plane (M06-1c §6).
     *
     * A presence session is bound to it and dies with it. Presence that survives a restart is not
     * presence: a new process has never had anybody prove anything to it, so it must be unlocked by
     * a person again. The default is a fresh identity per constructed application, which is exactly
     * the same guarantee — a second application object is a second process as far as any unlock is
     * concerned.
     */
    private readonly runtimeInstanceId = `runtime_${randomUUID().replaceAll('-', '')}`,
    private readonly runtimeTruth?: Pick<RuntimeTruth, 'providerCapabilities'>,
  ) {}

  public async approvalsList(
    options: ApprovalsListOptions = {},
    context: RequestContext = {},
  ): Promise<ApprovalRequestView[]> {
    const parsed = approvalsListOptionsSchema.safeParse(options);
    if (!parsed.success) throw this.invalidInput();
    this.store.recordAudit(this.correlation(context), 'approvals_list', null);
    return this.store.listApprovalRequests({
      ...(parsed.data.state === undefined ? {} : { state: parsed.data.state }),
      limit: parsed.data.limit,
    });
  }

  public async approvalsGet(
    requestId: string,
    context: RequestContext = {},
  ): Promise<ApprovalRequestDetailView | null> {
    const parsed = approvalsGetSchema.safeParse({ requestId });
    if (!parsed.success) throw this.invalidInput();
    this.store.recordAudit(this.correlation(context), 'approvals_get', requestId);
    const request = this.store.getApprovalRequest(requestId);
    if (!request) return null;
    return { request, decisions: this.store.listApprovalDecisions(requestId) };
  }

  /**
   * Approving or rejecting a consequential action — now behind the second layer (KI-105).
   *
   * The transport gate from D-062 has already refused every bearer credential before this is
   * reached. It has **not** established that a person is there: the positive control for that route
   * is a valid Studio session, and anything running inside that page holds one, including the
   * browser-driving agent this product plans to have. So the session is necessary and no longer
   * sufficient; the caller must additionally spend a proof issued over a channel it does not
   * control, bound to this request, this revision, this decision, and this content.
   */
  public async approvalsDecide(
    input: unknown,
    context: RequestContext = {},
  ): Promise<ApprovalRequestView> {
    return this.decideApproval(input, context);
  }

  /** Production uses the same presence mode and consumes a separate proof per exact approval. */
  public approveProductionJob(
    input: { requestId: string; expectedRevision: number; presence?: { sessionId: string } },
    context: RequestContext,
  ): ApprovalRequestView {
    return this.decideApproval(
      { ...input, decision: 'approve', note: 'Production batch approval' },
      context,
    );
  }

  private decideApproval(input: unknown, context: RequestContext): ApprovalRequestView {
    const parsed = approvalDecideSchema.safeParse(input);
    if (!parsed.success) throw this.invalidInput();
    const correlationId = this.correlation(context);
    const subject = this.approvalSubject(parsed.data.requestId);
    if (!subject) {
      throw new ApplicationError(
        'NOT_FOUND',
        'The approval request was not found',
        'not_found',
        false,
      );
    }
    const request = this.store.getApprovalRequest(parsed.data.requestId);
    // Checked before any presence proof is issued, consumed or derived; the durable decision
    // transaction checks it again (WS-B1-GEN E2 §5).
    if (parsed.data.decision === 'approve' && request?.summary.preparation)
      assertPreparationEligible(this.store, request.summary.preparation);
    const requestedModel = request?.summary.requestedModel;
    // A pending historical snapshot stays readable, but cannot approve a removed model.
    // Reuse the preparation refusal before consuming presence or recording a decision.
    if (
      parsed.data.decision === 'approve' &&
      request?.state === 'pending' &&
      request.revision === parsed.data.expectedRevision &&
      request.kind === 'live_google_flow' &&
      requestedModel &&
      this.runtimeTruth &&
      !this.runtimeTruth.providerCapabilities
        .find((provider) => provider.id === 'google_flow')
        ?.capabilities.some((route) => route.models.includes(requestedModel))
    ) {
      throw new ApplicationError(
        'LIVE_PROVIDER_CAPABILITY_UNAVAILABLE',
        `model:${requestedModel}`,
        'validation',
        false,
      );
    }
    const authorization = this.resolvePresenceAuthorization(
      parsed.data.presence,
      parsed.data.decision,
      subject,
      correlationId,
    );
    const identity = presenceSubjectIdentity(subject);
    const result = this.store.decideApprovalRequest({
      requestId: parsed.data.requestId,
      expectedRevision: parsed.data.expectedRevision,
      toState: decisionTargetState(parsed.data.decision),
      decidedBy: APPROVAL_LOCAL_USER_PRINCIPAL,
      decisionNote: parsed.data.note,
      presenceProofId: authorization.proofId,
      authorization: {
        mode: authorization.mode,
        presenceRequired: authorization.presenceRequired,
        sessionId: authorization.sessionId,
        subjectRevision: identity.subjectRevision,
        snapshotDigest: presenceSnapshotDigest(subject),
      },
      correlationId,
    });
    if (result.ok) return result.request;
    // Single use is decided by the durable write, not by a read here, so this refusal arrives as a
    // reason rather than being thrown by the verifier. A check outside the transaction is a check
    // two callers can both pass.
    if (result.reason === HUMAN_PRESENCE_PROOF_ALREADY_CONSUMED) {
      throw this.presenceRefusal(HUMAN_PRESENCE_PROOF_ALREADY_CONSUMED, correlationId, {
        purpose: 'approval_decision',
        subjectId: parsed.data.requestId,
      });
    }
    if (result.reason === APPROVAL_NOT_FOUND) {
      throw new ApplicationError(
        'NOT_FOUND',
        'The approval request was not found',
        'not_found',
        false,
      );
    }
    if (result.reason === APPROVAL_REVISION_CONFLICT) {
      throw new ApplicationError(
        APPROVAL_REVISION_CONFLICT,
        'This approval request changed since it was shown; reload it and decide again',
        'conflict',
        false,
      );
    }
    throw new ApplicationError(
      APPROVAL_NOT_PENDING,
      'This approval request was already decided',
      'conflict',
      false,
    );
  }

  /**
   * Sweeps overdue pending requests to `expired`. It is deliberately **not** on
   * {@link HumanDecisionServices} and has no transport route: expiry is not a human decision, and
   * exposing it would let a caller retire a request someone still has to answer.
   *
   * Since M03G the worker poll runs the same durable sweep beside the two recovery sweeps (KI-106),
   * so this is the application-layer view of it rather than its only caller. It delegates rather
   * than timestamping its own pass: one sweep, one clock, so the loop and this method can never
   * disagree about what "overdue" means.
   */
  public expireOverdue(context: RequestContext = {}): number {
    return this.store.expireOverdueApprovals(this.correlation(context));
  }

  /* ----------------------------------------------------------------------------------------------
   * The presence session and the presence switch (M06-1c §6; D-121, D-122).
   *
   * Both are on the human-decision surface and therefore unreachable from the MCP service
   * principal: that route refuses a bearer credential before it reads the body. That is not a
   * convenience of placement, it is the requirement — a tool that could turn presence off, or open
   * a session, would be a route around the human gate, and D-087 says MCP may prepare a
   * consequential action and never confirm one.
   * ------------------------------------------------------------------------------------------- */

  /** Everything the presence header renders: the switch, and the session if one is open. */
  public async presenceState(context: RequestContext = {}): Promise<PresenceStateView> {
    this.store.recordAudit(this.correlation(context), 'presence_state', null);
    return {
      contractVersion: 1,
      runtimeInstanceId: this.runtimeInstanceId,
      policy: this.store.getPresencePolicy(),
      session: this.store.getCurrentPresenceSession(this.runtimeInstanceId),
    };
  }

  /**
   * Unlocks a session with one code, the way logging in works.
   *
   * The proof was minted for this runtime instance and this policy revision, so it cannot be spent
   * on another process or after the switch has moved. Everything after that is the ordinary proof
   * path: the same verifier, the same single-use consumption inside the same transaction as the
   * write it authorizes.
   */
  public async presenceSessionOpen(
    input: unknown,
    context: RequestContext = {},
  ): Promise<PresenceSessionView> {
    const parsed = presenceSessionOpenSchema.safeParse(input);
    if (!parsed.success) throw this.invalidInput();
    const correlationId = this.correlation(context);
    const policy = this.store.getPresencePolicy();
    const subject = this.presenceSessionSubject(policy);
    const verified = verifyPresenceProof({
      proof: this.store.getHumanPresenceProof(parsed.data.proofId),
      submittedCode: parsed.data.code,
      expectedPurpose: 'presence_session',
      expectedDecision: 'unlock',
      subject,
      now: this.clock.now(),
    });
    if (!verified.ok) {
      throw this.presenceRefusal(verified.code, correlationId, {
        purpose: 'presence_session',
        subjectId: parsed.data.proofId,
      });
    }
    try {
      return this.store.openPresenceSession(
        {
          runtimeInstanceId: this.runtimeInstanceId,
          presenceProofId: verified.proof.id,
          ttlSeconds: policy.sessionTtlSeconds,
        },
        correlationId,
      );
    } catch (error) {
      if (error instanceof PersistenceConflictError)
        throw this.presenceRefusal(error.code, correlationId, {
          purpose: 'presence_session',
          subjectId: parsed.data.proofId,
        });
      throw error;
    }
  }

  /** Khoa lai. One click, from anywhere, and the session is over immediately. */
  public async presenceSessionEnd(
    input: unknown,
    context: RequestContext = {},
  ): Promise<PresenceStateView> {
    const parsed = presenceSessionEndSchema.safeParse(input);
    if (!parsed.success) throw this.invalidInput();
    this.store.endPresenceSession(parsed.data.sessionId, this.correlation(context));
    return this.presenceState(context);
  }

  /**
   * Flips the switch, and refuses to do so without an unlocked session.
   *
   * Approved by the Product Owner: you must be present to say "stop asking me to prove presence".
   * The requirement holds in both directions, because a control that only guards one direction is a
   * control anyone can reach in the other.
   */
  public async presencePolicySet(
    input: unknown,
    context: RequestContext = {},
  ): Promise<PresenceStateView> {
    const parsed = presencePolicySetSchema.safeParse(input);
    if (!parsed.success) throw this.invalidInput();
    const correlationId = this.correlation(context);
    const session = this.store.getCurrentPresenceSession(this.runtimeInstanceId);
    if (session?.id !== parsed.data.sessionId) {
      throw new ApplicationError(
        PRESENCE_POLICY_SESSION_REQUIRED,
        'Unlock the Studio with a presence code before changing this setting',
        'conflict',
        false,
      );
    }
    const policy = this.store.getPresencePolicy();
    try {
      this.store.setPresencePolicy(
        {
          presenceRequired: parsed.data.presenceRequired,
          sessionTtlSeconds: parsed.data.sessionTtlSeconds ?? policy.sessionTtlSeconds,
          expectedRevision: parsed.data.expectedRevision,
        },
        correlationId,
      );
    } catch (error) {
      if (error instanceof PersistenceConflictError)
        throw new ApplicationError(error.code, error.message, 'conflict', false);
      throw error;
    }
    return this.presenceState(context);
  }

  /** The content a presence-session proof is bound to, read from durable state, never from input. */
  private presenceSessionSubject(policy: PresencePolicyView): PresenceSessionSubject {
    return {
      purpose: 'presence_session',
      runtimeInstanceId: this.runtimeInstanceId,
      policyRevision: policy.revision,
      presenceRequired: policy.presenceRequired,
    };
  }

  /**
   * How this decision proves a person is present, across the three authorisation modes.
   *
   * The three answers differ only in what the evidence is. Every one of them ends with a proof row
   * that is minted, bound to this exact content, and consumed inside the transaction that writes
   * the decision — so the ceilings in migrations `014` and `017`, which spend one approval and one
   * proof per live job, keep working unchanged. Nothing here widens them.
   *
   * A derived proof carries a code hash over randomness that is generated and immediately
   * discarded. It is therefore unspendable by the code path: no code can match it, and the only
   * thing that can consume it is the decision that minted it, in the same call.
   */
  private resolvePresenceAuthorization(
    submission: HumanPresenceProofSubmission | { sessionId: string } | undefined,
    decision: PresenceDecision,
    subject: ApprovalPresenceSubject,
    correlationId: string,
  ): {
    proofId: string;
    mode: PresenceAuthorizationMode;
    presenceRequired: boolean;
    sessionId: string | null;
  } {
    const policy = this.store.getPresencePolicy();
    const identity = presenceSubjectIdentity(subject);
    if (!policy.presenceRequired) {
      return {
        proofId: this.mintDerivedPresenceProof(subject, decision, correlationId),
        mode: 'not_required',
        presenceRequired: false,
        sessionId: null,
      };
    }
    if (submission && 'sessionId' in submission) {
      const state = this.store.getPresenceSessionState(submission.sessionId);
      if (!state) {
        throw this.presenceRefusal(PRESENCE_SESSION_REQUIRED, correlationId, {
          purpose: 'approval_decision',
          subjectId: identity.subjectId,
        });
      }
      if (state.runtimeInstanceId !== this.runtimeInstanceId) {
        throw this.presenceRefusal(PRESENCE_SESSION_RUNTIME_MISMATCH, correlationId, {
          purpose: 'approval_decision',
          subjectId: identity.subjectId,
        });
      }
      if (state.endedAt !== null) {
        throw this.presenceRefusal(PRESENCE_SESSION_NOT_OPEN, correlationId, {
          purpose: 'approval_decision',
          subjectId: identity.subjectId,
        });
      }
      if (presenceSessionRemaining(state.expiresAt, this.clock.now()) <= 0) {
        throw this.presenceRefusal(PRESENCE_SESSION_EXPIRED, correlationId, {
          purpose: 'approval_decision',
          subjectId: identity.subjectId,
        });
      }
      return {
        proofId: this.mintDerivedPresenceProof(subject, decision, correlationId),
        mode: 'session',
        presenceRequired: true,
        sessionId: state.id,
      };
    }
    return {
      proofId: this.requirePresence(
        submission,
        'approval_decision',
        decision,
        subject,
        correlationId,
      ),
      mode: 'per_action',
      presenceRequired: true,
      sessionId: null,
    };
  }

  /**
   * A proof whose evidence is the session, or the switch, rather than a typed code.
   *
   * It is bound to exactly the same content digest a typed-code proof would be, so the live path's
   * D-067 re-check — the approved content must still stand when the job is created — behaves
   * identically on all three modes. The channel is recorded as "no code issued", which is what
   * actually happened: nothing was delivered to anybody.
   */
  private mintDerivedPresenceProof(
    subject: ApprovalPresenceSubject,
    decision: PresenceDecision,
    correlationId: string,
  ): string {
    const identity = presenceSubjectIdentity(subject);
    const nonce = newPresenceNonce();
    return this.store.createHumanPresenceProof(
      {
        purpose: 'approval_decision',
        subjectId: identity.subjectId,
        subjectRevision: identity.subjectRevision,
        decision,
        snapshotDigest: presenceSnapshotDigest(subject),
        // Over randomness generated here and never retained. No code can match it, so this proof is
        // unreachable from the code path and spendable only by the decision that minted it.
        codeHash: presenceCodeHash(nonce, newPresenceCode()),
        nonce,
        expiresAt: new Date(
          this.clock.now().getTime() + HUMAN_PRESENCE_PROOF_TTL_MILLISECONDS,
        ).toISOString(),
        channel: PRESENCE_NO_CODE_ISSUED_CHANNEL,
      },
      correlationId,
    ).id;
  }

  /* ----------------------------------------------------------------------------------------------
   * Human presence (M03F, KI-105).
   * ------------------------------------------------------------------------------------------- */

  public async presenceChallengeCreate(
    input: unknown,
    context: RequestContext = {},
  ): Promise<HumanPresenceChallengeView> {
    const parsed = presenceChallengeCreateSchema.safeParse(input);
    if (!parsed.success) throw this.invalidInput();
    if (
      !(presenceDecisionsFor(parsed.data.purpose) as readonly string[]).includes(
        parsed.data.decision,
      )
    ) {
      throw this.invalidInput();
    }
    // Unlocking a session is the third subject this route can mint for (M06-1c §6). It is read from
    // durable state like the other two: the runtime instance this process actually is, and the
    // policy revision it actually holds. A caller cannot describe the content it wants judged.
    const subject =
      parsed.data.purpose === 'presence_session'
        ? parsed.data.subjectId === this.runtimeInstanceId
          ? this.presenceSessionSubject(this.store.getPresencePolicy())
          : null
        : parsed.data.purpose === 'approval_decision'
          ? this.approvalSubject(parsed.data.subjectId)
          : this.reconciliationSubject(parsed.data.subjectId);
    if (!subject) {
      throw new ApplicationError(
        'NOT_FOUND',
        'The subject of the presence challenge was not found',
        'not_found',
        false,
      );
    }
    // Fail fast when the caller is looking at a stale copy. The digest below would catch it at the
    // moment the proof is spent anyway; refusing here means the person is not sent to read a code
    // for content that has already moved.
    if (presenceSubjectIdentity(subject).subjectRevision !== parsed.data.subjectRevision) {
      throw new ApplicationError(
        HUMAN_PRESENCE_SUBJECT_CHANGED,
        'This item changed since it was shown; reload it before asking for a presence code',
        'conflict',
        false,
      );
    }
    const code = newPresenceCode();
    const nonce = newPresenceNonce();
    const issued = this.store.createHumanPresenceProof(
      {
        purpose: parsed.data.purpose,
        subjectId: parsed.data.subjectId,
        subjectRevision: parsed.data.subjectRevision,
        decision: parsed.data.decision,
        snapshotDigest: presenceSnapshotDigest(subject),
        codeHash: presenceCodeHash(nonce, code),
        nonce,
        expiresAt: new Date(
          this.clock.now().getTime() + HUMAN_PRESENCE_PROOF_TTL_MILLISECONDS,
        ).toISOString(),
        channel: this.presenceChannel.label,
      },
      this.correlation(context),
    );
    // The code leaves over the channel and only over the channel. It is not in the returned view,
    // it is not in the durable row, and it is not in any audit or event payload — the row keeps a
    // salted hash it can compare against and nothing else. If the channel cannot reach anyone it
    // throws, and the proof it would have authorized is simply never spendable.
    this.presenceChannel.publish({
      proofId: issued.id,
      code,
      purpose: issued.purpose,
      subjectId: issued.subjectId,
      subjectRevision: issued.subjectRevision,
      decision: issued.decision,
      snapshotDigest: issued.snapshotDigest,
      expiresAt: issued.expiresAt,
    });
    return {
      contractVersion: 1,
      proofId: issued.id,
      purpose: issued.purpose,
      subjectId: issued.subjectId,
      subjectRevision: issued.subjectRevision,
      decision: issued.decision,
      snapshotDigest: issued.snapshotDigest,
      nonce: issued.nonce,
      issuedAt: issued.issuedAt,
      expiresAt: issued.expiresAt,
      channel: issued.channel,
    };
  }

  /* ----------------------------------------------------------------------------------------------
   * Reconciling an `uncertain` ledger row (M03F, KI-104).
   * ------------------------------------------------------------------------------------------- */

  public async reconciliationsList(
    options: ReconciliationsListOptions = {},
    context: RequestContext = {},
  ): Promise<UncertainRequestView[]> {
    const parsed = reconciliationsListOptionsSchema.safeParse(options);
    if (!parsed.success) throw this.invalidInput();
    this.store.recordAudit(this.correlation(context), 'reconciliations_list', null);
    return this.store.listUncertainRequests({ limit: parsed.data.limit });
  }

  public async reconciliationsGet(
    idempotencyKey: string,
    context: RequestContext = {},
  ): Promise<UncertainRequestDetailView | null> {
    const parsed = reconciliationsGetSchema.safeParse({ idempotencyKey });
    if (!parsed.success) throw this.invalidInput();
    this.store.recordAudit(this.correlation(context), 'reconciliations_get', null);
    const request = this.store.getLedgerRequest(parsed.data.idempotencyKey);
    if (!request) return null;
    return {
      request,
      reconciliations: this.store.listLedgerReconciliations(parsed.data.idempotencyKey),
    };
  }

  /**
   * Records what a person found when they checked an ambiguous request against the provider.
   *
   * This is deliberately the only way an `uncertain` row is ever closed, and it requires the same
   * presence proof an approval does. The two are the same kind of act: a person looks at evidence
   * and states something the machine is not permitted to state for them. Before the action it is
   * "may this happen?"; after it, "did it?".
   *
   * The note is explanatory text and nothing more. It is not in the digest, so writing a different
   * note does not void a proof; it never reaches an audit row; and no automated decision anywhere
   * reads it.
   */
  public async reconciliationsRecord(
    input: unknown,
    context: RequestContext = {},
  ): Promise<UncertainRequestDetailView> {
    const parsed = reconciliationsRecordSchema.safeParse(input);
    if (!parsed.success) throw this.invalidInput();
    const correlationId = this.correlation(context);
    const subject = this.reconciliationSubject(parsed.data.idempotencyKey);
    if (!subject) {
      throw new ApplicationError(
        'NOT_FOUND',
        'The ledger request was not found',
        'not_found',
        false,
      );
    }
    const proofId = this.requirePresence(
      parsed.data.presence,
      'ledger_reconciliation',
      parsed.data.outcome,
      subject,
      correlationId,
    );
    const result = this.store.reconcileUncertainRequest({
      idempotencyKey: parsed.data.idempotencyKey,
      expectedRevision: parsed.data.expectedRevision,
      outcome: parsed.data.outcome,
      note: parsed.data.note,
      reconciledBy: RECONCILIATION_LOCAL_USER_PRINCIPAL,
      presenceProofId: proofId,
      correlationId,
    });
    if (result.ok) return result.request;
    if (result.reason === HUMAN_PRESENCE_PROOF_ALREADY_CONSUMED) {
      throw this.presenceRefusal(HUMAN_PRESENCE_PROOF_ALREADY_CONSUMED, correlationId, {
        purpose: 'ledger_reconciliation',
        subjectId: parsed.data.idempotencyKey,
      });
    }
    if (result.reason === RECONCILIATION_NOT_FOUND) {
      throw new ApplicationError(
        'NOT_FOUND',
        'The ledger request was not found',
        'not_found',
        false,
      );
    }
    if (result.reason === RECONCILIATION_REVISION_CONFLICT) {
      throw new ApplicationError(
        RECONCILIATION_REVISION_CONFLICT,
        'This request changed since it was shown; reload it and record the conclusion again',
        'conflict',
        false,
      );
    }
    throw new ApplicationError(
      RECONCILIATION_NOT_UNCERTAIN,
      'Only a request whose outcome is unknown can be reconciled',
      'conflict',
      false,
    );
  }

  /**
   * The verifier at the application boundary (D-080).
   *
   * Returns the id of a proof that may be spent, or throws. There is no third answer and no
   * default-allow path: a missing proof is its own refusal, and every binding failure carries its
   * own stable code so a caller — and a test — can tell which invariant fired.
   */
  private requirePresence(
    submission: HumanPresenceProofSubmission | undefined,
    purpose: PresenceProofPurpose,
    decision: PresenceDecision,
    subject: PresenceSubject,
    correlationId: string,
  ): string {
    if (!submission) {
      throw this.presenceRefusal(HUMAN_PRESENCE_PROOF_REQUIRED, correlationId, {
        purpose,
        subjectId: presenceSubjectIdentity(subject).subjectId,
      });
    }
    const verified = verifyPresenceProof({
      proof: this.store.getHumanPresenceProof(submission.proofId),
      submittedCode: submission.code,
      expectedPurpose: purpose,
      expectedDecision: decision,
      subject,
      now: this.clock.now(),
    });
    if (!verified.ok) {
      throw this.presenceRefusal(verified.code, correlationId, {
        purpose,
        subjectId: submission.proofId,
      });
    }
    return verified.proof.id;
  }

  /**
   * One shape for every presence refusal: a durable audit row and a typed, non-retryable error.
   *
   * `retryable` is `false` throughout on purpose. Every one of these means "get a person to look
   * again", and a client that retried the identical request would be refused identically — there is
   * nothing here a machine recovers from by trying harder.
   */
  private presenceRefusal(
    code: string,
    correlationId: string,
    subject: { purpose: PresenceProofPurpose; subjectId: string },
  ): ApplicationError {
    this.store.recordAudit(correlationId, 'presence_proof_rejected', subject.subjectId, {
      purpose: subject.purpose,
      verdict: code,
    });
    return new ApplicationError(
      code,
      'This decision needs a valid human-presence code; request a new one and enter it',
      'conflict',
      false,
    );
  }

  /**
   * The consequential content of an approval, read from durable state — never from the caller.
   *
   * Live script and profile revisions ride alongside the request's immutable summary, so editing
   * either after a proof was minted voids that proof rather than riding along inside it (D-067).
   */
  private approvalSubject(requestId: string): ApprovalPresenceSubject | null {
    return approvalPresenceSubject(this.store, requestId);
  }

  private reconciliationSubject(idempotencyKey: string): ReconciliationPresenceSubject | null {
    const request = this.store.getLedgerRequest(idempotencyKey);
    if (!request) return null;
    return {
      purpose: 'ledger_reconciliation',
      idempotencyKey: request.idempotencyKey,
      ledgerRevision: request.revision,
      ledgerState: request.state,
      jobId: request.jobId,
      scope: request.scope,
      requestDigest: request.requestDigest,
    };
  }

  private correlation(context: RequestContext): string {
    return context.correlationId ?? newCorrelationId();
  }

  private invalidInput(): ApplicationError {
    return new ApplicationError(
      'INVALID_INPUT',
      'Approval input failed versioned schema validation',
      'validation',
      false,
    );
  }
}

/**
 * Resolves each attached reference to its current revision. A reference update is a full
 * replacement that keeps the id, so the revision — not the id — is what tells a report whether the
 * material behind it still matches. An id that no longer resolves carries `null`.
 */
function attachedReferences(
  store: ApplicationPersistencePort,
  referenceIds: readonly string[],
): ReferenceFingerprintEntry[] {
  return referenceIds.map((referenceId) => ({
    id: referenceId,
    revision: store.getKocReference(referenceId)?.revision ?? null,
  }));
}

/**
 * Where a job's target row says it belongs, when that row names a content scene.
 *
 * A character look and a library generation carry a project and no scene, so they have no deep-link
 * destination and this answers `null` rather than inventing one.
 */
function targetByJobPlacement(
  targets: ReadonlyArray<{
    jobId: string;
    targetKind: 'storyboard' | 'content_result' | 'character_look' | 'library';
    contentId: string | null;
    sceneOrder: number | null;
  }>,
  jobId: string,
): { contentId: string; sceneOrder: number; kind: 'storyboard' | 'content_result' } | null {
  const target = targets.find((entry) => entry.jobId === jobId);
  if (target?.contentId == null || target.sceneOrder === null) return null;
  if (target.targetKind !== 'storyboard' && target.targetKind !== 'content_result') return null;
  return { contentId: target.contentId, sceneOrder: target.sceneOrder, kind: target.targetKind };
}

/**
 * How one reference of a cloned intent is named on the Retry card.
 *
 * The identity the intent actually carries, shortened so it is readable — never a guessed label from
 * today's library, which may describe a different image than the one this generation sent.
 */
function studioReferenceIntentLabel(reference: GenerationReferenceIntent): string {
  if (reference.kind === 'local_managed_asset') return reference.referenceId;
  if (reference.kind === 'managed_asset') return reference.assetId;
  return reference.providerAssetId;
}

function referenceCapabilityMessage(model: string, reason: string): string {
  if (reason === 'reference_media_type:video') {
    return `${model} does not support a video as a reference source. Choose an image source or a model that supports video references.`;
  }
  if (reason.startsWith('reference_media_count:video:')) {
    return `${model} supports one video reference in this Echoo slice. Remove extra video sources or choose a compatible route.`;
  }
  if (reason === 'reference_media_mix:unsupported') {
    return `${model} does not support mixed image and video references in this Echoo slice. Use one media type.`;
  }
  return `${model} is incompatible with the selected reference source (${reason}). Change the source or model.`;
}

function preflightSubject(
  store: ApplicationPersistencePort,
  scriptId: string,
): { script: KocScriptView; profile: KocChannelProfileView } {
  const script = store.getKocScript(scriptId);
  if (!script) {
    throw new ApplicationError('NOT_FOUND', 'The script was not found', 'not_found', false);
  }
  const profile = store.getKocProfile(script.profileId);
  if (!profile) {
    throw new ApplicationError(
      KOC_SCRIPT_PROFILE_NOT_FOUND,
      'The channel profile the script points at was not found',
      'not_found',
      false,
    );
  }
  return { script, profile };
}

/**
 * The one comparison that decides whether a report still describes current state. `preflightRun`
 * uses it to decide whether to reuse, and {@link requireCurrentPreflight} uses it to decide whether
 * to refuse, so the two can never disagree about what "current" means.
 *
 * Staleness is decided by comparing `revision` and the reference fingerprint, never `updatedAt`:
 * two edits inside one clock millisecond share a timestamp, so a timestamp comparison would let an
 * edited script through on a stale report.
 */
function preflightMatchesCurrent(
  report: PreflightReportView,
  script: KocScriptView,
  profile: KocChannelProfileView,
  references: ReferenceFingerprintEntry[],
): boolean {
  return (
    report.scriptRevision === script.revision &&
    report.profileRevision === profile.revision &&
    report.referenceFingerprint === referenceFingerprint(references)
  );
}

/**
 * The enqueue gate. Each refusal carries its own code so a caller — and the Studio — can say which
 * of the three things is wrong rather than showing one generic failure.
 *
 * A module function because both enqueue paths run it: the deterministic one and the live one. The
 * live path additionally re-runs the equivalent check inside the reservation transaction, because a
 * gate that only ran at enqueue would say nothing about the moment money is spent.
 */
function requireCurrentPreflight(
  store: ApplicationPersistencePort,
  scriptId: string,
): PreflightReportView {
  const { script, profile } = preflightSubject(store, scriptId);
  const latest = store.getLatestPreflightReport(scriptId);
  if (!latest) {
    throw new ApplicationError(
      PREFLIGHT_REQUIRED,
      'Run preflight on this script before enqueueing it',
      'validation',
      false,
    );
  }
  if (latest.verdict === 'blocked') {
    throw new ApplicationError(
      PREFLIGHT_BLOCKED,
      'The latest preflight report blocks this script',
      'validation',
      false,
    );
  }
  if (
    !preflightMatchesCurrent(
      latest,
      script,
      profile,
      attachedReferences(store, script.referenceIds),
    )
  ) {
    throw new ApplicationError(
      PREFLIGHT_STALE,
      'The script, its channel profile, or its references changed since the last preflight',
      'validation',
      false,
    );
  }
  return latest;
}

/**
 * The consequential content of an approval, read from durable state — never from the caller.
 *
 * Live script and profile revisions ride alongside the request's immutable summary, so editing
 * either after a proof was minted voids that proof rather than riding along inside it (D-067).
 *
 * A module function because the live enqueue has to reconstruct exactly what the person was shown
 * in order to compare it with the digest their proof carries. Two builders would be two
 * descriptions of the same content that agree until the next field is added — and the failure would
 * be the silent, safe-looking one D-081 warns about.
 */
function preparationBindingInvalid(message: string): ApplicationError {
  return new ApplicationError(PREPARATION_BINDING_INVALID, message, 'conflict', false);
}

/**
 * The single application gate for a Prepare binding. A named `PreparationError` becomes the same
 * named conflict on every approval/presence/enqueue path; the store re-checks in its transactions.
 */
function assertPreparationEligible(
  store: ApplicationPersistencePort,
  binding: PreparationBinding,
  intent?: GenerationIntent,
): PreparedSnapshot {
  if (!store.assertGenerationPreparation)
    throw new ApplicationError(
      PREPARATION_UNAVAILABLE,
      'Preparation unavailable',
      'conflict',
      false,
    );
  try {
    return store.assertGenerationPreparation(binding, intent);
  } catch (error) {
    if (error instanceof PreparationError)
      throw new ApplicationError(
        error.code,
        'The prepared generation is not eligible',
        'conflict',
        false,
      );
    throw error;
  }
}

function approvalPresenceSubject(
  store: ApplicationPersistencePort,
  requestId: string,
): ApprovalPresenceSubject | null {
  const request = store.getApprovalRequest(requestId);
  if (!request) return null;
  const script = store.getKocScript(request.scriptId);
  return {
    purpose: 'approval_decision',
    requestId: request.id,
    requestRevision: request.revision,
    requestState: request.state,
    kind: request.kind,
    scriptId: request.scriptId,
    jobId: request.jobId,
    summaryScriptRevision: request.summary.scriptRevision,
    summaryProfileRevision: request.summary.profileRevision,
    summarySceneCount: request.summary.sceneCount,
    summaryReferenceCount: request.summary.referenceCount,
    summaryCapabilityCount: request.summary.capabilityCount,
    summaryEstimatedCredits: request.summary.estimatedCredits,
    summaryPreflightVerdict: request.summary.preflightVerdict,
    summaryPreflightReportId: request.summary.preflightReportId,
    summaryGenerationIntentDigest: request.summary.generationIntentDigest ?? null,
    summaryRequestedModel: request.summary.requestedModel ?? null,
    summaryRequestedAspectRatio: request.summary.requestedAspectRatio ?? null,
    summaryRequestedResolution: request.summary.requestedResolution ?? null,
    summaryRequestedDuration: request.summary.requestedDuration ?? null,
    summaryRequestedBatchCount: request.summary.requestedBatchCount ?? null,
    summaryRequestedOutputDelivery: request.summary.requestedOutputDelivery ?? null,
    summaryAuthorizedCreditBudget: request.summary.authorizedCreditBudget ?? null,
    liveScriptRevision: script?.revision ?? 0,
    liveScriptSceneCount: script?.scenes.length ?? 0,
    liveScriptBurnSubtitles: script?.burnSubtitles ?? false,
    liveScriptReferenceIds: [...(script?.referenceIds ?? [])].sort(),
    liveScriptReferences: [...(script?.referenceIds ?? [])]
      .map((referenceId) => ({
        id: referenceId,
        revision: store.getKocReference(referenceId)?.revision ?? 0,
      }))
      .sort((left, right) => left.id.localeCompare(right.id)),
    liveProfileId: script?.profileId ?? '',
    liveProfileRevision: script ? (store.getKocProfile(script.profileId)?.revision ?? 0) : 0,
    ...(request.summary.preparation
      ? {
          preparation: {
            version: 1 as const,
            id: request.summary.preparation.id,
            digest: request.summary.preparation.digest,
          },
        }
      : {}),
  };
}

/**
 * The compiled, immutable payload one script produces.
 *
 * A module function rather than a private method, because two application services now compile
 * scripts: the deterministic enqueue on {@link EchooApplication} and the live enqueue on
 * {@link LiveExecutionApplication}. A second copy would be two compilers that agree today, and what
 * they compile is the payload a provider is about to be paid to render.
 */
export type CompiledScript = {
  workflow: KocWorkflow;
  profileRevision: number;
  referenceIds: string[];
};

function compileScript(store: ApplicationPersistencePort, scriptId: string): CompiledScript {
  const script = store.getKocScript(scriptId);
  if (!script) {
    throw new ApplicationError('NOT_FOUND', 'The script was not found', 'not_found', false);
  }
  const profile = store.getKocProfile(script.profileId);
  if (!profile) {
    throw new ApplicationError(
      KOC_SCRIPT_PROFILE_NOT_FOUND,
      'The channel profile the script points at was not found',
      'not_found',
      false,
    );
  }
  if (script.scenes.length === 0) {
    throw new ApplicationError(
      'WORKFLOW_INVALID',
      'A script needs at least one scene before it can be compiled',
      'validation',
      false,
    );
  }
  const parsed = kocWorkflowSchema.safeParse(buildWorkflowCandidate(script, profile));
  if (!parsed.success) {
    throw new ApplicationError(
      'WORKFLOW_INVALID',
      'The script and profile did not compile into a valid workflow',
      'validation',
      false,
    );
  }
  const result = validateWorkflow(parsed.data);
  if (!result.valid) {
    throw new ApplicationError(
      'WORKFLOW_INVALID',
      'Workflow validation failed',
      'validation',
      false,
    );
  }
  // Every attached reference must still belong to the profile the script points at.
  for (const referenceId of script.referenceIds) {
    if (store.getKocReference(referenceId)?.profileId !== script.profileId) {
      throw new ApplicationError(
        KOC_REFERENCE_NOT_IN_PROFILE,
        'A referenced image does not belong to the profile this script uses',
        'validation',
        false,
      );
    }
  }
  return {
    workflow: parsed.data,
    profileRevision: profile.revision,
    referenceIds: script.referenceIds,
  };
}

/* --------------------------------------------------------------------------------------------
 * The live execution surface (M04A, D-087, D-088, D-089).
 * ------------------------------------------------------------------------------------------ */

/**
 * The only interface in this system that can create a job which reaches a real provider.
 *
 * It is a **third** interface beside {@link ControlPlaneServices} and {@link HumanDecisionServices},
 * for the reason D-062 gives about the second one and one more besides. D-062's reason: a separate
 * interface behind a separate route with a separate principal makes "MCP cannot do this" a property
 * of the transport rather than a convention about which tools were registered. The extra reason
 * here is D-087's: the execution class is written as a literal by exactly one method, and that
 * method lives on an object the service principal never receives. There is no flag either path
 * passes through, because there is no shared path.
 *
 * Note what a caller reaching this surface can and cannot do. It can create a live job — but only
 * by naming an approval that is already `approved` and whose presence proof was already spent, and
 * only when the content still digests to what the person was shown. It cannot approve anything, it
 * cannot mint a proof, and it cannot make a job live after the fact.
 */
export interface LiveExecutionServices {
  liveResultRecover?(input: unknown, context?: RequestContext): Promise<JobView>;
  /** Whether this runtime has a live slice at all, and what that slice admits. */
  liveSliceStatus(context?: RequestContext): Promise<LiveSliceStatusView>;
  /** Creates the one live job an approval authorizes. */
  liveJobsEnqueue(input: unknown, context?: RequestContext): Promise<JobView>;
  /** What authorized one live job, or `null` when the job is not live. */
  liveJobAuthorization(
    jobId: string,
    context?: RequestContext,
  ): Promise<LiveJobAuthorizationView | null>;
  /**
   * Releases one live authorization whose durable record proves it never reached the provider.
   *
   * It restores spendability and **starts nothing**. There is no settings input, no job returned,
   * and no path from here to a provider Create — a person still enqueues afterwards, exactly as
   * they did the first time (D-107).
   */
  liveAuthorizationRelease(
    input: unknown,
    context?: RequestContext,
  ): Promise<LiveAuthorizationReleaseView>;
}

/**
 * Implements {@link LiveExecutionServices}.
 *
 * It is constructed only when the runtime is composed with live execution explicitly enabled, so a
 * default runtime does not merely refuse live enqueues — it has no object that could perform one.
 * That is the same shape as the browser worker's composition (D-085) and for the same reason: an
 * absent capability cannot be reached by a mistake, and `undefined` is a fact a test can assert.
 */
export class LiveExecutionApplication implements LiveExecutionServices {
  public constructor(
    private readonly store: ApplicationPersistencePort,
    private readonly runtimeTruth: RuntimeTruth,
    private readonly recoverResult?: (jobId: string, correlationId: string) => Promise<JobView>,
  ) {
    this.store.configureLiveExposurePolicy(new LiveExecutionAccountingService());
  }

  public async liveResultRecover(input: unknown, context: RequestContext = {}): Promise<JobView> {
    const parsed = z
      .object({ jobId: z.string().min(1).max(200) })
      .strict()
      .parse(input);
    if (!mayOriginateLiveAction(context.origin ?? 'control_plane'))
      throw new ApplicationError(
        LIVE_ORIGIN_FORBIDDEN,
        'Only Studio may recover a result',
        'conflict',
        false,
      );
    if (!this.recoverResult)
      throw new ApplicationError(
        'RESULT_RECOVERY_UNAVAILABLE',
        'Result recovery is unavailable',
        'conflict',
        false,
      );
    try {
      return await this.recoverResult(parsed.jobId, this.correlation(context));
    } catch (error) {
      if (error instanceof PersistenceConflictError)
        throw new ApplicationError(error.code, error.message, 'conflict', false);
      const reason = error instanceof Error ? error.message : 'RESULT_RECOVERY_UNAVAILABLE';
      throw new ApplicationError(
        'RESULT_RECOVERY_UNAVAILABLE',
        'Chưa tải lại được kết quả từ Flow; việc vẫn cần đối soát. ' + reason.slice(0, 300),
        'conflict',
        false,
      );
    }
  }

  public async liveSliceStatus(context: RequestContext = {}): Promise<LiveSliceStatusView> {
    this.store.recordAudit(this.correlation(context), 'live_slice_status', null);
    return {
      contractVersion: 1,
      // Reaching this object at all means the slice exists; the flag lives in the composition.
      enabled: true,
      provider: LIVE_PROVIDER,
      surface: LIVE_SURFACE,
      executionClass: LIVE_GOOGLE_FLOW,
      generationsPerJob: LIVE_GENERATIONS_PER_JOB,
      // Reported rather than assumed. A slice whose consequential control has no promoted locator
      // can be enabled and still cannot act, and the Studio should say so before a person spends a
      // presence code on an approval that will stop at the ladder.
      locatorVerified: this.store.hasPromotedLocator(
        LIVE_PROVIDER,
        LIVE_SURFACE,
        LIVE_TARGET_SUBMIT,
      ),
      providerAssets: this.store.listProviderAssetInventory(),
    };
  }

  public async liveJobAuthorization(
    jobId: string,
    context: RequestContext = {},
  ): Promise<LiveJobAuthorizationView | null> {
    this.store.recordAudit(this.correlation(context), 'live_job_authorization', jobId);
    return this.store.getLiveJobAuthorization(jobId);
  }

  /**
   * Releases an authorization the durable record proves never reached the provider (D-107).
   *
   * The whole decision belongs to the store, inside one transaction, because the facts it is made
   * from are durable rows and reading them out here would be reading them at a different moment
   * than the write. This method's job is the boundary: validate the shape, name the actor, and
   * translate a typed persistence refusal into a typed application refusal.
   *
   * Note what is **not** here, and that it is not an omission. No enqueue, no worker, no session,
   * no settings, no provider. A release makes an approval spendable again and stops.
   */
  public async liveAuthorizationRelease(
    input: unknown,
    context: RequestContext = {},
  ): Promise<LiveAuthorizationReleaseView> {
    const parsed = liveAuthorizationReleaseSchema.safeParse(input);
    if (!parsed.success) {
      throw new ApplicationError(
        'INVALID_INPUT',
        'Live authorization release input failed versioned schema validation',
        'validation',
        false,
      );
    }
    const origin: JobOrigin = context.origin ?? 'control_plane';
    if (!mayOriginateLiveAction(origin)) {
      throw new ApplicationError(
        LIVE_ORIGIN_FORBIDDEN,
        'Only the Studio may release a live authorization',
        'conflict',
        false,
      );
    }
    try {
      return this.store.releaseLiveAuthorization({
        jobId: parsed.data.jobId,
        releasedBy: origin,
        correlationId: this.correlation(context),
      });
    } catch (error) {
      if (error instanceof PersistenceConflictError) {
        throw new ApplicationError(error.code, error.message, 'conflict', false);
      }
      throw error;
    }
  }

  /**
   * Creates the one live job an approval authorizes.
   *
   * The order of the checks is deliberate and each refusal carries its own code:
   *
   *  1. **origin** — the Studio and nowhere else (`M05_LIVE_SLICE_SCOPE`);
   *  2. **provider gate** — current capability, project link, policy, and readiness, for either
   *     first-run or Retry, before any job or reservation is written;
   *  3. **slice** — only M05's declared text/image-to-video capabilities; reference gates KI-091,
   *     KI-092, and KI-110 are closed before this path admits a reference-bearing job;
   *  4. **preflight** — the current report, and `ready`;
   *  5. **approval** — the named request, for this script, currently `approved`;
   *  6. **presence** — the proof that approval actually spent;
   *  7. **binding** — the strong one: the digest that proof carries must equal the canonical
   *     snapshot of what would run *now*, reconstructed through D-081's one serializer.
   *
   * Only then is the job created, with its execution class, its origin, and its authorization
   * written in a single transaction.
   */
  public async liveJobsEnqueue(input: unknown, context: RequestContext = {}): Promise<JobView> {
    return this.enqueueLiveJob(input, context, false);
  }

  /** Internal only. The store requires an exact production reservation before this entry point. */
  public reserveProductionJob(input: unknown, context: RequestContext): JobView {
    return this.enqueueLiveJob(input, context, true);
  }

  private enqueueLiveJob(input: unknown, context: RequestContext, production: boolean): JobView {
    const parsed = liveJobsEnqueueSchema.safeParse(input);
    if (!parsed.success) {
      if (parsed.error.issues.some((issue) => issue.path.at(-1) === 'duration'))
        throw new ApplicationError(
          'GENERATION_DURATION_UNSUPPORTED',
          'Duration is outside the supported value space',
          'validation',
          false,
        );
      throw new ApplicationError(
        'INVALID_INPUT',
        'Live job input failed versioned schema validation',
        'validation',
        false,
      );
    }
    const productionApproval =
      (
        this.store as ApplicationPersistencePort & {
          hasProductionApproval?: (approvalRequestId: string) => boolean;
        }
      ).hasProductionApproval?.(parsed.data.approvalRequestId) === true;
    if (production !== productionApproval || (production && parsed.data.preparation)) {
      throw new ApplicationError(
        LIVE_APPROVAL_REQUIRED,
        'This approval is scoped to its production job',
        'conflict',
        false,
      );
    }
    const correlationId = this.correlation(context);
    const origin: JobOrigin = context.origin ?? 'control_plane';
    if (!mayOriginateLiveAction(origin)) {
      throw new ApplicationError(
        LIVE_ORIGIN_FORBIDDEN,
        'Only the Studio may originate a live generation',
        'conflict',
        false,
      );
    }
    // I6 G1: committed identity is checked before any mutable subject/preflight state.
    const committed = (
      this.store as ApplicationPersistencePort &
        Partial<{
          findCommittedClientRequest(
            id: string,
          ): { jobId: string; operation: string; requestDigest: string } | null;
        }>
    ).findCommittedClientRequest?.(parsed.data.clientRequestId);
    if (committed) {
      const job = this.store.getJob(committed.jobId);
      const auth = this.store.getLiveJobAuthorization(committed.jobId);
      const digest =
        job && auth
          ? [
              auth.preparation ? 'creq:v3' : 'creq:v2',
              job.projectId,
              parsed.data.scriptId,
              auth.approvalRequestId,
              auth.presenceProofId,
              createHash('sha256')
                .update(canonicalGenerationIntent(parsed.data.intent))
                .digest('hex'),
              JSON.stringify(parsed.data.studioTarget ?? null),
              JSON.stringify(parsed.data.retry ?? null),
              ...(auth.preparation
                ? [parsed.data.preparation?.id ?? '', parsed.data.preparation?.digest ?? '']
                : []),
            ].join('|')
          : null;
      if (
        !job ||
        !auth ||
        committed.operation !== 'liveJobsEnqueue' ||
        auth.approvalRequestId !== parsed.data.approvalRequestId ||
        auth.scriptId !== parsed.data.scriptId ||
        JSON.stringify(auth.preparation ?? null) !==
          JSON.stringify(parsed.data.preparation ?? null) ||
        committed.requestDigest !== digest
      )
        throw new ApplicationError(
          CLIENT_REQUEST_DIGEST_MISMATCH,
          'This client request identity was already recorded for different work',
          'conflict',
          false,
        );
      return job;
    }
    const { script } = preflightSubject(this.store, parsed.data.scriptId);
    const studioTarget = parsed.data.studioTarget;
    if (studioTarget && studioTarget.projectId !== script.projectId) {
      throw new ApplicationError(
        'STUDIO_GENERATION_TARGET_CONFLICT',
        'The requested Studio target does not belong to this script project',
        'conflict',
        false,
      );
    }
    if (studioTarget?.kind === 'storyboard' || studioTarget?.kind === 'content_result') {
      const content = this.store.getStudioContent(studioTarget.contentId);
      if (
        content?.projectId !== script.projectId ||
        content.scriptId !== script.id ||
        !script.scenes.some((scene) => scene.order === studioTarget.sceneOrder)
      ) {
        throw new ApplicationError(
          'STUDIO_CONTENT_GENERATION_CONFLICT',
          'The requested scene does not belong to this script and project',
          'conflict',
          false,
        );
      }
    } else if (
      studioTarget?.kind === 'character_look' &&
      !this.store.getStudioCharacter(studioTarget.characterId, script.projectId)
    ) {
      throw new ApplicationError(
        'STUDIO_CHARACTER_GENERATION_CONFLICT',
        'The requested character does not belong to this script project',
        'conflict',
        false,
      );
    }
    const intent = parsed.data.intent;
    const preparation = parsed.data.preparation
      ? assertPreparationEligible(this.store, parsed.data.preparation, intent)
      : undefined;
    if (preparation) {
      const target = preparation.target;
      if (
        studioTarget?.kind !== 'content_result' ||
        studioTarget.projectId !== target.projectId ||
        studioTarget.contentId !== target.contentId ||
        studioTarget.sceneOrder !== target.sceneOrder ||
        target.scriptId !== script.id ||
        (target.shot.kind === 'implicit'
          ? studioTarget.shotId !== undefined
          : studioTarget.shotId !== target.shot.shotId ||
            studioTarget.expectedShotContentRevision !== target.shot.contentRevision)
      )
        throw preparationBindingInvalid('Prepared target differs');
    }
    const providerRefusal = currentProviderGenerationRefusal(
      this.store,
      this.runtimeTruth,
      script.projectId,
      LIVE_PROVIDER_CAPABILITY_ID,
      intent.settings,
    );
    if (providerRefusal !== null) {
      throw new ApplicationError(
        providerRefusal.startsWith('duration:')
          ? 'GENERATION_DURATION_UNSUPPORTED'
          : PREFLIGHT_BLOCKED,
        providerRefusal,
        'validation',
        false,
      );
    }
    const intentDigest = createHash('sha256')
      .update(canonicalGenerationIntent(intent))
      .digest('hex');

    if (intent.outputDelivery !== 'provider_original') {
      throw new ApplicationError(
        'LIVE_OUTPUT_DELIVERY_NOT_IMPLEMENTED',
        'Upscale is an explicit derived action and is not part of M05 generation',
        'validation',
        false,
      );
    }
    const localReferences = intent.references.filter(
      (reference) => reference.kind === 'local_managed_asset',
    );
    const intendedLocalIds = localReferences.map((reference) => reference.referenceId);
    if (
      !script.referenceIds.every((referenceId, index) => intendedLocalIds[index] === referenceId)
    ) {
      throw new ApplicationError(
        'LIVE_REFERENCE_UNRESOLVED',
        'The job is missing a reference from the script snapshot',
        'validation',
        false,
      );
    }
    for (const reference of localReferences) {
      const current = this.store.getKocReference(reference.referenceId);
      if (
        !current ||
        current.archived ||
        current.projectId !== script.projectId ||
        current.revision !== reference.referenceRevision ||
        current.assetSha256 !== reference.sha256 ||
        studioMediaTypeFromMime(current.mimeType) !== reference.mediaType
      ) {
        throw new ApplicationError(
          'LIVE_REFERENCE_UNRESOLVED',
          'A required local reference cannot be resolved at its intended revision',
          'conflict',
          false,
        );
      }
    }
    for (const reference of intent.references.filter((item) => item.kind === 'managed_asset')) {
      const current = this.store.getAssetStorage(reference.assetId);
      if (
        current?.projectId !== script.projectId ||
        current.sha256 !== reference.sha256 ||
        studioMediaTypeFromMime(current.mimeType) !== reference.mediaType
      ) {
        throw new ApplicationError(
          'LIVE_REFERENCE_UNRESOLVED',
          'A managed generation reference cannot be resolved to the approved media bytes',
          'conflict',
          false,
        );
      }
    }
    const providerInventory = new Map(
      this.store
        .listProviderAssetInventory()
        .map((asset) => [asset.providerAssetId, asset] as const),
    );
    for (const reference of intent.references.filter((item) => item.kind === 'provider_asset')) {
      const current = providerInventory.get(reference.providerAssetId);
      // Restated here as defence in depth. The authorisation-time refusal in `approvalsPrepare` is
      // the one that matters, because that is where a person's decision is bound; this one exists so
      // a job cannot be created against a non-durable identity even if an approval predating the
      // rule still names one (D-112).
      if (providerAssetIdentityDurability(current?.canonicalMediaUrl) !== 'stable_provider_id') {
        throw new ApplicationError(
          LIVE_REFERENCE_IDENTITY_NOT_DURABLE,
          'This job binds a provider reference by an identity that is not durable',
          'conflict',
          false,
        );
      }
      if (current?.mediaKind !== reference.mediaType) {
        throw new ApplicationError(
          'LIVE_REFERENCE_UNRESOLVED',
          'A required Flow reference cannot be resolved by its exact provider identity and media type',
          'conflict',
          false,
        );
      }
    }
    const providerCapability = this.runtimeTruth.providerCapabilities.find(
      (provider) => provider.id === 'google_flow',
    );
    const selectedRoute = providerCapability?.capabilities.find(
      (capability) =>
        capability.mediaType === intent.settings.mediaType &&
        capability.models.includes(intent.settings.model),
    );
    const referenceMatch = providerReferenceCapabilityMatch(
      selectedRoute,
      intent.references.map(({ mediaType, role }) => ({ mediaType, role })),
    );
    if (!referenceMatch.available && !preparation && !production) {
      throw new ApplicationError(
        LIVE_REFERENCE_CAPABILITY_UNAVAILABLE,
        referenceCapabilityMessage(intent.settings.model, referenceMatch.reason),
        'validation',
        false,
      );
    }
    const report = requireCurrentPreflight(this.store, parsed.data.scriptId);
    const providerLink = this.store.getProjectProviderLink(script.projectId);
    if (providerLink?.providerId !== 'google_flow') {
      throw new ApplicationError(
        'LIVE_PROVIDER_PROJECT_BINDING_REQUIRED',
        'This Echoo project is not linked to a Google Flow project',
        'conflict',
        false,
      );
    }
    // This job is one media-generation operation, not execution of every future stage described by
    // the KOC profile. In particular, `speakingVoice` makes the whole-script preflight reserve a
    // future `voice_synthesis` stage, but M05 neither requests nor executes that stage. Derive the
    // capabilities of this immutable generation intent while still requiring the whole-script
    // preflight above to be current and ready. References remain fail-closed: either kind makes
    // this exact operation `image_to_video`, and that capability must be in the current slice.
    const generationCapabilities =
      intent.settings.mediaType === 'image'
        ? []
        : requiredCapabilitiesFor({
            hasReferences: intent.references.length > 0,
            hasSpeakingVoice: false,
            burnSubtitles: false,
          });
    const outside = generationCapabilities.filter(
      (capability) => !isInCurrentProviderSlice(capability),
    );
    if (outside.length > 0) {
      throw new ApplicationError(
        LIVE_CAPABILITY_OUT_OF_SLICE,
        'This generation needs a capability the current live slice does not admit',
        'validation',
        false,
      );
    }
    const approval = this.store.getApprovalRequest(parsed.data.approvalRequestId);
    const approvedPreparation = approval?.summary.preparation;
    if (
      (approvedPreparation?.id ?? null) !== (parsed.data.preparation?.id ?? null) ||
      (approvedPreparation?.digest ?? null) !== (parsed.data.preparation?.digest ?? null)
    )
      throw preparationBindingInvalid('Approved preparation differs');
    if (approval?.state !== 'approved' || approval.scriptId !== script.id) {
      throw new ApplicationError(
        LIVE_APPROVAL_REQUIRED,
        'A live generation needs an approved approval request for this script',
        'conflict',
        false,
      );
    }
    if (
      approval.summary.generationIntentDigest !== intentDigest ||
      approval.summary.requestedModel !== intent.settings.model ||
      approval.summary.requestedAspectRatio !== intent.settings.aspectRatio ||
      approval.summary.requestedResolution !==
        (videoGenerationSettings(intent.settings)?.resolution ?? null) ||
      approval.summary.requestedDuration !==
        (videoGenerationSettings(intent.settings)?.duration ?? null) ||
      approval.summary.requestedVideoMode !== videoGenerationSettings(intent.settings)?.videoMode ||
      approval.summary.requestedBatchCount !== intent.settings.batchCount ||
      approval.summary.requestedOutputDelivery !== intent.outputDelivery ||
      approval.summary.authorizedCreditBudget !== intent.authorizedCreditBudget ||
      approval.summary.referenceCount !== intent.references.length ||
      approval.summary.providerProjectId !== providerLink.providerProjectId ||
      approval.summary.providerLinkRevision !== providerLink.revision
    ) {
      throw new ApplicationError(
        LIVE_APPROVAL_SNAPSHOT_MISMATCH,
        'The approved generation intent is not the generation intent requested by this job',
        'conflict',
        false,
      );
    }
    // How the person authorized this approval, whichever of the three modes it was (M06-1c §6).
    // Every mode leaves a consumed proof and a content digest, so the D-067 re-check below is
    // identical on all three and nothing about the ceiling in migrations 014/017 moves.
    const authorization = this.store.getApprovalPresenceAuthorization(approval.id);
    const proof = this.store.getConsumedApprovalPresenceProof(approval.id);
    if (!proof || !authorization) {
      throw new ApplicationError(
        LIVE_PRESENCE_PROOF_REQUIRED,
        'This approval was decided without evidence that a person was present',
        'conflict',
        false,
      );
    }
    this.assertApprovedSnapshotStillStands(
      approval.id,
      authorization.subjectRevision,
      authorization.snapshotDigest,
    );
    /*
     * The retry binding (M06-1k §5 item 2a), checked here because here is where the job is created.
     *
     * "The Retry click is the confirmation" is only honest if the click can be shown to have
     * confirmed *this* request. So the card's snapshot digest is recomputed from current durable rows
     * and compared. If the predecessor's intent, the script revision, the profile revision, the
     * attached references or the authorized ceiling moved since the card rendered, the person
     * confirmed a different request and nothing is created.
     *
     * Nothing here weakens a gate. The approval above, the presence proof above, the preflight
     * report, and the reservation the worker takes are all unchanged and all still required. The
     * lineage written below binds nothing: the new job has its own approval and its own proof.
     */
    const retry = parsed.data.retry;
    if (retry) {
      const predecessor = this.store.getJob(retry.ofJobId);
      const predecessorIntent = this.store.getGenerationIntent(retry.ofJobId);
      if (predecessor?.projectId !== script.projectId || !predecessorIntent) {
        throw new ApplicationError(
          STUDIO_RETRY_PREDECESSOR_INVALID,
          'The job this retry names was not found in this project',
          'conflict',
          false,
        );
      }
      const current = createHash('sha256')
        .update(
          canonicalStudioRetrySnapshot({
            jobId: retry.ofJobId,
            intentDigest: predecessorIntent.intentDigest,
            scriptId: script.id,
            scriptRevision: script.revision,
            profileId: script.profileId,
            profileRevision: report.profileRevision,
            referenceFingerprint: report.referenceFingerprint,
            authorizedCreditBudget: predecessorIntent.authorizedCreditBudget,
            // The same shot facts the card was rendered from, read again now (A02 §2): an edit or
            // an archive of the shot since the card rendered is a different request.
            ...(() => {
              const shot = retryShotFacts(this.store, retry.ofJobId).snapshot;
              return shot ? { shot } : {};
            })(),
          }),
          'utf8',
        )
        .digest('hex');
      if (current !== retry.snapshotDigest) {
        throw new ApplicationError(
          STUDIO_RETRY_SNAPSHOT_MOVED,
          'What this retry was confirmed against is no longer what would run',
          'conflict',
          false,
        );
      }
      // M06-2a review L2. A matching digest proves nothing moved since the card rendered — not that
      // the card was eligible. A card rendered after the shot was edited or archived describes a
      // retry that may not run, so the click is refused here as the plan degrades it there.
      const predecessorShot = this.store.resolvedShotOfJob(retry.ofJobId);
      if (retryShotFacts(this.store, retry.ofJobId).state !== 'unchanged') {
        throw new ApplicationError(
          STUDIO_SHOT_TARGET_CONFLICT,
          'Shot của lần tạo này đã được sửa hoặc lưu trữ; không thể thử lại với nội dung cũ.',
          'conflict',
          false,
        );
      }
      // M06-2c1. A retry lands on the predecessor's own shot: the target must name exactly the shot
      // the predecessor's target named (or none, when it named none). Without this a retry of a
      // non-primary shot's job that dropped `shotId` would resolve to the primary by its flag.
      if (
        predecessorShot &&
        studioTarget &&
        (studioTarget.kind === 'storyboard' || studioTarget.kind === 'content_result') &&
        (studioTarget.shotId ?? null) !== predecessorShot.storedShotId
      ) {
        throw new ApplicationError(
          STUDIO_SHOT_TARGET_CONFLICT,
          'Lần thử lại phải tạo cho đúng shot của lần tạo trước.',
          'conflict',
          false,
        );
      }
    }
    const compiled = compileScript(this.store, script.id);
    // The same compile-then-validate the deterministic path runs. The plan carries the immutable
    // snapshot and its `inputHash`, and that hash is the request digest the ledger will compare —
    // so the payload a provider is asked for is the one this job was created with, or nothing runs.
    const validated = validateWorkflow(compiled.workflow);
    if (!validated.valid) {
      throw new ApplicationError(
        'WORKFLOW_INVALID',
        'Workflow validation failed',
        'validation',
        false,
      );
    }
    let outcome;
    try {
      outcome = this.store.enqueue(
        validated.plan,
        providerCreditEstimate(report.estimatedCredits, new Date().toISOString()),
        correlationId,
        {
          scriptId: script.id,
          workflow: compiled.workflow,
          profileRevision: compiled.profileRevision,
          referenceIds: compiled.referenceIds,
          preflightReportId: report.id,
          expectation: {
            scriptRevision: report.scriptRevision,
            profileRevision: report.profileRevision,
            referenceFingerprint: report.referenceFingerprint,
          },
        },
        // Taken from the **input**, where the schema makes it mandatory, rather than from the request
        // envelope where the deterministic path carries it optionally. A live enqueue has no caller
        // that is not a client, so there is no reason to let one through without an intention
        // identity — and a double-click on the live button must be one job, not two charges (D-083).
        {
          clientRequestId: parsed.data.clientRequestId,
          operation: 'liveJobsEnqueue',
          digest: [
            preparation ? 'creq:v3' : 'creq:v2',
            script.projectId,
            script.id,
            approval.id,
            proof.id,
            intentDigest,
            JSON.stringify(studioTarget ?? null),
            JSON.stringify(parsed.data.retry ?? null),
            ...(parsed.data.preparation
              ? [parsed.data.preparation.id, parsed.data.preparation.digest]
              : []),
          ].join('|'),
        },
        {
          origin,
          executionClass: LIVE_GOOGLE_FLOW,
          liveAuthorization: {
            scriptId: script.id,
            scriptRevision: script.revision,
            profileId: script.profileId,
            profileRevision: compiled.profileRevision,
            referenceFingerprint: report.referenceFingerprint,
            sceneCount: script.scenes.length,
            burnSubtitles: script.burnSubtitles,
            preflightReportId: report.id,
            approvalRequestId: approval.id,
            approvalRevision: approval.revision,
            approvalSnapshotDigest: authorization.snapshotDigest,
            presenceProofId: proof.id,
            ...(parsed.data.preparation ? { preparation: parsed.data.preparation } : {}),
          },
          // The audit answer, on the job's own row. Copied at creation so it stays true whatever
          // the switch does afterwards (M06-1c §6).
          presenceAuthorization: {
            approvalRequestId: approval.id,
            mode: authorization.authorizationMode,
            presenceRequired: authorization.presenceRequired,
            sessionId: authorization.presenceSessionId,
          },
          generationIntent: { ...intent, intentDigest },
          providerProjectBinding: {
            projectId: script.projectId,
            providerId: providerLink.providerId,
            providerProjectId: providerLink.providerProjectId,
            providerProjectUrl: providerLink.providerProjectUrl,
            providerLinkRevision: providerLink.revision,
          },
          ...(studioTarget ? { studioGenerationTarget: studioTarget } : {}),
          // Lineage, written once on this new job's own row. The predecessor is not touched.
          ...(retry ? { retryOfJobId: retry.ofJobId } : {}),
        },
      );
    } catch (error) {
      // The durable refusals this path can hit, mapped to their own stable codes. A driver message
      // is not an answer a caller can branch on, and every one of these means something different
      // to the person looking at the Studio.
      if (error instanceof PersistenceConflictError) {
        throw new ApplicationError(
          error.code,
          error.code === LIVE_APPROVAL_ALREADY_SPENT
            ? 'This approval has already authorized a live generation'
            : error.code === STUDIO_SHOT_TARGET_CONFLICT
              ? error.message
              : 'The live generation could not be authorized',
          'conflict',
          false,
        );
      }
      throw error;
    }
    const jobId = outcome.outcome === 'created' ? outcome.ids.jobId : outcome.jobId;
    const job = this.store.getJob(jobId);
    if (!job) {
      throw new ApplicationError(
        'JOB_PERSISTENCE_FAILED',
        'The live job could not be read after enqueue',
        'internal',
        false,
      );
    }
    return job;
  }

  /**
   * The exact approved snapshot, re-derived and compared (clarification 3, D-081).
   *
   * "There is an approved request for this script" is not authorization: a person approved one
   * specific piece of content at one specific moment, and the proof they spent carries a digest of
   * exactly that. So the subject is rebuilt from durable state through the **same** serializer the
   * issuer used, with the two fields that necessarily moved when the decision committed put back to
   * what they were at issuance: the request's revision, which the proof itself records, and its
   * state, which can only have been `pending` because nothing else is decidable (`canDecide`).
   *
   * Everything else in the subject is content. If any of it has changed since the person looked,
   * the digests differ and this refuses — so a newer approval cannot retroactively authorize an
   * older intention, and an older approval cannot authorize content that has since moved.
   */
  private assertApprovedSnapshotStillStands(
    requestId: string,
    proofSubjectRevision: number,
    approvedDigest: string,
  ): void {
    const current = approvalPresenceSubject(this.store, requestId);
    if (!current) {
      throw new ApplicationError(
        LIVE_APPROVAL_REQUIRED,
        'The approval request was not found',
        'not_found',
        false,
      );
    }
    const asApproved: ApprovalPresenceSubject = {
      ...current,
      requestRevision: proofSubjectRevision,
      requestState: APPROVAL_PENDING_STATE,
    };
    if (presenceSnapshotDigest(asApproved) !== approvedDigest) {
      throw new ApplicationError(
        LIVE_APPROVAL_SNAPSHOT_MISMATCH,
        'The content approved for this generation is not the content that would run',
        'conflict',
        false,
      );
    }
  }

  private correlation(context: RequestContext): string {
    return context.correlationId ?? newCorrelationId();
  }
}

function firstNonEmpty(...values: string[]): string {
  for (const value of values) {
    const trimmed = value.trim();
    if (trimmed) return trimmed;
  }
  return 'Not specified';
}

/**
 * Builds the workflow candidate. Every field the workflow contract requires to be non-empty gets a
 * documented fallback, because a channel profile may legitimately leave optional text blank.
 */
function buildWorkflowCandidate(
  script: KocScriptView,
  profile: KocChannelProfileView,
): Record<string, unknown> {
  return {
    contractVersion: 1,
    // A workflow definition is an immutable snapshot keyed by its id, so the id must change
    // whenever the compiled content changes. Editing the script or the profile it points at
    // produces a different snapshot; keying only by script id would collide on the second
    // enqueue with `WORKFLOW_ID_CONFLICT`. Recompiling with nothing changed is deterministic and
    // reuses the existing definition, which is what `INSERT OR IGNORE` expects.
    workflowId: `workflow_${script.id.replace(/^koc_script_/u, '')}_r${String(script.revision)}_p${String(profile.revision)}`,
    projectId: script.projectId,
    name: script.title,
    // Derived from the profile, so the compiled family can never contradict the compiled aspect
    // ratio. A caller cannot supply either one.
    targetFamily: profile.aspectRatio === '16:9' ? 'short_horizontal' : 'short_vertical',
    platform: profile.platform,
    aspectRatio: profile.aspectRatio,
    language: profile.language,
    contentBrief: {
      product: firstNonEmpty(script.title),
      audience: firstNonEmpty(profile.targetAudience),
      valueProposition: firstNonEmpty(script.brief, script.title),
      callToAction: firstNonEmpty(profile.callToAction),
      tone: firstNonEmpty(profile.tone),
    },
    channelConstraints: {
      voice: firstNonEmpty(profile.speakingVoice),
      brandRules: profile.brandRules,
      prohibitedClaims: profile.prohibitedClaims,
    },
    identity: {
      productKey: firstNonEmpty(script.title),
      attributes: {},
    },
    scenes: [...script.scenes]
      .sort((left, right) => left.order - right.order)
      .map((scene) => ({
        id: `scene_${String(scene.order)}`,
        order: scene.order,
        durationSeconds: scene.durationSeconds,
        purpose: `Scene ${String(scene.order)}`,
        action: scene.description,
      })),
    promptPlan: {
      templateRevision:
        profile.aspectRatio === '16:9' ? 'koc_short_horizontal_v1' : 'koc_short_vertical_v1',
      references: [],
      negativeConstraints: profile.prohibitedClaims,
    },
    graph: {
      nodes: [
        { id: 'node_brief', type: 'brief', inputs: {}, outputs: { brief: 'brief' } },
        {
          id: 'node_scenes',
          type: 'scene_plan',
          inputs: { brief: 'brief' },
          outputs: { plan: 'scene_plan' },
        },
        {
          id: 'node_artifact',
          type: 'fake_artifact',
          inputs: { plan: 'scene_plan' },
          outputs: { artifact: 'artifact' },
        },
      ],
      edges: [
        {
          id: 'edge_brief_scenes',
          fromNode: 'node_brief',
          fromPort: 'brief',
          toNode: 'node_scenes',
          toPort: 'brief',
        },
        {
          id: 'edge_scenes_artifact',
          fromNode: 'node_scenes',
          fromPort: 'plan',
          toNode: 'node_artifact',
          toPort: 'plan',
        },
      ],
    },
    fakeScenario: 'success',
  };
}

export function assertKocWorkflow(value: unknown): KocWorkflow {
  return kocWorkflowSchema.parse(value);
}
