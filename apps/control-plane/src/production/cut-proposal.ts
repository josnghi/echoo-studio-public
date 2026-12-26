import { mkdir, rm, stat } from 'node:fs/promises';
import path from 'node:path';
import { z } from 'zod';
import { aiCutProposalSchema } from '../../../../packages/contracts/src/ai-cut';
import type { PromptAssistSettings } from '../../../../packages/contracts/src/studio-prompt-assist';
import {
  WorkflowRuntimeError,
  type WorkflowAiCutClaim,
  type WorkflowAiCutResult,
} from '../../../../packages/contracts/src/workflow-runtime';
import { validateAiCut } from '../../../../packages/domain/src/ai-cut';
import { createSupplierRedactor } from '../../../../packages/adapters/src/supplier-cli/runner';
import type { ProductionRunService } from '../production-run-service';
import type { EchooRuntime } from '../runtime';
import { productionBriefSupplier } from './planning';

const proposalSchema = aiCutProposalSchema.omit({ takeId: true }).extend({
  reasons: z.array(z.string().trim().min(1).max(150)).max(3),
  risks: z.array(z.string().trim().min(1).max(150)).max(3),
});

export function productionCutExecutor(
  runtime: {
    assets: Pick<EchooRuntime['assets'], 'openManagedAsset'>;
    draftTakeEvidence: EchooRuntime['draftTakeEvidence'];
    store: Pick<EchooRuntime['store'], 'getSystemSettings' | 'getAssetStorage' | 'editorLibrary'>;
    application: Pick<EchooRuntime['application'], 'studioAiQcTakeFacts'>;
    aiQcTools: Pick<EchooRuntime['aiQcTools'], 'extractAiQcFrames'>;
    workflow: Pick<EchooRuntime['workflow'], 'verifyAiDispatch'>;
  },
  root: string,
  settings: () => PromptAssistSettings,
  production: Pick<ProductionRunService, 'get' | 'dispatchOutbound'>,
  supplier = productionBriefSupplier,
) {
  return async (claim: WorkflowAiCutClaim, signal: AbortSignal): Promise<WorkflowAiCutResult> => {
    const input = claim.input;
    const store = runtime.store;
    const ffmpeg = store.getSystemSettings().ffmpegBinDirectory;
    const asset = store.getAssetStorage(input.assetId);
    const library = store.editorLibrary(input.contentId);
    const shot = library.scenes
      .find(({ sceneOrder }) => sceneOrder === input.sceneOrder)
      ?.shots.find(({ shotId, key }) => shotId === input.shotId && key === input.shotKey);
    const take = shot?.takes.find(
      ({ assetId, available }) => assetId === input.assetId && available,
    );
    if (!ffmpeg || asset?.sha256 !== input.fileSha256 || !take)
      throw new WorkflowRuntimeError('WORKFLOW_AI_CUT_SOURCE_UNAVAILABLE');
    const media = await runtime.draftTakeEvidence(take);
    const editorialDuration = input.span.endSeconds - input.span.startSeconds;
    if (media.unavailableReason || media.duration < 2 || editorialDuration < 2)
      throw new WorkflowRuntimeError('WORKFLOW_AI_CUT_SOURCE_UNAVAILABLE');
    const scope = { sceneOrder: input.sceneOrder, key: input.shotKey };
    const facts = await runtime.application.studioAiQcTakeFacts({
      contentId: input.contentId,
      assetId: input.assetId,
      shot: { sceneOrder: input.sceneOrder, shotId: input.shotId },
    });
    const count = 6;
    const times = Array.from(
      { length: count },
      (_, index) => (index * (media.duration - 0.1)) / (count - 1),
    );
    const files = times.map((_, index) => `f${index + 1}.jpg`);
    const directory = path.join(root, claim.attemptId);
    const counts = { take_frames: count };
    return production.dispatchOutbound(
      input.productionRunId,
      production.get(input.productionRunId).revision,
      {
        runtimeRoot: root,
        contextDirectory: directory,
        skillsRoot: root,
        skills: [],
        ledgers: [],
        references: [],
        manifest: { step: 'ai_cut', categories: ['take_frames'], counts },
      },
      async () => {
        const file = await runtime.assets.openManagedAsset(asset.internalRelativePath);
        const close = () => rm(directory, { recursive: true, force: true });
        let created = false;
        try {
          if ((await file.sha256()) !== input.fileSha256)
            throw new WorkflowRuntimeError('WORKFLOW_INPUT_STALE');
          await mkdir(directory);
          created = true;
          await runtime.aiQcTools.extractAiQcFrames(
            ffmpeg,
            file.absolutePath,
            directory,
            count,
            signal,
            { times },
          );
          const sizes = await Promise.all(
            files.map(async (name) => {
              const info = await stat(path.join(directory, name));
              if (!info.isFile() || info.size < 1)
                throw new WorkflowRuntimeError('WORKFLOW_AI_CUT_FRAME_MISSING');
              return info.size;
            }),
          );
          const bytes = sizes.reduce((sum, size) => sum + size, 0);
          return { context: bytes, bytes, counts, references: [], close };
        } catch (error) {
          if (created) await close();
          throw error;
        } finally {
          await file.close();
        }
      },
      async (stagedBytes) => {
        const timeoutMs = Date.parse(claim.deadlineAt) - Date.now();
        if (timeoutMs < 1_000 || signal.aborted)
          throw new WorkflowRuntimeError('WORKFLOW_AI_CUT_TIMEOUT');
        const config = settings();
        const started = performance.now();
        const answer = await supplier(config, directory).run(
          {
            requestId: claim.attemptId,
            prompt: `Examine the labelled frames of this one approved take. Suggest one continuous cut that preserves the action and avoids apparent faults. Use 2–${editorialDuration} seconds. Give inSec and outSec relative to the source. Write short reasons and risks in Vietnamese. Return the JSON object only.`,
            context: { files },
            responseFormat: 'json',
            jsonSchema: z.toJSONSchema(proposalSchema),
            timeoutMs,
          },
          { signal },
        );
        if (answer.status !== 'completed')
          throw new WorkflowRuntimeError(
            answer.status === 'timeout'
              ? 'WORKFLOW_AI_CUT_TIMEOUT'
              : 'WORKFLOW_AI_CUT_SUPPLIER_FAILED',
          );
        const raw = proposalSchema.parse(answer.json);
        const redact = createSupplierRedactor([root, config.agyPath, config.skillsFolder]);
        const proposal = validateAiCut(
          {
            ...raw,
            takeId: input.assetId,
            reasons: raw.reasons.map(redact),
            risks: raw.risks.map(redact),
          },
          {
            shot: scope,
            editorialDuration,
            continuity: [],
            partA: null,
            candidates: [
              {
                takeId: input.assetId,
                digest: input.fileSha256,
                duration: media.duration,
                human: 'Đạt',
                ai: null,
                clear: media.clear,
                edges: media.edges,
                findings: [],
                facts: { ...facts, promptSource: null, pass0: null },
              },
            ],
          },
        );
        return { proposal, stagedBytes, latencyMs: Math.round(performance.now() - started) };
      },
      () => {
        signal.throwIfAborted();
        runtime.workflow.verifyAiDispatch(claim);
      },
    );
  };
}
