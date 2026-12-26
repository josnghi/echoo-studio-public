import { createHash } from 'node:crypto';
import type { GenerationIntent } from '../../../../packages/contracts/src/live-execution';
import type {
  ProductionItem,
  ProductionRun,
} from '../../../../packages/contracts/src/production-run';
import { productionJobConfigSchema } from '../../../../packages/contracts/src/production-run';
import { editorSha256 } from '../../../../packages/domain/src/editor-canonical';

export function productionVideoConfig(
  run: Pick<ProductionRun, 'projectId' | 'contentId'>,
  item: Pick<ProductionItem, 'shotId' | 'scriptRevision' | 'shotContentRevision'>,
  intent: GenerationIntent,
) {
  const settings = intent.settings;
  return productionJobConfigSchema.safeParse({
    projectId: run.projectId,
    contentId: run.contentId,
    shotId: item.shotId,
    scriptRevision: item.scriptRevision,
    shotContentRevision: item.shotContentRevision,
    promptDigest: createHash('sha256').update(intent.prompt, 'utf8').digest('hex'),
    provider: 'google_flow',
    model: settings.model,
    mode: settings.mediaType === 'video' ? (settings.videoMode ?? 'Frames') : '',
    referenceIdentityDigests: intent.references.map(editorSha256),
    durationSeconds:
      settings.mediaType === 'video' && /^[1-9]\d*s$/u.test(settings.duration)
        ? Number(settings.duration.slice(0, -1))
        : undefined,
    resolution: settings.mediaType === 'video' ? settings.resolution : '',
    aspectRatio: settings.aspectRatio,
    quantity: settings.batchCount,
  });
}
