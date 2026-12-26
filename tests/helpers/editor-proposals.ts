import type {
  EditProposalProducerV1,
  EditProposalProducerRequestV1,
  EditProposalV1,
  EditorOperation,
} from '../../packages/contracts/src/studio-editor';
import { StudioEditorService } from '../../packages/application/src/studio-editor';
import { editorHash } from '../../packages/persistence/src/studio-editor';
import { editorNow, type CommandFixture } from './editor-commands';
import { editorFixtureDigest } from './editor';

/** Both registrations run the same implementation; only immutable capability metadata differs. */
class SyntheticProducer implements EditProposalProducerV1 {
  public readonly identity;
  public constructor(
    public readonly basis: 'technical' | 'semantic',
    private readonly operations: EditorOperation[],
  ) {
    this.identity = { kind: `synthetic_${basis}`, name: `synthetic_${basis}`, version: 1 };
  }
  public produce(input: EditProposalProducerRequestV1) {
    if (input.cancellation.cancelled) return { kind: 'failed' as const, reasons: ['CANCELLED'] };
    const t = input.targetSnapshot;
    const body: Omit<EditProposalV1, 'proposalDigest'> = {
      schemaVersion: 1,
      proposalId: `proposal_${input.requestId}`,
      producer: this.identity,
      contentId: t.contentId,
      assemblyId: t.assemblyId,
      timelineId: t.timelineId,
      targetAssemblyRevision: t.assemblyRevision,
      targetTimelineRevision: t.timelineRevision,
      targetDocumentDigest: t.documentDigest,
      profileId: 'synthetic_profile',
      profileVersion: 1,
      profileDigest: input.profileDigest,
      sourceBindings: structuredClone(input.sourceBindings),
      operations: structuredClone(this.operations),
      evidence: input.sourceBindings.map((b, i) => ({
        evidenceId: `evidence_${i}`,
        assetId: b.assetId,
        sha256: b.sha256,
        coverage: 'frame',
        framePTS: '0',
        detectorName: 'synthetic',
        detectorVersion: 1,
      })),
      assessments: input.sourceBindings.slice(0, 1).map((b) => ({
        range: { sourceId: b.sourceId, inPTS: '0', outPTS: '1', timebase: { num: 1, den: 30 } },
        basis: this.basis,
        verdict: 'USABLE',
        confidence: null,
        reasons: ['SYNTHETIC_FRAME_ONLY'],
      })),
      uncertainty: { categories: [], missingEvidence: [], assumptions: [] },
      requiredValidation: [],
      createdAt: editorNow,
    };
    return { kind: 'proposal' as const, proposal: { ...body, proposalDigest: editorHash(body) } };
  }
}
export function proposalHarness(h: CommandFixture, operations: EditorOperation[]) {
  const registry = new Map<string, EditProposalProducerV1>([
    ['synthetic_technical@1', new SyntheticProducer('technical', operations)],
    ['synthetic_semantic@1', new SyntheticProducer('semantic', operations)],
  ]);
  const service = new StudioEditorService(h.store, registry);
  const request = (requestId: string): EditProposalProducerRequestV1 => {
    const head = h.head();
    const doc = head.data.document as EditProposalProducerRequestV1['targetSnapshot']['document'];
    const pins = [
      ...new Map(doc.clips.map((c) => [`${c.segmentId}:${c.segmentRevision}`, c])).values(),
    ];
    return {
      requestId,
      targetSnapshot: {
        contentId: h.content.id,
        assemblyId: 'assembly',
        assemblyRevision: h.store.editorRead({ kind: 'assembly', id: 'assembly' })!.revision,
        timelineId: 'timeline',
        timelineRevision: head.revision,
        documentDigest: editorHash(doc),
        document: structuredClone(doc),
      },
      sourceBindings: pins.map((c) =>
        h.store.editorProposalSourceBinding(c.segmentId, c.segmentRevision),
      ),
      profileDigest: editorFixtureDigest,
      findingsRefs: [],
      cancellation: { cancelled: false },
    };
  };
  const produce = (id: string, basis: 'technical' | 'semantic' = 'technical') => {
    const result = service.produceProposal(`synthetic_${basis}@1`, request(id), 'corr');
    if (result.kind !== 'proposal' || !('receipt' in result)) throw new Error('Expected proposal');
    return result;
  };
  return { registry, service, request, produce };
}
