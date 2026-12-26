import type { StudioAiCutClient, AiCutJob, AiCutRequest } from '../../../contracts/src/ai-cut';
import type { ProductionBrowserOperation } from '../contracts/index';
import type {
  StudioAiQcClient,
  AiQcKey,
  AiQcRequest,
  AiQcView,
} from '../../../contracts/src/studio-ai-qc';
import type {
  PromptAssistPreset,
  PromptAssistSettings,
  StudioPromptAssistJob,
  StudioPromptAssistRequest,
  PromptRepairRequest,
  PromptLessonAppend,
  PromptBatchRequest,
} from '../../../contracts/src/studio-prompt-assist';
import type {
  StudioGenerationPreparationServices,
  PreparationRequest,
  PreparationGet,
  PreparationCancel,
} from '../../../contracts/src/generation-preparation';
import type { TechnicalQcView, TechnicalQcRunView } from '../contracts/browser';
import type { SegmentIntelligenceView } from '../contracts/browser';
import type { DirectorShotProposalView } from '../contracts/index';
import type { PreviewAudioPlan } from '../contracts/index';
import {
  type StudioLibraryRenameResult,
  type StudioLibraryAutoNameResult,
} from '../../../contracts/src/library-naming';
import type {
  ControlPlaneServices,
  HumanDecisionServices,
  LiveExecutionServices,
  RequestContext,
  SystemStatus,
} from '../../../application/src/index';
import type {
  ApprovalRequestDetailView,
  ApprovalRequestView,
  ApprovalsListOptions,
  HumanPresenceChallengeView,
  PresenceSessionView,
  PresenceStateView,
  ReconciliationsListOptions,
  UncertainRequestDetailView,
  UncertainRequestView,
  AssetView,
  JobEventView,
  JobEventsOptions,
  JobsListOptions,
  JobView,
  JobScriptBindingView,
  KocChannelProfileView,
  KocProfilesListOptions,
  KocReferenceView,
  KocReferencesListOptions,
  KocScriptView,
  KocScriptsListOptions,
  KocWorkflow,
  PreflightListOptions,
  PreflightReportView,
  ProjectView,
  RunView,
  RunsListOptions,
  ExternalAssetImportView,
  ExternalManagedAssetView,
  ProviderCapabilityView,
  ProjectProviderLinkView,
  StudioProjectView,
  StudioLibraryKind,
  StudioPlanImportResult,
  StudioProjectLibraryAssetView,
  StudioGenerationResultView,
  StudioCharacterView,
  StudioContentView,
  StudioContentGenerationLinkView,
  StudioSceneResultView,
  StudioJobCenterView,
  StudioRetryPlanView,
  StudioDraftKey,
  StudioGenerationDraftSaveInput,
  StudioUiEvidenceInput,
  StudioCharacterLookRemoveResult,
  StudioProjectLibraryRemoveResult,
  StudioScriptImportResult,
  StudioShotWriteResult,
  StudioImplicitShotWriteResult,
  GenerationPreflightView,
  SystemSettingsMediaToolingSetInput,
  SystemSettingsSetInput,
  SystemSettingsView,
  MediaSourceInfoView,
  MediaToolingView,
} from '../../../contracts/src/index';
import type { DirectorPreviewView } from '../../../contracts/src/director-preview';
import type { WorkflowValidationResult } from '../../../workflow/src/index';
import {
  type DecisionResultMap,
  type LiveResultMap,
  type LoopbackOperation,
  type LoopbackResultMap,
} from '../contracts/index';
import { DECISION_ROUTE_PREFIX, type DecisionOperation } from '../../../contracts/src/approvals';
import {
  LIVE_ROUTE_PREFIX,
  type LiveAuthorizationReleaseView,
  type LiveJobAuthorizationView,
  type LiveSliceStatusView,
  type LiveOperation,
} from '../../../contracts/src/live-execution';
import { ControlPlaneTransportError } from '../contracts/errors';
import {
  browserLoopbackResponseSchema,
  browserMutationOperations,
  browserUiSessionSchema,
} from '../contracts/browser';
import {
  MAX_PROJECT_LIBRARY_IMAGE_IMPORT_BYTES,
  MAX_PROJECT_LIBRARY_VIDEO_IMPORT_BYTES,
} from '../../../contracts/src/studio';

import type { EditorSourceRegistrationResult } from '../../../contracts/src/studio-editor';
import type { EditorImportResult } from '../../../contracts/src/editor-import';
import {
  renderBlockerSchema,
  type RenderBlocker,
  type RenderBrowserServices,
} from '../../../contracts/src/studio-render';

export {
  VIDEO_TRANSITION_PREVIEW_DISCLOSURE,
  VIDEO_TRANSITION_PRESETS,
  resolveVideoTransitionPreset,
  videoTransitionVerificationJson,
  type VideoTransitionParameters,
} from '../../../contracts/src/studio-render';

type BrowserClientOptions = { fetchImplementation?: typeof fetch };

/** M07 2b-i: the browser's registration request. No probe, digest or path is ever supplied. */
export type MediaRegisterSourceInput = {
  schemaVersion: 1;
  commandId: string;
  id: string;
  expectedRevision: 0;
  actorKind: 'person';
  workspaceId: string;
  ownerId: string;
  assetId: string;
};

/** The browser-safe portion of a project's delivery-folder settings. */
export type ProjectStorageView = {
  projectId: string;
  mediaOutputFolder: string | null;
  autoExportGeneratedMedia: boolean;
  revision: number;
  destinationRevision: number;
  createdAt: string;
  updatedAt: string;
};

/** A delivery-copy status. It intentionally carries no filesystem path. */
export type ProjectMediaExportView = {
  id: string;
  projectId: string;
  jobId: string;
  assetId: string;
  projectStorageRevision: number;
  status: 'pending' | 'exporting' | 'exported' | 'failed';
  safeErrorCode: string | null;
  attemptCount: number;
  exportedAt: string | null;
  createdAt: string;
  retryable: boolean;
};

export type ProjectFolderPickerFailureReason =
  | 'picker_busy'
  | 'picker_failed'
  | 'not_configured'
  | 'path_control_character'
  | 'path_not_absolute'
  | 'path_traversal'
  | 'path_trailing_dot_or_space'
  | 'path_reserved_name'
  | 'path_unc_refused'
  | 'path_namespace_refused'
  | 'path_inside_data_root';

export type ProjectFolderPickerView =
  | { status: 'selected'; path: string }
  | { status: 'cancelled' }
  | { status: 'failed'; reason: ProjectFolderPickerFailureReason };

export type StudioBrowserClient = StudioAiCutClient &
  StudioAiQcClient &
  Partial<StudioGenerationPreparationServices> &
  ControlPlaneServices & {
    productionAction?(operation: ProductionBrowserOperation, input: unknown): Promise<unknown>;
    fetchPreviewAudioPlan?(contentItemId: string, request: unknown): Promise<PreviewAudioPlan>;
    fetchPreviewAudioChunk?(input: {
      contentItemId: string;
      sourceId: string;
      chunkIndex: number;
      chunkDurationSec?: 1 | 10;
      signal?: AbortSignal;
    }): Promise<ArrayBuffer>;
    uploadImportedMedia?(
      metadata: {
        projectId: string;
        contentId: string;
        commandId: string;
        originalBasename: string;
        mimeType: string;
      },
      bytes: Blob,
    ): Promise<EditorImportResult>;
    archiveImportedMedia?(input: {
      projectId: string;
      contentId: string;
      sourceId: string;
      commandId: string;
      expectedRevision: number;
    }): Promise<EditorImportResult>;
    restoreImportedMedia?(input: {
      projectId: string;
      contentId: string;
      sourceId: string;
      commandId: string;
      expectedRevision: number;
    }): Promise<EditorImportResult>;
    render?: RenderBrowserServices;
    initialize(): Promise<void>;
    studioReferenceImageUrl(referenceId: string): string;
    studioManagedAssetUrl?(assetId: string): string;
    studioCharacterUpload(
      metadata: {
        projectId: string;
        name: string;
        invariantTraits: string;
        mimeType: string;
      },
      bytes: Blob,
    ): Promise<StudioCharacterView>;
    studioProjectLibraryUploadBinary(
      metadata: {
        projectId: string;
        label: string;
        kind: StudioLibraryKind;
        mimeType: string;
      },
      bytes: Blob,
    ): Promise<StudioProjectLibraryAssetView>;
    kocReferencesUpload(
      metadata: {
        projectId: string;
        profileId: string;
        label: string;
        kind: string;
        notes: string;
        orchestratorVisibility: string;
        mimeType: string;
      },
      bytes: Blob,
    ): Promise<KocReferenceView>;
    /** Browser-principal-only routes: never part of the MCP service contract. */
    studioPromptAssistBatch?(input: PromptBatchRequest): Promise<StudioPromptAssistJob>;
    studioPromptLessonAppend?(input: PromptLessonAppend): Promise<StudioPromptAssistJob>;
    studioPromptAssistRepair?(input: PromptRepairRequest): Promise<StudioPromptAssistJob>;
    studioPromptAssistRequest?(input: StudioPromptAssistRequest): Promise<StudioPromptAssistJob>;
    studioPromptAssistLatest?(input: {
      projectId: string;
      contentId: string;
      shotId: string;
      repairQcJobId?: string | undefined;
    }): Promise<StudioPromptAssistJob | null>;
    studioPromptAssistGet?(input: { id: string }): Promise<StudioPromptAssistJob>;
    studioPromptAssistCancel?(input: { id: string }): Promise<StudioPromptAssistJob>;
    studioPromptAssistSettingsGet?(): Promise<PromptAssistSettings>;
    studioPromptAssistSettingsSet?(input: PromptAssistSettings): Promise<PromptAssistSettings>;
    studioPromptAssistPresetGet?(input: { projectId: string }): Promise<{
      preset: PromptAssistPreset;
    }>;
    systemSettingsGet?(): Promise<SystemSettingsView>;
    systemSettingsSet?(input: SystemSettingsSetInput): Promise<SystemSettingsView>;
    systemSettingsPickFolder?(): Promise<ProjectFolderPickerView>;
    /** M07 2a: FFmpeg directory write, tooling readiness and source details (browser principal). */
    systemSettingsSetMediaTooling?(
      input: SystemSettingsMediaToolingSetInput,
    ): Promise<SystemSettingsView>;
    mediaToolingStatus?(): Promise<MediaToolingView>;
    mediaToolingCheck?(): Promise<MediaToolingView>;
    mediaSourceInfo?(assetId: string): Promise<MediaSourceInfoView>;
    mediaPreviewStrip?(assetId: string): Promise<PreviewStripView>;
    mediaRegisterSource?(input: MediaRegisterSourceInput): Promise<EditorSourceRegistrationResult>;
    projectStorageGet?(projectId: string): Promise<ProjectStorageView | null>;
    projectStorageSet?(input: {
      projectId: string;
      mediaOutputFolder: string | null;
      autoExportGeneratedMedia: boolean;
      expectedRevision: number;
    }): Promise<ProjectStorageView>;
    projectStorageExports?(projectId: string): Promise<ProjectMediaExportView[]>;
    projectStorageRetry?(
      exportId: string,
    ): Promise<Pick<
      ProjectMediaExportView,
      'id' | 'status' | 'safeErrorCode' | 'attemptCount'
    > | null>;
    projectStorageExportExistingPreview?(projectId: string): Promise<{
      eligible: number;
      alreadyExportedAtCurrentRevision: number;
      pendingAtCurrentRevision: number;
      nonRetryableAtCurrentRevision: number;
      willQueue: number;
    }>;
    projectStorageExportExistingRun?(input: {
      projectId: string;
      expectedRevision: number;
    }): Promise<{ queued: number; failed: number; skipped: number }>;
    projectStorageOpenFile?(exportId: string): Promise<{ opened: boolean }>;
    projectStorageOpenFolder?(exportId: string): Promise<{ opened: boolean }>;
    projectStoragePickFolder?(projectId: string): Promise<ProjectFolderPickerView>;
    projectStorageSuggestFolder?(projectId: string): Promise<{ suggestion: string | null }>;
  };

/** Image-only controls keep their established Echoo-side import bound. */
export const MAX_STUDIO_UPLOAD_BYTES = MAX_PROJECT_LIBRARY_IMAGE_IMPORT_BYTES;
export { MAX_PROJECT_LIBRARY_IMAGE_IMPORT_BYTES, MAX_PROJECT_LIBRARY_VIDEO_IMPORT_BYTES };
export type StudioDecisionClient = HumanDecisionServices & { initialize(): Promise<void> };
export type StudioLiveClient = LiveExecutionServices & { initialize(): Promise<void> };

export class BrowserApplicationError extends Error {
  public constructor(
    public readonly code: string,
    public readonly retryable: boolean,
    message: string,
    public readonly correlationId = '',
    public readonly details: RenderBlocker[] = [],
  ) {
    super(message);
    this.name = 'BrowserApplicationError';
  }
}

export class BrowserControlPlaneClient
  implements ControlPlaneServices, StudioGenerationPreparationServices
{
  public productionAction(operation: ProductionBrowserOperation, input: unknown) {
    return this.localCall('production', operation.slice('production/'.length), input);
  }
  // Studio-only Prepare operations; one HTTP call each, never retried or replayed (C-b).
  public studioGenerationPreparationRequest(input: PreparationRequest) {
    return this.call('studioGenerationPreparationRequest', input);
  }
  public studioGenerationPreparationGet(input: PreparationGet) {
    return this.call('studioGenerationPreparationGet', input);
  }
  public studioGenerationPreparationCancel(input: PreparationCancel) {
    return this.call('studioGenerationPreparationCancel', input);
  }

  public readonly render: RenderBrowserServices = {
    preflight: (input) => this.localCall('render', 'preflight', input),
    readiness: (input) => this.localCall('render', 'readiness', input),
    prepare: (input) => this.localCall('render', 'prepare', input),
    submit: (input) => this.localCall('render', 'submit', input),
    get: (input) => this.localCall('render', 'get', input),
    list: (input, signal) => this.localCall('render', 'list', input, signal),
    cancel: (input) => this.localCall('render', 'cancel', input),
    retry: (input) => this.localCall('render', 'retry', input),
    exportRetry: (input) => this.localCall('render', 'exportRetry', input),
    openFile: (input) => this.localCall('render', 'openFile', input),
    openFolder: (input) => this.localCall('render', 'openFolder', input),
  };
  private readonly fetchImplementation: typeof fetch;
  private csrfToken: string | undefined;

  public constructor(options: BrowserClientOptions = {}) {
    this.fetchImplementation =
      options.fetchImplementation ?? ((input, init) => globalThis.fetch(input, init));
  }

  public async initialize(signal?: AbortSignal): Promise<void> {
    const response = await this.fetchImplementation('/__echoo/ui/session', {
      method: 'GET',
      credentials: 'same-origin',
      headers: { Accept: 'application/json' },
      ...(signal ? { signal } : {}),
    });
    // Session bootstrap is part of the same user operation; auth refusal never sends its mutation.
    if (response.status === 401 || response.status === 403) {
      this.csrfToken = undefined;
      throw new ControlPlaneTransportError(
        'CONTROL_PLANE_UNAUTHORIZED',
        'The local UI session is no longer authorized',
        true,
      );
    }
    const parsed = browserUiSessionSchema.safeParse(await response.json().catch(() => undefined));
    signal?.throwIfAborted();
    if (!response.ok || !parsed.success) {
      throw new ControlPlaneTransportError(
        'CONTROL_PLANE_UNAVAILABLE',
        'Echoo Studio could not establish a local UI session',
        true,
      );
    }
    this.csrfToken = parsed.data.csrfToken;
  }

  public async systemStatus(context?: RequestContext): Promise<SystemStatus> {
    return this.call('systemStatus', {}, context);
  }
  public async studioEditorCreate(input: unknown, context?: RequestContext) {
    return this.call('studioEditorCreate', input, context);
  }
  private async importRequest(
    url: string,
    headers: Record<string, string>,
    body: Blob | string,
  ): Promise<EditorImportResult> {
    if (!this.csrfToken) await this.initialize();
    const response = await this.fetchImplementation(url, {
      method: 'POST',
      credentials: 'same-origin',
      headers: { Accept: 'application/json', 'X-Echoo-CSRF': this.csrfToken as string, ...headers },
      body,
    }).catch(() => {
      throw new ControlPlaneTransportError(
        'CONTROL_PLANE_UNAVAILABLE',
        'Import connection unavailable',
        true,
      );
    });
    const result: unknown = await response.json().catch(() => undefined);
    if (!result || typeof result !== 'object' || !('ok' in result))
      throw new ControlPlaneTransportError(
        'CONTROL_PLANE_RESPONSE_INVALID',
        'Import response invalid',
        false,
      );
    if (!result.ok) {
      const error =
        'error' in result && result.error && typeof result.error === 'object' ? result.error : {};
      throw new BrowserApplicationError(
        'code' in error && typeof error.code === 'string' ? error.code : 'EDITOR_IMPORT_INVALID',
        false,
        'Import refused',
        '',
      );
    }
    if (
      !('data' in result) ||
      !result.data ||
      typeof result.data !== 'object' ||
      !('sourceId' in result.data) ||
      typeof result.data.sourceId !== 'string' ||
      !('importedAssetId' in result.data) ||
      typeof result.data.importedAssetId !== 'string' ||
      !('revision' in result.data) ||
      typeof result.data.revision !== 'number' ||
      !('commandId' in result.data) ||
      typeof result.data.commandId !== 'string'
    )
      throw new ControlPlaneTransportError(
        'CONTROL_PLANE_RESPONSE_INVALID',
        'Import response invalid',
        false,
      );
    return result.data as EditorImportResult;
  }
  public uploadImportedMedia(
    metadata: {
      projectId: string;
      contentId: string;
      commandId: string;
      originalBasename: string;
      mimeType: string;
    },
    bytes: Blob,
  ) {
    return this.importRequest(
      `/api/studio/content-items/${encodeURIComponent(metadata.contentId)}/imported-media`,
      {
        'X-Echoo-Project-Id': metadata.projectId,
        'X-Echoo-Command-Id': metadata.commandId,
        'X-Echoo-Filename': encodeURIComponent(metadata.originalBasename),
        'Content-Type': metadata.mimeType,
      },
      bytes,
    );
  }
  public archiveImportedMedia(input: {
    projectId: string;
    contentId: string;
    sourceId: string;
    commandId: string;
    expectedRevision: number;
  }) {
    return this.importRequest(
      `/api/studio/content-items/${encodeURIComponent(input.contentId)}/imported-media/${encodeURIComponent(input.sourceId)}/archive`,
      { 'X-Echoo-Project-Id': input.projectId, 'Content-Type': 'application/json' },
      JSON.stringify({ commandId: input.commandId, expectedRevision: input.expectedRevision }),
    );
  }
  public restoreImportedMedia(input: {
    projectId: string;
    contentId: string;
    sourceId: string;
    commandId: string;
    expectedRevision: number;
  }) {
    return this.importRequest(
      `/api/studio/content-items/${encodeURIComponent(input.contentId)}/imported-media/${encodeURIComponent(input.sourceId)}/restore`,
      { 'X-Echoo-Project-Id': input.projectId, 'Content-Type': 'application/json' },
      JSON.stringify({ commandId: input.commandId, expectedRevision: input.expectedRevision }),
    );
  }
  public async studioEditorRead(input: unknown, context?: RequestContext) {
    return this.call('studioEditorRead', input, context);
  }
  public async studioEditorLibrary(input: unknown, context?: RequestContext) {
    return this.call('studioEditorLibrary', input, context);
  }
  public async studioEditorCommand(input: unknown, context?: RequestContext) {
    return this.call('studioEditorCommand', input, context);
  }
  public async studioEditorRootCommand(input: unknown, context?: RequestContext) {
    return this.call('studioEditorRootCommand', input, context);
  }
  public async providerCapabilitiesList(
    context?: RequestContext,
  ): Promise<ProviderCapabilityView[]> {
    return this.call('providerCapabilitiesList', {}, context);
  }
  public async studioProjectsGet(
    projectId: string,
    context?: RequestContext,
  ): Promise<StudioProjectView | null> {
    return this.call('studioProjectsGet', { projectId }, context);
  }
  public async studioProjectsList(context?: RequestContext): Promise<StudioProjectView[]> {
    return this.call('studioProjectsList', {}, context);
  }
  public async studioProjectsCreate(
    input: unknown,
    context?: RequestContext,
  ): Promise<StudioProjectView> {
    return this.call('studioProjectsCreate', input, context);
  }
  public async studioWorkspacesCreate(
    input: unknown,
    context?: RequestContext,
  ): Promise<StudioProjectView> {
    return this.call('studioWorkspacesCreate', input, context);
  }
  public async studioCharactersList(
    projectId?: string,
    context?: RequestContext,
  ): Promise<StudioCharacterView[]> {
    return this.call('studioCharactersList', projectId ? { projectId } : {}, context);
  }
  public async studioCharactersGet(
    characterId: string,
    projectId?: string,
    context?: RequestContext,
  ): Promise<StudioCharacterView | null> {
    return this.call(
      'studioCharactersGet',
      { characterId, ...(projectId ? { projectId } : {}) },
      context,
    );
  }
  public async studioCharactersCreate(
    input: unknown,
    context?: RequestContext,
  ): Promise<StudioCharacterView> {
    return this.call('studioCharactersCreate', input, context);
  }
  public async studioCharacterUpload(
    metadata: {
      projectId: string;
      name: string;
      invariantTraits: string;
      mimeType: string;
    },
    bytes: Blob,
  ): Promise<StudioCharacterView> {
    return this.uploadMedia('/__echoo/api/v1/studioCharacterUpload', metadata, bytes);
  }
  public async studioCharacterLooksAdd(
    input: unknown,
    context?: RequestContext,
  ): Promise<StudioCharacterView> {
    return this.call('studioCharacterLooksAdd', input, context);
  }
  public async studioCharacterLookRemove(
    input: unknown,
    context?: RequestContext,
  ): Promise<StudioCharacterLookRemoveResult> {
    return this.call('studioCharacterLookRemove', input, context);
  }
  public async studioContentsCreate(
    input: unknown,
    context?: RequestContext,
  ): Promise<StudioContentView> {
    return this.call('studioContentsCreate', input, context);
  }
  public async studioWorkspaceContentsCreate(
    input: unknown,
    context?: RequestContext,
  ): Promise<StudioContentView> {
    return this.call('studioWorkspaceContentsCreate', input, context);
  }
  public async studioSceneCharactersSet(
    input: unknown,
    context?: RequestContext,
  ): Promise<StudioContentView> {
    return this.call('studioSceneCharactersSet', input, context);
  }
  public async studioContentsList(
    projectId: string,
    context?: RequestContext,
  ): Promise<StudioContentView[]> {
    return this.call('studioContentsList', { projectId }, context);
  }
  public async studioContentsGet(
    contentId: string,
    context?: RequestContext,
  ): Promise<StudioContentView | null> {
    return this.call('studioContentsGet', { contentId }, context);
  }

  public async studioGenerationPreflight(
    input: unknown,
    context?: RequestContext,
  ): Promise<GenerationPreflightView> {
    return this.call('studioGenerationPreflight', input, context);
  }

  public async studioScriptImport(
    input: unknown,
    context?: RequestContext,
  ): Promise<StudioScriptImportResult> {
    return this.call('studioScriptImport', input, context);
  }

  public async studioSegmentIntelligenceEvaluate(
    input: unknown,
    context?: RequestContext,
  ): Promise<SegmentIntelligenceView> {
    return this.call('studioSegmentIntelligenceEvaluate', input, context);
  }
  public async studioSegmentIntelligenceRead(
    input: unknown,
    context?: RequestContext,
  ): Promise<SegmentIntelligenceView> {
    return this.call('studioSegmentIntelligenceRead', input, context);
  }
  public async studioTechnicalQcStart(
    input: unknown,
    context?: RequestContext,
  ): Promise<TechnicalQcRunView> {
    return this.call('studioTechnicalQcStart', input, context);
  }
  public async studioTechnicalQcRead(
    input: unknown,
    context?: RequestContext,
  ): Promise<TechnicalQcView> {
    return this.call('studioTechnicalQcRead', input, context);
  }
  public async studioDirectorShotProposal(
    input: unknown,
    context?: RequestContext,
  ): Promise<DirectorShotProposalView> {
    return this.call('studioDirectorShotProposal', input, context);
  }

  public async studioDirectorPreview(
    input: unknown,
    context?: RequestContext,
  ): Promise<DirectorPreviewView> {
    return this.call('studioDirectorPreview', input, context);
  }

  public async studioPlanImport(
    input: unknown,
    context?: RequestContext,
  ): Promise<StudioPlanImportResult> {
    return this.call('studioPlanImport', input, context);
  }
  public async studioGenerationDraftGet(input: StudioDraftKey) {
    return this.call('studioGenerationDraftGet', input);
  }
  public async studioGenerationDraftSave(input: StudioGenerationDraftSaveInput) {
    return this.call('studioGenerationDraftSave', input);
  }
  public async studioUiEvidence(input: StudioUiEvidenceInput) {
    return this.call('studioUiEvidence', input);
  }
  public async studioContentResults(
    contentId: string,
    context?: RequestContext,
  ): Promise<StudioSceneResultView[]> {
    return this.call('studioContentResults', { contentId }, context);
  }
  public async studioJobCenter(context?: RequestContext): Promise<StudioJobCenterView> {
    return this.call('studioJobCenter', {}, context);
  }
  public async studioJobRetryPlan(
    jobId: string,
    context?: RequestContext,
  ): Promise<StudioRetryPlanView | null> {
    return this.call('studioJobRetryPlan', { jobId }, context);
  }
  public async studioSceneFrameChoose(
    input: unknown,
    context?: RequestContext,
  ): Promise<StudioContentView> {
    return this.call('studioSceneFrameChoose', input, context);
  }
  public async studioShotSave(
    input: unknown,
    context?: RequestContext,
  ): Promise<StudioShotWriteResult> {
    return this.call('studioShotSave', input, context);
  }
  public async studioShotReorder(
    input: unknown,
    context?: RequestContext,
  ): Promise<StudioShotWriteResult> {
    return this.call('studioShotReorder', input, context);
  }
  public async studioShotRemove(
    input: unknown,
    context?: RequestContext,
  ): Promise<StudioShotWriteResult> {
    return this.call('studioShotRemove', input, context);
  }
  public async studioShotRestore(
    input: unknown,
    context?: RequestContext,
  ): Promise<StudioShotWriteResult> {
    return this.call('studioShotRestore', input, context);
  }
  public async studioImplicitShotSave(
    input: unknown,
    context?: RequestContext,
  ): Promise<StudioImplicitShotWriteResult> {
    return this.call('studioImplicitShotSave', input, context);
  }
  public async studioSceneReferenceRequirementResolve(
    input: unknown,
    context?: RequestContext,
  ): Promise<StudioContentView> {
    return this.call('studioSceneReferenceRequirementResolve', input, context);
  }
  public async studioProjectLibraryRemove(
    input: unknown,
    context?: RequestContext,
  ): Promise<StudioProjectLibraryRemoveResult> {
    return this.call('studioProjectLibraryRemove', input, context);
  }

  public async studioContentGenerationLink(
    input: unknown,
    context?: RequestContext,
  ): Promise<StudioContentGenerationLinkView> {
    return this.call('studioContentGenerationLink', input, context);
  }
  public async studioReferenceImage(): Promise<null> {
    return null;
  }
  public studioReferenceImageUrl(referenceId: string): string {
    return `/__echoo/ui/references/${encodeURIComponent(referenceId)}`;
  }
  public studioManagedAssetUrl(assetId: string): string {
    return `/__echoo/ui/assets/${encodeURIComponent(assetId)}`;
  }
  public async studioProjectResults(
    projectId: string,
    context?: RequestContext,
  ): Promise<StudioGenerationResultView[]> {
    return this.call('studioProjectResults', { projectId }, context);
  }
  public async studioProjectProviderLinkSet(
    input: unknown,
    context?: RequestContext,
  ): Promise<ProjectProviderLinkView> {
    return this.call('studioProjectProviderLinkSet', input, context);
  }

  public async projectStorageGet(projectId: string): Promise<ProjectStorageView | null> {
    return this.projectStorageCall('get', { projectId });
  }

  public async studioAiQcRequest(input: AiQcRequest): Promise<AiQcView> {
    return this.localCall('ai-qc', 'request', input);
  }
  public studioAiCutRequest(input: AiCutRequest): Promise<AiCutJob[]> {
    return this.localCall('ai-cut', 'request', input);
  }
  public studioAiCutList(input: { contentId: string }): Promise<AiCutJob[]> {
    return this.localCall('ai-cut', 'list', input);
  }
  public studioAiCutCancel(input: { id: string }): Promise<AiCutJob> {
    return this.localCall('ai-cut', 'cancel', input);
  }
  public studioAiCutResume(input: { id: string }): Promise<AiCutJob> {
    return this.localCall('ai-cut', 'resume', input);
  }
  public studioAiCutReview(input: {
    id: string;
    action: 'apply' | 'reject' | 'undo';
  }): Promise<AiCutJob> {
    return this.localCall('ai-cut', 'review', input);
  }
  public async studioAiQcLatest(input: AiQcKey): Promise<AiQcView> {
    return this.localCall('ai-qc', 'latest', input);
  }
  public async studioAiQcGet(input: { id: string }): Promise<AiQcView> {
    return this.localCall('ai-qc', 'get', input);
  }
  public async studioAiQcCancel(input: { id: string }): Promise<AiQcView> {
    return this.localCall('ai-qc', 'cancel', input);
  }
  public async studioAiQcDecide(input: { id: string; verdict: 'Đạt' | 'Loại' }): Promise<AiQcView> {
    return this.localCall('ai-qc', 'decide', input);
  }
  public studioAiQcFrameUrl(id: string, file: string) {
    return '/__echoo/ui/ai-qc/' + encodeURIComponent(id) + '/' + encodeURIComponent(file);
  }

  public async studioPromptAssistBatch(input: PromptBatchRequest): Promise<StudioPromptAssistJob> {
    return this.localCall('prompt-assist', 'batch', input);
  }

  public async studioPromptLessonAppend(input: PromptLessonAppend): Promise<StudioPromptAssistJob> {
    return this.localCall('prompt-assist', 'append-lesson', input);
  }

  public async studioPromptAssistRepair(
    input: PromptRepairRequest,
  ): Promise<StudioPromptAssistJob> {
    return this.localCall('prompt-assist', 'repair', input);
  }

  public async studioPromptAssistRequest(
    input: StudioPromptAssistRequest,
  ): Promise<StudioPromptAssistJob> {
    return this.localCall('prompt-assist', 'request', input);
  }
  public async studioPromptAssistLatest(input: {
    projectId: string;
    contentId: string;
    shotId: string;
    repairQcJobId?: string | undefined;
  }): Promise<StudioPromptAssistJob | null> {
    return this.localCall('prompt-assist', 'latest', input);
  }
  public async studioPromptAssistGet(input: { id: string }): Promise<StudioPromptAssistJob> {
    return this.localCall('prompt-assist', 'get', input);
  }
  public async studioPromptAssistCancel(input: { id: string }): Promise<StudioPromptAssistJob> {
    return this.localCall('prompt-assist', 'cancel', input);
  }
  public async studioPromptAssistSettingsGet(): Promise<PromptAssistSettings> {
    return this.localCall('prompt-assist', 'settings-get', {});
  }
  public async studioPromptAssistSettingsSet(
    input: PromptAssistSettings,
  ): Promise<PromptAssistSettings> {
    return this.localCall('prompt-assist', 'settings-set', input);
  }
  public async studioPromptAssistPresetGet(input: { projectId: string }): Promise<{
    preset: PromptAssistPreset;
  }> {
    return this.localCall('prompt-assist', 'preset-get', input);
  }

  public async systemSettingsGet(): Promise<SystemSettingsView> {
    return this.systemSettingsCall('get', {});
  }

  public async systemSettingsSet(input: SystemSettingsSetInput): Promise<SystemSettingsView> {
    return this.systemSettingsCall('set', input);
  }

  public async systemSettingsPickFolder(): Promise<ProjectFolderPickerView> {
    return this.systemSettingsCall('pick-folder', {});
  }

  public async systemSettingsSetMediaTooling(
    input: SystemSettingsMediaToolingSetInput,
  ): Promise<SystemSettingsView> {
    return this.systemSettingsCall('media-tooling-set', input);
  }

  public async mediaToolingStatus(): Promise<MediaToolingView> {
    return this.localCall('media', 'status', {});
  }

  public async mediaToolingCheck(): Promise<MediaToolingView> {
    return this.localCall('media', 'check', {});
  }

  public async mediaSourceInfo(assetId: string): Promise<MediaSourceInfoView> {
    return this.localCall('media', 'source-info', { assetId });
  }

  public async mediaPreviewStrip(assetId: string): Promise<PreviewStripView> {
    return this.localCall('media', 'preview-strip', { assetId });
  }
  public async fetchPreviewAudioChunk(input: {
    contentItemId: string;
    sourceId: string;
    chunkIndex: number;
    chunkDurationSec?: 1 | 10;
    signal?: AbortSignal;
  }): Promise<ArrayBuffer> {
    if (!this.csrfToken) await this.initialize();
    const query = new URLSearchParams({
      sourceId: input.sourceId,
      chunkIndex: String(input.chunkIndex),
    });
    if (input.chunkDurationSec) query.set('chunkDurationSec', String(input.chunkDurationSec));
    const response = await this.fetchImplementation(
      `/api/studio/content-items/${encodeURIComponent(input.contentItemId)}/preview-audio-chunks?${query.toString()}`,
      {
        method: 'GET',
        credentials: 'same-origin',
        headers: { 'X-Echoo-CSRF': this.csrfToken ?? '' },
        ...(input.signal ? { signal: input.signal } : {}),
      },
    );
    if (!response.ok) throw new Error('PREVIEW_AUDIO_UNAVAILABLE');
    return response.arrayBuffer();
  }
  public async fetchPreviewAudioPlan(
    contentItemId: string,
    request: unknown,
  ): Promise<PreviewAudioPlan> {
    return this.localCall('media', 'preview-audio-plan', { contentItemId, request });
  }

  /** M07 2b-i: on-demand editor source registration; the server probes, never the caller. */
  public async mediaRegisterSource(
    input: MediaRegisterSourceInput,
  ): Promise<EditorSourceRegistrationResult> {
    return this.localCall('media', 'register-source', input);
  }

  public async projectStorageSet(input: {
    projectId: string;
    mediaOutputFolder: string | null;
    autoExportGeneratedMedia: boolean;
    expectedRevision: number;
  }): Promise<ProjectStorageView> {
    return this.projectStorageCall('set', input);
  }

  public async projectStorageExports(projectId: string): Promise<ProjectMediaExportView[]> {
    return this.projectStorageCall('exports', { projectId });
  }

  public async projectStorageRetry(
    exportId: string,
  ): Promise<Pick<
    ProjectMediaExportView,
    'id' | 'status' | 'safeErrorCode' | 'attemptCount'
  > | null> {
    return this.projectStorageCall('retry', { exportId });
  }

  public async projectStorageExportExistingPreview(projectId: string): Promise<{
    eligible: number;
    alreadyExportedAtCurrentRevision: number;
    pendingAtCurrentRevision: number;
    nonRetryableAtCurrentRevision: number;
    willQueue: number;
  }> {
    return this.projectStorageCall('export-existing/preview', { projectId });
  }

  public async projectStorageExportExistingRun(input: {
    projectId: string;
    expectedRevision: number;
  }): Promise<{ queued: number; failed: number; skipped: number }> {
    return this.projectStorageCall('export-existing/run', input);
  }

  public async projectStorageOpenFile(exportId: string): Promise<{ opened: boolean }> {
    return this.projectStorageCall('open-file', { exportId });
  }

  public async projectStorageOpenFolder(exportId: string): Promise<{ opened: boolean }> {
    return this.projectStorageCall('open-folder', { exportId });
  }

  public async projectStoragePickFolder(projectId: string): Promise<ProjectFolderPickerView> {
    return this.projectStorageCall('pick-folder', { projectId });
  }

  public async projectStorageSuggestFolder(
    projectId: string,
  ): Promise<{ suggestion: string | null }> {
    return this.projectStorageCall('suggest-folder', { projectId });
  }
  public async externalManagedAssetsImport(
    input: unknown,
    context?: RequestContext,
  ): Promise<ExternalAssetImportView> {
    return this.call('externalManagedAssetsImport', input, context);
  }
  public async externalManagedAssetsList(
    projectId: string | undefined,
    limit: number,
    context?: RequestContext,
  ): Promise<ExternalManagedAssetView[]> {
    return this.call(
      'externalManagedAssetsList',
      { ...(projectId ? { projectId } : {}), limit },
      context,
    );
  }
  public async studioProjectLibraryRename(
    input: { projectId: string; assetId: string; label: string },
    context?: RequestContext,
  ): Promise<StudioLibraryRenameResult> {
    return this.call('studioProjectLibraryRename', input, context);
  }
  public async studioProjectLibraryAutoName(
    input: { projectId: string; confirm: boolean },
    context?: RequestContext,
  ): Promise<StudioLibraryAutoNameResult> {
    return this.call('studioProjectLibraryAutoName', input, context);
  }
  public async studioProjectLibraryList(
    projectId: string,
    context?: RequestContext,
  ): Promise<StudioProjectLibraryAssetView[]> {
    return this.call('studioProjectLibraryList', { projectId }, context);
  }
  public async studioProjectLibraryUpload(
    input: unknown,
    context?: RequestContext,
  ): Promise<StudioProjectLibraryAssetView> {
    return this.call('studioProjectLibraryUpload', input, context);
  }
  public async studioProjectLibraryUploadBinary(
    metadata: {
      projectId: string;
      label: string;
      kind: StudioLibraryKind;
      mimeType: string;
    },
    bytes: Blob,
  ): Promise<StudioProjectLibraryAssetView> {
    return this.uploadMedia('/__echoo/api/v1/studioProjectLibraryUploadBinary', metadata, bytes);
  }
  public async studioProjectLibraryLink(
    input: unknown,
    context?: RequestContext,
  ): Promise<StudioProjectLibraryAssetView> {
    return this.call('studioProjectLibraryLink', input, context);
  }
  public async projectsList(context?: RequestContext): Promise<ProjectView[]> {
    return this.call('projectsList', {}, context);
  }
  public async projectsGet(id: string, context?: RequestContext): Promise<ProjectView | null> {
    return this.call('projectsGet', { id }, context);
  }
  public async projectsCreate(name: string, context?: RequestContext): Promise<ProjectView> {
    return this.call('projectsCreate', { name }, context);
  }
  public async workflowsValidate(
    workflow: unknown,
    context?: RequestContext,
  ): Promise<WorkflowValidationResult> {
    return this.call('workflowsValidate', { workflow }, context);
  }
  public async fakeJobsEnqueue(workflow: unknown, context?: RequestContext): Promise<JobView> {
    return this.call(
      'fakeJobsEnqueue',
      { workflow, clientRequestId: context?.clientRequestId },
      context,
    );
  }
  public async fakeJobsCancel(jobId: string, context?: RequestContext): Promise<JobView | null> {
    return this.call('fakeJobsCancel', { jobId }, context);
  }
  public async jobsGetStatus(jobId: string, context?: RequestContext): Promise<JobView | null> {
    return this.call('jobsGetStatus', { jobId }, context);
  }
  public async jobsList(
    options: JobsListOptions = {},
    context?: RequestContext,
  ): Promise<JobView[]> {
    return this.call('jobsList', options, context);
  }
  public async jobEvents(
    jobId: string,
    options: JobEventsOptions = {},
    context?: RequestContext,
  ): Promise<JobEventView[]> {
    return this.call('jobEvents', { jobId, ...options }, context);
  }
  public async runsGetStatus(runId: string, context?: RequestContext): Promise<RunView | null> {
    return this.call('runsGetStatus', { runId }, context);
  }
  public async runsList(
    jobId: string,
    options: RunsListOptions = {},
    context?: RequestContext,
  ): Promise<RunView[]> {
    return this.call('runsList', { jobId, ...options }, context);
  }
  public async assetsList(
    projectId: string | undefined,
    limit: number,
    context?: RequestContext,
  ): Promise<AssetView[]> {
    return this.call('assetsList', { ...(projectId ? { projectId } : {}), limit }, context);
  }
  public async assetsGet(assetId: string, context?: RequestContext): Promise<AssetView | null> {
    return this.call('assetsGet', { assetId }, context);
  }

  public async kocProfilesCreate(
    input: unknown,
    context?: RequestContext,
  ): Promise<KocChannelProfileView> {
    return this.call('kocProfilesCreate', input, context);
  }

  public async kocProfilesList(
    options: KocProfilesListOptions = {},
    context?: RequestContext,
  ): Promise<KocChannelProfileView[]> {
    return this.call('kocProfilesList', options, context);
  }

  public async kocProfilesGet(
    profileId: string,
    context?: RequestContext,
  ): Promise<KocChannelProfileView | null> {
    return this.call('kocProfilesGet', { profileId }, context);
  }

  public async kocProfilesUpdate(
    input: unknown,
    context?: RequestContext,
  ): Promise<KocChannelProfileView | null> {
    return this.call('kocProfilesUpdate', input, context);
  }

  public async kocScriptsCreate(input: unknown, context?: RequestContext): Promise<KocScriptView> {
    return this.call('kocScriptsCreate', input, context);
  }

  public async kocScriptsList(
    options: KocScriptsListOptions = {},
    context?: RequestContext,
  ): Promise<KocScriptView[]> {
    return this.call('kocScriptsList', options, context);
  }

  public async kocScriptsGet(
    scriptId: string,
    context?: RequestContext,
  ): Promise<KocScriptView | null> {
    return this.call('kocScriptsGet', { scriptId }, context);
  }

  public async kocScriptsUpdate(
    input: unknown,
    context?: RequestContext,
  ): Promise<KocScriptView | null> {
    return this.call('kocScriptsUpdate', input, context);
  }

  public async kocScriptsBuildWorkflow(
    scriptId: string,
    context?: RequestContext,
  ): Promise<KocWorkflow> {
    return this.call('kocScriptsBuildWorkflow', { scriptId }, context);
  }

  public async kocScriptsEnqueue(scriptId: string, context?: RequestContext): Promise<JobView> {
    return this.call(
      'kocScriptsEnqueue',
      { scriptId, clientRequestId: context?.clientRequestId },
      context,
    );
  }

  public async kocScriptsJobBinding(
    jobId: string,
    context?: RequestContext,
  ): Promise<JobScriptBindingView | null> {
    return this.call('kocScriptsJobBinding', { jobId }, context);
  }

  public async kocScriptsBindings(
    scriptId: string,
    context?: RequestContext,
  ): Promise<JobScriptBindingView[]> {
    return this.call('kocScriptsBindings', { scriptId }, context);
  }

  public async kocReferencesCreate(
    input: unknown,
    context?: RequestContext,
  ): Promise<KocReferenceView> {
    return this.call('kocReferencesCreate', input, context);
  }

  public async kocReferencesUpload(
    metadata: {
      projectId: string;
      profileId: string;
      label: string;
      kind: string;
      notes: string;
      orchestratorVisibility: string;
      mimeType: string;
    },
    bytes: Blob,
  ): Promise<KocReferenceView> {
    return this.uploadMedia('/__echoo/api/v1/kocReferencesUpload', metadata, bytes, {
      profileId: 'X-Echoo-Profile-Id',
      label: 'X-Echoo-Reference-Label',
      kind: 'X-Echoo-Reference-Kind',
      notes: 'X-Echoo-Reference-Notes',
      orchestratorVisibility: 'X-Echoo-Reference-Visibility',
    });
  }

  private async uploadMedia<Result>(
    path: string,
    metadata: Record<string, string>,
    bytes: Blob,
    headerOverrides: Record<string, string> = {},
  ): Promise<Result> {
    if (!this.csrfToken) await this.initialize();
    const id = `corr_${crypto.randomUUID().replaceAll('-', '')}`;
    const contentType = metadata.mimeType ?? bytes.type;
    if (!contentType) {
      throw new BrowserApplicationError(
        'INVALID_INPUT',
        false,
        'The selected media has no content type',
        id,
      );
    }
    const headerName = (key: string): string =>
      headerOverrides[key] ??
      `X-Echoo-${key.replace(/[A-Z]/gu, (letter) => `-${letter}`).replace(/^./u, (letter) => letter.toUpperCase())}`;
    const metadataHeaders = Object.fromEntries(
      Object.entries(metadata)
        .filter(([key]) => key !== 'mimeType')
        .map(([key, value]) => [headerName(key), encodeURIComponent(value)]),
    );
    const response = await this.fetchImplementation(path, {
      method: 'POST',
      credentials: 'same-origin',
      headers: {
        Accept: 'application/json',
        'Content-Type': contentType,
        'X-Echoo-CSRF': this.csrfToken as string,
        'X-Echoo-Request-Id': id,
        ...metadataHeaders,
      },
      body: bytes,
    });
    const parsed = browserLoopbackResponseSchema.safeParse(
      await response.json().catch(() => undefined),
    );
    if (!parsed.success || parsed.data.requestId !== id) {
      throw new ControlPlaneTransportError(
        'CONTROL_PLANE_RESPONSE_INVALID',
        'Echoo Studio received an invalid local upload response',
        false,
      );
    }
    if (!parsed.data.ok) {
      throw new BrowserApplicationError(
        parsed.data.error.code,
        parsed.data.error.retryable,
        parsed.data.error.message,
        id,
      );
    }
    return parsed.data.data as Result;
  }

  public async kocReferencesList(
    options: KocReferencesListOptions = {},
    context?: RequestContext,
  ): Promise<KocReferenceView[]> {
    return this.call('kocReferencesList', options, context);
  }

  public async kocReferencesGet(
    referenceId: string,
    context?: RequestContext,
  ): Promise<KocReferenceView | null> {
    return this.call('kocReferencesGet', { referenceId }, context);
  }

  public async kocReferencesUpdate(
    input: unknown,
    context?: RequestContext,
  ): Promise<KocReferenceView | null> {
    return this.call('kocReferencesUpdate', input, context);
  }

  public async kocReferencesDelete(
    referenceId: string,
    context?: RequestContext,
  ): Promise<boolean> {
    return this.call('kocReferencesDelete', { referenceId }, context);
  }

  public async kocReferencesArchive(
    input: unknown,
    context?: RequestContext,
  ): Promise<KocReferenceView | null> {
    return this.call('kocReferencesArchive', input, context);
  }

  public async preflightRun(
    scriptId: string,
    context?: RequestContext,
  ): Promise<PreflightReportView> {
    return this.call('preflightRun', { scriptId }, context);
  }

  public async preflightLatest(
    scriptId: string,
    context?: RequestContext,
  ): Promise<PreflightReportView | null> {
    return this.call('preflightLatest', { scriptId }, context);
  }

  public async preflightList(
    scriptId: string,
    options: PreflightListOptions = {},
    context?: RequestContext,
  ): Promise<PreflightReportView[]> {
    return this.call('preflightList', { scriptId, ...options }, context);
  }

  public async approvalsPrepare(
    input: unknown,
    context?: RequestContext,
  ): Promise<ApprovalRequestView> {
    return this.call('approvalsPrepare', input, context);
  }

  private async call<Operation extends LoopbackOperation>(
    operation: Operation,
    input: unknown,
    context?: RequestContext,
  ): Promise<LoopbackResultMap[Operation]> {
    if (!this.csrfToken) await this.initialize();
    const id = context?.correlationId ?? `corr_${crypto.randomUUID().replaceAll('-', '')}`;
    const mutation = browserMutationOperations.has(operation);
    const response = await this.fetchImplementation(`/__echoo/api/v1/${operation}`, {
      method: 'POST',
      credentials: 'same-origin',
      headers: {
        Accept: 'application/json',
        'Content-Type': 'application/json',
        ...(mutation && this.csrfToken ? { 'X-Echoo-CSRF': this.csrfToken } : {}),
      },
      body: JSON.stringify({ contractVersion: 1, requestId: id, input }),
    }).catch(() => {
      throw new ControlPlaneTransportError(
        'CONTROL_PLANE_UNAVAILABLE',
        'Echoo Studio is disconnected from its local control plane',
        true,
      );
    });
    // An auth refusal may use requestId "unknown" or a non-JSON body. It is
    // identified by HTTP status before response identity validation; never replayed.
    if (response.status === 401 || response.status === 403) {
      this.csrfToken = undefined;
      throw new ControlPlaneTransportError(
        'CONTROL_PLANE_UNAUTHORIZED',
        'The local UI session is no longer authorized',
        true,
      );
    }
    const parsed = browserLoopbackResponseSchema.safeParse(
      await response.json().catch(() => undefined),
    );
    if (!parsed.success || parsed.data.requestId !== id) {
      throw new ControlPlaneTransportError(
        'CONTROL_PLANE_RESPONSE_INVALID',
        'Echoo Studio received an invalid local response',
        false,
      );
    }
    if (!parsed.data.ok) {
      throw new BrowserApplicationError(
        parsed.data.error.code,
        parsed.data.error.retryable,
        parsed.data.error.message,
        id,
      );
    }
    return parsed.data.data as LoopbackResultMap[Operation];
  }

  private async projectStorageCall<Result>(operation: string, input: unknown): Promise<Result> {
    if (!this.csrfToken) await this.initialize();
    const response = await this.fetchImplementation(
      `/__echoo/local/v1/project-storage/${operation}`,
      {
        method: 'POST',
        credentials: 'same-origin',
        headers: {
          Accept: 'application/json',
          'Content-Type': 'application/json',
          'X-Echoo-CSRF': this.csrfToken as string,
        },
        body: JSON.stringify(input),
      },
    ).catch(() => {
      throw new ControlPlaneTransportError(
        'CONTROL_PLANE_UNAVAILABLE',
        'Echoo Studio is disconnected from its local control plane',
        true,
      );
    });
    const body: unknown = await response.json().catch(() => undefined);
    if (!body || typeof body !== 'object' || !('ok' in body) || typeof body.ok !== 'boolean') {
      throw new ControlPlaneTransportError(
        'CONTROL_PLANE_RESPONSE_INVALID',
        'Echoo Studio received an invalid local response',
        false,
      );
    }
    if (!body.ok) {
      if (response.status === 401 || response.status === 403) {
        this.csrfToken = undefined;
        throw new ControlPlaneTransportError(
          'CONTROL_PLANE_UNAUTHORIZED',
          'The local UI session is no longer authorized',
          true,
        );
      }
      const error =
        'error' in body && body.error && typeof body.error === 'object' ? body.error : {};
      throw new BrowserApplicationError(
        'code' in error && typeof error.code === 'string' ? error.code : 'REQUEST_REJECTED',
        false,
        'Project storage action refused',
      );
    }
    if (!('data' in body))
      throw new ControlPlaneTransportError(
        'CONTROL_PLANE_RESPONSE_INVALID',
        'Echoo Studio received an invalid local response',
        false,
      );
    return body.data as Result;
  }

  private async systemSettingsCall<Result>(operation: string, input: unknown): Promise<Result> {
    return this.localCall('system-settings', operation, input);
  }

  /** Browser-principal local routes (settings, M07 2a media tooling); never the MCP contract. */
  private async localCall<Result>(
    route:
      'system-settings' | 'media' | 'render' | 'prompt-assist' | 'ai-qc' | 'ai-cut' | 'production',
    operation: string,
    input: unknown,
    signal?: AbortSignal,
  ): Promise<Result> {
    signal?.throwIfAborted();
    if (!this.csrfToken) await this.initialize(signal);
    const response = await this.fetchImplementation(`/__echoo/local/v1/${route}/${operation}`, {
      method: 'POST',
      credentials: 'same-origin',
      headers: {
        Accept: 'application/json',
        'Content-Type': 'application/json',
        'X-Echoo-CSRF': this.csrfToken as string,
      },
      body: JSON.stringify(input),
      ...(signal ? { signal } : {}),
    }).catch(() => {
      signal?.throwIfAborted();
      throw new ControlPlaneTransportError(
        'CONTROL_PLANE_UNAVAILABLE',
        'Echoo Studio is disconnected from its local control plane',
        true,
      );
    });
    const body: unknown = await response.json().catch(() => undefined);
    signal?.throwIfAborted();
    if (!body || typeof body !== 'object' || !('ok' in body) || typeof body.ok !== 'boolean') {
      throw new ControlPlaneTransportError(
        'CONTROL_PLANE_RESPONSE_INVALID',
        'Echoo Studio received an invalid local response',
        false,
      );
    }
    if (!body.ok) {
      if (response.status === 401 || response.status === 403) {
        this.csrfToken = undefined;
        throw new ControlPlaneTransportError(
          'CONTROL_PLANE_UNAUTHORIZED',
          'The local UI session is no longer authorized',
          true,
        );
      }
      const error =
        'error' in body && body.error && typeof body.error === 'object' ? body.error : {};
      throw new BrowserApplicationError(
        'code' in error && typeof error.code === 'string' ? error.code : 'REQUEST_REJECTED',
        false,
        route === 'production'
          ? 'Production action refused'
          : route === 'media'
            ? 'Media action refused'
            : 'System settings action refused',
        '',
        route === 'render' && 'details' in error
          ? (renderBlockerSchema.array().safeParse(error.details).data ?? [])
          : [],
      );
    }
    if (!('data' in body))
      throw new ControlPlaneTransportError(
        'CONTROL_PLANE_RESPONSE_INVALID',
        'Echoo Studio received an invalid local response',
        false,
      );
    return body.data as Result;
  }
}

/**
 * The browser's client for the human-decision route.
 *
 * It is a separate class reaching a separate route prefix on purpose (D-062). The Studio holds both
 * clients because the local user is both the operator and the approver, but nothing else does: the
 * MCP service client has no counterpart to this class and the decision route rejects its principal
 * outright.
 *
 * Every decision operation sends the CSRF header, including the two reads. There is no read/write
 * split to keep in sync, so no operation can be added and silently left ungated.
 */
export class BrowserHumanDecisionClient implements HumanDecisionServices {
  private readonly fetchImplementation: typeof fetch;
  private csrfToken: string | undefined;

  public constructor(options: BrowserClientOptions = {}) {
    this.fetchImplementation =
      options.fetchImplementation ?? ((input, init) => globalThis.fetch(input, init));
  }

  public async initialize(): Promise<void> {
    const response = await this.fetchImplementation('/__echoo/ui/session', {
      method: 'GET',
      credentials: 'same-origin',
      headers: { Accept: 'application/json' },
    });
    // Session bootstrap is part of the same user operation; auth refusal never sends its mutation.
    if (response.status === 401 || response.status === 403) {
      this.csrfToken = undefined;
      throw new ControlPlaneTransportError(
        'CONTROL_PLANE_UNAUTHORIZED',
        'The local UI session is no longer authorized',
        true,
      );
    }
    const parsed = browserUiSessionSchema.safeParse(await response.json().catch(() => undefined));
    if (!response.ok || !parsed.success) {
      throw new ControlPlaneTransportError(
        'CONTROL_PLANE_UNAVAILABLE',
        'Echoo Studio could not establish a local UI session',
        true,
      );
    }
    this.csrfToken = parsed.data.csrfToken;
  }

  public async approvalsList(
    options: ApprovalsListOptions = {},
    context?: RequestContext,
  ): Promise<ApprovalRequestView[]> {
    return this.call('approvalsList', options, context);
  }

  public async approvalsGet(
    requestId: string,
    context?: RequestContext,
  ): Promise<ApprovalRequestDetailView | null> {
    return this.call('approvalsGet', { requestId }, context);
  }

  public async approvalsDecide(
    input: unknown,
    context?: RequestContext,
  ): Promise<ApprovalRequestView> {
    return this.call('approvalsDecide', input, context);
  }

  /**
   * Asks for a presence code.
   *
   * The Studio can start this and cannot finish it on its own: what comes back names the proof and
   * what it is bound to, never the code. The code is delivered over a channel this class has no
   * access to, which is the entire mechanism (D-080).
   */
  public async presenceChallengeCreate(
    input: unknown,
    context?: RequestContext,
  ): Promise<HumanPresenceChallengeView> {
    return this.call('presenceChallengeCreate', input, context);
  }

  public async reconciliationsList(
    options: ReconciliationsListOptions = {},
    context?: RequestContext,
  ): Promise<UncertainRequestView[]> {
    return this.call('reconciliationsList', options, context);
  }

  public async reconciliationsGet(
    idempotencyKey: string,
    context?: RequestContext,
  ): Promise<UncertainRequestDetailView | null> {
    return this.call('reconciliationsGet', { idempotencyKey }, context);
  }

  public async reconciliationsRecord(
    input: unknown,
    context?: RequestContext,
  ): Promise<UncertainRequestDetailView> {
    return this.call('reconciliationsRecord', input, context);
  }

  /**
   * The presence session and the presence switch (M06-1c §6).
   *
   * On this client and not on the control-plane one, because the route they are served from refuses
   * a bearer credential outright. That is what makes them unreachable from MCP.
   */
  public async presenceState(context?: RequestContext): Promise<PresenceStateView> {
    return this.call('presenceState', {}, context);
  }

  public async presenceSessionOpen(
    input: unknown,
    context?: RequestContext,
  ): Promise<PresenceSessionView> {
    return this.call('presenceSessionOpen', input, context);
  }

  public async presenceSessionEnd(
    input: unknown,
    context?: RequestContext,
  ): Promise<PresenceStateView> {
    return this.call('presenceSessionEnd', input, context);
  }

  public async presencePolicySet(
    input: unknown,
    context?: RequestContext,
  ): Promise<PresenceStateView> {
    return this.call('presencePolicySet', input, context);
  }

  private async call<Operation extends DecisionOperation>(
    operation: Operation,
    input: unknown,
    context?: RequestContext,
  ): Promise<DecisionResultMap[Operation]> {
    if (!this.csrfToken) await this.initialize();
    const id = context?.correlationId ?? `corr_${crypto.randomUUID().replaceAll('-', '')}`;
    const response = await this.fetchImplementation(`${DECISION_ROUTE_PREFIX}${operation}`, {
      method: 'POST',
      credentials: 'same-origin',
      headers: {
        Accept: 'application/json',
        'Content-Type': 'application/json',
        ...(this.csrfToken ? { 'X-Echoo-CSRF': this.csrfToken } : {}),
      },
      body: JSON.stringify({ contractVersion: 1, requestId: id, input }),
    }).catch(() => {
      throw new ControlPlaneTransportError(
        'CONTROL_PLANE_UNAVAILABLE',
        'Echoo Studio is disconnected from its local control plane',
        true,
      );
    });
    // An auth refusal may use requestId "unknown" or a non-JSON body. It is
    // identified by HTTP status before response identity validation; never replayed.
    if (response.status === 401 || response.status === 403) {
      this.csrfToken = undefined;
      throw new ControlPlaneTransportError(
        'CONTROL_PLANE_UNAUTHORIZED',
        'The local UI session is no longer authorized',
        true,
      );
    }
    const parsed = browserLoopbackResponseSchema.safeParse(
      await response.json().catch(() => undefined),
    );
    if (!parsed.success || parsed.data.requestId !== id) {
      throw new ControlPlaneTransportError(
        'CONTROL_PLANE_RESPONSE_INVALID',
        'Echoo Studio received an invalid local response',
        false,
      );
    }
    if (!parsed.data.ok) {
      throw new BrowserApplicationError(
        parsed.data.error.code,
        parsed.data.error.retryable,
        parsed.data.error.message,
      );
    }
    return parsed.data.data as DecisionResultMap[Operation];
  }
}

/**
 * The browser's client for the live execution route.
 *
 * A third client for a third route, and the reason is the one D-062 gives for the second: a client
 * that cannot reach a surface is a stronger statement than a client that chooses not to. The MCP
 * service client has no counterpart to this class, and the route refuses its principal outright.
 *
 * Every live operation sends the CSRF header, reads included, for the same reason every decision
 * operation does: there is no read/write split to keep in sync, so no operation can be added and
 * silently left ungated.
 */
export class BrowserLiveExecutionClient implements LiveExecutionServices {
  private readonly fetchImplementation: typeof fetch;
  private csrfToken: string | undefined;

  public constructor(options: BrowserClientOptions = {}) {
    this.fetchImplementation =
      options.fetchImplementation ?? ((input, init) => globalThis.fetch(input, init));
  }

  public async initialize(): Promise<void> {
    const response = await this.fetchImplementation('/__echoo/ui/session', {
      method: 'GET',
      credentials: 'same-origin',
      headers: { Accept: 'application/json' },
    });
    // Session bootstrap is part of the same user operation; auth refusal never sends its mutation.
    if (response.status === 401 || response.status === 403) {
      this.csrfToken = undefined;
      throw new ControlPlaneTransportError(
        'CONTROL_PLANE_UNAUTHORIZED',
        'The local UI session is no longer authorized',
        true,
      );
    }
    const parsed = browserUiSessionSchema.safeParse(await response.json().catch(() => undefined));
    if (!response.ok || !parsed.success) {
      throw new ControlPlaneTransportError(
        'CONTROL_PLANE_UNAVAILABLE',
        'Echoo Studio could not establish a local UI session',
        true,
      );
    }
    this.csrfToken = parsed.data.csrfToken;
  }

  public async liveSliceStatus(context?: RequestContext): Promise<LiveSliceStatusView> {
    return this.call('liveSliceStatus', {}, context);
  }

  /**
   * Starts the one live generation an approval authorizes.
   *
   * The body names a script and an approval and nothing else. There is deliberately no execution
   * class, no provider, and no flag: this client cannot describe what kind of work it wants, only
   * which already-approved thing it wants started (D-087).
   */
  public async liveJobsEnqueue(input: unknown, context?: RequestContext): Promise<JobView> {
    return this.call('liveJobsEnqueue', input, context);
  }

  public async liveJobAuthorization(
    jobId: string,
    context?: RequestContext,
  ): Promise<LiveJobAuthorizationView | null> {
    return this.call('liveJobAuthorization', { jobId }, context);
  }

  /**
   * Makes an approval spendable again when the durable record proves its job never reached the
   * provider. It names a job and nothing else, and it starts nothing (D-107).
   */
  public async liveAuthorizationRelease(
    input: unknown,
    context?: RequestContext,
  ): Promise<LiveAuthorizationReleaseView> {
    return this.call('liveAuthorizationRelease', input, context);
  }

  public async liveResultRecover(
    input: { jobId: string },
    context?: RequestContext,
  ): Promise<JobView> {
    return this.call('liveResultRecover', input, context);
  }

  private async call<Operation extends LiveOperation>(
    operation: Operation,
    input: unknown,
    context?: RequestContext,
  ): Promise<LiveResultMap[Operation]> {
    if (!this.csrfToken) await this.initialize();
    const id = context?.correlationId ?? `corr_${crypto.randomUUID().replaceAll('-', '')}`;
    const response = await this.fetchImplementation(`${LIVE_ROUTE_PREFIX}${operation}`, {
      method: 'POST',
      credentials: 'same-origin',
      headers: {
        Accept: 'application/json',
        'Content-Type': 'application/json',
        ...(this.csrfToken ? { 'X-Echoo-CSRF': this.csrfToken } : {}),
      },
      body: JSON.stringify({ contractVersion: 1, requestId: id, input }),
    }).catch(() => {
      throw new ControlPlaneTransportError(
        'CONTROL_PLANE_UNAVAILABLE',
        'Echoo Studio is disconnected from its local control plane',
        true,
      );
    });
    // An auth refusal may use requestId "unknown" or a non-JSON body. It is
    // identified by HTTP status before response identity validation; never replayed.
    if (response.status === 401 || response.status === 403) {
      this.csrfToken = undefined;
      throw new ControlPlaneTransportError(
        'CONTROL_PLANE_UNAUTHORIZED',
        'The local UI session is no longer authorized',
        true,
      );
    }
    const parsed = browserLoopbackResponseSchema.safeParse(
      await response.json().catch(() => undefined),
    );
    if (!parsed.success || parsed.data.requestId !== id) {
      throw new ControlPlaneTransportError(
        'CONTROL_PLANE_RESPONSE_INVALID',
        'Echoo Studio received an invalid local response',
        false,
      );
    }
    if (!parsed.data.ok) {
      throw new BrowserApplicationError(
        parsed.data.error.code,
        parsed.data.error.retryable,
        parsed.data.error.message,
      );
    }
    return parsed.data.data as LiveResultMap[Operation];
  }
}
import type { PreviewStripView } from '../../../contracts/src/preview-strip';
