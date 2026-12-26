import { useEffect, useRef, useState } from 'react';
import type { StudioBrowserClient } from '../../../packages/loopback-transport/src/browser-client/index';
import { Button } from './ui';
import { useI18n, type MessageKey } from './i18n';
import type { TimelineDocumentV1 } from '../../../packages/loopback-transport/src/contracts/index';
type Row = {
  proposalId: string;
  proposalDigest: string;
  reviewRevision: number;
  targetTimelineRevision: number;
  state: string;
};
type ReviewDocument = {
  proposalId: string;
  proposalDigest: string;
  timelineId: string;
  operations: Array<
    | {
        kind: 'trim';
        clipId: string | null;
        edge: 'in' | 'out';
        sourceInPTS: string;
        sourceOutPTS: string;
      }
    | {
        kind: 'replaceTake';
        clipId: string | null;
        segmentId: string;
        segmentRevision: number;
        sourceInPTS: string;
      }
    | { kind: 'other' }
  >;
};
/** Display projection of the existing transport read; the root command remains the validator. */
function reviewDocument(value: unknown): ReviewDocument | null {
  if (
    value === null ||
    typeof value !== 'object' ||
    !('proposalId' in value) ||
    typeof value.proposalId !== 'string' ||
    !('proposalDigest' in value) ||
    typeof value.proposalDigest !== 'string' ||
    !('timelineId' in value) ||
    typeof value.timelineId !== 'string' ||
    !('operations' in value) ||
    !Array.isArray(value.operations)
  )
    return null;
  const operations: ReviewDocument['operations'] = value.operations.map((raw: unknown) => {
    if (
      raw !== null &&
      typeof raw === 'object' &&
      'kind' in raw &&
      raw.kind === 'replaceTake' &&
      'segmentId' in raw &&
      typeof raw.segmentId === 'string' &&
      'segmentRevision' in raw &&
      typeof raw.segmentRevision === 'number' &&
      Number.isSafeInteger(raw.segmentRevision) &&
      raw.segmentRevision >= 1 &&
      'sourceInPTS' in raw &&
      typeof raw.sourceInPTS === 'string' &&
      /^[0-9]{1,19}$/u.test(raw.sourceInPTS)
    )
      return {
        kind: 'replaceTake',
        clipId: 'clipId' in raw && typeof raw.clipId === 'string' ? raw.clipId : null,
        segmentId: raw.segmentId,
        segmentRevision: raw.segmentRevision,
        sourceInPTS: raw.sourceInPTS,
      };
    if (
      raw !== null &&
      typeof raw === 'object' &&
      'kind' in raw &&
      raw.kind === 'trim' &&
      'edge' in raw &&
      (raw.edge === 'in' || raw.edge === 'out') &&
      'sourceInPTS' in raw &&
      typeof raw.sourceInPTS === 'string' &&
      /^[0-9]{1,19}$/u.test(raw.sourceInPTS) &&
      'sourceOutPTS' in raw &&
      typeof raw.sourceOutPTS === 'string' &&
      /^[0-9]{1,19}$/u.test(raw.sourceOutPTS)
    )
      return {
        kind: 'trim',
        clipId: 'clipId' in raw && typeof raw.clipId === 'string' ? raw.clipId : null,
        edge: raw.edge,
        sourceInPTS: raw.sourceInPTS,
        sourceOutPTS: raw.sourceOutPTS,
      };
    return { kind: 'other' };
  });
  return {
    proposalId: value.proposalId,
    proposalDigest: value.proposalDigest,
    timelineId: value.timelineId,
    operations,
  };
}
function pendingRow(value: unknown): value is Row {
  if (value === null || typeof value !== 'object') return false;
  return (
    'proposalId' in value &&
    typeof value.proposalId === 'string' &&
    'proposalDigest' in value &&
    typeof value.proposalDigest === 'string' &&
    'reviewRevision' in value &&
    typeof value.reviewRevision === 'number' &&
    'targetTimelineRevision' in value &&
    typeof value.targetTimelineRevision === 'number' &&
    'state' in value &&
    value.state === 'pending'
  );
}
const policy = {
  id: 'person_review',
  version: 1,
  digest: 'd93228ff1f212acee8eae3e18879cb54bc18fae2b927a7a4a6713ec0a829ad49',
  mode: 'review_each',
} as const;
export function ProposalReview({
  client,
  timelineId,
  revisionKey,
  disabled = false,
  onChanged,
  document,
  segmentLabel,
  segmentTimebase,
}: {
  client: Pick<StudioBrowserClient, 'studioEditorRead' | 'studioEditorRootCommand'>;
  timelineId: string;
  revisionKey: string;
  disabled?: boolean;
  onChanged?: () => void | Promise<void>;
  document?: Pick<TimelineDocumentV1, 'clips' | 'linkedGroups'>;
  segmentLabel?: (segmentId: string) => string;
  segmentTimebase?: (segmentId: string) => { num: number; den: number } | undefined;
}) {
  const { t } = useI18n();
  const [rows, setRows] = useState<Row[]>([]),
    [selected, setSelected] = useState<{ row: Row; proposal: ReviewDocument } | null>(null),
    [busy, setBusy] = useState(false),
    [message, setMessage] = useState<MessageKey | null>(null),
    [refresh, setRefresh] = useState(0);
  const epoch = useRef(0),
    command = useRef<{ key: string; id: string } | null>(null);
  useEffect(() => {
    const current = ++epoch.current;
    setRows([]);
    setSelected(null);
    setMessage(null);
    setBusy(false);
    command.current = null;
    if (!client.studioEditorRead || !client.studioEditorRootCommand) {
      setMessage('proposal.unsupported');
      return;
    }
    void client
      .studioEditorRead({ kind: 'proposals', id: timelineId })
      .then((record) => {
        if (epoch.current !== current) return;
        const list = record?.data.proposals;
        setRows(Array.isArray(list) ? list.filter(pendingRow) : []);
      })
      .catch(() => {
        if (epoch.current === current) setMessage('proposal.failed');
      });
    return () => {
      epoch.current++;
    };
  }, [client, timelineId, revisionKey, refresh]);
  const inspect = async (row: Row) => {
    if (!client.studioEditorRead) {
      setMessage('proposal.unsupported');
      return;
    }
    const current = epoch.current;
    setBusy(true);
    setMessage(null);
    setSelected(null);
    try {
      const record = await client.studioEditorRead({ kind: 'proposal', id: row.proposalId });
      if (epoch.current !== current) return;
      const p = reviewDocument(record?.data.document);
      if (
        p?.proposalId !== row.proposalId ||
        p.timelineId !== timelineId ||
        p.proposalDigest !== row.proposalDigest
      )
        throw Error('stale');
      setSelected({ row, proposal: p });
    } catch {
      if (epoch.current === current) setMessage('proposal.stale');
    } finally {
      if (epoch.current === current) setBusy(false);
    }
  };
  const act = async (kind: 'applyProposal' | 'rejectProposal') => {
    if (!client.studioEditorRootCommand) {
      setMessage('proposal.unsupported');
      return;
    }
    if (!selected) return;
    const current = epoch.current,
      { row, proposal: p } = selected,
      key = kind + ':' + p.proposalId;
    if (command.current?.key !== key)
      command.current = { key, id: 'review_' + crypto.randomUUID() };
    setBusy(true);
    setMessage(null);
    try {
      await client.studioEditorRootCommand({
        schemaVersion: 1,
        commandId: command.current.id,
        actorKind: 'person',
        kind,
        proposalId: p.proposalId,
        proposalDigest: p.proposalDigest,
        expectedReviewRevision: row.reviewRevision,
        ...(kind === 'applyProposal'
          ? { expectedTimelineRevision: row.targetTimelineRevision, applyPolicy: policy }
          : {}),
      });
      if (epoch.current !== current) return;
      setRows((all) => all.filter((r) => r.proposalId !== p.proposalId));
      setSelected(null);
      command.current = null;
      setMessage(kind === 'applyProposal' ? 'proposal.applied' : 'proposal.rejected');
      await onChanged?.();
    } catch (error) {
      if (epoch.current !== current) return;
      const code = error && typeof error === 'object' && 'code' in error ? String(error.code) : '';
      setMessage(
        code === 'EDITOR_LINKED_GROUP_DIVERGED'
          ? 'editor.error.EDITOR_LINKED_GROUP_DIVERGED'
          : [
                'EDITOR_PROPOSAL_STALE',
                'EDITOR_REVISION_CONFLICT',
                'EDITOR_HISTORY_CONFLICT',
              ].includes(code)
            ? 'proposal.stale'
            : 'proposal.failed',
      );
    } finally {
      if (epoch.current === current) setBusy(false);
    }
  };
  const linkedOperation = (op: ReviewDocument['operations'][number]) => {
    if (op.kind === 'other') return false;
    const clip = document?.clips.find((c) => !c.archived && c.id === op.clipId);
    return (
      !!clip?.linkedGroupId &&
      !!document?.linkedGroups.some(
        (group) =>
          group.id === clip.linkedGroupId &&
          group.clipIds.includes(clip.id) &&
          group.clipIds.length > 1,
      )
    );
  };
  const slipText = (op: ReviewDocument['operations'][number]) => {
    if (op.kind !== 'replaceTake') return null;
    const clip = document?.clips.find((c) => !c.archived && c.id === op.clipId);
    if (clip?.segmentId !== op.segmentId || clip.segmentRevision !== op.segmentRevision)
      return null;
    const tb = segmentTimebase?.(op.segmentId);
    if (!tb) return t('proposal.slipPTS', { in: op.sourceInPTS });
    const delta = (Number(BigInt(op.sourceInPTS) - BigInt(clip.sourceInPTS)) * tb.num) / tb.den;
    return t('proposal.slip', {
      offset: (delta >= 0 ? '+' : '') + String(Number(delta.toFixed(3))),
    });
  };
  return (
    <section aria-label={t('proposal.title')}>
      <h3>{t('proposal.title')}</h3>
      <Button type="button" disabled={busy} onClick={() => setRefresh((n) => n + 1)}>
        {t('proposal.refresh')}
      </Button>
      {message && <p role="status">{t(message)}</p>}
      {!rows.length && <p>{t('proposal.empty')}</p>}
      {rows.map((row) => (
        <div key={row.proposalId}>
          <p>{t('proposal.pending')}</p>
          <Button type="button" disabled={busy || disabled} onClick={() => void inspect(row)}>
            {t('proposal.details')}
          </Button>
          {selected?.row.proposalId === row.proposalId && (
            <div>
              <p>
                {t('proposal.summary', {
                  count: selected.proposal.operations.length,
                  revision: row.targetTimelineRevision,
                })}
              </p>
              <ul>
                {selected.proposal.operations.map((op, i) => (
                  <li key={i}>
                    {segmentLabel && op.kind !== 'other' && (
                      <span>
                        {segmentLabel(
                          op.kind === 'replaceTake'
                            ? op.segmentId
                            : (document?.clips.find((c) => c.id === op.clipId)?.segmentId ?? ''),
                        )}{' '}
                        ·{' '}
                      </span>
                    )}
                    {linkedOperation(op) && <strong>{t('editor.linkedUnit')}: </strong>}
                    {op.kind === 'trim'
                      ? t('proposal.trim', {
                          edge: t(op.edge === 'in' ? 'proposal.edgeIn' : 'proposal.edgeOut'),
                          in: op.sourceInPTS,
                          out: op.sourceOutPTS,
                        })
                      : op.kind === 'replaceTake'
                        ? (slipText(op) ??
                          t('proposal.replaceTake', {
                            segment: op.segmentId,
                            revision: op.segmentRevision,
                            in: op.sourceInPTS,
                          }))
                        : t('proposal.otherOperation')}
                  </li>
                ))}
              </ul>
              <Button
                type="button"
                disabled={busy || disabled}
                onClick={() => void act('applyProposal')}
              >
                {t('proposal.apply')}
              </Button>
              <Button type="button" disabled title={t('proposal.modifyUnavailable')}>
                {t('proposal.modify')}
              </Button>
              <p>{t('proposal.modifyUnavailable')}</p>
              <Button
                type="button"
                disabled={busy || disabled}
                onClick={() => void act('rejectProposal')}
              >
                {t('proposal.reject')}
              </Button>
            </div>
          )}
        </div>
      ))}
    </section>
  );
}
