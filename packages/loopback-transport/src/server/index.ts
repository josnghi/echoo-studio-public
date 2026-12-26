import { randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import {
  PreparationError,
  preparationOperations,
  type StudioGenerationPreparationServices,
  type PreparationRequest,
  type PreparationGet,
  type PreparationCancel,
} from '../../../contracts/src/generation-preparation';
import { operationDiagnostic, diagnosticRepositoryRoot } from './operation-diagnostic';
import type { EditorImportService } from '../../../application/src/editor-import';
import {
  renderBrowserOperations,
  renderBlockerSchema,
  StudioRenderError,
  type RenderBrowserServices,
} from '../../../contracts/src/studio-render';
import { createReadStream, existsSync } from 'node:fs';
import { readFile, realpath, rename, unlink, writeFile } from 'node:fs/promises';
import * as http from 'node:http';
import path from 'node:path';
import { pipeline } from 'node:stream';
import {
  ApplicationError,
  planByteRange,
  type ControlPlaneServices,
  type HumanDecisionServices,
  type LiveExecutionServices,
  type ManagedAssetDelivery,
} from '../../../application/src/index';
import {
  MEDIA_RANGE_INVALID,
  MEDIA_RANGE_UNSATISFIABLE,
} from '../../../contracts/src/media-tooling';
import {
  ControlPlaneTransportError,
  DECISION_ROUTE_PREFIX,
  decisionInputSchemas,
  decisionOperations,
  DEFAULT_LOOPBACK_ADDRESS,
  DEFAULT_LOOPBACK_PORT,
  DISCOVERY_FILENAME,
  discoverySchema,
  handshakeSchema,
  LOOPBACK_DISCOVERY_SCHEMA_VERSION,
  LOOPBACK_PROTOCOL_VERSION,
  loopbackOperations,
  loopbackRequestSchema,
  mutationOperations,
  operationInputSchemas,
  LIVE_PRINCIPAL_REJECTED,
  LIVE_ROUTE_PREFIX,
  liveInputSchemas,
  liveOperations,
  productionBrowserOperations,
  type DecisionOperation,
  type LiveOperation,
  type LoopbackOperation,
  type ProductionBrowserOperation,
  type RuntimeDiscovery,
} from '../contracts/index';
import { LIVE_EXECUTION_NOT_ENABLED } from '../../../contracts/src/live-execution';
import { preparePrivateRuntimeRoot, type RuntimeAclPort } from '../bootstrap/index';
import {
  MAX_PROJECT_LIBRARY_IMAGE_IMPORT_BYTES,
  MAX_PROJECT_LIBRARY_VIDEO_IMPORT_BYTES,
} from '../../../contracts/src/studio';

/** Refused when a request reaches the human-decision route without the browser principal. */
const APPROVAL_PRINCIPAL_REJECTED = 'APPROVAL_PRINCIPAL_REJECTED';

const MAX_REQUEST_BYTES = 1_000_000;
const MAX_REFERENCE_UPLOAD_BYTES = MAX_PROJECT_LIBRARY_IMAGE_IMPORT_BYTES;
const MAX_DISCARDED_BYTES = 4 * MAX_REQUEST_BYTES;
const UI_SESSION_MILLISECONDS = 8 * 60 * 60 * 1000;
const contentTypes: Readonly<Record<string, string>> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
};

export type InitializedControlPlane = {
  imports?: Pick<EditorImportService, 'importMedia' | 'archive'>;
  render?: RenderBrowserServices;
  services: ControlPlaneServices;
  /**
   * The human-decision surface. It is a separate object rather than more methods on `services` so
   * that the service principal cannot reach it: the decision route resolves it only after the
   * browser principal has been established (D-062).
   */
  decisions: HumanDecisionServices;
  /**
   * The live execution surface, present only when the runtime was composed with it enabled.
   *
   * `undefined` is the default and it is the whole default-off story at this layer: the route
   * exists in the code and has nothing to dispatch to, so a request for a live enqueue is refused
   * because the capability is absent from the process rather than because a flag said no.
   */
  live?: LiveExecutionServices;
  preparations?: StudioGenerationPreparationServices;
  production?: (operation: ProductionBrowserOperation, input: unknown) => unknown;
  aiQc?: {
    request(input: unknown): unknown;
    latest(input: unknown): unknown;
    get(input: unknown): unknown;
    cancel(input: unknown): unknown;
    decide(input: unknown): unknown;
    frame(id: string, file: string): Promise<Uint8Array | null>;
  };
  aiCut?: {
    request(input: unknown): unknown;
    list(input: unknown): unknown;
    cancel(input: unknown): unknown;
    resume(input: unknown): unknown;
    review(input: unknown): unknown;
  };
  promptAssist?: {
    latest(input: unknown): unknown;
    request(input: unknown): unknown;
    get(input: unknown): unknown;
    cancel(input: unknown): unknown;
    settingsGet(): unknown;
    settingsSet(input: unknown): unknown;
    presetGet(input: unknown): unknown;
    repair?(input: unknown): unknown;
    appendLesson?(input: unknown): unknown;
    batch?(input: unknown): unknown;
  };
  /** Browser-principal-only global settings. Never exposed on the service/MCP operation surface. */
  systemSettings?: {
    get(): unknown;
    set(input: unknown): unknown;
    pickFolder(): Promise<
      | { status: 'selected'; path: string }
      | { status: 'cancelled' }
      | { status: 'failed'; reason: string }
    >;
    /** M07 2a: the FFmpeg directory's own typed complete write. */
    setMediaTooling?(input: unknown): unknown;
  };
  /** M07 2a browser-principal media tooling: readiness and source details. Never MCP. */
  media?: {
    previewAudioPlan?(input: unknown): Promise<unknown>;
    previewAudioChunk?(input: unknown, signal: AbortSignal): Promise<Uint8Array>;
    status(): Promise<unknown>;
    check(): Promise<unknown>;
    sourceInfo(input: unknown): Promise<unknown>;
    /** M07 2b-i: register a generated take as an editor source through the 2a production path. */
    registerSource?(input: unknown): Promise<unknown>;
    previewStrip?(input: unknown): Promise<unknown>;
    previewStripImage?(name: string): Promise<Uint8Array | null>;
  };
  /** Browser-principal-only project storage actions. This surface is never wired to MCP. */
  projectStorage?: {
    get(projectId: string): unknown;
    set(input: {
      projectId: string;
      mediaOutputFolder: string | null;
      autoExportGeneratedMedia: boolean;
      expectedRevision: number;
    }): unknown;
    exports(projectId: string): unknown;
    retry(exportId: string): unknown;
    exportExistingPreview(projectId: string): unknown;
    exportExistingRun(input: { projectId: string; expectedRevision: number }): unknown;
    suggestFolder(projectId: string): { suggestion: string | null };
    openFile(exportId: string): Promise<void>;
    openFolder(exportId: string): Promise<void>;
    pickFolder(projectId: string): Promise<
      | { status: 'selected'; path: string }
      | { status: 'cancelled' }
      | {
          status: 'failed';
          reason:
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
        }
    >;
  };
  close(): Promise<void>;
};

export type LoopbackServerOptions = {
  stateRoot: string;
  runtimeRoot?: string;
  runtimeAcl?: RuntimeAclPort;
  webRoot: string;
  initialize(): Promise<InitializedControlPlane> | InitializedControlPlane;
  port?: number;
  bindAddress?: typeof DEFAULT_LOOPBACK_ADDRESS;
  now?: () => Date;
};

export type RunningLoopbackServer = {
  bindAddress: typeof DEFAULT_LOOPBACK_ADDRESS;
  port: number;
  runtimeInstanceId: string;
  discoveryPath: string;
  close(): Promise<void>;
};

function token(): string {
  return randomBytes(32).toString('base64url');
}

function tokenEqual(left: string, right: string): boolean {
  const leftBytes = Buffer.from(left);
  const rightBytes = Buffer.from(right);
  return leftBytes.length === rightBytes.length && timingSafeEqual(leftBytes, rightBytes);
}

function defensiveHeaders(response: http.ServerResponse): void {
  response.setHeader('X-Content-Type-Options', 'nosniff');
  response.setHeader(
    'Content-Security-Policy',
    "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self'; font-src 'self'; connect-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'",
  );
  response.setHeader('Referrer-Policy', 'no-referrer');
  response.setHeader('Cache-Control', 'no-store');
}

function sendJson(response: http.ServerResponse, status: number, data: unknown): void {
  defensiveHeaders(response);
  response.statusCode = status;
  response.setHeader('Content-Type', 'application/json; charset=utf-8');
  response.end(JSON.stringify(data));
}

function safeFailure(
  requestId: string,
  code: string,
  message: string,
  retryable = false,
): Record<string, unknown> {
  return {
    contractVersion: 1,
    requestId,
    ok: false,
    error: { code, message, retryable },
  };
}

/**
 * M07 2a seekable delivery (design §6): GET/HEAD, one byte range (`a-b`, `a-`, `-n`), 206 with
 * Content-Range, 416 with `bytes *\/size`, a strong digest ETag and `If-Range`. Malformed and
 * multiple ranges are refused with 416 `MEDIA_RANGE_INVALID` (D-206). The opened handle is closed
 * exactly once on finish, error or client abort.
 */
function sendManagedAsset(
  request: http.IncomingMessage,
  response: http.ServerResponse,
  delivery: ManagedAssetDelivery,
): void {
  let closed = false;
  const release = () => {
    if (closed) return;
    closed = true;
    void delivery.close().catch(() => undefined);
  };
  response.once('close', release);
  const header = (name: string) => {
    const value = request.headers[name];
    return typeof value === 'string' ? value : Array.isArray(value) ? value.join(',') : undefined;
  };
  const plan = planByteRange(header('range'), header('if-range'), delivery.size, delivery.etag);
  defensiveHeaders(response);
  response.setHeader('Accept-Ranges', 'bytes');
  response.setHeader('ETag', delivery.etag);
  if (plan.kind === 'invalid' || plan.kind === 'unsatisfiable') {
    response.statusCode = 416;
    response.setHeader('Content-Range', `bytes */${String(delivery.size)}`);
    response.setHeader('Content-Type', 'application/json; charset=utf-8');
    const code = plan.kind === 'invalid' ? MEDIA_RANGE_INVALID : MEDIA_RANGE_UNSATISFIABLE;
    response.end(
      request.method === 'HEAD'
        ? undefined
        : JSON.stringify({ error: { code, message: 'Range not satisfiable' } }),
    );
    release();
    return;
  }
  const start = plan.kind === 'partial' ? plan.start : 0;
  const end = plan.kind === 'partial' ? plan.end : delivery.size - 1;
  response.statusCode = plan.kind === 'partial' ? 206 : 200;
  response.setHeader('Content-Type', delivery.mimeType);
  response.setHeader('Content-Length', String(end - start + 1));
  if (plan.kind === 'partial')
    response.setHeader(
      'Content-Range',
      `bytes ${String(start)}-${String(end)}/${String(delivery.size)}`,
    );
  if (request.method === 'HEAD' || delivery.size === 0) {
    response.end();
    release();
    return;
  }
  // `pipeline` destroys the file stream when the client aborts; `release` then closes the handle.
  pipeline(delivery.stream(start, end), response, () => release());
}

class RequestTooLargeError extends Error {
  public constructor() {
    super('REQUEST_TOO_LARGE');
    this.name = 'RequestTooLargeError';
  }
}

/**
 * Once a body is refused, the remainder still has to leave the socket: closing a connection that
 * has unread inbound data makes the peer see a TCP reset and lose the rejection response. The
 * remainder is discarded without being buffered, and the connection is torn down outright if the
 * peer keeps sending well past the cap.
 */
function discardRefusedBody(request: http.IncomingMessage): Promise<void> {
  return new Promise((resolve) => {
    if (request.destroyed || request.readableEnded) {
      resolve();
      return;
    }
    let discarded = 0;
    request.on('data', (chunk: Buffer | string) => {
      discarded += Buffer.isBuffer(chunk) ? chunk.byteLength : Buffer.byteLength(chunk);
      if (discarded > MAX_DISCARDED_BYTES) request.destroy();
    });
    request.once('end', resolve);
    request.once('close', resolve);
    request.once('error', () => resolve());
    request.resume();
  });
}

function declaredContentLength(request: http.IncomingMessage): number | undefined {
  const header = request.headers['content-length'];
  if (typeof header !== 'string') return undefined;
  const value = Number(header);
  return Number.isInteger(value) && value >= 0 ? value : undefined;
}

function readBoundedBody(
  request: http.IncomingMessage,
  maximumBytes = MAX_REQUEST_BYTES,
): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let bytes = 0;
    let settled = false;
    const stop = (error: Error): void => {
      if (settled) return;
      settled = true;
      // Stop consuming instead of destroying the socket: the 413 still has to be written, and
      // destroying here would discard it. The caller closes the connection after responding.
      request.pause();
      reject(error);
    };
    request.on('data', (chunk: Buffer | string) => {
      if (settled) return;
      const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk, 'utf8');
      bytes += buffer.byteLength;
      if (bytes > maximumBytes) {
        stop(new RequestTooLargeError());
        return;
      }
      chunks.push(buffer);
    });
    request.once('end', () => {
      if (settled) return;
      settled = true;
      resolve(Buffer.concat(chunks));
    });
    request.once('error', (error: Error) => {
      if (settled) return;
      settled = true;
      reject(error);
    });
  });
}

/**
 * Reads a bounded request body. The cap is enforced twice: once against a declared
 * `Content-Length` before a single byte is read, and once while streaming so a chunked body that
 * declares no length cannot exceed it either. Both paths reject before any application service is
 * reached.
 */
async function requestBody(request: http.IncomingMessage): Promise<unknown> {
  const declared = declaredContentLength(request);
  if (declared !== undefined && declared > MAX_REQUEST_BYTES) {
    request.pause();
    throw new RequestTooLargeError();
  }
  return JSON.parse((await readBoundedBody(request)).toString('utf8')) as unknown;
}

function cookieValue(request: http.IncomingMessage, name: string): string | undefined {
  const cookies = request.headers.cookie?.split(';') ?? [];
  for (const item of cookies) {
    const [key, ...value] = item.trim().split('=');
    if (key === name) return value.join('=');
  }
  return undefined;
}

async function invokeDecision(
  decisions: HumanDecisionServices,
  operation: DecisionOperation,
  input: Record<string, unknown>,
  correlationId: string,
): Promise<unknown> {
  const context = { correlationId };
  switch (operation) {
    case 'approvalsList':
      return decisions.approvalsList(input, context);
    case 'approvalsGet':
      return decisions.approvalsGet(String(input.requestId), context);
    case 'approvalsDecide':
      return decisions.approvalsDecide(input, context);
    case 'presenceChallengeCreate':
      return decisions.presenceChallengeCreate(input, context);
    case 'reconciliationsList':
      return decisions.reconciliationsList(input, context);
    case 'reconciliationsGet':
      return decisions.reconciliationsGet(String(input.idempotencyKey), context);
    case 'reconciliationsRecord':
      return decisions.reconciliationsRecord(input, context);
    // M06-1c §6. Reachable only here, which is what makes "MCP can neither read nor flip the
    // switch, and can never unlock a session" a property of the route rather than a convention.
    case 'presenceState':
      return decisions.presenceState(context);
    case 'presenceSessionOpen':
      return decisions.presenceSessionOpen(input, context);
    case 'presenceSessionEnd':
      return decisions.presenceSessionEnd(input, context);
    case 'presencePolicySet':
      return decisions.presencePolicySet(input, context);
  }
  return unhandledOperation(operation);
}

async function invokeLive(
  live: LiveExecutionServices,
  operation: LiveOperation,
  input: Record<string, unknown>,
  correlationId: string,
): Promise<unknown> {
  // `origin` is stamped here, from the principal this route has already established, and never
  // read out of the body. A client that could name its own origin would be a client that could
  // claim to be the Studio (D-088).
  //
  // The client request identity is deliberately **not** lifted here. On this route the schema makes
  // it mandatory in the body, so the service reads it there and no caller can reach the service
  // without one — which is stronger than the optional envelope the deterministic path uses.
  const context = { correlationId, origin: 'studio' as const };
  switch (operation) {
    case 'liveSliceStatus':
      return live.liveSliceStatus(context);
    case 'liveJobsEnqueue':
      return live.liveJobsEnqueue(input, context);
    case 'liveJobAuthorization':
      return live.liveJobAuthorization(String(input.jobId), context);
    case 'liveAuthorizationRelease':
      return live.liveAuthorizationRelease(input, context);
    case 'liveResultRecover':
      if (!live.liveResultRecover)
        throw new ApplicationError(
          'RESULT_RECOVERY_UNAVAILABLE',
          'Result recovery is unavailable',
          'conflict',
          false,
        );
      return live.liveResultRecover(input, context);
  }
  return unhandledOperation(operation);
}

/**
 * Reached only if a declared operation has no case above, which TypeScript rejects at build time
 * because `never` cannot be assigned. The throw is the run-time half of the same guarantee.
 */
function unhandledOperation(operation: never): never {
  throw new Error(`UNHANDLED_OPERATION_${String(operation)}`);
}

async function invoke(
  services: ControlPlaneServices,
  operation: LoopbackOperation,
  input: Record<string, unknown>,
  correlationId: string,
  preparations?: StudioGenerationPreparationServices,
): Promise<unknown> {
  // The client request identity travels in the body on the wire and in the request envelope in
  // process (KI-107). Lifting it here means every job-creation service call carries it without any
  // service signature having to mention it, and the transport schemas are what make it mandatory.
  const context =
    typeof input.clientRequestId === 'string'
      ? { correlationId, clientRequestId: input.clientRequestId }
      : { correlationId };
  switch (operation) {
    // Studio-only Prepare operations (WS-B1-GEN E2). Absent capability is a named refusal.
    case 'studioGenerationPreparationRequest':
      if (!preparations) throw new PreparationError('PREPARATION_UNAVAILABLE');
      return preparations.studioGenerationPreparationRequest(
        input as unknown as PreparationRequest,
      );
    case 'studioGenerationPreparationGet':
      if (!preparations) throw new PreparationError('PREPARATION_UNAVAILABLE');
      return preparations.studioGenerationPreparationGet(input as unknown as PreparationGet);
    case 'studioGenerationPreparationCancel':
      if (!preparations) throw new PreparationError('PREPARATION_UNAVAILABLE');
      return preparations.studioGenerationPreparationCancel(input as unknown as PreparationCancel);
    case 'systemStatus':
      return services.systemStatus(context);
    case 'providerCapabilitiesList':
      return services.providerCapabilitiesList(context);
    case 'studioProjectsGet':
      return services.studioProjectsGet(String(input.projectId), context);
    case 'studioProjectsList':
      return services.studioProjectsList(context);
    case 'studioProjectsCreate':
      return services.studioProjectsCreate(input, context);
    case 'studioWorkspacesCreate':
      return services.studioWorkspacesCreate(input, context);
    case 'studioCharactersList':
      return services.studioCharactersList(
        typeof input.projectId === 'string' ? input.projectId : undefined,
        context,
      );
    case 'studioCharactersGet':
      return services.studioCharactersGet(
        String(input.characterId),
        typeof input.projectId === 'string' ? input.projectId : undefined,
        context,
      );
    case 'studioCharactersCreate':
      return services.studioCharactersCreate(input, context);
    case 'studioCharacterLooksAdd':
      return services.studioCharacterLooksAdd(input, context);
    case 'studioCharacterLookRemove':
      return services.studioCharacterLookRemove(input, context);
    case 'studioContentsCreate':
      return services.studioContentsCreate(input, context);
    case 'studioWorkspaceContentsCreate':
      return services.studioWorkspaceContentsCreate(input, context);
    case 'studioSceneCharactersSet':
      return services.studioSceneCharactersSet(input, context);
    case 'studioContentsList':
      return services.studioContentsList(String(input.projectId), context);
    case 'studioContentsGet':
      return services.studioContentsGet(String(input.contentId), context);
    case 'studioGenerationPreflight':
      return services.studioGenerationPreflight(input, context);
    case 'studioScriptImport':
      return services.studioScriptImport(input, context);
    case 'studioSegmentIntelligenceEvaluate':
      if (!services.studioSegmentIntelligenceEvaluate)
        throw new ApplicationError(
          'SEGMENT_INTELLIGENCE_UNAVAILABLE',
          'Segment intelligence unavailable',
          'validation',
          false,
        );
      return services.studioSegmentIntelligenceEvaluate(input, context);
    case 'studioSegmentIntelligenceRead':
      if (!services.studioSegmentIntelligenceRead)
        throw new ApplicationError(
          'SEGMENT_INTELLIGENCE_UNAVAILABLE',
          'Segment intelligence unavailable',
          'validation',
          false,
        );
      return services.studioSegmentIntelligenceRead(input, context);
    case 'studioTechnicalQcStart':
      if (!services.studioTechnicalQcStart)
        throw new ApplicationError(
          'TECHNICAL_QC_UNAVAILABLE',
          'Local technical QC unavailable',
          'validation',
          false,
        );
      return services.studioTechnicalQcStart(input, context);
    case 'studioTechnicalQcRead':
      if (!services.studioTechnicalQcRead)
        throw new ApplicationError(
          'TECHNICAL_QC_UNAVAILABLE',
          'Local technical QC unavailable',
          'validation',
          false,
        );
      return services.studioTechnicalQcRead(input, context);
    case 'studioDirectorShotProposal':
      if (!services.studioDirectorShotProposal)
        throw new ApplicationError(
          'STUDIO_DIRECTOR_SHOT_PROPOSAL_UNSUPPORTED',
          'Director shot proposal unavailable',
          'validation',
          false,
        );
      return services.studioDirectorShotProposal(input, context);
    case 'studioDirectorPreview':
      if (!services.studioDirectorPreview)
        throw new ApplicationError(
          'STUDIO_DIRECTOR_PREVIEW_UNSUPPORTED',
          'Director preview unavailable',
          'validation',
          false,
        );
      return services.studioDirectorPreview(input, context);
    case 'studioPlanImport':
      return services.studioPlanImport(input, context);
    case 'studioGenerationDraftGet':
      return services.studioGenerationDraftGet(input, context);
    case 'studioGenerationDraftSave':
      return services.studioGenerationDraftSave(input, context);
    case 'studioUiEvidence':
      return services.studioUiEvidence(input, context);
    case 'studioContentResults':
      return services.studioContentResults(String(input.contentId), context);
    case 'studioJobCenter':
      return services.studioJobCenter(context);
    case 'studioJobRetryPlan':
      return services.studioJobRetryPlan(String(input.jobId), context);
    case 'studioSceneFrameChoose':
      return services.studioSceneFrameChoose(input, context);
    case 'studioEditorCreate':
      if (!services.studioEditorCreate)
        throw new ApplicationError(
          'EDITOR_FEATURE_UNSUPPORTED',
          'Editor unavailable',
          'validation',
          false,
        );
      return services.studioEditorCreate(input, context);
    case 'studioEditorRead':
      if (!services.studioEditorRead)
        throw new ApplicationError(
          'EDITOR_FEATURE_UNSUPPORTED',
          'Editor unavailable',
          'validation',
          false,
        );
      return services.studioEditorRead(input, context);
    case 'studioEditorLibrary':
      if (!services.studioEditorLibrary)
        throw new ApplicationError(
          'EDITOR_FEATURE_UNSUPPORTED',
          'Editor unavailable',
          'validation',
          false,
        );
      return services.studioEditorLibrary(input, context);
    case 'studioEditorCommand':
      if (!services.studioEditorCommand)
        throw new ApplicationError(
          'EDITOR_FEATURE_UNSUPPORTED',
          'Editor unavailable',
          'validation',
          false,
        );
      return services.studioEditorCommand(input, context);
    case 'studioEditorRootCommand':
      if (!services.studioEditorRootCommand)
        throw new ApplicationError(
          'EDITOR_FEATURE_UNSUPPORTED',
          'Editor unavailable',
          'validation',
          false,
        );
      return services.studioEditorRootCommand(input, context);
    case 'studioShotSave':
      return services.studioShotSave(input, context);
    case 'studioShotReorder':
      return services.studioShotReorder(input, context);
    case 'studioShotRemove':
      return services.studioShotRemove(input, context);
    case 'studioShotRestore':
      return services.studioShotRestore(input, context);
    case 'studioImplicitShotSave':
      return services.studioImplicitShotSave(input, context);
    case 'studioSceneReferenceRequirementResolve':
      return services.studioSceneReferenceRequirementResolve(input, context);
    case 'studioProjectLibraryRename':
      return services.studioProjectLibraryRename(input, context);
    case 'studioProjectLibraryAutoName':
      return services.studioProjectLibraryAutoName(input, context);
    case 'studioProjectLibraryRemove':
      return services.studioProjectLibraryRemove(input, context);
    case 'studioContentGenerationLink':
      return services.studioContentGenerationLink(input, context);
    case 'studioProjectResults':
      return services.studioProjectResults(String(input.projectId), context);
    case 'studioProjectProviderLinkSet':
      return services.studioProjectProviderLinkSet(input, context);
    case 'externalManagedAssetsImport':
      return services.externalManagedAssetsImport(input, context);
    case 'externalManagedAssetsList':
      return services.externalManagedAssetsList(
        typeof input.projectId === 'string' ? input.projectId : undefined,
        Number(input.limit),
        context,
      );
    case 'studioProjectLibraryList':
      return services.studioProjectLibraryList(String(input.projectId), context);
    case 'studioProjectLibraryUpload':
      return services.studioProjectLibraryUpload(input, context);
    case 'studioProjectLibraryLink':
      return services.studioProjectLibraryLink(input, context);
    case 'projectsList':
      return services.projectsList(context);
    case 'projectsGet':
      return services.projectsGet(String(input.id), context);
    case 'projectsCreate':
      return services.projectsCreate(String(input.name), context);
    case 'workflowsValidate':
      return services.workflowsValidate(input.workflow, context);
    case 'fakeJobsEnqueue':
      return services.fakeJobsEnqueue(input.workflow, context);
    case 'fakeJobsCancel':
      return services.fakeJobsCancel(String(input.jobId), context);
    case 'jobsGetStatus':
      return services.jobsGetStatus(String(input.jobId), context);
    case 'jobsList':
      return services.jobsList(
        {
          ...(typeof input.projectId === 'string' ? { projectId: input.projectId } : {}),
          limit: Number(input.limit),
        },
        context,
      );
    case 'jobEvents':
      return services.jobEvents(String(input.jobId), { limit: Number(input.limit) }, context);
    case 'runsGetStatus':
      return services.runsGetStatus(String(input.runId), context);
    case 'runsList':
      return services.runsList(String(input.jobId), { limit: Number(input.limit) }, context);
    case 'assetsList':
      return services.assetsList(
        typeof input.projectId === 'string' ? input.projectId : undefined,
        Number(input.limit),
        context,
      );
    case 'assetsGet':
      return services.assetsGet(String(input.assetId), context);
    case 'kocProfilesCreate':
      return services.kocProfilesCreate(input, context);
    case 'kocProfilesList':
      return services.kocProfilesList(input, context);
    case 'kocProfilesGet':
      return services.kocProfilesGet(String(input.profileId), context);
    case 'kocProfilesUpdate':
      return services.kocProfilesUpdate(input, context);
    case 'kocScriptsCreate':
      return services.kocScriptsCreate(input, context);
    case 'kocScriptsList':
      return services.kocScriptsList(input, context);
    case 'kocScriptsGet':
      return services.kocScriptsGet(String(input.scriptId), context);
    case 'kocScriptsUpdate':
      return services.kocScriptsUpdate(input, context);
    case 'kocScriptsBuildWorkflow':
      return services.kocScriptsBuildWorkflow(String(input.scriptId), context);
    case 'kocScriptsEnqueue':
      return services.kocScriptsEnqueue(String(input.scriptId), context);
    case 'kocScriptsJobBinding':
      return services.kocScriptsJobBinding(String(input.jobId), context);
    case 'kocScriptsBindings':
      return services.kocScriptsBindings(String(input.scriptId), context);
    case 'kocReferencesCreate':
      return services.kocReferencesCreate(input, context);
    case 'kocReferencesList':
      return services.kocReferencesList(input, context);
    case 'kocReferencesGet':
      return services.kocReferencesGet(String(input.referenceId), context);
    case 'kocReferencesUpdate':
      return services.kocReferencesUpdate(input, context);
    case 'kocReferencesDelete':
      return services.kocReferencesDelete(String(input.referenceId), context);
    case 'kocReferencesArchive':
      return services.kocReferencesArchive(input, context);
    case 'preflightRun':
      return services.preflightRun(String(input.scriptId), context);
    case 'preflightLatest':
      return services.preflightLatest(String(input.scriptId), context);
    case 'preflightList':
      return services.preflightList(
        String(input.scriptId),
        { limit: Number(input.limit) },
        context,
      );
    case 'approvalsPrepare':
      return services.approvalsPrepare(input, context);
  }
  // Compile-time exhaustiveness. A declared operation with no case here used to be routable and
  // simply return `undefined`: the response was `ok: true` with no data, and every existing test
  // stayed green. This turns that into a build failure.
  return unhandledOperation(operation);
}

function safePath(rawUrl: string): { kind: 'bad' } | { kind: 'safe'; relative: string } {
  const rawPath = rawUrl.split('?', 1)[0] ?? '/';
  let decoded: string;
  try {
    decoded = decodeURIComponent(rawPath);
  } catch {
    return { kind: 'bad' };
  }
  let decodedAgain: string;
  try {
    decodedAgain = decodeURIComponent(decoded);
  } catch {
    return { kind: 'bad' };
  }
  const unsafe = (value: string): boolean => {
    if (value.includes('\0') || value.includes('\\')) return true;
    const withoutLeadingSlash = value.replace(/^\/+/, '');
    if (/^[a-zA-Z]:/u.test(withoutLeadingSlash) || value.startsWith('//')) return true;
    return value.split(/[\\/]/u).some((segment) => segment === '..');
  };
  if (unsafe(decoded) || (decodedAgain !== decoded && unsafe(decodedAgain))) return { kind: 'bad' };
  return { kind: 'safe', relative: decoded.replace(/^\/+/, '').replaceAll('\\', '/') };
}

function contained(root: string, candidate: string): boolean {
  return candidate === root || candidate.startsWith(`${root}${path.sep}`);
}

async function serveStatic(
  request: http.IncomingMessage,
  response: http.ServerResponse,
  canonicalRoot: string,
): Promise<void> {
  if (request.method !== 'GET' && request.method !== 'HEAD') {
    sendJson(response, 405, {
      error: { code: 'METHOD_NOT_ALLOWED', message: 'Method not allowed' },
    });
    return;
  }
  const parsed = safePath(request.url ?? '/');
  if (parsed.kind === 'bad') {
    sendJson(response, 400, { error: { code: 'INVALID_PATH', message: 'Invalid request path' } });
    return;
  }
  const relative = parsed.relative;
  if (relative.endsWith('/') && relative !== '') {
    sendJson(response, 404, { error: { code: 'NOT_FOUND', message: 'Resource not found' } });
    return;
  }
  const extension = path.extname(relative).toLowerCase();
  if (extension && !Object.hasOwn(contentTypes, extension)) {
    sendJson(response, 404, { error: { code: 'NOT_FOUND', message: 'Resource not found' } });
    return;
  }
  const candidate = path.resolve(canonicalRoot, relative || 'index.html');
  if (!contained(canonicalRoot, candidate)) {
    sendJson(response, 400, { error: { code: 'INVALID_PATH', message: 'Invalid request path' } });
    return;
  }
  let target = candidate;
  let exists = existsSync(target);
  if (exists) {
    const canonicalTarget = await realpath(target).catch(() => undefined);
    if (!canonicalTarget || !contained(canonicalRoot, canonicalTarget)) {
      sendJson(response, 404, { error: { code: 'NOT_FOUND', message: 'Resource not found' } });
      return;
    }
    target = canonicalTarget;
    if (existsSync(target) && !path.extname(target)) exists = false;
  }
  if (!exists && !extension && relative !== '') {
    target = path.join(canonicalRoot, 'index.html');
    exists = existsSync(target);
  }
  if (!exists) {
    sendJson(response, 404, { error: { code: 'NOT_FOUND', message: 'Resource not found' } });
    return;
  }
  const canonicalTarget = await realpath(target).catch(() => undefined);
  if (!canonicalTarget || !contained(canonicalRoot, canonicalTarget)) {
    sendJson(response, 404, { error: { code: 'NOT_FOUND', message: 'Resource not found' } });
    return;
  }
  const servedExtension = path.extname(canonicalTarget).toLowerCase();
  const contentType = contentTypes[servedExtension];
  if (!contentType) {
    sendJson(response, 404, { error: { code: 'NOT_FOUND', message: 'Resource not found' } });
    return;
  }
  defensiveHeaders(response);
  response.setHeader('Content-Type', contentType);
  response.statusCode = 200;
  if (request.method === 'HEAD') response.end();
  else createReadStream(canonicalTarget).pipe(response);
}

async function probeEchoo(port: number): Promise<boolean> {
  return new Promise<boolean>((resolve) => {
    const request = http.request(
      {
        host: DEFAULT_LOOPBACK_ADDRESS,
        port,
        path: '/__echoo/handshake',
        method: 'GET',
        headers: { Host: `${DEFAULT_LOOPBACK_ADDRESS}:${String(port)}` },
      },
      (response) => {
        let body = '';
        response.setEncoding('utf8');
        response.on('data', (chunk: string) => (body += chunk));
        response.on('end', () => {
          try {
            resolve(handshakeSchema.safeParse(JSON.parse(body) as unknown).success);
          } catch {
            resolve(false);
          }
        });
      },
    );
    const timer = setTimeout(() => {
      request.destroy();
      resolve(false);
    }, 500);
    timer.unref();
    request.on('close', () => clearTimeout(timer));
    request.on('error', () => resolve(false));
    request.end();
  }).catch(() => false);
}

async function removeOwnedDiscovery(file: string, runtimeInstanceId: string): Promise<void> {
  try {
    const parsed = discoverySchema.safeParse(JSON.parse(await readFile(file, 'utf8')) as unknown);
    if (parsed.success && parsed.data.runtimeInstanceId === runtimeInstanceId) await unlink(file);
  } catch {
    // A stale, replaced, or already-removed discovery file is not owned by this runtime.
  }
}

export async function startLoopbackServer(
  options: LoopbackServerOptions,
): Promise<RunningLoopbackServer> {
  const bindAddress = options.bindAddress ?? DEFAULT_LOOPBACK_ADDRESS;
  const requestedPort = options.port ?? DEFAULT_LOOPBACK_PORT;
  if (bindAddress !== DEFAULT_LOOPBACK_ADDRESS) {
    throw new ControlPlaneTransportError(
      'CONTROL_PLANE_PROTOCOL_MISMATCH',
      'Echoo Studio may bind only to 127.0.0.1',
      false,
    );
  }
  const stateRoot = path.resolve(options.stateRoot);
  const runtimeRoot = preparePrivateRuntimeRoot(
    options.runtimeRoot ?? `${stateRoot}.runtime`,
    options.runtimeAcl,
  );
  if (existsSync(path.join(stateRoot, 'runtime', DISCOVERY_FILENAME))) {
    throw new ControlPlaneTransportError(
      'CONTROL_PLANE_UNAVAILABLE',
      'A discovery record under EchooDataRoot is rejected',
      false,
    );
  }
  const canonicalWebRoot = await realpath(path.resolve(options.webRoot));
  const runtimeInstanceId = `runtime_${randomUUID().replaceAll('-', '')}`;
  const serviceToken = token();
  const uiSessionId = token();
  const csrfToken = token();
  const now = options.now ?? (() => new Date());
  const sessionExpiresAt = new Date(now().getTime() + UI_SESSION_MILLISECONDS);
  let activePort = requestedPort;
  let initialized: InitializedControlPlane | undefined;
  let shuttingDown = false;

  const server = http.createServer((request, response) => {
    let diagnosticOperation: LoopbackOperation | undefined;
    let diagnosticRequestId = 'unknown';
    let diagnosticWritten = false;
    const diagnose = (error: unknown) => {
      if (!diagnosticOperation || diagnosticWritten || error instanceof ApplicationError) return;
      diagnosticWritten = true;
      try {
        process.stderr.write(
          operationDiagnostic({
            timestamp: now().toISOString(),
            operation: diagnosticOperation,
            requestId: diagnosticRequestId,
            error,
            repositoryRoot: diagnosticRepositoryRoot,
          }),
        );
      } catch {
        /* Diagnostics cannot change the generic failure response. */
      }
    };
    void (async () => {
      const expectedHost = `${bindAddress}:${String(activePort)}`;
      if (request.headers.host !== expectedHost) {
        sendJson(response, 421, { error: { code: 'HOST_REJECTED', message: 'Host rejected' } });
        return;
      }
      const rawUrl = request.url ?? '/';
      if (rawUrl === '/__echoo/handshake') {
        if (request.method !== 'GET' || !initialized || shuttingDown) {
          sendJson(response, 503, { error: { code: 'NOT_READY', message: 'Not ready' } });
          return;
        }
        sendJson(response, 200, {
          protocolVersion: LOOPBACK_PROTOCOL_VERSION,
          runtimeInstanceId,
          readiness: 'ready',
        });
        return;
      }
      if (rawUrl === '/__echoo/ui/session') {
        if (request.method !== 'GET' || !initialized || shuttingDown) {
          sendJson(response, 503, { error: { code: 'NOT_READY', message: 'Not ready' } });
          return;
        }
        response.setHeader(
          'Set-Cookie',
          `echoo_ui_session=${uiSessionId}; Path=/; HttpOnly; SameSite=Strict`,
        );
        sendJson(response, 200, {
          contractVersion: 1,
          csrfToken,
          expiresAt: sessionExpiresAt.toISOString(),
        });
        return;
      }
      if (rawUrl.startsWith('/__echoo/ui/references/')) {
        if (request.method !== 'GET' || !initialized || shuttingDown) {
          sendJson(response, 404, { error: { code: 'NOT_FOUND', message: 'Not found' } });
          return;
        }
        const suppliedSession = cookieValue(request, 'echoo_ui_session');
        if (
          !suppliedSession ||
          !tokenEqual(suppliedSession, uiSessionId) ||
          now().getTime() >= sessionExpiresAt.getTime()
        ) {
          sendJson(response, 401, {
            error: { code: 'CONTROL_PLANE_UNAUTHORIZED', message: 'Unauthorized' },
          });
          return;
        }
        let referenceId: string;
        try {
          referenceId = decodeURIComponent(rawUrl.slice('/__echoo/ui/references/'.length));
        } catch {
          sendJson(response, 404, { error: { code: 'NOT_FOUND', message: 'Not found' } });
          return;
        }
        const image = await initialized.services.studioReferenceImage(referenceId, {
          correlationId: `corr_${randomUUID().replaceAll('-', '')}`,
        });
        if (!image) {
          sendJson(response, 404, { error: { code: 'NOT_FOUND', message: 'Not found' } });
          return;
        }
        defensiveHeaders(response);
        response.statusCode = 200;
        response.setHeader('Content-Type', image.mimeType);
        response.setHeader('Content-Length', String(image.bytes.byteLength));
        response.end(Buffer.from(image.bytes));
        return;
      }
      if (/^\/api\/studio\/content-items\/[^/]+\/preview-audio-chunks(?:\?|$)/u.test(rawUrl)) {
        if (
          request.method !== 'GET' ||
          !initialized ||
          shuttingDown ||
          !initialized.media?.previewAudioChunk
        ) {
          sendJson(response, 404, { error: { code: 'NOT_FOUND' } });
          return;
        }
        const suppliedSession = cookieValue(request, 'echoo_ui_session');
        if (
          request.headers.authorization !== undefined ||
          !suppliedSession ||
          !tokenEqual(suppliedSession, uiSessionId) ||
          now().getTime() >= sessionExpiresAt.getTime()
        ) {
          sendJson(response, 401, { error: { code: 'CONTROL_PLANE_UNAUTHORIZED' } });
          return;
        }
        const origin = `http://${expectedHost}`;
        // Same-origin GET does not carry Origin. The existing no-referrer policy also suppresses
        // Referer; require browser Fetch Metadata plus the session's CSRF value in that case.
        if (
          (request.headers.origin !== origin &&
            !(
              request.headers.origin === undefined &&
              request.headers['sec-fetch-site'] === 'same-origin'
            )) ||
          typeof request.headers['x-echoo-csrf'] !== 'string' ||
          !tokenEqual(request.headers['x-echoo-csrf'], csrfToken)
        ) {
          sendJson(response, 403, { error: { code: 'LOCAL_ACTION_UNAUTHORIZED' } });
          return;
        }
        const controller = new AbortController();
        const abort = () => controller.abort();
        response.once('close', abort);
        try {
          const url = new URL(rawUrl, origin);
          const contentItemId = decodeURIComponent(url.pathname.split('/')[4] ?? '');
          const allowed = new Set(['sourceId', 'chunkIndex', 'chunkDurationSec']);
          if (
            [...url.searchParams.keys()].some(
              (k) => !allowed.has(k) || url.searchParams.getAll(k).length !== 1,
            )
          )
            throw new Error('INVALID_INPUT');
          const index = url.searchParams.get('chunkIndex');
          if (index === null || !/^(0|[1-9][0-9]{0,3})$/u.test(index))
            throw new Error('INVALID_INPUT');
          const bytes = await initialized.media.previewAudioChunk(
            {
              contentItemId,
              sourceId: url.searchParams.get('sourceId'),
              chunkIndex: Number(index),
              ...(url.searchParams.has('chunkDurationSec')
                ? { chunkDurationSec: Number(url.searchParams.get('chunkDurationSec')) }
                : {}),
            },
            controller.signal,
          );
          if (!controller.signal.aborted) {
            defensiveHeaders(response);
            response.writeHead(200, {
              'Content-Type': 'audio/wav',
              'Content-Length': bytes.byteLength,
              'Cache-Control': 'no-store',
            });
            response.end(bytes);
          }
        } catch (error) {
          if (!controller.signal.aborted) {
            const code =
              error &&
              typeof error === 'object' &&
              'code' in error &&
              typeof error.code === 'string'
                ? error.code
                : error instanceof Error && error.message === 'INVALID_INPUT'
                  ? 'INVALID_INPUT'
                  : 'PREVIEW_AUDIO_FAILED';
            sendJson(response, code === 'NOT_FOUND' ? 404 : code === 'INVALID_INPUT' ? 400 : 409, {
              error: {
                code:
                  code === 'NOT_FOUND'
                    ? 'NOT_FOUND'
                    : code === 'INVALID_INPUT'
                      ? 'INVALID_INPUT'
                      : 'PREVIEW_AUDIO_UNAVAILABLE',
              },
            });
          }
        } finally {
          response.removeListener('close', abort);
        }
        return;
      }
      if (rawUrl.startsWith('/__echoo/ui/preview-strips/')) {
        if (request.method !== 'GET' || !initialized || shuttingDown) {
          sendJson(response, 404, { error: { code: 'NOT_FOUND' } });
          return;
        }
        const suppliedSession = cookieValue(request, 'echoo_ui_session');
        if (
          request.headers.authorization !== undefined ||
          !suppliedSession ||
          !tokenEqual(suppliedSession, uiSessionId) ||
          now().getTime() >= sessionExpiresAt.getTime()
        ) {
          sendJson(response, 401, { error: { code: 'CONTROL_PLANE_UNAUTHORIZED' } });
          return;
        }
        const name = rawUrl.slice('/__echoo/ui/preview-strips/'.length);
        if (!/^[0-9a-f]{64}-[0-9a-f]{16,64}-\d{1,2}\.jpg$/u.test(name)) {
          sendJson(response, 404, { error: { code: 'NOT_FOUND' } });
          return;
        }
        const bytes = await initialized.media?.previewStripImage?.(name);
        if (!bytes) {
          sendJson(response, 404, { error: { code: 'NOT_FOUND' } });
          return;
        }
        response.writeHead(200, {
          'Content-Type': 'image/jpeg',
          'Content-Length': bytes.byteLength,
          'Cache-Control': 'private, max-age=31536000, immutable',
          'X-Content-Type-Options': 'nosniff',
        });
        response.end(bytes);
        return;
      }
      if (rawUrl.startsWith('/__echoo/ui/assets/')) {
        if (
          (request.method !== 'GET' && request.method !== 'HEAD') ||
          !initialized ||
          shuttingDown
        ) {
          sendJson(response, 404, { error: { code: 'NOT_FOUND', message: 'Not found' } });
          return;
        }
        const suppliedSession = cookieValue(request, 'echoo_ui_session');
        if (
          !suppliedSession ||
          !tokenEqual(suppliedSession, uiSessionId) ||
          now().getTime() >= sessionExpiresAt.getTime()
        ) {
          sendJson(response, 401, {
            error: { code: 'CONTROL_PLANE_UNAUTHORIZED', message: 'Unauthorized' },
          });
          return;
        }
        let assetId: string;
        try {
          assetId = decodeURIComponent(rawUrl.slice('/__echoo/ui/assets/'.length));
        } catch {
          sendJson(response, 404, { error: { code: 'NOT_FOUND', message: 'Not found' } });
          return;
        }
        // An id, never a path: separators, dots and anything outside the id grammar are refused
        // before any lookup, so no traversal form reaches the asset store.
        if (
          !/^[A-Za-z0-9_-]{1,128}$/u.test(assetId) ||
          !initialized.services.studioManagedAssetOpen
        ) {
          sendJson(response, 404, { error: { code: 'NOT_FOUND', message: 'Not found' } });
          return;
        }
        const opened = await initialized.services.studioManagedAssetOpen(assetId, {
          correlationId: `corr_${randomUUID().replaceAll('-', '')}`,
        });
        if (opened.status !== 'ok') {
          const code = opened.status === 'unavailable' ? 'MEDIA_ASSET_UNAVAILABLE' : 'NOT_FOUND';
          sendJson(response, 404, { error: { code, message: 'Not found' } });
          return;
        }
        sendManagedAsset(request, response, opened.delivery);
        return;
      }
      if (
        rawUrl === '/__echoo/api/v1/kocReferencesUpload' ||
        rawUrl === '/__echoo/api/v1/studioCharacterUpload' ||
        rawUrl === '/__echoo/api/v1/studioProjectLibraryUploadBinary'
      ) {
        const requestId =
          typeof request.headers['x-echoo-request-id'] === 'string'
            ? request.headers['x-echoo-request-id']
            : 'unknown';
        if (request.method !== 'POST' || !initialized || shuttingDown) {
          sendJson(
            response,
            405,
            safeFailure(requestId, 'METHOD_NOT_ALLOWED', 'Method not allowed'),
          );
          return;
        }
        const suppliedSession = cookieValue(request, 'echoo_ui_session');
        if (
          !suppliedSession ||
          !tokenEqual(suppliedSession, uiSessionId) ||
          now().getTime() >= sessionExpiresAt.getTime()
        ) {
          sendJson(
            response,
            401,
            safeFailure(requestId, 'CONTROL_PLANE_UNAUTHORIZED', 'Unauthorized'),
          );
          return;
        }
        if (request.headers.origin !== `http://${expectedHost}`) {
          sendJson(response, 403, safeFailure(requestId, 'ORIGIN_REJECTED', 'Origin rejected'));
          return;
        }
        const suppliedCsrf = request.headers['x-echoo-csrf'];
        if (typeof suppliedCsrf !== 'string' || !tokenEqual(suppliedCsrf, csrfToken)) {
          sendJson(response, 403, safeFailure(requestId, 'CSRF_REJECTED', 'CSRF rejected'));
          return;
        }
        const projectLibraryLimit =
          rawUrl === '/__echoo/api/v1/studioProjectLibraryUploadBinary' &&
          (request.headers['content-type'] === 'video/mp4' ||
            request.headers['content-type'] === 'video/webm')
            ? MAX_PROJECT_LIBRARY_VIDEO_IMPORT_BYTES
            : MAX_PROJECT_LIBRARY_IMAGE_IMPORT_BYTES;
        const uploadLimit =
          rawUrl === '/__echoo/api/v1/studioProjectLibraryUploadBinary'
            ? projectLibraryLimit
            : MAX_REFERENCE_UPLOAD_BYTES;
        const declared = declaredContentLength(request);
        if (declared !== undefined && declared > uploadLimit) {
          response.setHeader('Connection', 'close');
          request.pause();
          await discardRefusedBody(request);
          sendJson(
            response,
            413,
            safeFailure(requestId, 'REQUEST_TOO_LARGE', 'Reference is too large'),
          );
          return;
        }
        const decodedHeader = (name: string): string | undefined => {
          const value = request.headers[name];
          if (typeof value !== 'string') return undefined;
          try {
            return decodeURIComponent(value);
          } catch {
            return undefined;
          }
        };
        let bytes: Buffer;
        try {
          bytes = await readBoundedBody(request, uploadLimit);
        } catch (error) {
          if (error instanceof RequestTooLargeError) {
            response.setHeader('Connection', 'close');
            await discardRefusedBody(request);
            sendJson(
              response,
              413,
              safeFailure(requestId, 'REQUEST_TOO_LARGE', 'Reference is too large'),
            );
            return;
          }
          sendJson(response, 400, safeFailure(requestId, 'INVALID_INPUT', 'Invalid upload body'));
          return;
        }
        try {
          const common = {
            projectId: decodedHeader('x-echoo-project-id'),
            mimeType: request.headers['content-type'],
            bytesBase64: bytes.toString('base64'),
          };
          const requestContext = { correlationId: requestId, origin: 'studio' as const };
          const data =
            rawUrl === '/__echoo/api/v1/studioCharacterUpload'
              ? await initialized.services.studioCharactersCreate(
                  {
                    ...common,
                    name: decodedHeader('x-echoo-name'),
                    invariantTraits: decodedHeader('x-echoo-invariant-traits'),
                  },
                  requestContext,
                )
              : rawUrl === '/__echoo/api/v1/studioProjectLibraryUploadBinary'
                ? await initialized.services.studioProjectLibraryUpload(
                    {
                      ...common,
                      label: decodedHeader('x-echoo-label'),
                      kind: decodedHeader('x-echoo-kind'),
                    },
                    requestContext,
                  )
                : await initialized.services.kocReferencesCreate(
                    {
                      ...common,
                      profileId: decodedHeader('x-echoo-profile-id'),
                      label: decodedHeader('x-echoo-reference-label'),
                      kind: decodedHeader('x-echoo-reference-kind') ?? 'product',
                      notes: decodedHeader('x-echoo-reference-notes') ?? '',
                      orchestratorVisibility:
                        decodedHeader('x-echoo-reference-visibility') ?? 'private',
                    },
                    requestContext,
                  );
          sendJson(response, 200, { contractVersion: 1, requestId, ok: true, data });
        } catch (error) {
          if (error instanceof ApplicationError) {
            sendJson(
              response,
              400,
              safeFailure(requestId, error.code, error.publicMessage, error.retryable),
            );
          } else {
            sendJson(
              response,
              500,
              safeFailure(requestId, 'REQUEST_REJECTED', 'The control plane rejected the upload'),
            );
          }
        }
        return;
      }
      if (rawUrl.startsWith('/__echoo/ui/ai-qc/')) {
        const session = cookieValue(request, 'echoo_ui_session');
        if (request.method !== 'GET' || !initialized?.aiQc || shuttingDown) {
          sendJson(response, 404, { error: { code: 'NOT_FOUND' } });
          return;
        }
        if (
          request.headers.authorization !== undefined ||
          !session ||
          !tokenEqual(session, uiSessionId) ||
          now().getTime() >= sessionExpiresAt.getTime()
        ) {
          sendJson(response, 401, { error: { code: 'CONTROL_PLANE_UNAUTHORIZED' } });
          return;
        }
        const match =
          /^\/__echoo\/ui\/ai-qc\/(aiqc_[a-f0-9]{32})\/(f(?:[1-9]|10)\.(?:jpg|png))$/u.exec(rawUrl);
        const bytes =
          match?.[1] && match[2]
            ? await initialized.aiQc.frame(match[1], match[2]).catch(() => null)
            : null;
        if (!bytes) {
          sendJson(response, 404, { error: { code: 'NOT_FOUND' } });
          return;
        }
        response.writeHead(200, {
          'Content-Type': rawUrl.endsWith('.jpg') ? 'image/jpeg' : 'image/png',
          'Content-Length': bytes.byteLength,
          'Cache-Control': 'private, max-age=31536000, immutable',
          'X-Content-Type-Options': 'nosniff',
        });
        response.end(bytes);
        return;
      }
      if (rawUrl.startsWith('/__echoo/local/v1/ai-cut/')) {
        if (request.method !== 'POST' || !initialized?.aiCut || shuttingDown) {
          sendJson(response, 405, { error: { code: 'METHOD_NOT_ALLOWED' } });
          return;
        }
        const session = cookieValue(request, 'echoo_ui_session');
        if (
          request.headers.authorization !== undefined ||
          !session ||
          !tokenEqual(session, uiSessionId) ||
          now().getTime() >= sessionExpiresAt.getTime() ||
          request.headers.origin !== `http://${expectedHost}` ||
          typeof request.headers['x-echoo-csrf'] !== 'string' ||
          !tokenEqual(request.headers['x-echoo-csrf'], csrfToken)
        ) {
          sendJson(
            response,
            403,
            safeFailure('unknown', 'LOCAL_ACTION_UNAUTHORIZED', 'Local action rejected'),
          );
          return;
        }
        try {
          const input = await requestBody(request),
            operation = rawUrl.slice('/__echoo/local/v1/ai-cut/'.length),
            actions = initialized.aiCut;
          const data =
            operation === 'request'
              ? await actions.request(input)
              : operation === 'list'
                ? await actions.list(input)
                : operation === 'cancel'
                  ? await actions.cancel(input)
                  : operation === 'resume'
                    ? await actions.resume(input)
                    : operation === 'review'
                      ? await actions.review(input)
                      : (() => {
                          throw new Error('INVALID_INPUT');
                        })();
          sendJson(response, 200, { contractVersion: 1, ok: true, data });
        } catch {
          sendJson(
            response,
            400,
            safeFailure(
              'unknown',
              'AI_CUT_REQUEST_REJECTED',
              'Không thực hiện được yêu cầu chọn điểm cắt; tải lại đề xuất và kiểm tra dữ liệu hiện tại',
            ),
          );
        }
        return;
      }
      if (rawUrl.startsWith('/__echoo/local/v1/ai-qc/')) {
        if (request.method !== 'POST' || !initialized || shuttingDown) {
          sendJson(response, 405, { error: { code: 'METHOD_NOT_ALLOWED' } });
          return;
        }
        const session = cookieValue(request, 'echoo_ui_session');
        if (
          request.headers.authorization !== undefined ||
          !initialized.aiQc ||
          !session ||
          !tokenEqual(session, uiSessionId) ||
          now().getTime() >= sessionExpiresAt.getTime() ||
          request.headers.origin !== `http://${expectedHost}` ||
          typeof request.headers['x-echoo-csrf'] !== 'string' ||
          !tokenEqual(request.headers['x-echoo-csrf'], csrfToken)
        ) {
          sendJson(
            response,
            403,
            safeFailure('unknown', 'LOCAL_ACTION_UNAUTHORIZED', 'Local action rejected'),
          );
          return;
        }
        try {
          const input = await requestBody(request);
          const operation = rawUrl.slice('/__echoo/local/v1/ai-qc/'.length);
          const actions = initialized.aiQc;
          const data =
            operation === 'request'
              ? await actions.request(input)
              : operation === 'latest'
                ? await actions.latest(input)
                : operation === 'get'
                  ? await actions.get(input)
                  : operation === 'cancel'
                    ? await actions.cancel(input)
                    : operation === 'decide'
                      ? await actions.decide(input)
                      : (() => {
                          throw new Error('INVALID_INPUT');
                        })();
          sendJson(response, 200, { contractVersion: 1, ok: true, data });
        } catch {
          sendJson(
            response,
            400,
            safeFailure('unknown', 'AI_QC_REQUEST_REJECTED', 'AI QC request rejected'),
          );
        }
        return;
      }
      if (rawUrl.startsWith('/__echoo/local/v1/production/')) {
        if (request.method !== 'POST' || !initialized || shuttingDown) {
          sendJson(
            response,
            initialized ? 405 : 503,
            safeFailure('unknown', 'NOT_READY', 'Production action unavailable'),
          );
          return;
        }
        const session = cookieValue(request, 'echoo_ui_session');
        if (
          request.headers.authorization !== undefined ||
          !session ||
          !tokenEqual(session, uiSessionId) ||
          now().getTime() >= sessionExpiresAt.getTime() ||
          request.headers.origin !== `http://${expectedHost}` ||
          typeof request.headers['x-echoo-csrf'] !== 'string' ||
          !tokenEqual(request.headers['x-echoo-csrf'], csrfToken)
        ) {
          sendJson(
            response,
            403,
            safeFailure('unknown', 'LOCAL_ACTION_UNAUTHORIZED', 'Local action rejected'),
          );
          return;
        }
        if (!initialized.production) {
          sendJson(
            response,
            503,
            safeFailure(
              'unknown',
              'PRODUCTION_SCHEMA_UNAVAILABLE',
              'Production action unavailable',
            ),
          );
          return;
        }
        const operation = rawUrl.slice('/__echoo/local/v1/'.length) as ProductionBrowserOperation;
        if (!productionBrowserOperations.includes(operation)) {
          sendJson(response, 400, safeFailure('unknown', 'INVALID_INPUT', 'Invalid action'));
          return;
        }
        let input: unknown;
        try {
          input = await requestBody(request);
        } catch {
          sendJson(response, 400, safeFailure('unknown', 'INVALID_INPUT', 'Invalid request input'));
          return;
        }
        try {
          const data = await initialized.production(operation, input);
          sendJson(response, 200, { contractVersion: 1, ok: true, data });
        } catch (error) {
          const code =
            error &&
            typeof error === 'object' &&
            'code' in error &&
            typeof error.code === 'string' &&
            /^PRODUCTION_[A-Z_]+$/u.test(error.code)
              ? error.code
              : null;
          if (code) {
            const message =
              code === 'PRODUCTION_SCRIPT_SCHEMA_INVALID' && error instanceof Error
                ? error.message
                : 'Production action refused';
            sendJson(response, 400, safeFailure('unknown', code, message));
          } else {
            try {
              process.stderr.write(
                operationDiagnostic({
                  timestamp: now().toISOString(),
                  operation,
                  requestId: randomUUID(),
                  error,
                  repositoryRoot: diagnosticRepositoryRoot,
                }),
              );
            } catch {
              /* Diagnostics cannot change the generic failure response. */
            }
            sendJson(
              response,
              500,
              safeFailure('unknown', 'INTERNAL_ERROR', 'Production action failed'),
            );
          }
        }
        return;
      }
      if (rawUrl.startsWith('/__echoo/local/v1/prompt-assist/')) {
        if (request.method !== 'POST' || !initialized || shuttingDown) {
          sendJson(response, initialized ? 405 : 503, {
            error: {
              code: initialized ? 'METHOD_NOT_ALLOWED' : 'NOT_READY',
              message: 'Request refused',
            },
          });
          return;
        }
        // Settings include private local paths and therefore have no bearer/service-principal path.
        if (request.headers.authorization !== undefined || !initialized.promptAssist) {
          sendJson(
            response,
            403,
            safeFailure('unknown', 'LOCAL_ACTION_PRINCIPAL_REJECTED', 'Local action rejected'),
          );
          return;
        }
        const suppliedSession = cookieValue(request, 'echoo_ui_session');
        if (
          !suppliedSession ||
          !tokenEqual(suppliedSession, uiSessionId) ||
          now().getTime() >= sessionExpiresAt.getTime() ||
          request.headers.origin !== `http://${expectedHost}` ||
          typeof request.headers['x-echoo-csrf'] !== 'string' ||
          !tokenEqual(request.headers['x-echoo-csrf'], csrfToken)
        ) {
          sendJson(
            response,
            403,
            safeFailure('unknown', 'LOCAL_ACTION_UNAUTHORIZED', 'Local action rejected'),
          );
          return;
        }
        let input: unknown;
        try {
          input = await requestBody(request);
        } catch {
          sendJson(response, 400, safeFailure('unknown', 'INVALID_INPUT', 'Invalid request input'));
          return;
        }
        const operation = rawUrl.slice('/__echoo/local/v1/prompt-assist/'.length).split('?', 1)[0];
        try {
          const actions = initialized.promptAssist;
          const data =
            operation === 'latest'
              ? actions.latest(input)
              : operation === 'request'
                ? actions.request(input)
                : operation === 'get'
                  ? actions.get(input)
                  : operation === 'cancel'
                    ? actions.cancel(input)
                    : operation === 'settings-get'
                      ? actions.settingsGet()
                      : operation === 'settings-set'
                        ? actions.settingsSet(input)
                        : operation === 'preset-get'
                          ? actions.presetGet(input)
                          : operation === 'repair' && actions.repair
                            ? await actions.repair(input)
                            : operation === 'append-lesson' && actions.appendLesson
                              ? actions.appendLesson(input)
                              : operation === 'batch' && actions.batch
                                ? actions.batch(input)
                                : (() => {
                                    throw new Error('INVALID_INPUT');
                                  })();
          sendJson(response, 200, { contractVersion: 1, ok: true, data });
        } catch (error) {
          const code =
            error && typeof error === 'object' && 'code' in error && typeof error.code === 'string'
              ? error.code
              : error instanceof Error && error.message === 'INVALID_INPUT'
                ? 'INVALID_INPUT'
                : 'REQUEST_REJECTED';
          sendJson(
            response,
            code === 'REQUEST_REJECTED' ? 500 : 400,
            safeFailure('unknown', code, 'System settings action refused'),
          );
        }
        return;
      }
      if (rawUrl.startsWith('/__echoo/local/v1/system-settings/')) {
        if (request.method !== 'POST' || !initialized || shuttingDown) {
          sendJson(response, initialized ? 405 : 503, {
            error: {
              code: initialized ? 'METHOD_NOT_ALLOWED' : 'NOT_READY',
              message: 'Request refused',
            },
          });
          return;
        }
        // Settings include private local paths and therefore have no bearer/service-principal path.
        if (request.headers.authorization !== undefined || !initialized.systemSettings) {
          sendJson(
            response,
            403,
            safeFailure('unknown', 'LOCAL_ACTION_PRINCIPAL_REJECTED', 'Local action rejected'),
          );
          return;
        }
        const suppliedSession = cookieValue(request, 'echoo_ui_session');
        if (
          !suppliedSession ||
          !tokenEqual(suppliedSession, uiSessionId) ||
          now().getTime() >= sessionExpiresAt.getTime() ||
          request.headers.origin !== `http://${expectedHost}` ||
          typeof request.headers['x-echoo-csrf'] !== 'string' ||
          !tokenEqual(request.headers['x-echoo-csrf'], csrfToken)
        ) {
          sendJson(
            response,
            403,
            safeFailure('unknown', 'LOCAL_ACTION_UNAUTHORIZED', 'Local action rejected'),
          );
          return;
        }
        let input: unknown;
        try {
          input = await requestBody(request);
        } catch {
          sendJson(response, 400, safeFailure('unknown', 'INVALID_INPUT', 'Invalid request input'));
          return;
        }
        const operation = rawUrl
          .slice('/__echoo/local/v1/system-settings/'.length)
          .split('?', 1)[0];
        try {
          const data =
            operation === 'get'
              ? initialized.systemSettings.get()
              : operation === 'set'
                ? initialized.systemSettings.set(input)
                : operation === 'pick-folder'
                  ? await initialized.systemSettings.pickFolder()
                  : operation === 'media-tooling-set' && initialized.systemSettings.setMediaTooling
                    ? initialized.systemSettings.setMediaTooling(input)
                    : (() => {
                        throw new Error('INVALID_INPUT');
                      })();
          sendJson(response, 200, { contractVersion: 1, ok: true, data });
        } catch (error) {
          const code =
            error && typeof error === 'object' && 'code' in error && typeof error.code === 'string'
              ? error.code
              : error instanceof Error && error.message === 'INVALID_INPUT'
                ? 'INVALID_INPUT'
                : 'REQUEST_REJECTED';
          sendJson(
            response,
            code === 'REQUEST_REJECTED' ? 500 : 400,
            safeFailure('unknown', code, 'System settings action refused'),
          );
        }
        return;
      }
      if (rawUrl.startsWith('/__echoo/local/v1/render/')) {
        if (request.method !== 'POST' || !initialized || shuttingDown) {
          sendJson(
            response,
            initialized ? 405 : 503,
            safeFailure('unknown', 'NOT_READY', 'Request refused'),
          );
          return;
        }
        if (request.headers.authorization !== undefined || !initialized.render) {
          sendJson(
            response,
            403,
            safeFailure('unknown', 'LOCAL_ACTION_PRINCIPAL_REJECTED', 'Local action rejected'),
          );
          return;
        }
        const session = cookieValue(request, 'echoo_ui_session');
        if (
          !session ||
          !tokenEqual(session, uiSessionId) ||
          now().getTime() >= sessionExpiresAt.getTime() ||
          request.headers.origin !== `http://${expectedHost}` ||
          typeof request.headers['x-echoo-csrf'] !== 'string' ||
          !tokenEqual(request.headers['x-echoo-csrf'], csrfToken)
        ) {
          sendJson(
            response,
            403,
            safeFailure('unknown', 'LOCAL_ACTION_UNAUTHORIZED', 'Local action rejected'),
          );
          return;
        }
        try {
          const operation = rawUrl.slice('/__echoo/local/v1/render/'.length);
          if (
            !renderBrowserOperations.includes(operation as (typeof renderBrowserOperations)[number])
          ) {
            sendJson(response, 400, safeFailure('unknown', 'INVALID_INPUT', 'Invalid action'));
            return;
          }
          const input = await requestBody(request);
          const data =
            await initialized.render[operation as (typeof renderBrowserOperations)[number]](input);
          sendJson(response, 200, { contractVersion: 1, ok: true, data });
        } catch (error) {
          const code =
            error &&
            typeof error === 'object' &&
            'code' in error &&
            typeof error.code === 'string' &&
            /^[A-Za-z][A-Za-z0-9_]{0,79}$/u.test(error.code) &&
            !error.code.startsWith('ERR_')
              ? error.code
              : 'INVALID_INPUT';
          const refusal = safeFailure('unknown', code, 'Render action refused');
          if (error instanceof StudioRenderError) {
            const details = renderBlockerSchema.array().safeParse(error.details);
            if (details.success)
              refusal.error = {
                code,
                message: 'Render action refused',
                retryable: false,
                details: details.data,
                affectedIds: error.affectedIds,
              };
          }
          sendJson(response, 400, refusal);
        }
        return;
      }
      if (rawUrl.startsWith('/api/studio/content-items/')) {
        if (request.method !== 'POST' || !initialized || shuttingDown) {
          sendJson(
            response,
            initialized ? 405 : 503,
            safeFailure('unknown', 'NOT_READY', 'Import unavailable'),
          );
          return;
        }
        const session = cookieValue(request, 'echoo_ui_session');
        if (
          request.headers.authorization !== undefined ||
          !initialized.imports ||
          !session ||
          !tokenEqual(session, uiSessionId) ||
          now().getTime() >= sessionExpiresAt.getTime() ||
          request.headers.origin !== `http://${expectedHost}` ||
          typeof request.headers['x-echoo-csrf'] !== 'string' ||
          !tokenEqual(request.headers['x-echoo-csrf'], csrfToken)
        ) {
          sendJson(
            response,
            403,
            safeFailure('unknown', 'LOCAL_ACTION_UNAUTHORIZED', 'Import rejected'),
          );
          return;
        }
        const route =
          /^\/api\/studio\/content-items\/([A-Za-z0-9_-]{1,128})\/imported-media(?:\/([A-Za-z0-9_-]{1,128})\/(archive|restore))?$/u.exec(
            rawUrl,
          );
        if (!route?.[1]) {
          sendJson(response, 404, safeFailure('unknown', 'NOT_FOUND', 'Import route missing'));
          return;
        }
        try {
          const projectId = request.headers['x-echoo-project-id'];
          if (typeof projectId !== 'string')
            throw Object.assign(new Error('Scope required'), { code: 'EDITOR_SCOPE_MISMATCH' });
          let data: unknown;
          if (route[2]) {
            const input = (await requestBody(request)) as {
              commandId?: unknown;
              expectedRevision?: unknown;
            };
            if (typeof input.commandId !== 'string' || typeof input.expectedRevision !== 'number')
              throw Object.assign(new Error('Invalid input'), { code: 'EDITOR_IMPORT_INVALID' });
            data = initialized.imports.archive({
              principal: 'local_browser',
              projectId,
              contentId: route[1],
              sourceId: route[2],
              commandId: input.commandId,
              expectedRevision: input.expectedRevision,
              restore: route[3] === 'restore',
            });
          } else {
            const filename = request.headers['x-echoo-filename'],
              commandId = request.headers['x-echoo-command-id'];
            if (typeof filename !== 'string' || typeof commandId !== 'string')
              throw Object.assign(new Error('Invalid input'), { code: 'EDITOR_IMPORT_INVALID' });
            const sizeHeader = request.headers['x-echoo-byte-size'],
              sha = request.headers['x-echoo-sha256'];
            data = await initialized.imports.importMedia(
              {
                principal: 'local_browser',
                projectId,
                contentId: route[1],
                commandId,
                originalBasename: decodeURIComponent(filename),
                declaredMimeType: request.headers['content-type'],
                ...(sha === undefined ? {} : { sha256: sha }),
                ...(sizeHeader === undefined ? {} : { byteSize: Number(sizeHeader) }),
              },
              request.iterator({ destroyOnReturn: false }) as AsyncIterable<Uint8Array>,
            );
          }
          sendJson(response, 200, { contractVersion: 1, ok: true, data });
        } catch (error) {
          const code =
            error &&
            typeof error === 'object' &&
            'code' in error &&
            typeof error.code === 'string' &&
            /^EDITOR_[A-Z_]+$/u.test(error.code)
              ? error.code
              : 'EDITOR_IMPORT_INVALID';
          if (!request.readableEnded) {
            response.setHeader('Connection', 'close');
            await discardRefusedBody(request);
          }
          sendJson(
            response,
            code === 'EDITOR_COMMAND_ID_REUSED' ||
              code === 'EDITOR_REVISION_CONFLICT' ||
              code === 'EDITOR_IMPORT_BUSY'
              ? 409
              : code === 'EDITOR_SCOPE_MISMATCH'
                ? 403
                : code === 'EDITOR_IMPORT_SIZE_EXCEEDED'
                  ? 413
                  : 400,
            safeFailure('unknown', code, 'Import action refused'),
          );
        }
        return;
      }
      if (rawUrl.startsWith('/__echoo/local/v1/media/')) {
        if (request.method !== 'POST' || !initialized || shuttingDown) {
          sendJson(response, initialized ? 405 : 503, {
            error: {
              code: initialized ? 'METHOD_NOT_ALLOWED' : 'NOT_READY',
              message: 'Request refused',
            },
          });
          return;
        }
        // Media tooling touches local executables and media; the service principal never reaches it.
        if (request.headers.authorization !== undefined || !initialized.media) {
          sendJson(
            response,
            403,
            safeFailure('unknown', 'LOCAL_ACTION_PRINCIPAL_REJECTED', 'Local action rejected'),
          );
          return;
        }
        const suppliedSession = cookieValue(request, 'echoo_ui_session');
        if (
          !suppliedSession ||
          !tokenEqual(suppliedSession, uiSessionId) ||
          now().getTime() >= sessionExpiresAt.getTime() ||
          request.headers.origin !== `http://${expectedHost}` ||
          typeof request.headers['x-echoo-csrf'] !== 'string' ||
          !tokenEqual(request.headers['x-echoo-csrf'], csrfToken)
        ) {
          sendJson(
            response,
            403,
            safeFailure('unknown', 'LOCAL_ACTION_UNAUTHORIZED', 'Local action rejected'),
          );
          return;
        }
        let input: unknown;
        try {
          input = await requestBody(request);
        } catch {
          sendJson(response, 400, safeFailure('unknown', 'INVALID_INPUT', 'Invalid request input'));
          return;
        }
        const operation = rawUrl.slice('/__echoo/local/v1/media/'.length).split('?', 1)[0];
        try {
          const data =
            operation === 'status'
              ? await initialized.media.status()
              : operation === 'check'
                ? await initialized.media.check()
                : operation === 'preview-audio-plan' && initialized.media.previewAudioPlan
                  ? await initialized.media.previewAudioPlan(input)
                  : operation === 'preview-strip' && initialized.media.previewStrip
                    ? await initialized.media.previewStrip(input)
                    : operation === 'source-info'
                      ? await initialized.media.sourceInfo(input)
                      : operation === 'register-source' && initialized.media.registerSource
                        ? await initialized.media.registerSource(input)
                        : (() => {
                            throw new Error('INVALID_INPUT');
                          })();
          sendJson(response, 200, { contractVersion: 1, ok: true, data });
        } catch (error) {
          // Codes only: tool output, paths and driver text never cross this boundary.
          const code =
            error &&
            typeof error === 'object' &&
            'code' in error &&
            typeof error.code === 'string' &&
            !error.code.startsWith('ERR_')
              ? error.code
              : error instanceof Error && error.message === 'INVALID_INPUT'
                ? 'INVALID_INPUT'
                : 'REQUEST_REJECTED';
          sendJson(
            response,
            code === 'REQUEST_REJECTED' ? 500 : code === 'NOT_FOUND' ? 404 : 400,
            safeFailure('unknown', code, 'Media action refused'),
          );
        }
        return;
      }
      if (rawUrl.startsWith('/__echoo/local/v1/project-storage/')) {
        if (request.method !== 'POST' || !initialized || shuttingDown) {
          sendJson(response, initialized ? 405 : 503, {
            error: {
              code: initialized ? 'METHOD_NOT_ALLOWED' : 'NOT_READY',
              message: 'Request refused',
            },
          });
          return;
        }
        // A service bearer can never reach paths or local Explorer actions.
        if (request.headers.authorization !== undefined || !initialized.projectStorage) {
          sendJson(
            response,
            403,
            safeFailure('unknown', 'LOCAL_ACTION_PRINCIPAL_REJECTED', 'Local action rejected'),
          );
          return;
        }
        const suppliedSession = cookieValue(request, 'echoo_ui_session');
        if (
          !suppliedSession ||
          !tokenEqual(suppliedSession, uiSessionId) ||
          now().getTime() >= sessionExpiresAt.getTime() ||
          request.headers.origin !== `http://${expectedHost}` ||
          typeof request.headers['x-echoo-csrf'] !== 'string' ||
          !tokenEqual(request.headers['x-echoo-csrf'], csrfToken)
        ) {
          sendJson(
            response,
            403,
            safeFailure('unknown', 'LOCAL_ACTION_UNAUTHORIZED', 'Local action rejected'),
          );
          return;
        }
        let unsafe: unknown;
        try {
          unsafe = await requestBody(request);
        } catch {
          sendJson(response, 400, safeFailure('unknown', 'INVALID_INPUT', 'Invalid request input'));
          return;
        }
        const input =
          unsafe && typeof unsafe === 'object' ? (unsafe as Record<string, unknown>) : {};
        const operation = rawUrl
          .slice('/__echoo/local/v1/project-storage/'.length)
          .split('?', 1)[0];
        try {
          let data: unknown;
          if (
            (operation === 'get' ||
              operation === 'exports' ||
              operation === 'export-existing/preview' ||
              operation === 'suggest-folder') &&
            typeof input.projectId === 'string'
          ) {
            if (operation === 'get') data = initialized.projectStorage.get(input.projectId);
            else if (operation === 'exports')
              data = initialized.projectStorage.exports(input.projectId);
            else if (operation === 'export-existing/preview')
              data = initialized.projectStorage.exportExistingPreview(input.projectId);
            else data = initialized.projectStorage.suggestFolder(input.projectId);
          } else if (operation === 'set') {
            if (
              typeof input.projectId !== 'string' ||
              (input.mediaOutputFolder !== null && typeof input.mediaOutputFolder !== 'string') ||
              typeof input.autoExportGeneratedMedia !== 'boolean' ||
              !Number.isInteger(input.expectedRevision)
            )
              throw new Error('INVALID_INPUT');
            data = initialized.projectStorage.set({
              projectId: input.projectId,
              mediaOutputFolder: input.mediaOutputFolder,
              autoExportGeneratedMedia: input.autoExportGeneratedMedia,
              expectedRevision: input.expectedRevision as number,
            });
          } else if (
            operation === 'export-existing/run' &&
            typeof input.projectId === 'string' &&
            Number.isInteger(input.expectedRevision)
          ) {
            data = initialized.projectStorage.exportExistingRun({
              projectId: input.projectId,
              expectedRevision: input.expectedRevision as number,
            });
          } else if (operation === 'pick-folder' && typeof input.projectId === 'string') {
            data = await initialized.projectStorage.pickFolder(input.projectId);
          } else if (
            (operation === 'retry' || operation === 'open-file' || operation === 'open-folder') &&
            typeof input.exportId === 'string'
          ) {
            if (operation === 'retry') data = initialized.projectStorage.retry(input.exportId);
            else if (operation === 'open-file') {
              await initialized.projectStorage.openFile(input.exportId);
              data = { opened: true };
            } else {
              await initialized.projectStorage.openFolder(input.exportId);
              data = { opened: true };
            }
          } else throw new Error('INVALID_INPUT');
          sendJson(response, 200, { contractVersion: 1, ok: true, data });
        } catch (error) {
          const code =
            error && typeof error === 'object' && 'code' in error && typeof error.code === 'string'
              ? error.code
              : 'REQUEST_REJECTED';
          sendJson(
            response,
            code === 'REQUEST_REJECTED' ? 500 : 400,
            safeFailure('unknown', code, 'Project storage action refused'),
          );
        }
        return;
      }
      if (rawUrl.startsWith(DECISION_ROUTE_PREFIX)) {
        const operation = rawUrl
          .slice(DECISION_ROUTE_PREFIX.length)
          .split('?', 1)[0] as DecisionOperation;
        if (!decisionOperations.includes(operation)) {
          sendJson(response, 404, safeFailure('unknown', 'NOT_FOUND', 'Route not found'));
          return;
        }
        if (request.method !== 'POST') {
          sendJson(
            response,
            405,
            safeFailure('unknown', 'METHOD_NOT_ALLOWED', 'Method not allowed'),
          );
          return;
        }
        if (!initialized || shuttingDown) {
          sendJson(
            response,
            503,
            safeFailure(
              'unknown',
              'CONTROL_PLANE_UNAVAILABLE',
              'Control plane is shutting down',
              true,
            ),
          );
          return;
        }
        // The whole point of this route. A bearer credential is the MCP service principal, and a
        // machine orchestrator may prepare a consequential action but may never confirm one. The
        // refusal happens before the body is read, so no decision payload is even parsed.
        if (request.headers.authorization !== undefined) {
          sendJson(
            response,
            403,
            safeFailure(
              'unknown',
              APPROVAL_PRINCIPAL_REJECTED,
              'A human decision cannot be made with a service credential',
            ),
          );
          return;
        }
        const suppliedSession = cookieValue(request, 'echoo_ui_session');
        if (
          !suppliedSession ||
          !tokenEqual(suppliedSession, uiSessionId) ||
          now().getTime() >= sessionExpiresAt.getTime()
        ) {
          sendJson(
            response,
            401,
            safeFailure('unknown', 'CONTROL_PLANE_UNAUTHORIZED', 'Unauthorized'),
          );
          return;
        }
        // Every decision operation is gated, reads included. There is no second set to keep in
        // sync, so no operation can be added and silently left ungated.
        const expectedDecisionOrigin = `http://${expectedHost}`;
        if (request.headers.origin !== expectedDecisionOrigin) {
          sendJson(response, 403, safeFailure('unknown', 'ORIGIN_REJECTED', 'Origin rejected'));
          return;
        }
        const suppliedDecisionCsrf = request.headers['x-echoo-csrf'];
        if (
          typeof suppliedDecisionCsrf !== 'string' ||
          !tokenEqual(suppliedDecisionCsrf, csrfToken)
        ) {
          sendJson(response, 403, safeFailure('unknown', 'CSRF_REJECTED', 'CSRF rejected'));
          return;
        }
        let unsafeDecisionRequest: unknown;
        try {
          unsafeDecisionRequest = await requestBody(request);
        } catch (error) {
          if (error instanceof RequestTooLargeError) {
            response.setHeader('Connection', 'close');
            await discardRefusedBody(request);
            sendJson(
              response,
              413,
              safeFailure('unknown', 'REQUEST_TOO_LARGE', 'Request body too large'),
            );
            return;
          }
          sendJson(response, 400, safeFailure('unknown', 'INVALID_INPUT', 'Invalid request body'));
          return;
        }
        const parsedDecisionRequest = loopbackRequestSchema.safeParse(unsafeDecisionRequest);
        if (!parsedDecisionRequest.success) {
          sendJson(response, 400, safeFailure('unknown', 'INVALID_INPUT', 'Invalid request'));
          return;
        }
        const parsedDecisionInput = decisionInputSchemas[operation].safeParse(
          parsedDecisionRequest.data.input,
        );
        if (!parsedDecisionInput.success) {
          sendJson(
            response,
            400,
            safeFailure(
              parsedDecisionRequest.data.requestId,
              'INVALID_INPUT',
              'Invalid request input',
            ),
          );
          return;
        }
        try {
          const data = await invokeDecision(
            initialized.decisions,
            operation,
            parsedDecisionInput.data as Record<string, unknown>,
            parsedDecisionRequest.data.requestId,
          );
          sendJson(response, 200, {
            contractVersion: 1,
            requestId: parsedDecisionRequest.data.requestId,
            ok: true,
            data,
          });
        } catch (error) {
          if (error instanceof ApplicationError) {
            sendJson(
              response,
              error.code === 'NOT_FOUND' ? 404 : 400,
              safeFailure(
                parsedDecisionRequest.data.requestId,
                error.code,
                error.publicMessage,
                error.retryable,
              ),
            );
          } else {
            sendJson(
              response,
              500,
              safeFailure(
                parsedDecisionRequest.data.requestId,
                'REQUEST_REJECTED',
                'The control plane rejected the request',
              ),
            );
          }
        }
        return;
      }
      if (rawUrl.startsWith(LIVE_ROUTE_PREFIX)) {
        const operation = rawUrl.slice(LIVE_ROUTE_PREFIX.length).split('?', 1)[0] as LiveOperation;
        if (!liveOperations.includes(operation)) {
          sendJson(response, 404, safeFailure('unknown', 'NOT_FOUND', 'Route not found'));
          return;
        }
        if (request.method !== 'POST') {
          sendJson(
            response,
            405,
            safeFailure('unknown', 'METHOD_NOT_ALLOWED', 'Method not allowed'),
          );
          return;
        }
        if (!initialized || shuttingDown) {
          sendJson(
            response,
            503,
            safeFailure(
              'unknown',
              'CONTROL_PLANE_UNAVAILABLE',
              'Control plane is shutting down',
              true,
            ),
          );
          return;
        }
        // The whole point of this route, and the transport half of D-087. A bearer credential is
        // the MCP service principal; MCP may prepare a consequential action and may never start
        // one. The refusal happens before the body is read, so no live payload is even parsed —
        // and because the execution class is written only by the service behind this route, this
        // is what makes a live job unreachable from MCP rather than merely forbidden there.
        if (request.headers.authorization !== undefined) {
          sendJson(
            response,
            403,
            safeFailure(
              'unknown',
              LIVE_PRINCIPAL_REJECTED,
              'A live generation cannot be started with a service credential',
            ),
          );
          return;
        }
        const suppliedLiveSession = cookieValue(request, 'echoo_ui_session');
        if (
          !suppliedLiveSession ||
          !tokenEqual(suppliedLiveSession, uiSessionId) ||
          now().getTime() >= sessionExpiresAt.getTime()
        ) {
          sendJson(
            response,
            401,
            safeFailure('unknown', 'CONTROL_PLANE_UNAUTHORIZED', 'Unauthorized'),
          );
          return;
        }
        // Every live operation is gated, reads included, for the same reason every decision
        // operation is: there is no second set to keep in sync, so no operation can be added and
        // silently left ungated.
        if (request.headers.origin !== `http://${expectedHost}`) {
          sendJson(response, 403, safeFailure('unknown', 'ORIGIN_REJECTED', 'Origin rejected'));
          return;
        }
        const suppliedLiveCsrf = request.headers['x-echoo-csrf'];
        if (typeof suppliedLiveCsrf !== 'string' || !tokenEqual(suppliedLiveCsrf, csrfToken)) {
          sendJson(response, 403, safeFailure('unknown', 'CSRF_REJECTED', 'CSRF rejected'));
          return;
        }
        let unsafeLiveRequest: unknown;
        try {
          unsafeLiveRequest = await requestBody(request);
        } catch (error) {
          if (error instanceof RequestTooLargeError) {
            response.setHeader('Connection', 'close');
            await discardRefusedBody(request);
            sendJson(
              response,
              413,
              safeFailure('unknown', 'REQUEST_TOO_LARGE', 'Request body too large'),
            );
            return;
          }
          sendJson(response, 400, safeFailure('unknown', 'INVALID_INPUT', 'Invalid request body'));
          return;
        }
        const parsedLiveRequest = loopbackRequestSchema.safeParse(unsafeLiveRequest);
        if (!parsedLiveRequest.success) {
          sendJson(response, 400, safeFailure('unknown', 'INVALID_INPUT', 'Invalid request'));
          return;
        }
        // Refused after the principal is established and before anything is dispatched: a runtime
        // composed without live execution has no object to dispatch to at all.
        if (!initialized.live) {
          sendJson(
            response,
            403,
            safeFailure(
              parsedLiveRequest.data.requestId,
              LIVE_EXECUTION_NOT_ENABLED,
              'This Echoo Studio runtime has no live provider slice',
            ),
          );
          return;
        }
        const parsedLiveInput = liveInputSchemas[operation].safeParse(parsedLiveRequest.data.input);
        if (!parsedLiveInput.success) {
          sendJson(
            response,
            400,
            safeFailure(parsedLiveRequest.data.requestId, 'INVALID_INPUT', 'Invalid request input'),
          );
          return;
        }
        try {
          const data = await invokeLive(
            initialized.live,
            operation,
            parsedLiveInput.data as Record<string, unknown>,
            parsedLiveRequest.data.requestId,
          );
          sendJson(response, 200, {
            contractVersion: 1,
            requestId: parsedLiveRequest.data.requestId,
            ok: true,
            data,
          });
        } catch (error) {
          if (error instanceof ApplicationError) {
            sendJson(
              response,
              error.code === 'NOT_FOUND' ? 404 : 400,
              safeFailure(
                parsedLiveRequest.data.requestId,
                error.code,
                error.publicMessage,
                error.retryable,
              ),
            );
          } else {
            sendJson(
              response,
              500,
              safeFailure(
                parsedLiveRequest.data.requestId,
                'REQUEST_REJECTED',
                'The control plane rejected the request',
              ),
            );
          }
        }
        return;
      }
      if (rawUrl.startsWith('/__echoo/api/v1/')) {
        const operation = rawUrl
          .slice('/__echoo/api/v1/'.length)
          .split('?', 1)[0] as LoopbackOperation;
        if (!loopbackOperations.includes(operation)) {
          sendJson(response, 404, safeFailure('unknown', 'NOT_FOUND', 'Route not found'));
          return;
        }
        diagnosticOperation = operation;
        if (request.method !== 'POST') {
          sendJson(
            response,
            405,
            safeFailure('unknown', 'METHOD_NOT_ALLOWED', 'Method not allowed'),
          );
          return;
        }
        if (!initialized || shuttingDown) {
          sendJson(
            response,
            503,
            safeFailure(
              'unknown',
              'CONTROL_PLANE_UNAVAILABLE',
              'Control plane is shutting down',
              true,
            ),
          );
          return;
        }
        const authorization = request.headers.authorization;
        // All three Prepare operations, Get included, are browser-principal only. A service
        // bearer is refused before the body is read, whatever token it carries.
        if (
          preparationOperations.some((name) => name === operation) &&
          authorization !== undefined
        ) {
          sendJson(
            response,
            403,
            safeFailure(
              'unknown',
              'PREPARATION_PRINCIPAL_REJECTED',
              'Preparation requires the Studio browser principal',
            ),
          );
          return;
        }
        const suppliedServiceToken = authorization?.startsWith('Bearer ')
          ? authorization.slice('Bearer '.length)
          : undefined;
        const servicePrincipal = suppliedServiceToken !== undefined;
        if (servicePrincipal && !tokenEqual(suppliedServiceToken, serviceToken)) {
          sendJson(
            response,
            401,
            safeFailure('unknown', 'CONTROL_PLANE_UNAUTHORIZED', 'Unauthorized'),
          );
          return;
        }
        if (!servicePrincipal) {
          const suppliedSession = cookieValue(request, 'echoo_ui_session');
          if (
            !suppliedSession ||
            !tokenEqual(suppliedSession, uiSessionId) ||
            now().getTime() >= sessionExpiresAt.getTime()
          ) {
            sendJson(
              response,
              401,
              safeFailure('unknown', 'CONTROL_PLANE_UNAUTHORIZED', 'Unauthorized'),
            );
            return;
          }
          if (mutationOperations.has(operation)) {
            const expectedOrigin = `http://${expectedHost}`;
            if (request.headers.origin !== expectedOrigin) {
              sendJson(response, 403, safeFailure('unknown', 'ORIGIN_REJECTED', 'Origin rejected'));
              return;
            }
            const suppliedCsrf = request.headers['x-echoo-csrf'];
            if (typeof suppliedCsrf !== 'string' || !tokenEqual(suppliedCsrf, csrfToken)) {
              sendJson(response, 403, safeFailure('unknown', 'CSRF_REJECTED', 'CSRF rejected'));
              return;
            }
          }
        }
        let unsafeRequest: unknown;
        try {
          unsafeRequest = await requestBody(request);
        } catch (error) {
          if (error instanceof RequestTooLargeError) {
            response.setHeader('Connection', 'close');
            await discardRefusedBody(request);
            sendJson(
              response,
              413,
              safeFailure('unknown', 'REQUEST_TOO_LARGE', 'Request body too large'),
            );
            return;
          }
          sendJson(response, 400, safeFailure('unknown', 'INVALID_INPUT', 'Invalid request body'));
          return;
        }
        const parsedRequest = loopbackRequestSchema.safeParse(unsafeRequest);
        if (!parsedRequest.success) {
          sendJson(response, 400, safeFailure('unknown', 'INVALID_INPUT', 'Invalid request'));
          return;
        }
        diagnosticRequestId = parsedRequest.data.requestId;
        const parsedInput = operationInputSchemas[operation].safeParse(parsedRequest.data.input);
        if (!parsedInput.success) {
          sendJson(
            response,
            400,
            safeFailure(parsedRequest.data.requestId, 'INVALID_INPUT', 'Invalid request input'),
          );
          return;
        }
        try {
          const data = await invoke(
            initialized.services,
            operation,
            parsedInput.data as Record<string, unknown>,
            parsedRequest.data.requestId,
            initialized.preparations ??
              (
                initialized.services as ControlPlaneServices & {
                  preparations?: StudioGenerationPreparationServices;
                }
              ).preparations,
          );
          sendJson(response, 200, {
            contractVersion: 1,
            requestId: parsedRequest.data.requestId,
            ok: true,
            data,
          });
        } catch (error) {
          if (error instanceof PreparationError) {
            // The existing not-found envelope for an unknown/foreign preparation id; every other
            // named stop is a 409 conflict carrying only its code.
            const notFound = error.code === 'PREPARATION_NOT_FOUND';
            sendJson(
              response,
              notFound ? 404 : 409,
              safeFailure(
                parsedRequest.data.requestId,
                notFound ? 'NOT_FOUND' : error.code,
                notFound ? 'The preparation was not found' : error.code,
                false,
              ),
            );
          } else if (error instanceof ApplicationError) {
            sendJson(
              response,
              error.code === 'NOT_FOUND' ? 404 : 400,
              safeFailure(
                parsedRequest.data.requestId,
                error.code,
                error.publicMessage,
                error.retryable,
              ),
            );
          } else {
            diagnose(error);
            sendJson(
              response,
              500,
              safeFailure(
                parsedRequest.data.requestId,
                'REQUEST_REJECTED',
                'The control plane rejected the request',
              ),
            );
          }
        }
        return;
      }
      await serveStatic(request, response, canonicalWebRoot);
    })().catch((error: unknown) => {
      diagnose(error);
      if (!response.headersSent) {
        sendJson(response, 500, {
          error: { code: 'REQUEST_REJECTED', message: 'Request rejected' },
        });
      } else response.destroy();
    });
  });

  try {
    await new Promise<void>((resolve, reject) => {
      const onError = (error: Error): void => reject(error);
      server.once('error', onError);
      server.listen(requestedPort, bindAddress, () => {
        server.off('error', onError);
        resolve();
      });
    });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'EADDRINUSE') {
      const alreadyRunning = requestedPort !== 0 && (await probeEchoo(requestedPort));
      throw new ControlPlaneTransportError(
        alreadyRunning ? 'CONTROL_PLANE_ALREADY_RUNNING' : 'CONTROL_PLANE_PORT_IN_USE',
        alreadyRunning
          ? 'Echoo Studio is already running'
          : 'The Echoo Studio loopback port is used by another application',
        false,
      );
    }
    throw new ControlPlaneTransportError(
      'CONTROL_PLANE_UNAVAILABLE',
      'Echoo Studio could not bind its loopback control plane',
      true,
    );
  }

  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('LOOPBACK_ADDRESS_UNAVAILABLE');
  activePort = address.port;
  try {
    initialized = await options.initialize();
    const discoveryPath = path.resolve(runtimeRoot, DISCOVERY_FILENAME);
    if (!contained(runtimeRoot, discoveryPath)) throw new Error('DISCOVERY_PATH_UNSAFE');
    const discovery: RuntimeDiscovery = {
      schemaVersion: LOOPBACK_DISCOVERY_SCHEMA_VERSION,
      protocolVersion: LOOPBACK_PROTOCOL_VERSION,
      bindAddress,
      port: activePort,
      runtimeInstanceId,
      processId: process.pid,
      startedAt: now().toISOString(),
      serviceToken,
    };
    const temporaryDiscovery = `${discoveryPath}.tmp-${randomUUID()}`;
    await writeFile(temporaryDiscovery, `${JSON.stringify(discovery)}\n`, {
      encoding: 'utf8',
      flag: 'wx',
    });
    await rename(temporaryDiscovery, discoveryPath);
    let closed = false;
    return {
      bindAddress,
      port: activePort,
      runtimeInstanceId,
      discoveryPath,
      close: async () => {
        if (closed) return;
        closed = true;
        shuttingDown = true;
        await new Promise<void>((resolve) => server.close(() => resolve()));
        await initialized?.close();
        await removeOwnedDiscovery(discoveryPath, runtimeInstanceId);
      },
    };
  } catch (error) {
    shuttingDown = true;
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await initialized?.close().catch(() => undefined);
    throw error;
  }
}
