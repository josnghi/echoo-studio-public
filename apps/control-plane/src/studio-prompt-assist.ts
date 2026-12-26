import path from 'node:path';
import {
  appendPromptLesson,
  nextPromptLessonId,
} from '../../../packages/adapters/src/supplier-cli/prompt-lesson-ledger';
import type { AiQcRunMetrics } from '../../../packages/application/src/studio-ai-qc';
import { createAiQcSupplier } from '../../../packages/adapters/src/studio-ai-qc';
import { writeFile } from 'node:fs/promises';
import {
  promptBatchRequestSchema,
  promptRepairRequestSchema,
} from '../../../packages/contracts/src/studio-prompt-assist';
import type { PromptSource } from '../../../packages/contracts/src/prompt-source';
import {
  preparePromptEvidence,
  promptImageDigest,
} from '../../../packages/adapters/src/studio-prompt-evidence';
import { StudioPromptAssistService } from '../../../packages/application/src/studio-prompt-assist';
import { FilePromptAssistStorage } from '../../../packages/adapters/src/supplier-cli/prompt-assist-storage';
import { createSupplierCli, agyDialect } from '../../../packages/adapters/src/supplier-cli';
import type { EchooRuntime } from './runtime';
import type { StudioAiQcService } from '../../../packages/application/src/studio-ai-qc';

export function createStudioPromptAssist(
  runtime: EchooRuntime,
  aiQc: StudioAiQcService,
  runtimeRoot: string,
  assistStorage: FilePromptAssistStorage,
) {
  const promptAssist = new StudioPromptAssistService(
    assistStorage,
    (input) => runtime.application.studioPromptAssistContext(input),
    (settings) =>
      createSupplierCli({
        dialect: agyDialect,
        executablePath: settings.agyPath,
        contextRoot: settings.skillsFolder,
      }),
    async ({ settings, files, images, job, signal, production }) => {
      const evidence = await preparePromptEvidence(
        runtimeRoot,
        settings.skillsFolder,
        files,
        images,
        async (source) => {
          if (source.kind === 'reference') {
            const reference = runtime.store.getKocReference(source.id);
            if (reference?.projectId !== job.projectId || reference.archived)
              throw new Error('REFERENCE_UNAVAILABLE');
            const external = runtime.store.getExternalManagedAssetStorage(source.id);
            return external
              ? runtime.assets.readManagedAssetBytes(external.internalRelativePath)
              : runtime.assets.readReferenceBytes(source.sha256);
          }
          const asset =
            runtime.store.getAssetStorage(source.id) ??
            runtime.store.getExternalManagedAssetStorageByAssetId(source.id);
          if (!asset) throw new Error('REFERENCE_UNAVAILABLE');
          return runtime.assets.readManagedAssetBytes(asset.internalRelativePath);
        },
        runtime.aiQcTools,
        runtime.store.getSystemSettings().ffmpegBinDirectory,
        signal,
      );
      try {
        for (const frame of job.repair?.frames ?? []) {
          signal.throwIfAborted();
          const data = await aiQc.frame(job.repair!.qcJobId, frame.file);
          if (!data || promptImageDigest(data) !== frame.sha256)
            throw new Error('QC_FRAME_UNAVAILABLE');
          const file = 'qc-' + frame.file;
          await writeFile(path.join(evidence.context, file), data);
          evidence.files.push(file);
          evidence.images.push({
            ...frame,
            file,
            role: 'take_qc_frame',
            label: frame.timecode,
          });
        }
      } catch (error) {
        await evidence.close();
        throw error;
      }
      const timings: AiQcRunMetrics = { stagingMs: 0, startupMs: null, processingMs: null };
      job.timings = timings;
      return {
        ...evidence,
        ...(production ? { contextDirectory: evidence.context } : {}),
        port: production
          ? createSupplierCli({
              dialect: agyDialect,
              executablePath: settings.agyPath,
              contextRoot: evidence.context,
              scratchRoot: evidence.directory,
              maxContextFiles: 512,
            })
          : createAiQcSupplier(settings, evidence.directory, timings, 512),
      };
    },
    { next: nextPromptLessonId, append: appendPromptLesson },
  );
  return {
    service: promptAssist,
    batch: (input: unknown) =>
      promptAssist.requestBatch(
        runtime.application.studioPromptBatchInputs(promptBatchRequestSchema.parse(input)),
      ),
    repair: (input: unknown) => {
      const request = promptRepairRequestSchema.parse(input);
      const { job: review, decision } = aiQc.get({ id: request.qcJobId });
      if (!review?.result || !review.facts || !review.takeDigest || review.state !== 'completed')
        throw new Error('INVALID_INPUT');
      const findings = review.result.findings.filter((item) =>
        request.findingIds.includes(item.id),
      );
      const fromRejection = request.reason.length > 0;
      if (
        findings.length !== new Set(request.findingIds).size ||
        (fromRejection && decision?.verdict !== 'Loại')
      )
        throw new Error('INVALID_INPUT');
      const frames = [...review.frames]
        .sort(
          (a, b) =>
            Number(findings.some((finding) => finding.frameFile === b.file)) -
            Number(findings.some((finding) => finding.frameFile === a.file)),
        )
        .slice(0, 4)
        .sort((a, b) => a.seconds - b.seconds);
      const { shotId, contentId, projectId } = review.facts;
      const promptJobForShot = (source: PromptSource) => {
        const job = assistStorage.readJob(source.jobId);
        if (job?.contentId !== contentId || job.projectId !== projectId) return undefined;
        return job.batch?.shots.some(
          (shot) => shot.shotId === shotId && shot.packageDigest === source.packageDigest,
        ) ||
          (job.shotId === shotId && job.assisted?.packageDigest === source.packageDigest)
          ? job
          : undefined;
      };
      const source = review.facts.promptSource;
      const parent = source ? promptJobForShot(source) : undefined;
      const continuity = parent?.batch?.continuity ?? parent?.repair?.continuity;
      return promptAssist.request(
        runtime.application.studioPromptRepairInput(
          review.facts,
          review.input.preset,
          fromRejection ? (draftSource) => promptJobForShot(draftSource)?.input?.preset : undefined,
        ),
        {
          qcJobId: review.id,
          parentJobId: review.facts.jobId,
          parentPromptSource: review.facts.promptSource,
          takeId: review.facts.assetId,
          takeDigest: review.takeDigest,
          frames,
          findings,
          reason: request.reason,
          ...(continuity ? { continuity } : {}),
        },
      );
    },
  };
}
