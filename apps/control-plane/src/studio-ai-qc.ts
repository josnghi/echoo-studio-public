import path from 'node:path';
import type { EchooRuntime } from './runtime';
import type { PromptAssistSettings } from '../../../packages/contracts/src/studio-prompt-assist';
import { StudioAiQcService } from '../../../packages/application/src/studio-ai-qc';
import {
  AI_QC_DATA_DIRECTORY,
  FileAiQcStorage,
} from '../../../packages/adapters/src/studio-ai-qc-storage';
import {
  createAiQcSupplier,
  prepareAiQcEvidence,
} from '../../../packages/adapters/src/studio-ai-qc';
import { createSupplierRedactor } from '../../../packages/adapters/src/supplier-cli/runner';

export function createStudioAiQc(
  runtime: EchooRuntime,
  stateRoot: string,
  runtimeRoot: string,
  settings: () => PromptAssistSettings,
) {
  return new StudioAiQcService({
    storage: new FileAiQcStorage(path.join(stateRoot, AI_QC_DATA_DIRECTORY)),
    decisions: runtime.store.aiQcRepository(),
    settings: () => settings(),
    source: async (input) => {
      const facts = await runtime.application.studioAiQcTakeFacts(input);
      const stored =
        runtime.store.getAssetStorage(input.assetId) ??
        runtime.store.getImportedManagedAssetStorage(input.assetId);
      if (!stored?.mimeType.startsWith('video/')) throw new Error('AI_QC_VIDEO_REQUIRED');
      const file = await runtime.assets.openManagedAsset(stored.internalRelativePath);
      try {
        if ((await file.sha256()) !== stored.sha256) throw new Error('AI_QC_TAKE_CHANGED');
        return {
          digest: stored.sha256,
          absoluteMediaPath: file.absolutePath,
          release: () => file.close(),
          facts: {
            ...facts,
            promptSource: facts.jobId ? runtime.store.getStudioPromptSource(facts.jobId) : null,
            pass0: runtime.store.aiQcRepository().pass0(stored.sha256),
          },
        };
      } catch (error) {
        await file.close();
        throw error;
      }
    },
    prepare: (source, directory, count, preset, settings, signal, fullSkills) => {
      const ffmpeg = runtime.store.getSystemSettings().ffmpegBinDirectory;
      if (!ffmpeg) throw new Error('AI_QC_FFMPEG_NOT_CONFIGURED');
      return prepareAiQcEvidence(
        source,
        directory,
        count,
        preset,
        settings,
        signal,
        runtime.aiQcTools,
        ffmpeg,
        fullSkills,
      );
    },
    port: createAiQcSupplier,
    redact: (text) =>
      createSupplierRedactor([stateRoot, runtimeRoot, settings().skillsFolder, settings().agyPath])(
        text,
      ),
  });
}
