import {
  AiDraftCutService,
  type DraftTakeEvidence,
  type DraftEvidencePort,
} from '../../../packages/application/src/ai-draft-cut';
import type { StudioAiQcService } from '../../../packages/application/src/studio-ai-qc';
import type { EchooRuntime } from './runtime';
import { qcFindingRange } from '../../../packages/domain/src/ai-draft-cut';

/** Read existing advisory evaluations only. This path cannot request an AI evaluation. */
export function configureAiDraftCut(runtime: EchooRuntime, qc: StudioAiQcService) {
  runtime.application.configureAiDraftCut(
    new AiDraftCutService(runtime.store, createDraftEvidence(runtime, qc)),
  );
}
export function createDraftEvidence(
  runtime: EchooRuntime,
  qc: StudioAiQcService,
): DraftEvidencePort {
  return {
    take: async (contentId, take): Promise<DraftTakeEvidence> => {
      const latest = qc.latestCompleted({ contentId, assetId: take.assetId });
      const human = runtime.store.aiQcRepository().latest(take.sha256)?.verdict ?? null;
      const job = latest?.takeDigest === take.sha256 ? latest : null;
      const frames = job?.frames ?? [];
      const item = await runtime
        .draftTakeEvidence(take)
        .catch((error: unknown): DraftTakeEvidence => ({
          assetId: take.assetId,
          sha256: take.sha256,
          createdAt: take.jobCreatedAt,
          duration: 0,
          sourceId: take.source?.sourceId ?? null,
          probe: null,
          human,
          ai: job?.result?.verdict ?? null,
          pass0: false,
          edges: [],
          clear: [],
          unavailableReason: (error as { code?: string }).code ?? 'không đọc được probe của take',
        }));
      return {
        ...item,
        human,
        ai: job?.result?.verdict ?? null,
        clear: (job?.result?.findings ?? [])
          .filter((f) => f.certainty === 'clear')
          .map((f) => {
            const at = frames.find((frame) => frame.file === f.frameFile)?.seconds ?? 0;
            return {
              ...qcFindingRange(
                f.timecode,
                at,
                frames.map((frame) => frame.seconds),
                item.duration,
              ),
              reason: `${f.observed} (AI QC; khoảng ảnh mẫu nếu không có khoảng thời gian)`,
            };
          }),
      };
    },
  };
}
