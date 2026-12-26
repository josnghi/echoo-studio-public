import {
  generationPreparationRequestSchema,
  generationPreparationGetSchema,
  generationPreparationCancelSchema,
} from '../../../contracts/src/index';
import type { GenerationPreparationView } from '../../../contracts/src/generation-preparation';
import type { ControlPlaneServices } from '../../../application/src/index';
import {
  segmentIntelligenceEvaluateSchema,
  segmentIntelligenceReadSchema,
} from '../../../application/src/studio-segment-intelligence-service';
export type SegmentIntelligenceView = Awaited<
  ReturnType<NonNullable<ControlPlaneServices['studioSegmentIntelligenceRead']>>
>;
export type TechnicalQcView = Awaited<
  ReturnType<NonNullable<ControlPlaneServices['studioTechnicalQcRead']>>
>;
export type TechnicalQcRunView = Awaited<
  ReturnType<NonNullable<ControlPlaneServices['studioTechnicalQcStart']>>
>;
export type DirectorShotProposalView = Awaited<
  ReturnType<NonNullable<ControlPlaneServices['studioDirectorShotProposal']>>
>;
import {
  editorCreateSchema,
  editorId,
  editorCommandSchema,
  editorRootRequestSchema,
  type EditorCommandResult,
  editorReadSchema,
  editorLibraryInputSchema,
  type EditorCreationResult,
  type EditorLibraryView,
  type EditorRecord,
} from '../../../contracts/src/studio-editor';
import {
  studioProjectLibraryRenameSchema,
  studioProjectLibraryAutoNameSchema,
  type StudioLibraryRenameResult,
  type StudioLibraryAutoNameResult,
} from '../../../contracts/src/library-naming';
import {
  studioGenerationDraftKeySchema,
  studioGenerationDraftSaveSchema,
  studioShotRemoveSchema,
  studioShotReorderSchema,
  studioShotRestoreSchema,
  studioShotSaveSchema,
  studioImplicitShotSaveSchema,
  studioUiEvidenceSchema,
} from '../../../contracts/src/index';
import {
  studioDirectorPreviewSchema,
  type DirectorPreviewView,
} from '../../../contracts/src/director-preview';
import { z } from 'zod';
import type {
  HumanDecisionServices,
  LiveExecutionServices,
  SystemStatus,
} from '../../../application/src/index';
import type { DecisionOperation as ContractsDecisionOperation } from '../../../contracts/src/approvals';
import type { LiveOperation as ContractsLiveOperation } from '../../../contracts/src/live-execution';
import type {
  ApprovalRequestDetailView,
  ApprovalRequestView,
  LiveAuthorizationReleaseView,
  LiveJobAuthorizationView,
  LiveSliceStatusView,
  HumanPresenceChallengeView,
  PresenceSessionView,
  PresenceStateView,
  SystemSettingsView,
  UncertainRequestDetailView,
  UncertainRequestView,
  AssetView,
  JobEventView,
  JobView,
  JobScriptBindingView,
  KocChannelProfileView,
  KocReferenceView,
  KocScriptView,
  KocScriptScene,
  KocWorkflow,
  GenerationIntent,
  GenerationReferenceIntent,
  GenerationSettings,
  PreflightReportView,
  ProjectView,
  RunView,
  ExternalAssetImportView,
  ExternalManagedAssetView,
  ProviderCapabilityView,
  ProjectProviderLinkView,
  StudioProjectView,
  StudioGenerationResultView,
  StudioCharacterView,
  StudioContentView,
  StudioContentGenerationLinkView,
  StudioSceneResultView,
  StudioJobCenterView,
  StudioRetryPlanView,
  StudioGenerationDraft,
  StudioCharacterLookRemoveResult,
  StudioProjectLibraryRemoveResult,
  StudioProjectLibraryAssetView,
  StudioPlanImportResult,
  StudioScriptImportResult,
  StudioShotWriteResult,
  StudioImplicitShotWriteResult,
  GenerationPreflightView,
} from '../../../contracts/src/index';
import {
  boundedLimitSchema,
  createKocProfileSchema,
  createKocReferenceSchema,
  archiveKocReferenceSchema,
  createKocScriptSchema,
  idSchema,
  jobEventsOptionsSchema,
  jobsListOptionsSchema,
  kocProfilesListOptionsSchema,
  kocReferencesListOptionsSchema,
  approvalDecideSchema,
  approvalPrepareSchema,
  approvalsListOptionsSchema,
  presenceChallengeCreateSchema,
  presencePolicySetSchema,
  presenceSessionEndSchema,
  presenceSessionOpenSchema,
  reconciliationsGetSchema,
  reconciliationsListOptionsSchema,
  reconciliationsRecordSchema,
  kocScriptsListOptionsSchema,
  kocWorkflowSchema,
  clientRequestIdSchema,
  liveAuthorizationReleaseSchema,
  liveJobsEnqueueSchema,
  liveJobsGetSchema,
  preflightListOptionsSchema,
  runsListOptionsSchema,
  updateKocProfileSchema,
  updateKocReferenceSchema,
  updateKocScriptSchema,
  externalManagedAssetImportSchema,
  studioProjectProviderLinkSetSchema,
  studioProjectCreateSchema,
  studioContentCreateSchema,
  studioContentGenerationLinkSchema,
  studioSceneFrameChooseSchema,
  studioSceneReferenceRequirementResolveSchema,
  studioProjectLibraryRemoveSchema,
  studioCharacterLookRemoveSchema,
  studioCharacterLookAddSchema,
  studioWorkspaceCreateSchema,
  studioCharacterCreateSchema,
  studioWorkspaceContentCreateSchema,
  studioSceneCharactersSetSchema,
  studioProjectLibraryLinkSchema,
  studioProjectLibraryUploadSchema,
  studioPlanImportSchema,
  studioScriptImportSchema,
  studioGenerationPreflightSchema,
  listAssetsSchema,
} from '../../../contracts/src/index';
import type { WorkflowValidationResult } from '../../../workflow/src/index';
export { ControlPlaneTransportError, transportErrorCodes, type TransportErrorCode } from './errors';

export const LOOPBACK_PROTOCOL_VERSION = 1 as const;
export const LOOPBACK_DISCOVERY_SCHEMA_VERSION = 1 as const;
export const DEFAULT_LOOPBACK_ADDRESS = '127.0.0.1' as const;
export const DEFAULT_LOOPBACK_PORT = 43_127;
export const DEFAULT_CONNECT_TIMEOUT_MILLISECONDS = 750;
export const DEFAULT_REQUEST_TIMEOUT_MILLISECONDS = 5_000;
export const DISCOVERY_FILENAME = 'control-plane.discovery.json';

export const discoverySchema = z
  .object({
    schemaVersion: z.literal(LOOPBACK_DISCOVERY_SCHEMA_VERSION),
    protocolVersion: z.literal(LOOPBACK_PROTOCOL_VERSION),
    bindAddress: z.literal(DEFAULT_LOOPBACK_ADDRESS),
    port: z.number().int().min(1).max(65_535),
    runtimeInstanceId: z.string().regex(/^runtime_[a-f0-9]{32}$/u),
    processId: z.number().int().positive(),
    startedAt: z.iso.datetime({ offset: true }),
    serviceToken: z.string().min(32).max(128),
  })
  .strict();
export type RuntimeDiscovery = z.infer<typeof discoverySchema>;

export const handshakeSchema = z
  .object({
    protocolVersion: z.literal(LOOPBACK_PROTOCOL_VERSION),
    runtimeInstanceId: z.string().regex(/^runtime_[a-f0-9]{32}$/u),
    readiness: z.literal('ready'),
  })
  .strict();
export type LoopbackHandshake = z.infer<typeof handshakeSchema>;

export const loopbackOperations = [
  'studioEditorCreate',
  'studioEditorCommand',
  'studioEditorRootCommand',
  'studioEditorRead',
  'studioEditorLibrary',
  'systemStatus',
  'providerCapabilitiesList',
  'studioProjectsGet',
  'studioProjectsList',
  'studioProjectsCreate',
  'studioWorkspacesCreate',
  'studioCharactersList',
  'studioCharactersGet',
  'studioCharactersCreate',
  'studioCharacterLooksAdd',
  'studioCharacterLookRemove',
  'studioContentsCreate',
  'studioWorkspaceContentsCreate',
  'studioSceneCharactersSet',
  'studioContentsList',
  'studioContentsGet',
  'studioGenerationPreflight',
  'studioGenerationPreparationRequest',
  'studioGenerationPreparationGet',
  'studioGenerationPreparationCancel',
  'studioScriptImport',
  'studioDirectorPreview',
  'studioDirectorShotProposal',
  'studioTechnicalQcStart',
  'studioTechnicalQcRead',
  'studioSegmentIntelligenceEvaluate',
  'studioSegmentIntelligenceRead',
  'studioPlanImport',
  'studioGenerationDraftGet',
  'studioGenerationDraftSave',
  'studioUiEvidence',
  'studioContentResults',
  'studioJobCenter',
  'studioJobRetryPlan',
  'studioContentGenerationLink',
  'studioSceneFrameChoose',
  'studioShotSave',
  'studioShotReorder',
  'studioShotRemove',
  'studioShotRestore',
  'studioImplicitShotSave',
  'studioSceneReferenceRequirementResolve',
  'studioProjectLibraryRemove',
  'studioProjectLibraryRename',
  'studioProjectLibraryAutoName',
  'studioProjectResults',
  'studioProjectProviderLinkSet',
  'externalManagedAssetsImport',
  'externalManagedAssetsList',
  'studioProjectLibraryList',
  'studioProjectLibraryUpload',
  'studioProjectLibraryLink',
  'projectsList',
  'projectsGet',
  'projectsCreate',
  'workflowsValidate',
  'fakeJobsEnqueue',
  'fakeJobsCancel',
  'jobsGetStatus',
  'jobsList',
  'jobEvents',
  'runsGetStatus',
  'runsList',
  'assetsList',
  'assetsGet',
  'kocProfilesCreate',
  'kocProfilesList',
  'kocProfilesGet',
  'kocProfilesUpdate',
  'kocScriptsCreate',
  'kocScriptsList',
  'kocScriptsGet',
  'kocScriptsUpdate',
  'kocScriptsBuildWorkflow',
  'kocScriptsEnqueue',
  'kocScriptsJobBinding',
  'kocScriptsBindings',
  'kocReferencesCreate',
  'kocReferencesList',
  'kocReferencesGet',
  'kocReferencesUpdate',
  'kocReferencesDelete',
  'kocReferencesArchive',
  'preflightRun',
  'preflightLatest',
  'preflightList',
  'approvalsPrepare',
] as const;
export type LoopbackOperation = (typeof loopbackOperations)[number];

/** Reserved for the Studio browser principal. P1 registers routes and input schemas. */
export const productionBrowserOperations = [
  'production/create',
  'production/get',
  'production/board',
  'production/pause',
  'production/resume',
  'production/cancel',
  'production/omit-item',
  'production/record-decision',
] as const;
export type ProductionBrowserOperation = (typeof productionBrowserOperations)[number];

/**
 * `decisionOperations` and `DECISION_ROUTE_PREFIX` are declared in the dependency-free
 * `contracts/src/approvals` module and re-exported here, so the Studio can reach them without
 * evaluating this file's Zod schemas.
 */
export {
  DECISION_ROUTE_PREFIX,
  decisionOperations,
  type DecisionOperation,
} from '../../../contracts/src/approvals';

export const decisionInputSchemas: Record<ContractsDecisionOperation, z.ZodType> = {
  approvalsList: approvalsListOptionsSchema,
  approvalsGet: z.object({ requestId: idSchema }).strict(),
  approvalsDecide: approvalDecideSchema,
  presenceChallengeCreate: presenceChallengeCreateSchema,
  reconciliationsList: reconciliationsListOptionsSchema,
  reconciliationsGet: reconciliationsGetSchema,
  reconciliationsRecord: reconciliationsRecordSchema,
  presenceState: z.object({}).strict(),
  presenceSessionOpen: presenceSessionOpenSchema,
  presenceSessionEnd: presenceSessionEndSchema,
  presencePolicySet: presencePolicySetSchema,
};

/**
 * The live route, re-exported from the dependency-free `contracts/src/live-execution` module so the
 * Studio can reach it without evaluating this file's Zod schemas — the same arrangement as the
 * decision route above.
 */
export {
  LIVE_ROUTE_PREFIX,
  liveOperations,
  LIVE_PRINCIPAL_REJECTED,
  type LiveOperation,
} from '../../../contracts/src/live-execution';

export const liveInputSchemas: Record<ContractsLiveOperation, z.ZodType> = {
  liveSliceStatus: z.object({}).strict(),
  liveJobsEnqueue: liveJobsEnqueueSchema,
  liveJobAuthorization: liveJobsGetSchema,
  liveAuthorizationRelease: liveAuthorizationReleaseSchema,
  liveResultRecover: liveJobsGetSchema,
};

export type LiveResultMap = {
  liveSliceStatus: LiveSliceStatusView;
  liveJobsEnqueue: JobView;
  liveJobAuthorization: LiveJobAuthorizationView | null;
  liveAuthorizationRelease: LiveAuthorizationReleaseView;
  liveResultRecover: JobView;
};

export type DecisionResultMap = {
  approvalsList: ApprovalRequestView[];
  approvalsGet: ApprovalRequestDetailView | null;
  approvalsDecide: ApprovalRequestView;
  presenceChallengeCreate: HumanPresenceChallengeView;
  reconciliationsList: UncertainRequestView[];
  reconciliationsGet: UncertainRequestDetailView | null;
  reconciliationsRecord: UncertainRequestDetailView;
  presenceState: PresenceStateView;
  presenceSessionOpen: PresenceSessionView;
  presenceSessionEnd: PresenceStateView;
  presencePolicySet: PresenceStateView;
};

export const mutationOperations = new Set<LoopbackOperation>([
  'studioGenerationPreparationRequest',
  'studioGenerationPreparationGet',
  'studioGenerationPreparationCancel',
  'studioSegmentIntelligenceEvaluate',
  'studioTechnicalQcStart',
  'studioEditorCommand',
  'studioEditorRootCommand',
  'studioEditorCreate',
  'studioGenerationDraftSave',
  'studioUiEvidence',
  'projectsCreate',
  'studioProjectsCreate',
  'studioWorkspacesCreate',
  'studioCharactersCreate',
  'studioCharacterLooksAdd',
  'studioCharacterLookRemove',
  'studioContentsCreate',
  'studioWorkspaceContentsCreate',
  'studioSceneCharactersSet',
  'studioScriptImport',
  'studioSceneFrameChoose',
  'studioShotSave',
  'studioShotReorder',
  'studioShotRemove',
  'studioShotRestore',
  'studioImplicitShotSave',
  'studioSceneReferenceRequirementResolve',
  'studioProjectLibraryRemove',
  'studioProjectLibraryRename',
  'studioProjectLibraryAutoName',
  'studioPlanImport',
  'studioContentGenerationLink',
  'studioProjectProviderLinkSet',
  'externalManagedAssetsImport',
  'studioProjectLibraryUpload',
  'studioProjectLibraryLink',
  'workflowsValidate',
  'fakeJobsEnqueue',
  'fakeJobsCancel',
  // Browser mutations must carry the exact Origin and the CSRF header. Omitting a mutation here
  // silently downgrades it to a read, so it is covered by explicit negative controls.
  'kocProfilesCreate',
  'kocProfilesUpdate',
  'kocScriptsCreate',
  'kocScriptsUpdate',
  // Neither compiles-only nor enqueue is a plain read: `kocScriptsBuildWorkflow` follows the
  // `workflowsValidate` precedent of being CSRF-gated even though it persists nothing, and
  // `kocScriptsEnqueue` creates a durable job.
  'kocScriptsBuildWorkflow',
  'kocScriptsEnqueue',
  'kocReferencesCreate',
  'kocReferencesUpdate',
  'kocReferencesDelete',
  'kocReferencesArchive',
  // `preflightRun` writes a durable report row, so it is a mutation on both sides of the gate.
  'preflightRun',
  'approvalsPrepare',
]);

const empty = z.object({}).strict();
export const operationInputSchemas: Record<LoopbackOperation, z.ZodType> = {
  studioSegmentIntelligenceEvaluate: segmentIntelligenceEvaluateSchema,
  studioSegmentIntelligenceRead: segmentIntelligenceReadSchema,
  studioTechnicalQcStart: z
    .object({
      contentId: editorId,
      assemblyId: editorId,
      segmentId: editorId,
      clientRequestId: editorId,
    })
    .strict(),
  studioTechnicalQcRead: z
    .object({
      contentId: editorId,
      assemblyId: editorId,
      segmentId: editorId,
      runId: editorId.optional(),
    })
    .strict(),
  studioEditorCreate: editorCreateSchema,
  studioEditorCommand: editorCommandSchema,
  studioEditorRootCommand: editorRootRequestSchema,
  studioEditorRead: editorReadSchema,
  studioEditorLibrary: editorLibraryInputSchema,
  systemStatus: empty,
  providerCapabilitiesList: empty,
  studioProjectsGet: z.object({ projectId: idSchema }).strict(),
  studioProjectsList: empty,
  studioProjectsCreate: studioProjectCreateSchema,
  studioWorkspacesCreate: studioWorkspaceCreateSchema,
  studioCharactersList: z.object({ projectId: idSchema.optional() }).strict(),
  studioCharactersGet: z.object({ characterId: idSchema, projectId: idSchema.optional() }).strict(),
  studioCharactersCreate: studioCharacterCreateSchema,
  studioCharacterLooksAdd: studioCharacterLookAddSchema,
  studioCharacterLookRemove: studioCharacterLookRemoveSchema,
  studioContentsCreate: studioContentCreateSchema,
  studioWorkspaceContentsCreate: studioWorkspaceContentCreateSchema,
  studioSceneCharactersSet: studioSceneCharactersSetSchema,
  studioContentsList: z.object({ projectId: idSchema }).strict(),
  studioContentsGet: z.object({ contentId: idSchema }).strict(),
  studioGenerationPreflight: studioGenerationPreflightSchema,
  studioGenerationPreparationRequest: generationPreparationRequestSchema,
  studioGenerationPreparationGet: generationPreparationGetSchema,
  studioGenerationPreparationCancel: generationPreparationCancelSchema,
  studioScriptImport: studioScriptImportSchema,
  studioDirectorShotProposal: z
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
        })
        .strict()
        .optional(),
    })
    .strict(),
  studioDirectorPreview: studioDirectorPreviewSchema,
  studioPlanImport: studioPlanImportSchema,
  studioGenerationDraftGet: studioGenerationDraftKeySchema,
  studioGenerationDraftSave: studioGenerationDraftSaveSchema,
  studioUiEvidence: studioUiEvidenceSchema,
  studioContentResults: z.object({ contentId: idSchema }).strict(),
  studioJobCenter: empty,
  studioJobRetryPlan: z.object({ jobId: idSchema }).strict(),
  studioContentGenerationLink: studioContentGenerationLinkSchema,
  studioSceneFrameChoose: studioSceneFrameChooseSchema,
  studioShotSave: studioShotSaveSchema,
  studioShotReorder: studioShotReorderSchema,
  studioShotRemove: studioShotRemoveSchema,
  studioShotRestore: studioShotRestoreSchema,
  studioImplicitShotSave: studioImplicitShotSaveSchema,
  studioSceneReferenceRequirementResolve: studioSceneReferenceRequirementResolveSchema,
  studioProjectLibraryRename: studioProjectLibraryRenameSchema,
  studioProjectLibraryAutoName: studioProjectLibraryAutoNameSchema,
  studioProjectLibraryRemove: studioProjectLibraryRemoveSchema,
  studioProjectResults: z.object({ projectId: idSchema }).strict(),
  studioProjectProviderLinkSet: studioProjectProviderLinkSetSchema,
  externalManagedAssetsImport: externalManagedAssetImportSchema,
  externalManagedAssetsList: listAssetsSchema,
  studioProjectLibraryList: z.object({ projectId: idSchema }).strict(),
  studioProjectLibraryUpload: studioProjectLibraryUploadSchema,
  studioProjectLibraryLink: studioProjectLibraryLinkSchema,
  projectsList: empty,
  projectsGet: z.object({ id: idSchema }).strict(),
  projectsCreate: z.object({ name: z.string().min(1).max(120) }).strict(),
  workflowsValidate: z.object({ workflow: z.unknown() }).strict(),
  // KI-107. `clientRequestId` is **required** on both job-creation operations, and required is the
  // whole point: an optional deduplication key is not a gate. It is a property of a client, so the
  // rule lives here at the client boundary rather than on the application service the control
  // plane also calls in process. Clients lift it out of `RequestContext` into the body.
  fakeJobsEnqueue: z
    .object({ workflow: kocWorkflowSchema, clientRequestId: clientRequestIdSchema })
    .strict(),
  fakeJobsCancel: z.object({ jobId: idSchema }).strict(),
  jobsGetStatus: z.object({ jobId: idSchema }).strict(),
  jobsList: jobsListOptionsSchema,
  jobEvents: z.object({ jobId: idSchema, limit: boundedLimitSchema.default(100) }).strict(),
  runsGetStatus: z.object({ runId: idSchema }).strict(),
  runsList: z.object({ jobId: idSchema, limit: boundedLimitSchema.default(50) }).strict(),
  assetsList: z
    .object({ projectId: idSchema.optional(), limit: boundedLimitSchema.default(50) })
    .strict(),
  assetsGet: z.object({ assetId: idSchema }).strict(),
  kocProfilesCreate: createKocProfileSchema,
  kocProfilesList: kocProfilesListOptionsSchema,
  kocProfilesGet: z.object({ profileId: idSchema }).strict(),
  kocProfilesUpdate: updateKocProfileSchema,
  kocScriptsCreate: createKocScriptSchema,
  kocScriptsList: kocScriptsListOptionsSchema,
  kocScriptsGet: z.object({ scriptId: idSchema }).strict(),
  kocScriptsUpdate: updateKocScriptSchema,
  kocScriptsBuildWorkflow: z.object({ scriptId: idSchema }).strict(),
  kocScriptsEnqueue: z
    .object({ scriptId: idSchema, clientRequestId: clientRequestIdSchema })
    .strict(),
  kocScriptsJobBinding: z.object({ jobId: idSchema }).strict(),
  kocScriptsBindings: z.object({ scriptId: idSchema }).strict(),
  kocReferencesCreate: createKocReferenceSchema,
  kocReferencesList: kocReferencesListOptionsSchema,
  kocReferencesGet: z.object({ referenceId: idSchema }).strict(),
  kocReferencesUpdate: updateKocReferenceSchema,
  kocReferencesDelete: z.object({ referenceId: idSchema }).strict(),
  kocReferencesArchive: archiveKocReferenceSchema,
  preflightRun: z.object({ scriptId: idSchema }).strict(),
  preflightLatest: z.object({ scriptId: idSchema }).strict(),
  preflightList: z.object({ scriptId: idSchema }).extend(preflightListOptionsSchema.shape).strict(),
  approvalsPrepare: approvalPrepareSchema,
};

export const loopbackRequestSchema = z
  .object({
    contractVersion: z.literal(1),
    requestId: z.string().min(1).max(128),
    input: z.unknown(),
  })
  .strict();

export const loopbackSuccessSchema = z
  .object({
    contractVersion: z.literal(1),
    requestId: z.string().min(1).max(128),
    ok: z.literal(true),
    data: z.unknown(),
  })
  .strict();
export const loopbackFailureSchema = z
  .object({
    contractVersion: z.literal(1),
    requestId: z.string().min(1).max(128),
    ok: z.literal(false),
    error: z
      .object({
        code: z.string().min(1).max(128),
        message: z.string().min(1).max(512),
        retryable: z.boolean(),
      })
      .strict(),
  })
  .strict();
export const loopbackResponseSchema = z.discriminatedUnion('ok', [
  loopbackSuccessSchema,
  loopbackFailureSchema,
]);
export type LoopbackResponse = z.infer<typeof loopbackResponseSchema>;

export type LoopbackResultMap = {
  studioEditorCreate: EditorCreationResult;
  studioEditorCommand: EditorCommandResult;
  studioEditorRootCommand: EditorCommandResult;
  studioTechnicalQcStart: TechnicalQcRunView;
  studioTechnicalQcRead: TechnicalQcView;
  studioSegmentIntelligenceEvaluate: SegmentIntelligenceView;
  studioSegmentIntelligenceRead: SegmentIntelligenceView;
  studioEditorRead: EditorRecord | null;
  studioEditorLibrary: EditorLibraryView;
  systemStatus: SystemStatus;
  providerCapabilitiesList: ProviderCapabilityView[];
  studioProjectsGet: StudioProjectView | null;
  studioProjectsList: StudioProjectView[];
  studioProjectsCreate: StudioProjectView;
  studioWorkspacesCreate: StudioProjectView;
  studioCharactersList: StudioCharacterView[];
  studioCharactersGet: StudioCharacterView | null;
  studioCharactersCreate: StudioCharacterView;
  studioCharacterLooksAdd: StudioCharacterView;
  studioCharacterLookRemove: StudioCharacterLookRemoveResult;
  studioContentsCreate: StudioContentView;
  studioWorkspaceContentsCreate: StudioContentView;
  studioSceneCharactersSet: StudioContentView;
  studioContentsList: StudioContentView[];
  studioContentsGet: StudioContentView | null;
  studioGenerationPreflight: GenerationPreflightView;
  studioGenerationPreparationRequest: GenerationPreparationView;
  studioGenerationPreparationGet: GenerationPreparationView;
  studioGenerationPreparationCancel: GenerationPreparationView;
  studioScriptImport: StudioScriptImportResult;
  studioDirectorShotProposal: DirectorShotProposalView;
  studioDirectorPreview: DirectorPreviewView;
  studioPlanImport: StudioPlanImportResult;
  studioGenerationDraftGet: StudioGenerationDraft | null;
  studioGenerationDraftSave: StudioGenerationDraft;
  studioUiEvidence: { recorded: true };
  studioContentResults: StudioSceneResultView[];
  studioJobCenter: StudioJobCenterView;
  studioJobRetryPlan: StudioRetryPlanView | null;
  studioContentGenerationLink: StudioContentGenerationLinkView;
  studioSceneFrameChoose: StudioContentView;
  studioShotSave: StudioShotWriteResult;
  studioShotReorder: StudioShotWriteResult;
  studioShotRemove: StudioShotWriteResult;
  studioShotRestore: StudioShotWriteResult;
  studioImplicitShotSave: StudioImplicitShotWriteResult;
  studioSceneReferenceRequirementResolve: StudioContentView;
  studioProjectLibraryRename: StudioLibraryRenameResult;
  studioProjectLibraryAutoName: StudioLibraryAutoNameResult;
  studioProjectLibraryRemove: StudioProjectLibraryRemoveResult;
  studioProjectResults: StudioGenerationResultView[];
  studioProjectProviderLinkSet: ProjectProviderLinkView;
  externalManagedAssetsImport: ExternalAssetImportView;
  externalManagedAssetsList: ExternalManagedAssetView[];
  studioProjectLibraryList: StudioProjectLibraryAssetView[];
  studioProjectLibraryUpload: StudioProjectLibraryAssetView;
  studioProjectLibraryLink: StudioProjectLibraryAssetView;
  projectsList: ProjectView[];
  projectsGet: ProjectView | null;
  projectsCreate: ProjectView;
  workflowsValidate: WorkflowValidationResult;
  fakeJobsEnqueue: JobView;
  fakeJobsCancel: JobView | null;
  jobsGetStatus: JobView | null;
  jobsList: JobView[];
  jobEvents: JobEventView[];
  runsGetStatus: RunView | null;
  runsList: RunView[];
  assetsList: AssetView[];
  assetsGet: AssetView | null;
  kocProfilesCreate: KocChannelProfileView;
  kocProfilesList: KocChannelProfileView[];
  kocProfilesGet: KocChannelProfileView | null;
  kocProfilesUpdate: KocChannelProfileView | null;
  kocScriptsCreate: KocScriptView;
  kocScriptsList: KocScriptView[];
  kocScriptsGet: KocScriptView | null;
  kocScriptsUpdate: KocScriptView | null;
  kocScriptsBuildWorkflow: KocWorkflow;
  kocScriptsEnqueue: JobView;
  kocScriptsJobBinding: JobScriptBindingView | null;
  kocScriptsBindings: JobScriptBindingView[];
  kocReferencesCreate: KocReferenceView;
  kocReferencesList: KocReferenceView[];
  kocReferencesGet: KocReferenceView | null;
  kocReferencesUpdate: KocReferenceView | null;
  kocReferencesDelete: boolean;
  kocReferencesArchive: KocReferenceView | null;
  preflightRun: PreflightReportView;
  preflightLatest: PreflightReportView | null;
  preflightList: PreflightReportView[];
  approvalsPrepare: ApprovalRequestView;
};

export const normalizedJobsListOptions = jobsListOptionsSchema;
export const normalizedJobEventsOptions = jobEventsOptionsSchema;
export const normalizedRunsListOptions = runsListOptionsSchema;

export const normalizedKocProfilesListOptions = kocProfilesListOptionsSchema;

export { MAX_SCRIPT_IMPORT_TEXT_BYTES } from '../../../contracts/src/index';

export type {
  ApprovalRequestDetailView,
  ApprovalRequestView,
  HumanDecisionServices,
  LiveExecutionServices,
  LiveAuthorizationReleaseView,
  LiveJobAuthorizationView,
  LiveSliceStatusView,
  SystemStatus,
  AssetView,
  JobEventView,
  JobView,
  JobScriptBindingView,
  KocChannelProfileView,
  KocReferenceView,
  KocScriptView,
  KocScriptScene,
  GenerationIntent,
  GenerationReferenceIntent,
  GenerationSettings,
  HumanPresenceChallengeView,
  PresenceSessionView,
  PresenceStateView,
  PreflightReportView,
  SystemSettingsView,
  ProjectView,
  RunView,
  WorkflowValidationResult,
};
// M07 2a browser-principal media views; never on the MCP operation surface.
export type { PreviewStripView } from '../../../contracts/src/preview-strip';
export type {
  MediaSourceInfoView,
  MediaSourceStreamView,
  MediaToolingView,
  SystemSettingsMediaToolingSetInput,
} from '../../../contracts/src/index';
// M07 2b-i editor views and commands the Dựng phim stage reads and sends.
export type {
  EditorCommandResult,
  EditorAssemblyPin,
  EditorOperation,
  EditorLibraryAssemblyView,
  EditorLibraryOwnerView,
  EditorLibraryProbeView,
  EditorLibrarySceneView,
  EditorLibrarySegmentView,
  EditorLibraryShotView,
  EditorLibraryTakeView,
  EditorLibraryView,
  EditorProbe,
  EditorSourceRegistrationResult,
  TimelineDocumentV1,
  FilmDocumentV1,
  FilmView,
  FilmSpan,
  FilmRefStatus,
} from '../../../contracts/src/studio-editor';
export type {
  RenderReadiness,
  RenderPreflight,
  RenderBlocker,
  RenderJobView,
  RenderExportView,
  VideoTransitionParameters,
} from '../../../contracts/src/studio-render';
export type {
  EditorImportResult,
  EditorLibraryImportedSourceView,
} from '../../../contracts/src/editor-import';
export type {
  PreviewAudioPlan,
  PreviewAudioClip,
  PreviewAudioEnvelope,
} from '../../../contracts/src/preview-audio';
export type {
  DirectorPreviewTarget,
  DirectorPreviewTargetKind,
  DirectorPreviewView,
  DirectorPreviewDirectorSection,
  DirectorPreviewMaterialSection,
  DirectorPreviewPromptSection,
  DirectorPreviewPlanItem,
  DirectorPreviewRequirement,
  DirectorPreviewFinding,
  DirectorPreviewPackage,
  StudioDirectorPreviewInput,
} from '../../../contracts/src/director-preview';
