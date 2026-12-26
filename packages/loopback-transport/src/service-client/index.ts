import type { TechnicalQcView, TechnicalQcRunView } from '../contracts/index';
import type { DirectorShotProposalView } from '../contracts/index';
import {
  type StudioLibraryRenameResult,
  type StudioLibraryAutoNameResult,
} from '../../../contracts/src/library-naming';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import * as http from 'node:http';
import path from 'node:path';
import {
  ApplicationError,
  type ControlPlaneServices,
  type RequestContext,
} from '../../../application/src/index';
import type {
  ApprovalRequestView,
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
  StudioProjectLibraryAssetView,
  StudioGenerationResultView,
  StudioCharacterView,
  StudioContentView,
  StudioContentGenerationLinkView,
  StudioSceneResultView,
  StudioJobCenterView,
  StudioRetryPlanView,
  StudioCharacterLookRemoveResult,
  StudioProjectLibraryRemoveResult,
  StudioPlanImportResult,
  StudioScriptImportResult,
  StudioShotWriteResult,
  StudioImplicitShotWriteResult,
  GenerationPreflightView,
} from '../../../contracts/src/index';
import type { DirectorPreviewView } from '../../../contracts/src/director-preview';
import type { WorkflowValidationResult } from '../../../workflow/src/index';
import {
  ControlPlaneTransportError,
  DEFAULT_CONNECT_TIMEOUT_MILLISECONDS,
  DEFAULT_REQUEST_TIMEOUT_MILLISECONDS,
  DISCOVERY_FILENAME,
  discoverySchema,
  handshakeSchema,
  LOOPBACK_PROTOCOL_VERSION,
  loopbackResponseSchema,
  type LoopbackOperation,
  type LoopbackResultMap,
  type RuntimeDiscovery,
  transportErrorCodes,
} from '../contracts/index';
import { resolveEchooRoots } from '../bootstrap/index';

type ServiceClientOptions = {
  runtimeRoot?: string;
  /** @deprecated Test compatibility. This value is interpreted as a runtime root. */
  stateRoot?: string;
  connectTimeoutMilliseconds?: number;
  requestTimeoutMilliseconds?: number;
};

type HttpResult = { statusCode: number; body: string };

export function runtimeDiscoveryPath(runtimeRoot: string): string {
  return path.resolve(runtimeRoot, DISCOVERY_FILENAME);
}

/** @deprecated Compatibility helper for callers that still hold an injected data root. */
export function serviceDiscoveryPath(stateRoot: string): string {
  return runtimeDiscoveryPath(`${path.resolve(stateRoot)}.runtime`);
}

export function defaultServiceStateRoot(): string {
  return resolveEchooRoots({ modulePath: __dirname }).runtimeRoot;
}

function requestId(context?: RequestContext): string {
  return context?.correlationId ?? `corr_${randomUUID().replaceAll('-', '')}`;
}

function safeJson(value: string): unknown {
  try {
    return JSON.parse(value) as unknown;
  } catch {
    throw new ControlPlaneTransportError(
      'CONTROL_PLANE_RESPONSE_INVALID',
      'The control plane returned an invalid response',
      false,
    );
  }
}

function localRequest(options: {
  port: number;
  method: 'GET' | 'POST';
  path: string;
  timeoutMilliseconds: number;
  token?: string;
  body?: string;
}): Promise<HttpResult> {
  return new Promise((resolve, reject) => {
    let settled = false;
    const finishError = (error: ControlPlaneTransportError): void => {
      if (settled) return;
      settled = true;
      reject(error);
    };
    const request = http.request(
      {
        host: '127.0.0.1',
        port: options.port,
        method: options.method,
        path: options.path,
        headers: {
          Host: `127.0.0.1:${String(options.port)}`,
          Accept: 'application/json',
          ...(options.token ? { Authorization: `Bearer ${options.token}` } : {}),
          ...(options.body
            ? {
                'Content-Type': 'application/json',
                'Content-Length': Buffer.byteLength(options.body),
              }
            : {}),
        },
      },
      (response) => {
        let body = '';
        response.setEncoding('utf8');
        response.on('data', (chunk: string) => {
          body += chunk;
          if (body.length > 1_000_000) request.destroy();
        });
        response.on('end', () => {
          if (settled) return;
          settled = true;
          resolve({ statusCode: response.statusCode ?? 0, body });
        });
      },
    );
    const timer = setTimeout(() => {
      request.destroy();
      finishError(
        new ControlPlaneTransportError(
          'CONTROL_PLANE_TIMEOUT',
          'The local control plane request timed out',
          true,
        ),
      );
    }, options.timeoutMilliseconds);
    timer.unref();
    request.once('close', () => clearTimeout(timer));
    request.once('error', () => {
      finishError(
        new ControlPlaneTransportError(
          'CONTROL_PLANE_UNAVAILABLE',
          'The local control plane is unavailable',
          true,
        ),
      );
    });
    if (options.body) request.write(options.body);
    request.end();
  });
}

export class LoopbackServiceClient implements ControlPlaneServices {
  private readonly runtimeRoot: string;
  private readonly connectTimeoutMilliseconds: number;
  private readonly requestTimeoutMilliseconds: number;
  private verified: RuntimeDiscovery | undefined;

  public constructor(options: ServiceClientOptions) {
    const configuredRoot =
      options.runtimeRoot ??
      (options.stateRoot ? `${path.resolve(options.stateRoot)}.runtime` : undefined);
    if (!configuredRoot) {
      throw new ControlPlaneTransportError(
        'CONTROL_PLANE_UNAVAILABLE',
        'The private Echoo runtime root is unavailable',
        true,
      );
    }
    this.runtimeRoot = path.resolve(configuredRoot);
    this.connectTimeoutMilliseconds =
      options.connectTimeoutMilliseconds ?? DEFAULT_CONNECT_TIMEOUT_MILLISECONDS;
    this.requestTimeoutMilliseconds =
      options.requestTimeoutMilliseconds ?? DEFAULT_REQUEST_TIMEOUT_MILLISECONDS;
  }

  public async systemStatus(context?: RequestContext) {
    return this.call('systemStatus', {}, context);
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

  public async studioSegmentIntelligenceEvaluate(input: unknown, context?: RequestContext) {
    return this.call('studioSegmentIntelligenceEvaluate', input, context);
  }
  public async studioSegmentIntelligenceRead(input: unknown, context?: RequestContext) {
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
  public async studioEditorCreate(input: unknown, context?: RequestContext) {
    return this.call('studioEditorCreate', input, context);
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
  public async studioGenerationDraftGet(input: unknown, context?: RequestContext) {
    return this.call('studioGenerationDraftGet', input, context);
  }
  public async studioGenerationDraftSave(input: unknown, context?: RequestContext) {
    return this.call('studioGenerationDraftSave', input, context);
  }
  public async studioUiEvidence(input: unknown, context?: RequestContext) {
    return this.call('studioUiEvidence', input, context);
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

  /**
   * Preparing is permitted for the service principal; deciding is not, and there is deliberately
   * no method here that could reach the decision route. See D-062.
   */
  public async approvalsPrepare(
    input: unknown,
    context?: RequestContext,
  ): Promise<ApprovalRequestView> {
    return this.call('approvalsPrepare', input, context);
  }

  private async discovery(): Promise<RuntimeDiscovery> {
    let unsafe: unknown;
    try {
      unsafe = JSON.parse(
        await readFile(runtimeDiscoveryPath(this.runtimeRoot), 'utf8'),
      ) as unknown;
    } catch {
      throw new ControlPlaneTransportError(
        'CONTROL_PLANE_UNAVAILABLE',
        'The local control plane discovery record is unavailable',
        true,
      );
    }
    const parsed = discoverySchema.safeParse(unsafe);
    if (!parsed.success) {
      if (
        unsafe &&
        typeof unsafe === 'object' &&
        'protocolVersion' in unsafe &&
        (unsafe as { protocolVersion?: unknown }).protocolVersion !== LOOPBACK_PROTOCOL_VERSION
      ) {
        throw new ControlPlaneTransportError(
          'CONTROL_PLANE_PROTOCOL_MISMATCH',
          'The local control plane protocol is incompatible',
          false,
        );
      }
      throw new ControlPlaneTransportError(
        'CONTROL_PLANE_UNAVAILABLE',
        'The local control plane discovery record is unavailable',
        true,
      );
    }
    return parsed.data;
  }

  /**
   * Returns the verified runtime identity, performing discovery and the handshake only once per
   * process lifetime. The cache is dropped by {@link invalidate} whenever a call fails in a way
   * that could mean the runtime changed, so the next call re-verifies from scratch.
   */
  private async connect(): Promise<RuntimeDiscovery> {
    this.verified ??= await this.verify();
    return this.verified;
  }

  /**
   * Drops the cached identity. This never retries the failed operation: a request that failed
   * ambiguously may already have been applied by the control plane, and resending it could
   * duplicate a mutation. The caller always sees the original error.
   */
  private invalidate(): void {
    this.verified = undefined;
  }

  private async verify(): Promise<RuntimeDiscovery> {
    const discovery = await this.discovery();
    const response = await localRequest({
      port: discovery.port,
      method: 'GET',
      path: '/__echoo/handshake',
      timeoutMilliseconds: this.connectTimeoutMilliseconds,
    });
    const unsafe = safeJson(response.body);
    if (
      unsafe &&
      typeof unsafe === 'object' &&
      'protocolVersion' in unsafe &&
      (unsafe as { protocolVersion?: unknown }).protocolVersion !== LOOPBACK_PROTOCOL_VERSION
    ) {
      throw new ControlPlaneTransportError(
        'CONTROL_PLANE_PROTOCOL_MISMATCH',
        'The local control plane protocol is incompatible',
        false,
      );
    }
    const handshake = handshakeSchema.safeParse(unsafe);
    if (response.statusCode !== 200 || !handshake.success) {
      throw new ControlPlaneTransportError(
        'CONTROL_PLANE_RESPONSE_INVALID',
        'The local control plane handshake was invalid',
        false,
      );
    }
    if (handshake.data.runtimeInstanceId !== discovery.runtimeInstanceId) {
      throw new ControlPlaneTransportError(
        'CONTROL_PLANE_IDENTITY_MISMATCH',
        'The local control plane identity changed',
        true,
      );
    }
    return discovery;
  }

  private async call<Operation extends LoopbackOperation>(
    operation: Operation,
    input: unknown,
    context?: RequestContext,
  ): Promise<LoopbackResultMap[Operation]> {
    const discovery = await this.connect();
    const id = requestId(context);
    const body = JSON.stringify({ contractVersion: 1, requestId: id, input });
    let response: HttpResult;
    try {
      response = await localRequest({
        port: discovery.port,
        method: 'POST',
        path: `/__echoo/api/v1/${operation}`,
        timeoutMilliseconds: this.requestTimeoutMilliseconds,
        token: discovery.serviceToken,
        body,
      });
    } catch (error) {
      this.invalidate();
      throw error;
    }
    if (response.statusCode === 401) {
      this.invalidate();
      throw new ControlPlaneTransportError(
        'CONTROL_PLANE_UNAUTHORIZED',
        'The local control plane rejected service authorization',
        false,
      );
    }
    let parsed;
    try {
      parsed = loopbackResponseSchema.safeParse(safeJson(response.body));
    } catch (error) {
      this.invalidate();
      throw error;
    }
    if (!parsed.success || parsed.data.requestId !== id) {
      this.invalidate();
      throw new ControlPlaneTransportError(
        'CONTROL_PLANE_RESPONSE_INVALID',
        'The control plane returned an invalid response',
        false,
      );
    }
    if (!parsed.data.ok) {
      if (transportErrorCodes.includes(parsed.data.error.code as never)) {
        throw new ControlPlaneTransportError(
          parsed.data.error.code as (typeof transportErrorCodes)[number],
          parsed.data.error.message,
          parsed.data.error.retryable,
        );
      }
      throw new ApplicationError(
        parsed.data.error.code,
        parsed.data.error.message,
        parsed.data.error.code === 'NOT_FOUND' ? 'not_found' : 'internal',
        parsed.data.error.retryable,
      );
    }
    return parsed.data.data as LoopbackResultMap[Operation];
  }
}
