import { SegmentIntelligenceServiceError } from '../../contracts/src/studio-editor';
import { buildSelectionProfile } from '../../domain/src/segment-candidates';
import { editorSha256 } from '../../domain/src/editor-canonical';
import {
  TechnicalQcRequestService,
  type TechnicalQcDataPort,
} from './technical-qc-request-service';

import {
  segmentIntelligenceEvaluateSchema,
  segmentIntelligenceReadSchema,
  type SegmentIntelligenceRead,
  type SegmentIntelligencePins,
} from '../../contracts/src/studio-segment-intelligence';
export {
  segmentIntelligenceEvaluateSchema,
  segmentIntelligenceReadSchema,
  type SegmentIntelligenceRead,
  type SegmentIntelligencePins,
} from '../../contracts/src/studio-segment-intelligence';

import type {
  SegmentIntelligenceEvaluation,
  SegmentIntelligenceView,
} from '../../contracts/src/studio-segment-intelligence';
export type {
  SegmentIntelligenceEvaluation,
  SegmentIntelligenceView,
} from '../../contracts/src/studio-segment-intelligence';

export interface SegmentIntelligencePersistencePort {
  evaluateSegmentIntelligence(input: SegmentIntelligencePins): SegmentIntelligenceEvaluation;
  readSegmentIntelligence(input: SegmentIntelligenceRead): SegmentIntelligenceEvaluation | null;
}

/** Person-triggered composition over durable Director bindings. Never executes a runtime step. */
export class StudioSegmentIntelligenceService {
  public constructor(
    private readonly data: TechnicalQcDataPort,
    private readonly store: SegmentIntelligencePersistencePort,
    private readonly routeDurationsForAsset: (assetId: string) => readonly string[] = () => [],
  ) {}

  public async evaluate(value: unknown): Promise<SegmentIntelligenceView> {
    const parsed = segmentIntelligenceEvaluateSchema.safeParse(value);
    if (!parsed.success)
      throw new SegmentIntelligenceServiceError('SEGMENT_INTELLIGENCE_INPUT_INVALID', 'input');
    const input = parsed.data;
    // Reuse I4's authoritative segment -> clip/source -> current Director specification chain.
    // The builder reads only; both runtime methods are deliberately unavailable.
    const unavailable = (): never => {
      throw new SegmentIntelligenceServiceError(
        'SEGMENT_INTELLIGENCE_RUNTIME_FORBIDDEN',
        'runtime',
      );
    };
    const builder = new TechnicalQcRequestService(this.data, {
      start: unavailable,
      get: unavailable,
    });
    const before = this.data.editorLibrary(input.contentId);
    const request = await builder.build(input);
    const item = request.executionInput.items[0];
    if (!item)
      throw new SegmentIntelligenceServiceError('SEGMENT_INTELLIGENCE_INPUT_STALE', 'item');
    const shot = before.scenes
      .flatMap((s) => s.shots)
      .find((s) => s.owner?.ownerId === item.ownerId);
    if (!shot)
      throw new SegmentIntelligenceServiceError('SEGMENT_INTELLIGENCE_INPUT_STALE', 'shot');
    const source = item.intent;
    return {
      contractVersion: 1,
      evaluation: this.store.evaluateSegmentIntelligence({
        ...input,
        item,
        contentRevision: request.manifest.inputSnapshot.contentRevision,
        scriptRevision: request.manifest.inputSnapshot.scriptRevision,
        shotId: source.scope.shotId ?? '',
        shotSpecId: source.shotSpecId,
        shotSpecRevision: source.shotSpecRevision,
        shotViewDigest: editorSha256(shot),
        profile: buildSelectionProfile(),
        routeDurations: this.routeDurationsForAsset(item.asset.assetId),
      }),
    };
  }

  public read(value: unknown): SegmentIntelligenceView {
    const parsed = segmentIntelligenceReadSchema.safeParse(value);
    if (!parsed.success)
      throw new SegmentIntelligenceServiceError('SEGMENT_INTELLIGENCE_INPUT_INVALID', 'input');
    return { contractVersion: 1, evaluation: this.store.readSegmentIntelligence(parsed.data) };
  }
}
