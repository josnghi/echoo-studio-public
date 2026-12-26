import { createStudioAiQc } from './studio-ai-qc';
import { AI_QC_DATA_DIRECTORY } from '../../../packages/adapters/src/studio-ai-qc-storage';
import { createStudioPromptAssist } from './studio-prompt-assist';
import { randomUUID } from 'node:crypto';
import {
  PROMPT_ASSIST_DATA_DIRECTORY,
  FilePromptAssistStorage,
} from '../../../packages/adapters/src/supplier-cli/prompt-assist-storage';
import { z } from 'zod';
import { editorId } from '../../../packages/contracts/src/studio-editor';
import path from 'node:path';
import { configureAiDraftCut, createDraftEvidence } from './ai-draft-cut';
import { createStudioAiCut } from './ai-cut';
import {
  startLoopbackServer,
  type RunningLoopbackServer,
} from '../../../packages/loopback-transport/src/server/index';
import {
  prepareEchooDataRoot,
  resolveEchooRoots,
  type ResolvedEchooRoots,
} from '../../../packages/loopback-transport/src/bootstrap/index';
import { createRuntime, type RuntimeOptions } from './runtime';
import {
  openRecordedProjectExportFile,
  openRecordedProjectExportFolder,
  ProjectExportError,
} from './project-export';
import {
  ProjectFolderPicker,
  type ProjectFolderPickerFailureReason,
  type ProjectFolderPickerLauncher,
} from './project-folder-picker';
import { isStudioMediaExportRetryable } from '../../../packages/persistence/src/index';
import { validateProjectOutputFolder } from './project-output-folder';
import { SystemSettingsService } from './system-settings';
import { ProductionRunService } from './production-run-service';
import { startProductionSupervisor } from './production/supervisor';
import { productionQualityExecutor } from './production/quality';
import { productionCutExecutor } from './production/cut-proposal';
import { createProductionAssembly } from './production/assembly';

export { validateProjectOutputFolder } from './project-output-folder';

export type StudioStartOptions = RuntimeOptions & {
  /** Test seam for the native dialog process; never supplied by HTTP or MCP. */
  folderPickerLauncher?: ProjectFolderPickerLauncher;
  /** Test-only observation proving rejected principals never dispatch into settings. */
  systemSettingsAccessForTesting?: (operation: 'get' | 'set' | 'pick-folder') => void;
  /** M07 2a: test-only observation that rejected principals never reach media tooling. */
  mediaAccessForTesting?: (
    operation: 'media-tooling-set' | 'status' | 'check' | 'source-info' | 'register-source',
  ) => void;
};

export function resolveStudioWebRoot(
  roots: ResolvedEchooRoots,
  configured = process.env.ECHOO_WEB_ROOT,
): string {
  const webRoot = configured
    ? path.isAbsolute(configured)
      ? path.resolve(configured)
      : path.resolve(roots.repositoryRoot, configured)
    : path.join(roots.repositoryRoot, 'dist-web');
  const relative = path.relative(roots.repositoryRoot, webRoot);
  if (
    configured &&
    !path.isAbsolute(configured) &&
    (relative === '..' || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative))
  ) {
    throw new Error('ECHOO_WEB_ROOT_ESCAPE');
  }
  return webRoot;
}

export async function startStudio(options: StudioStartOptions): Promise<RunningLoopbackServer> {
  const injected = (options.stateRootSource ?? 'injected') === 'injected';
  const roots = resolveEchooRoots({
    modulePath: __dirname,
    stateRoot: options.stateRoot,
    stateRootSource: options.stateRootSource ?? 'injected',
    ...(options.runtimeRoot
      ? { runtimeRoot: options.runtimeRoot }
      : injected
        ? { runtimeRoot: `${path.resolve(options.stateRoot)}.runtime` }
        : {}),
    ...(options.legacyRoot
      ? { legacyRoot: options.legacyRoot }
      : injected
        ? { legacyRoot: `${path.resolve(options.stateRoot)}.legacy` }
        : {}),
  });
  prepareEchooDataRoot(roots, undefined, options.legacyDataNotice);
  const webRoot = resolveStudioWebRoot(roots, options.webRoot ?? process.env.ECHOO_WEB_ROOT);
  const folderPicker = new ProjectFolderPicker(options.folderPickerLauncher);
  return startLoopbackServer({
    stateRoot: roots.stateRoot,
    runtimeRoot: roots.runtimeRoot,
    webRoot,
    ...(options.runtimeAcl ? { runtimeAcl: options.runtimeAcl } : {}),
    ...(options.port === undefined ? {} : { port: options.port }),
    ...(options.bindAddress === undefined ? {} : { bindAddress: options.bindAddress }),
    initialize: async () => {
      const runtime = createRuntime({
        ...options,
        stateRoot: roots.stateRoot,
        runtimeRoot: roots.runtimeRoot,
      });
      const production = runtime.store.connectProductionCoordinator(
        (storage) => new ProductionRunService(storage, runtime),
      );
      try {
        await runtime.imports.recoverOrphanedImports();
        production.recover();
      } catch (error) {
        await runtime.close();
        throw error;
      }
      runtime.workflowSupervisor.start();
      runtime.supervisor.start();
      runtime.projectExportSupervisor.start();
      runtime.renderSupervisor.start();
      runtime.renderExportSupervisor.start();
      runtime.browserSupervisor?.start();
      runtime.liveSupervisor?.start();
      const systemSettings = new SystemSettingsService(runtime.store, roots, folderPicker);
      const assistStorage = new FilePromptAssistStorage(
        path.join(roots.stateRoot, PROMPT_ASSIST_DATA_DIRECTORY),
      );
      const aiQc = createStudioAiQc(runtime, roots.stateRoot, roots.runtimeRoot, () =>
        assistStorage.settings(),
      );
      const {
        service: promptAssist,
        repair,
        batch,
      } = createStudioPromptAssist(runtime, aiQc, roots.runtimeRoot, assistStorage);
      production.configurePlanning(
        roots.runtimeRoot,
        promptAssist,
        undefined,
        path.join(roots.stateRoot, PROMPT_ASSIST_DATA_DIRECTORY, 'production-brief-jobs'),
      );
      if (production.available()) {
        runtime.workflow.configureAiQc(
          productionQualityExecutor(
            runtime,
            roots.runtimeRoot,
            () => promptAssist.settingsGet(),
            production,
            undefined,
            path.join(roots.stateRoot, AI_QC_DATA_DIRECTORY, 'production-diagnostics'),
          ),
        );
        runtime.workflow.configureAiCut(
          productionCutExecutor(
            runtime,
            roots.runtimeRoot,
            () => promptAssist.settingsGet(),
            production,
          ),
        );
        production.configureQuality(runtime);
        production.configureAssembly(
          createProductionAssembly(runtime.store, createDraftEvidence(runtime, aiQc)),
        );
      }
      configureAiDraftCut(runtime, aiQc);
      const aiCut = createStudioAiCut(runtime, aiQc, roots.stateRoot, () =>
        promptAssist.settingsGet(),
      );
      const closeProduction = startProductionSupervisor(production);
      return {
        ...(production.available() ? { production: production.dispatch.bind(production) } : {}),
        aiQc,
        aiCut,
        promptAssist: {
          request: (input) => promptAssist.request(input),
          repair,
          batch,
          appendLesson: (input) => promptAssist.appendLesson(input),
          get: (input) => promptAssist.get(input),
          latest: (input) => promptAssist.latest(input),
          cancel: (input) => promptAssist.cancel(input),
          settingsGet: () => promptAssist.settingsGet(),
          settingsSet: (input) => promptAssist.settingsSet(input),
          presetGet: (input) => promptAssist.presetGet(input),
        },
        imports: runtime.imports,
        services: runtime.application,
        render: {
          preflight: async (input) => runtime.render.preflight(input),
          readiness: async () => runtime.render.readiness(),
          prepare: async (input) => runtime.render.prepare(input),
          submit: async (input) => runtime.render.submit(input),
          get: async (input) => runtime.render.get(input),
          list: async (input) => runtime.render.list(input),
          cancel: async (input) => runtime.render.cancel(input),
          retry: async (input) => runtime.render.retryLocal(input),
          exportRetry: async (input) => runtime.render.exportRetry(input),
          openFile: async (input) => {
            const { id } = z.object({ id: editorId }).strict().parse(input);
            await runtime.renderExporter.open(id, false);
            return { opened: true };
          },
          openFolder: async (input) => {
            const { id } = z.object({ id: editorId }).strict().parse(input);
            await runtime.renderExporter.open(id, true);
            return { opened: true };
          },
        },
        decisions: runtime.decisions,
        // Spread rather than assigned, so a runtime without a live slice hands the transport no
        // live surface at all. The route then refuses because the capability is absent from the
        // process, not because a flag said no.
        ...(runtime.live ? { live: runtime.live } : {}),
        systemSettings: {
          get: () => {
            options.systemSettingsAccessForTesting?.('get');
            return systemSettings.read();
          },
          set: (input) => {
            options.systemSettingsAccessForTesting?.('set');
            return systemSettings.set(input);
          },
          pickFolder: () => {
            options.systemSettingsAccessForTesting?.('pick-folder');
            return systemSettings.pickFolder();
          },
          setMediaTooling: (input) => {
            options.mediaAccessForTesting?.('media-tooling-set');
            return systemSettings.setMediaTooling(input);
          },
        },
        // M07 2a: browser-principal media tooling. Never on the service/MCP operation surface.
        media: {
          previewAudioPlan: (input) => runtime.previewAudioPlan(input),
          previewAudioChunk: (input, signal) => runtime.previewAudio.chunk(input, signal),
          previewStrip: (input) => runtime.media.previewStrip(input),
          previewStripImage: (name) => runtime.media.previewStripImage(name),
          status: () => {
            options.mediaAccessForTesting?.('status');
            return runtime.media.status();
          },
          check: () => {
            options.mediaAccessForTesting?.('check');
            return runtime.media.check();
          },
          sourceInfo: (input) => {
            options.mediaAccessForTesting?.('source-info');
            return runtime.media.sourceInfo(input);
          },
          registerSource: (input) => {
            options.mediaAccessForTesting?.('register-source');
            return runtime.media.registerGeneratedSource(
              input,
              `corr_${randomUUID().replaceAll('-', '')}`,
            );
          },
        },
        projectStorage: {
          get: (projectId) => runtime.store.getStudioProjectStorage(projectId),
          set: (input) =>
            runtime.store.setStudioProjectStorage({
              ...input,
              mediaOutputFolder:
                input.mediaOutputFolder === null
                  ? null
                  : validateProjectOutputFolder(input.mediaOutputFolder, roots),
            }),
          exports: (projectId) => {
            const storage = runtime.store.getStudioProjectStorage(projectId);
            return runtime.store.listStudioMediaExports(projectId).map((record) => ({
              id: record.id,
              projectId: record.projectId,
              jobId: record.jobId,
              assetId: record.assetId,
              projectStorageRevision: record.projectStorageRevision,
              status: record.status,
              safeErrorCode: record.safeErrorCode,
              attemptCount: record.attemptCount,
              exportedAt: record.exportedAt,
              createdAt: record.createdAt,
              retryable:
                record.status === 'failed' &&
                storage !== null &&
                storage.mediaOutputFolder !== null &&
                (record.projectStorageRevision < storage.destinationRevision ||
                  isStudioMediaExportRetryable(record.safeErrorCode, true)),
            }));
          },
          retry: (exportId) => {
            const record = runtime.store.retryStudioMediaExport(exportId);
            return record
              ? {
                  id: record.id,
                  status: record.status,
                  safeErrorCode: record.safeErrorCode,
                  attemptCount: record.attemptCount,
                }
              : null;
          },
          exportExistingPreview: (projectId) =>
            runtime.store.previewExistingStudioMediaExports(projectId),
          exportExistingRun: (input) => runtime.store.exportExistingStudioMedia(input),
          suggestFolder: (projectId) => ({
            suggestion: systemSettings.suggestProjectFolder(projectId),
          }),
          openFile: (exportId) => openRecordedProjectExportFile(runtime.store, exportId),
          openFolder: (exportId) => openRecordedProjectExportFolder(runtime.store, exportId),
          pickFolder: async (projectId) => {
            const storage = runtime.store.getStudioProjectStorage(projectId);
            const result = await folderPicker.pick(storage?.mediaOutputFolder ?? undefined);
            if (result.status !== 'selected') return result;
            try {
              return {
                status: 'selected' as const,
                path: validateProjectOutputFolder(result.path, roots),
              };
            } catch (error) {
              if (error instanceof ProjectExportError) {
                return {
                  status: 'failed' as const,
                  reason: error.code as ProjectFolderPickerFailureReason,
                };
              }
              throw error;
            }
          },
        },
        close: async () => {
          await closeProduction();
          await aiQc.close();
          await aiCut.close();
          await promptAssist.close();
          await runtime.close();
        },
      };
    },
  });
}
