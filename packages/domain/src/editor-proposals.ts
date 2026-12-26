import type { EditProposalV1 } from '../../contracts/src/studio-editor';
import {
  EditorError,
  editProposalV1Schema,
  EDITOR_LIMITS,
} from '../../contracts/src/studio-editor';
import { editorTime } from './editor';
import { parseEditorOperations } from './editor-commands';

/** Hashing is supplied by the host; validation is pure and has no filesystem or network port. */
export function validateEditProposal(
  value: unknown,
  hash: (value: unknown) => string,
): EditProposalV1 {
  const parsed = editProposalV1Schema.safeParse(value);
  if (
    !parsed.success ||
    new TextEncoder().encode(JSON.stringify(value)).byteLength > EDITOR_LIMITS.documentBytes
  )
    throw new EditorError('EDITOR_PROPOSAL_INVALID');
  const p = parsed.data;
  const { proposalDigest, ...body } = p;
  if (
    hash(body) !== proposalDigest ||
    (p.expiresAt && Date.parse(p.expiresAt) < Date.parse(p.createdAt))
  )
    throw new EditorError('EDITOR_PROPOSAL_INVALID');
  const unique = (values: string[]) => {
    if (new Set(values).size !== values.length) throw new EditorError('EDITOR_PROPOSAL_INVALID');
  };
  unique(
    p.sourceBindings.map(
      (b) =>
        `${b.sourceId}:${b.segmentId ?? ''}:${b.segmentRevision === undefined ? '' : String(b.segmentRevision)}`,
    ),
  );
  unique(p.evidence.map((e) => e.evidenceId));
  try {
    parseEditorOperations(p.operations);
    if (p.operations.some((op) => ['undo', 'redo', 'restoreRevision'].includes(op.kind)))
      throw new EditorError('EDITOR_PROPOSAL_INVALID');
    const range = (r: { sourceId: string; inPTS: string; outPTS: string }) => {
      if (
        !p.sourceBindings.some((b) => b.sourceId === r.sourceId) ||
        editorTime(r.inPTS) >= editorTime(r.outPTS)
      )
        throw new EditorError('EDITOR_PROPOSAL_INVALID');
    };
    for (const e of p.evidence) {
      const binding = p.sourceBindings.find(
        (b) =>
          b.assetId === e.assetId &&
          b.sha256 === e.sha256 &&
          (!e.sourceRange || e.sourceRange.sourceId === b.sourceId),
      );
      if (!binding || (e.framePTS !== undefined && e.coverage !== 'frame'))
        throw new EditorError('EDITOR_PROPOSAL_INVALID');
      if (e.sourceRange) {
        range(e.sourceRange);
        if (
          e.framePTS !== undefined &&
          (editorTime(e.framePTS) < editorTime(e.sourceRange.inPTS) ||
            editorTime(e.framePTS) >= editorTime(e.sourceRange.outPTS))
        )
          throw new EditorError('EDITOR_PROPOSAL_INVALID');
      }
    }
    for (const a of p.assessments) {
      range(a.range);
    }
    for (const r of [
      ...(p.technicalCoverage?.inspected ?? []),
      ...(p.technicalCoverage?.unknown ?? []),
    ])
      range(r);
  } catch {
    throw new EditorError('EDITOR_PROPOSAL_INVALID');
  }
  return p;
}
