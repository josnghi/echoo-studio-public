import type {
  EditorLibraryTakeView,
  EditorProbe,
} from '../../../packages/contracts/src/studio-editor';
import type { DraftTakeEvidence } from '../../../packages/application/src/ai-draft-cut';
import type {
  QCPass0ReportV1,
  QCSignalFindingV1,
} from '../../../packages/contracts/src/cinematic-qc';
import {
  OMNI_1_2_DURATION_RANGE,
  providerDurationValues,
} from '../../../packages/contracts/src/studio';
import { randomUUID } from 'node:crypto';
import { GenerationPreparationApplication } from '../../../packages/application/src/generation-preparation-service';
import {
  GenerationPreparationWorker,
  type PreparationStageFactory,
} from '../../browser-worker/src/generation-preparation-worker';
import {
  GenerationPreparationSupervisor,
  type PreparationPollScheduler,
} from '../../browser-worker/src/generation-preparation-supervisor';
import { lazyPreparationStages } from '../../browser-worker/src/composition';
import { PreparationError } from '../../../packages/contracts/src/generation-preparation';
import { WorkflowRunService } from '../../../packages/application/src/workflow-runtime-service';
import { WorkflowRuntimeSupervisor } from '../../../packages/application/src/workflow-runtime-supervisor';
import { WorkflowRuntimeError } from '../../../packages/contracts/src/workflow-runtime';
import { FfmpegQCProbeAdapter } from '../../../packages/adapters/src/media-tooling/qc-probes';
import { registerChromeBroker } from '../../browser-worker/src/chrome-composition';
import type { CdpConnectionPort } from '../../browser-worker/src/cdp-broker';
import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { RenderExporter, RenderExportSupervisor } from './render-export';
import {
  DeterministicFakeAdapter,
  type FakeAdapterOptions,
} from '../../../packages/adapters/src/index';
import {
  EchooApplication,
  HumanDecisionApplication,
  LiveExecutionApplication,
  type RuntimeTruth,
} from '../../../packages/application/src/index';
import { ManagedAssetStore } from '../../../packages/asset-store/src/index';
import {
  FfmpegToolchain,
  createSpawnRunner,
  nodeMediaToolingFiles,
} from '../../../packages/adapters/src/media-tooling';
import { StudioMediaService } from '../../../packages/application/src/media-tooling';
import { EditorImportService } from '../../../packages/application/src/editor-import';
import {
  EDITOR_IMPORT_STAGING_DIRECTORY,
  EditorImportFiles,
} from '../../../packages/asset-store/src/editor-import';
import {
  PreviewAudio,
  readPreviewAudioPlan,
} from '../../../packages/application/src/preview-audio';
import { PreviewAudioCache } from '../../../packages/adapters/src/preview-audio-cache';
import { StudioEditorService } from '../../../packages/application/src/studio-editor';
import { StudioRenderService } from '../../../packages/application/src/studio-render';
import type { LocalRenderToolPort } from '../../../packages/contracts/src/studio-render';
import { LocalRenderSupervisor, type LocalRenderOptions } from './local-render';
import { PreviewStrips } from '../../../packages/application/src/preview-strips';
import { PreviewStripCache } from '../../../packages/adapters/src/preview-strip-cache';
import {
  MediaToolingError,
  type MediaToolingPort,
} from '../../../packages/contracts/src/media-tooling';
import {
  isUsableDebugPort,
  LIVE_ATTACH_NOT_CONFIGURED,
  type HumanPresenceChannel,
  type ProviderCapabilityView,
} from '../../../packages/contracts/src/index';
import { SqliteStore, type SqliteStoreOptions } from '../../../packages/persistence/src/index';
import { FakeWorker, FakeWorkerSupervisor, type WorkerOptions } from '../../worker/src/worker';
import { BrowserWorker, type BrowserWorkerOptions } from '../../browser-worker/src/worker';
import {
  LiveGoogleFlowWorker,
  type LiveWorkerOptions,
  type LiveWorkerPolicyPort,
} from '../../browser-worker/src/live-worker';
import { lazyBrowserSession, lazyLiveProviderSession } from '../../browser-worker/src/composition';
import { LiveWorkerSupervisor } from '../../browser-worker/src/live-supervisor';
import { LiveLaunchGate } from '../../browser-worker/src/launch-gate';
import type { BrowserSession } from '../../browser-worker/src/session';
import type { LiveProviderSession } from '../../browser-worker/src/live-session';
import {
  SurfaceEvidenceStore,
  type SurfaceEvidencePollScheduler,
} from '../../browser-worker/src/surface-evidence';
import { ConsolePresenceChannel } from './presence-console';
import {
  ProjectExportSupervisor,
  ProjectMediaExporter,
  type ProjectExportLauncher,
} from './project-export';
import {
  resolveEchooRoots,
  type EchooRootSource,
  type RuntimeAclPort,
} from '../../../packages/loopback-transport/src/bootstrap/index';

export type RuntimeOptions = {
  stateRoot: string;
  stateRootSource?: EchooRootSource;
  runtimeRoot?: string;
  legacyRoot?: string;
  runtimeAcl?: RuntimeAclPort;
  /** Test-observable sink for the one legacy-retention startup notice. */
  legacyDataNotice?: (message: string) => void;
  assetRoot?: string;
  webRoot?: string;
  port?: number;
  bindAddress?: '127.0.0.1';
  clock?: { now(): Date };
  /** Injectable only so tests can settle diagnostic snapshots without wall-clock sleeps. */
  surfaceEvidencePollScheduler?: SurfaceEvidencePollScheduler;
  worker?: WorkerOptions;
  adapter?: FakeAdapterOptions;
  maximumErrorDelayMilliseconds?: number;
  /** Test-only persistence fault seams; never sourced from environment, HTTP or MCP. */
  persistenceForTesting?: SqliteStoreOptions;
  /** Build-time capability declaration. Production includes the live path; tests may model a
   * genuinely fake-only distribution without confusing that with disabled runtime policy. */
  buildCapabilities?: {
    liveProviderSupported: boolean;
    billableActionsSupported: boolean;
  };
  /**
   * Where a human-presence code is delivered (D-081). Defaults to the operator console.
   *
   * Injectable so a test can read what the channel published without reading the process's stdout,
   * and so a later milestone can put an OS-level channel behind the same port. It is deliberately
   * **not** injectable from the loopback transport or from any request: a caller that could choose
   * its own channel would be a caller that could mint its own proof.
   */
  presenceChannel?: HumanPresenceChannel;
  /** Offline-only injectable narrow ports; never read from environment/HTTP/MCP. */
  preparationStagesForTesting?: PreparationStageFactory;
  preparationSchedulerForTesting?: PreparationPollScheduler;
  /**
   * The browser worker, off unless this says otherwise (KI-109, D-085).
   *
   * It lives in this process beside the fake worker rather than out of process: the isolation that
   * actually matters — two-layer egress blocking, no credential, no profile, a narrow import zone —
   * is inside the session and is proven by tests, and an IPC boundary would add a failure mode
   * without changing any of it.
   *
   * Absent means off, and `enabled: false` means off. Turning it on is an explicit act, because the
   * default execution mode is still `deterministic_fake_only` and a runtime that could start a
   * browser without anyone asking would not be that.
   */
  browserWorker?: BrowserWorkerRuntimeOptions;
  /**
   * The live provider slice, off unless this says otherwise (M04A, D-087).
   *
   * **A second flag, deliberately separate from `browserWorker`.** The two enable genuinely
   * different things: the browser worker drives a local fixture, offline and free, and this reaches
   * Google Flow and spends the user's money. One flag covering both would mean that turning on the
   * offline fixture worker also turned on the ability to be charged, which is exactly the kind of
   * coupling that makes a safe default stop being safe.
   *
   * Absent means off and `enabled: false` means off, and a runtime with it off has no live
   * application service, no live worker, and no live supervisor — `undefined` rather than idle, so
   * a test asserts absence rather than trusting a flag (D-085).
   *
   * Note what enabling it still does not do. It does not make any existing job live, because the
   * execution class is immutable and written at creation. It does not let MCP start one, because
   * the live service is on a route that refuses the bearer principal. And it does not by itself
   * permit a click: without a promoted locator for the consequential control, the worker stops.
   */
  liveExecution?: LiveExecutionRuntimeOptions;
  /**
   * M07 2a test seam: a fake paired-binary adapter. Production composes the real `FfmpegToolchain`
   * with the spawn runner; nothing reaches this from HTTP, MCP or the environment.
   */
  mediaToolingForTesting?: MediaToolingPort;
  renderToolingForTesting?: LocalRenderToolPort;
  /** Offline UI acceptance records validated opens without starting a desktop application. */
  renderExportLauncherForTesting?: ProjectExportLauncher;
  renderOptionsForTesting?: LocalRenderOptions;
};

export type LiveExecutionRuntimeOptions = {
  enabled?: boolean;
  /**
   * Enables the diagnostic settings-popover pass. Default false; its provider binding is fixed in
   * the Google Flow adapter and is never caller-configurable.
   */
  captureSettingsEvidence?: boolean;
  /** Enables the diagnostic fill/capture/clear composer observation. Default false. */
  armComposerEvidence?: boolean;
  /**
   * Where the composition surface lives. Required when the slice is enabled without an injected
   * session; a resource binding, never a durable identity (§23.2).
   */
  composeUrl?: string;
  /**
   * The debug port the operator's **own** Chrome is listening on (M04B, D-093).
   *
   * Required when the slice is enabled without an injected session, and deliberately with no
   * default and no probing. Echoo does not start a browser and does not guess where one might be:
   * a port nobody configured means the operator has not yet done the one thing only they can do,
   * and the honest answer is a typed refusal rather than a helpful search of the usual suspects.
   *
   * Probing would be worse than useless here. It would mean Echoo attaching to whatever browser
   * happened to be listening, in a design whose entire premise is that the browser belongs to the
   * person and they decided to share it.
   */
  chromeDebugPort?: number;
  /** Injectable so a test can drive the whole chain offline, without a browser or a provider. */
  session?: LiveProviderSession;
  /** Operator policy is composed from System Settings below and is never a caller option. */
  worker?: Omit<LiveWorkerOptions, 'policy'>;
};

/** Raised when the live slice is enabled with no provider surface to drive. */
export const LIVE_COMPOSE_URL_REQUIRED = 'LIVE_COMPOSE_URL_REQUIRED';

export type BrowserWorkerRuntimeOptions = {
  enabled?: boolean;
  /**
   * Where the session drives. Required when the worker is enabled without an injected session; a
   * resource binding, never a durable identity (§23.2).
   */
  targetOrigin?: string;
  /** Injectable so a test can drive the worker without a browser. */
  session?: BrowserSession;
  headless?: boolean;
  worker?: BrowserWorkerOptions;
};

/** Raised when the browser worker is enabled with nothing to drive. */
export const BROWSER_WORKER_TARGET_REQUIRED = 'BROWSER_WORKER_TARGET_REQUIRED';

/**
 * The managed asset directory beneath the state root. `assets.internal_relative_path` is stored
 * relative to this directory, so renaming it orphans every asset row written by an earlier
 * milestone. M01 wrote real assets here through the ChatGPT Desktop host, so the name is a
 * durable compatibility surface and must not change without an explicit migration path.
 */
export const DEFAULT_ASSET_DIRECTORY = 'm01-assets';

export type EchooRuntime = {
  draftTakeEvidence(take: EditorLibraryTakeView): Promise<DraftTakeEvidence>;
  assets: ManagedAssetStore;
  aiQcTools: FfmpegToolchain;
  workflow: WorkflowRunService;
  workflowSupervisor: WorkflowRuntimeSupervisor;
  imports: EditorImportService;
  application: EchooApplication;
  /** The human-decision surface, constructed here and reached only through its own route. */
  decisions: HumanDecisionApplication;
  store: SqliteStore;
  worker: FakeWorker;
  supervisor: FakeWorkerSupervisor;
  /**
   * Present only when the browser worker was explicitly enabled. `undefined` is the default and is
   * the assertion a test makes: the capability is absent from the runtime, not merely idle in it.
   */
  browserWorker?: BrowserWorker;
  browserSupervisor?: FakeWorkerSupervisor;
  /**
   * The live execution surface and its worker, present only when the live slice was explicitly
   * enabled. `undefined` is the default, and it is the assertion a test makes: a default runtime
   * cannot start a live generation because it holds no object that could.
   */
  live?: LiveExecutionApplication;
  liveWorker?: LiveGoogleFlowWorker;
  liveSupervisor?: LiveWorkerSupervisor;
  preparations: GenerationPreparationApplication;
  preparationWorker?: GenerationPreparationWorker;
  preparationSupervisor?: GenerationPreparationSupervisor;
  projectExporter: ProjectMediaExporter;
  projectExportSupervisor: ProjectExportSupervisor;
  /** M07 2a browser-principal media tooling: readiness, source details, source registration. */
  media: StudioMediaService;
  previewAudio: PreviewAudio;
  previewAudioPlan(input: unknown): ReturnType<typeof readPreviewAudioPlan>;
  render: StudioRenderService;
  renderSupervisor: LocalRenderSupervisor;
  renderExporter: RenderExporter;
  renderExportSupervisor: RenderExportSupervisor;
  close(): Promise<void>;
};

/**
 * Per-run media-tool work directories are scratch, not durable data (hotfix DATA-ROOT-01): they
 * live under the private runtime root, never under the data root the bootstrap keeps strict.
 */
export function mediaToolingScratchRoot(stateRoot: string, runtimeRoot?: string): string {
  return path.join(runtimeRoot ?? `${path.resolve(stateRoot)}.runtime`, 'media-tooling');
}

/** Keep adapter errors named at both workflow admission and execution boundaries. */
async function withWorkflowTooling<T>(work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (error) {
    if (error instanceof MediaToolingError) {
      const code =
        error.code === 'MEDIA_TOOLING_CHANGED'
          ? 'WORKFLOW_TOOLING_CHANGED'
          : error.code === 'MEDIA_TOOLING_MISSING' || error.code === 'MEDIA_TOOLING_NOT_CONFIGURED'
            ? 'WORKFLOW_TOOLING_MISSING'
            : 'WORKFLOW_TOOLING_UNSUPPORTED';
      throw new WorkflowRuntimeError(code);
    }
    throw error;
  }
}

export function createRuntime(options: RuntimeOptions): EchooRuntime {
  // Resolved first, so an enabled-but-unusable worker is refused before this function has created a
  // directory or opened a database. A constructor that half-builds and then throws is a leak.
  const stateRoot = path.resolve(options.stateRoot);
  const browserSession = browserSessionFor(
    options.browserWorker,
    stateRoot,
    options.clock,
    options.surfaceEvidencePollScheduler,
  );
  const liveSession = liveSessionFor(
    options.liveExecution,
    {
      acquire: (endpoint) => {
        if (!cdpBroker) return Promise.reject(new Error('CHROME_BROKER_REQUIRED'));
        return cdpBroker.acquire(endpoint);
      },
    },
    // One gate per process (D-193). The reader runs only once a generation reaches the gate, by
    // which time the store below exists.
    new LiveLaunchGate(liveLaunchStaggerFor(() => store)),
    stateRoot,
    options.clock,
    options.surfaceEvidencePollScheduler,
  );
  const assetRoot = path.resolve(
    options.assetRoot ?? path.join(stateRoot, DEFAULT_ASSET_DIRECTORY),
  );
  mkdirSync(stateRoot, { recursive: true });
  mkdirSync(assetRoot, { recursive: true });
  const store = new SqliteStore(
    path.join(stateRoot, 'echoo-studio.sqlite'),
    options.clock,
    options.persistenceForTesting,
  );
  const chromeRegistration =
    options.liveExecution?.enabled && !options.liveExecution.session
      ? registerChromeBroker(
          `http://127.0.0.1:${String(options.liveExecution.chromeDebugPort)}`,
          path.join(stateRoot, 'echoo-studio.sqlite'),
          store,
        )
      : undefined;
  const cdpBroker = chromeRegistration?.broker;
  const assets = new ManagedAssetStore(assetRoot);
  const adapter = new DeterministicFakeAdapter(options.adapter);
  const projectExporter = new ProjectMediaExporter(store, assets);
  const projectExportSupervisor = new ProjectExportSupervisor(projectExporter);
  const worker = new FakeWorker(store, assets, adapter, options.worker);
  const supervisor = new FakeWorkerSupervisor(
    worker,
    options.worker?.pollMilliseconds,
    undefined,
    undefined,
    options.maximumErrorDelayMilliseconds,
  );
  const buildCapabilities = options.buildCapabilities ?? {
    liveProviderSupported: true,
    billableActionsSupported: true,
  };
  const livePolicyEnabled = options.liveExecution?.enabled === true;
  const runtimeTruth: RuntimeTruth = {
    liveProviderSupported: buildCapabilities.liveProviderSupported,
    billableActionsSupported: buildCapabilities.billableActionsSupported,
    networkProvidersEnabled: livePolicyEnabled,
    billableActionsEnabled: livePolicyEnabled,
    providerCapabilities: buildCapabilities.liveProviderSupported
      ? [
          {
            contractVersion: 1,
            id: 'google_flow',
            displayName: 'Google Flow',
            kind: 'browser_rpa',
            supported: true,
            capabilities: [
              {
                mediaType: 'image',
                // Five radios in the image composer, two in the video one — machine-observed, and
                // the reason this is a per-capability list rather than one constant (M06-1f §7).
                aspectRatios: ['9:16', '16:9', '4:3', '1:1', '3:4'],
                durations: [],
                resolutions: [],
                // FLOW-MODEL-CATALOG-02: the models Flow's image menu listed on 2026-10-14. The
                // first is what a new draft defaults to. `Nano Banana 2` is gone and is never
                // mapped to a successor; `Nano Banana 2 Lite` is its own model.
                models: ['Nano Banana 2.1', 'Nano Banana Pro', 'Nano Banana 2 Lite'],
                // Confirmed, not narrowed (M06-1i §5): M06-1i asked for [1, 2, 4], and every machine
                // capture of the image composer through 2026-09-16 lists an `x3` radio, as does the
                // Product Owner's own screenshot of the same popover. The contract test holds each
                // list here to a reduced capture (KI-174).
                batchCounts: [1, 2, 3, 4],
                spendsMoney: false,
                referenceInputs: ['local_managed_asset', 'managed_asset', 'provider_asset'],
                referenceMediaInputs: [
                  {
                    mediaType: 'image',
                    role: 'reference',
                    maxCount: 10,
                  },
                ],
                allowsMixedReferenceMedia: false,
              },
              {
                mediaType: 'video',
                aspectRatios: ['9:16', '16:9'],
                durations: providerDurationValues({
                  durations: [],
                  durationRange: OMNI_1_2_DURATION_RANGE,
                }),
                durationRange: OMNI_1_2_DURATION_RANGE,
                resolutions: ['360p', '720p'],
                models: ['Omni 1.2 Flash'],
                batchCounts: [1, 2, 3, 4],
                spendsMoney: true,
                // KI-332: reference quotas / media identity were not established for this model.
                referenceInputs: [],
                // UNVERIFIED in Echoo pending mode-specific discovery; not a provider claim.
                referenceMediaInputs: [],
                allowsMixedReferenceMedia: false,
              },
              {
                mediaType: 'video',
                aspectRatios: ['9:16', '16:9'],
                durations: ['4s', '6s', '8s'],
                resolutions: ['720p'],
                // FLOW-MODEL-CATALOG-01: Flow renamed "Veo 3.1 - Lite [Lower Priority]" to this
                // model on 2026-09-27, and it now quotes 5 credits per x1. The other lists were
                // observed on the Lite surface; the settings readback verifies every submit.
                models: ['Veo 3.1 - Lite'],
                batchCounts: [1, 2, 3, 4],
                spendsMoney: true,
                referenceInputs: ['local_managed_asset', 'managed_asset', 'provider_asset'],
                referenceMediaInputs: [
                  {
                    mediaType: 'image',
                    role: 'reference',
                    maxCount: 3,
                  },
                ],
                allowsMixedReferenceMedia: false,
              },
            ],
            costModel: { kind: 'subscription_credit', unit: 'credit', billable: true },
            readiness: {
              state: 'unknown',
              reason: 'not_checked',
              checkedAt: null,
            },
          },
        ]
      : [],
  };
  const clock = options.clock ?? { now: () => new Date() };
  const application = new EchooApplication(store, assets, runtimeTruth, assets);
  // One runtime identity for presence sessions and preparations: both die with this process.
  const preparationRuntimeId = `runtime_${randomUUID().replaceAll('-', '')}`;
  const preparationRepository = store.generationPreparations();
  let preparationSupervisor: GenerationPreparationSupervisor | undefined;
  const chromeDebugPort = options.liveExecution?.chromeDebugPort;
  const preparationStages =
    options.preparationStagesForTesting ??
    (cdpBroker && chromeDebugPort !== undefined
      ? lazyPreparationStages(
          cdpBroker,
          (projectId) => store.getProjectProviderLink(projectId)?.providerProjectUrl ?? null,
          () => clock.now().toISOString(),
          chromeDebugPort,
        )
      : undefined);
  const preparations = new GenerationPreparationApplication(
    store,
    preparationRepository,
    () => runtimeTruth.providerCapabilities,
    preparationRuntimeId,
    () => clock.now().toISOString(),
    async (source) => {
      if (source.kind === 'local_managed_asset') {
        const external = store.getExternalManagedAssetStorage(source.referenceId);
        if (external) return assets.readManagedAssetBytes(external.internalRelativePath);
        return assets.readReferenceBytes(source.sha256);
      }
      const record =
        store.getImportedManagedAssetStorage(source.assetId) ??
        store.getAssetStorage(source.assetId) ??
        store.getExternalManagedAssetStorageByAssetId(source.assetId);
      if (record?.sha256 !== source.sha256)
        throw new PreparationError('PREPARATION_REFERENCE_MISMATCH');
      return assets.readManagedAssetBytes(record.internalRelativePath);
    },
    preparationStages ? (id) => preparationSupervisor?.request(id) : undefined,
  );
  const preparationWorker = preparationStages
    ? new GenerationPreparationWorker(preparationRepository, preparations, preparationStages, () =>
        clock.now().toISOString(),
      )
    : undefined;
  if (preparationWorker)
    preparationSupervisor = new GenerationPreparationSupervisor(
      preparationWorker,
      options.preparationSchedulerForTesting,
      () => preparationRepository.recoverRuntime(preparationRuntimeId),
      (id, error) => {
        // Visible, never swallowed and never replayed. Only a safe code reaches the console.
        const code =
          error instanceof PreparationError
            ? error.code
            : error instanceof Error
              ? error.name
              : 'unknown';
        process.emitWarning(`Echoo preparation ${id} stopped unexpectedly (${code})`);
      },
    );
  // Rows of a dead runtime are terminalized before this runtime admits any provider work; a row
  // still behind a live D-247 fence keeps the barrier until that fence expires.
  if (preparationSupervisor) preparationSupervisor.recoverNow();
  else preparationRepository.recoverRuntime(preparationRuntimeId);
  application.configurePreparations(preparations);
  const mediaTools =
    options.mediaToolingForTesting ??
    new FfmpegToolchain({
      runner: createSpawnRunner(),
      files: nodeMediaToolingFiles(mediaToolingScratchRoot(stateRoot, options.runtimeRoot)),
      now: () => clock.now(),
    });
  const media = new StudioMediaService(
    { ffmpegBinDirectory: () => store.getSystemSettings().ffmpegBinDirectory },
    mediaTools,
    {
      getAssetStorage: (assetId) =>
        store.getAssetStorage(assetId) ?? store.getExternalManagedAssetStorageByAssetId(assetId),
    },
    assets,
    store,
    new PreviewStrips(new PreviewStripCache(options.runtimeRoot ?? `${stateRoot}.runtime`)),
  );
  const imports = new EditorImportService(
    store.editorImports(),
    new EditorImportFiles(
      path.join(stateRoot, EDITOR_IMPORT_STAGING_DIRECTORY),
      assetRoot,
      (relative) => store.editorImports().referenced(relative),
    ),
    mediaTools,
    () => store.getSystemSettings().ffmpegBinDirectory,
  );
  const previewAudio = new PreviewAudio(
    store,
    assets,
    mediaTools,
    () => store.getSystemSettings().ffmpegBinDirectory,
    new PreviewAudioCache(options.runtimeRoot ?? `${stateRoot}.runtime`),
  );
  const renderTools =
    options.renderToolingForTesting ??
    (mediaTools instanceof FfmpegToolchain
      ? mediaTools
      : new FfmpegToolchain({
          runner: createSpawnRunner(),
          files: nodeMediaToolingFiles(mediaToolingScratchRoot(stateRoot, options.runtimeRoot)),
          now: () => clock.now(),
        }));
  const renderPort = store.renderRepository();
  const previewEditor = new StudioEditorService(store);
  const render = new StudioRenderService(
    renderPort,
    previewEditor,
    renderTools,
    () => store.getSystemSettings().ffmpegBinDirectory,
    assets,
    (projectId) => store.getStudioProjectStorage(projectId)?.mediaOutputFolder ?? null,
  );
  application.configureRender(render);
  const renderExporter = new RenderExporter(
    renderPort,
    render,
    assets,
    options.renderExportLauncherForTesting
      ? { launcher: options.renderExportLauncherForTesting }
      : {},
  );
  const renderExportSupervisor = new RenderExportSupervisor(renderExporter);
  const renderSupervisor = new LocalRenderSupervisor(
    renderPort,
    render,
    renderTools,
    assets,
    path.join(options.runtimeRoot ?? `${stateRoot}.runtime`, 'render-work'),
    { ...options.renderOptionsForTesting, clock },
  );
  // Dedicated local-only composition. No live/supplier/generation application is passed here.
  const workflowFiles = nodeMediaToolingFiles(
    mediaToolingScratchRoot(stateRoot, options.runtimeRoot),
  );
  const workflowRunner = createSpawnRunner();
  const workflowTools = new FfmpegToolchain({
    runner: workflowRunner,
    files: workflowFiles,
    now: () => clock.now(),
  });
  const workflowAsset = (id: string) =>
    store.getImportedManagedAssetStorage(id) ??
    store.getAssetStorage(id) ??
    store.getExternalManagedAssetStorageByAssetId(id);
  // Fresh host byte proofs are minted outside SQLite locks for each admission/execution.
  const workflowEvidence = new Map<string, { sha256: string; sizeBytes: number; users: number }>();
  const workflowPort = store.workflowRepository({
    verifyEvidenceArtifact: (e) => {
      const proof = workflowEvidence.get(e.assetId);
      return proof?.sha256 === e.sha256 && proof.sizeBytes === e.sizeBytes;
    },
  });
  const workflowProbes = new FfmpegQCProbeAdapter({
    toolchain: workflowTools,
    runner: workflowRunner,
    files: workflowFiles,
  });
  const workflow = new WorkflowRunService(
    workflowPort,
    {
      releaseProbe: (item) => {
        const proof = workflowEvidence.get(item.asset.assetId);
        if (proof?.sha256 === item.asset.sha256 && --proof.users === 0)
          workflowEvidence.delete(item.asset.assetId);
      },
      resolveProbe: (item, signal) =>
        withWorkflowTooling(async () => {
          const directory = store.getSystemSettings().ffmpegBinDirectory;
          if (!directory) throw new WorkflowRuntimeError('WORKFLOW_TOOLING_MISSING');
          // This dedicated instance has its own readiness cache, independent of the settings UI.
          // Check at most once per resolution attempt; verify still enforces fresh binary identity.
          if (workflowTools.cached(directory)?.state !== 'ready')
            await workflowTools.check(directory);
          const verified = await workflowTools.verify(directory);
          if (verified.toolDigest !== item.identity.toolDigest)
            throw new WorkflowRuntimeError('WORKFLOW_TOOLING_CHANGED');
          const stored = workflowAsset(item.asset.assetId);
          if (stored?.sha256 !== item.asset.sha256)
            throw new WorkflowRuntimeError('WORKFLOW_ASSET_UNAVAILABLE');
          const file = await assets.openManagedAsset(stored.internalRelativePath);
          try {
            if (file.size !== item.asset.sizeBytes || (await file.sha256()) !== item.asset.sha256)
              throw new WorkflowRuntimeError('WORKFLOW_ASSET_CHANGED');
            const probe = store.workflowSourceProbe(item.identity),
              video = probe.streams.find((s) => s.kind === 'video'),
              audio = probe.streams.find((s) => s.kind === 'audio');
            const prior = workflowEvidence.get(item.asset.assetId);
            workflowEvidence.set(item.asset.assetId, {
              sha256: item.asset.sha256,
              sizeBytes: item.asset.sizeBytes,
              users: prior?.sha256 === item.asset.sha256 ? prior.users + 1 : 1,
            });

            return {
              directory,
              absoluteMediaPath: file.absolutePath,
              managedRoot: assets.managedAssetRoot(),
              asset: item.asset,
              clipRange: item.clipRange,
              config: item.config,
              expectedToolDigest: item.identity.toolDigest,
              expectedWidth: video?.width ?? 0,
              expectedHeight: video?.height ?? 0,
              hasVideo: !!video,
              hasAudio: !!audio,
              sourceProbe: probe,
              ...(signal ? { signal } : {}),
            };
          } finally {
            await file.close();
          }
        }),
    },
    { probe: (request) => withWorkflowTooling(() => workflowProbes.probe(request)) },
    clock,
  );
  application.configureTechnicalQc(workflow);
  const workflowSupervisor = new WorkflowRuntimeSupervisor(workflowPort, workflow);
  const decisions = new HumanDecisionApplication(
    store,
    options.clock,
    options.presenceChannel ?? new ConsolePresenceChannel(),
    preparationRuntimeId,
    runtimeTruth,
  );
  const browser = browserSession
    ? browserWorkerFor(store, assets, browserSession, options.browserWorker?.worker)
    : undefined;
  const recoverResult = liveSession?.recoverResult?.bind(liveSession);
  const resultRecovery = recoverResult
    ? new ResultRecoveryApplication({
        repository: store,
        download: recoverResult,
        store: (bytes, mime) => assets.putMediaBytes(bytes, mime, new Date().toISOString()),
      })
    : undefined;
  const live = liveSession
    ? {
        application: new LiveExecutionApplication(
          store,
          runtimeTruth,
          resultRecovery
            ? (jobId, correlationId) => resultRecovery.recover(jobId, correlationId)
            : undefined,
        ),
        ...liveWorkerFor(
          store,
          assets,
          liveSession,
          { ...options.liveExecution?.worker, ...(cdpBroker ? { cdpBroker } : {}) },
          runtimeTruth.providerCapabilities.find((candidate) => candidate.id === 'google_flow'),
        ),
      }
    : undefined;
  if (live) runtimeTruth.liveWorkerIssue = () => live.supervisor.lastIssue;
  let closed = false;
  return {
    workflow,
    draftTakeEvidence: async (take: EditorLibraryTakeView): Promise<DraftTakeEvidence> => {
      const source = take.source
        ? store.editorRead({ kind: 'source', id: take.source.sourceId })
        : null;
      const probe =
        (source?.data.probes as EditorProbe[] | undefined)?.find((p) => p.status === 'supported') ??
        (await media.probeForDraft(take.assetId));
      const video = probe.streams.find((s) => s.kind === 'video');
      if (!video?.endPTS || probe.status !== 'supported')
        throw new Error('EDITOR_PROBE_UNSUPPORTED_TIMING');
      const seconds = (n: string, tb: { num: number; den: number }) =>
        (Number(n) * tb.num) / tb.den;
      const duration = seconds(video.endPTS, video.timebase);
      const stored = store.aiQcRepository().pass0(take.sha256) as QCPass0ReportV1 | null;
      const range = stored?.coverage.clipRange;
      let findings: QCSignalFindingV1[];
      if (
        stored?.coverage.coverageComplete &&
        range &&
        seconds(range.inPTS, range.timebase) === 0 &&
        seconds(range.outPTS, range.timebase) >= duration - 0.001
      )
        findings = stored.findings;
      else {
        const directory = store.getSystemSettings().ffmpegBinDirectory;
        if (!directory) throw new Error('MEDIA_TOOLING_NOT_CONFIGURED');
        if (workflowTools.cached(directory)?.state !== 'ready')
          await workflowTools.check(directory);
        const verified = await workflowTools.verify(directory);
        const asset = store.getAssetStorage(take.assetId);
        if (asset?.sha256 !== take.sha256) throw new Error('EDITOR_SOURCE_UNAVAILABLE');
        const file = await assets.openManagedAsset(asset.internalRelativePath);
        try {
          const result = await workflowProbes.probe({
            directory,
            absoluteMediaPath: file.absolutePath,
            managedRoot: assets.managedAssetRoot(),
            asset: {
              schemaVersion: 1,
              assetRole: 'generated_take',
              probeDigest: probe.resultDigest,
              assetId: take.assetId,
              sha256: take.sha256,
              sizeBytes: file.size,
              mimeType: asset.mimeType as 'video/mp4',
            },
            clipRange: {
              sourceId: take.source?.sourceId ?? `draft_${take.assetId}`,
              inPTS: '0',
              outPTS: video.endPTS,
              timebase: video.timebase,
            },
            config: {
              blackdetect: { minDurationSec: 0.1, pictureBlackRatioTh: 0.98, pixelBlackTh: 0.1 },
              freezedetect: { noiseToleranceDb: -60, minDurationSec: 0.1 },
              silencedetect: { noiseFloorDb: -50, minDurationSec: 0.5 },
              cropdetect: { limit: 0.1, round: 2, resetCount: 0 },
              ebur128: {
                targetIntegratedLufs: -14,
                truePeakCeilingDb: -1.5,
                maxLoudnessRangeLu: 12,
              },
            },
            expectedToolDigest: verified.toolDigest,
            expectedWidth: video.width ?? 0,
            expectedHeight: video.height ?? 0,
            hasVideo: true,
            hasAudio: probe.streams.some((s) => s.kind === 'audio'),
            sourceProbe: probe,
          });
          findings = result.findings;
        } finally {
          await file.close();
        }
      }
      const edges = findings
        .filter((f) => f.kind === 'black_segment' || f.kind === 'freeze_segment')
        .map((f) => ({
          start: seconds(f.inPTS, f.timebase),
          end: seconds(f.outPTS, f.timebase),
          reason: f.kind === 'freeze_segment' ? 'đứng hình (Pass 0)' : 'khung đen (Pass 0)',
        }));
      return {
        assetId: take.assetId,
        sha256: take.sha256,
        sourceId: take.source?.sourceId ?? null,
        probe,
        createdAt: take.jobCreatedAt,
        duration,
        human: null,
        ai: null,
        pass0: !findings.some(
          (f) => f.severity === 'FAIL' || f.kind === 'black_segment' || f.kind === 'freeze_segment',
        ),
        edges,
        clear: [],
      };
    },
    assets,
    aiQcTools: workflowTools,
    workflowSupervisor,
    application,
    decisions,
    preparations,
    ...(preparationWorker ? { preparationWorker } : {}),
    ...(preparationSupervisor ? { preparationSupervisor } : {}),
    store,
    worker,
    supervisor,
    projectExporter,
    projectExportSupervisor,
    media,
    imports,
    previewAudio,
    previewAudioPlan: (input) =>
      readPreviewAudioPlan(
        input,
        render,
        previewEditor,
        renderTools,
        store.getSystemSettings().ffmpegBinDirectory,
      ),
    render,
    renderSupervisor,
    renderExporter,
    renderExportSupervisor,
    ...(browser ? { browserWorker: browser.worker, browserSupervisor: browser.supervisor } : {}),
    ...(live
      ? { live: live.application, liveWorker: live.worker, liveSupervisor: live.supervisor }
      : {}),
    close: async () => {
      if (closed) return;
      closed = true;
      await preparationSupervisor?.stop();
      await workflowSupervisor.stop();
      await supervisor.stop();
      await browser?.supervisor.stop();
      await live?.supervisor.stop();
      await projectExportSupervisor.stop();
      await renderSupervisor.stop();
      await renderExportSupervisor.stop();
      chromeRegistration?.unregister();
      store.close();
    },
  };
}

/**
 * The session the browser worker will drive, or nothing at all.
 *
 * Returning `undefined` rather than a disabled worker is the point: a runtime with the flag off has
 * no browser worker to start by accident, and `browserWorker === undefined` is a fact a test can
 * assert rather than a configuration flag it has to trust.
 *
 * It runs **before** the runtime opens anything, so a refusal leaves no database handle and no
 * directory behind. A constructor that half-builds and then throws is a leak, not a validation.
 */
function browserWorkerFor(
  store: SqliteStore,
  assets: ManagedAssetStore,
  session: BrowserSession,
  options: BrowserWorkerOptions | undefined,
): { worker: BrowserWorker; supervisor: FakeWorkerSupervisor } {
  const worker = new BrowserWorker(store, assets, session, options ?? {});
  return { worker, supervisor: new FakeWorkerSupervisor(worker, options?.pollMilliseconds) };
}

/**
 * The live worker's read-only view of System Settings, the one source of truth for operator policy.
 *
 * Read fresh on every call, with no cache, so a saved change applies to the next job without a
 * restart. The worker sees a boolean and never the record, the revision or the store.
 */
export function liveWorkerPolicyFor(store: SqliteStore): LiveWorkerPolicyPort {
  return {
    maxConcurrentJobs: () => store.getSystemSettings().maxConcurrentJobs,
    providerLibraryScanEnabled: () => store.getSystemSettings().providerLibraryReconEnabled,
  };
}

/** The launch gate's view of System Settings: the stagger, read fresh at every decision. */
export function liveLaunchStaggerFor(store: () => Pick<SqliteStore, 'getSystemSettings'>) {
  return (): number => store().getSystemSettings().liveLaunchStaggerMs;
}

function liveWorkerFor(
  store: SqliteStore,
  assets: ManagedAssetStore,
  session: LiveProviderSession,
  options: Omit<LiveWorkerOptions, 'policy'> | undefined,
  providerCapability: ProviderCapabilityView | undefined,
): { worker: LiveGoogleFlowWorker; supervisor: LiveWorkerSupervisor } {
  const worker = new LiveGoogleFlowWorker(store, assets, session, {
    ...(options ?? {}),
    ...(providerCapability ? { providerCapability } : {}),
    policy: liveWorkerPolicyFor(store),
  });
  // The same supervisor shape as both other workers. A live run is longer than a fake one, so the
  // poll is slower by default; nothing else about supervision differs, and nothing should.
  return {
    worker,
    supervisor: new LiveWorkerSupervisor(worker, options?.pollMilliseconds ?? 1000),
  };
}

/**
 * The provider session the live worker will drive, or nothing at all.
 *
 * Returning `undefined` rather than a disabled worker is the point, exactly as it is for the
 * browser worker: a runtime with the flag off has no live path to start by accident, and
 * `live === undefined` is a fact a test can assert rather than a configuration it has to trust.
 */
function liveSessionFor(
  options: LiveExecutionRuntimeOptions | undefined,
  cdpBroker: CdpConnectionPort,
  launchGate: LiveLaunchGate,
  stateRoot: string,
  clock: { now(): Date } | undefined,
  pollScheduler: SurfaceEvidencePollScheduler | undefined,
): LiveProviderSession | undefined {
  if (options?.enabled !== true) return undefined;
  if (options.session) return options.session;
  if (options.composeUrl === undefined) throw new Error(LIVE_COMPOSE_URL_REQUIRED);
  // The configuration refusal, made here rather than at run time, so an unusable live slice is
  // refused before this function has created a directory or opened a database — and, more to the
  // point, before anything could be tempted to look for a browser (D-093).
  if (!isUsableDebugPort(options.chromeDebugPort)) throw new Error(LIVE_ATTACH_NOT_CONFIGURED);
  return lazyLiveProviderSession(
    options.composeUrl,
    options.chromeDebugPort,
    new SurfaceEvidenceStore(stateRoot, {
      ...(clock === undefined ? {} : { clock }),
      ...(pollScheduler === undefined ? {} : { pollScheduler }),
    }),
    {
      cdpBroker,
      captureSettingsEvidence: options.captureSettingsEvidence === true,
      armComposerEvidence: options.armComposerEvidence === true,
      launchGate,
    },
  );
}

function browserSessionFor(
  options: BrowserWorkerRuntimeOptions | undefined,
  stateRoot: string,
  clock: { now(): Date } | undefined,
  pollScheduler: SurfaceEvidencePollScheduler | undefined,
): BrowserSession | undefined {
  if (options?.enabled !== true) return undefined;
  if (options.session) return options.session;
  if (options.targetOrigin === undefined) throw new Error(BROWSER_WORKER_TARGET_REQUIRED);
  return lazyBrowserSession(options.targetOrigin, {
    ...(options.headless === undefined ? {} : { headless: options.headless }),
    surfaceEvidence: new SurfaceEvidenceStore(stateRoot, {
      ...(clock === undefined ? {} : { clock }),
      ...(pollScheduler === undefined ? {} : { pollScheduler }),
    }),
  });
}

export function defaultStateRoot(): string {
  return resolveEchooRoots({ modulePath: __dirname }).stateRoot;
}
import { ResultRecoveryApplication } from '../../../packages/application/src/result-recovery';
