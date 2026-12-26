import { useEffect, useRef, useState } from 'react';
import type { StudioBrowserClient } from '../../../packages/loopback-transport/src/browser-client/index';
import type { SegmentIntelligenceView } from '../../../packages/loopback-transport/src/contracts/browser';
import { Button } from './ui';
import { useI18n, type MessageKey } from './i18n';
import { technicalQcIntentErrorKey } from './technical-qc-error';

export function SegmentIntelligencePanel({
  client,
  contentId,
  assemblyId,
  segmentId,
  revisionKey,
  disabled = false,
  onUpdated,
  sourceLabel,
  assetLabel,
}: {
  client: Pick<
    StudioBrowserClient,
    'studioSegmentIntelligenceEvaluate' | 'studioSegmentIntelligenceRead'
  >;
  contentId: string;
  assemblyId: string;
  segmentId: string;
  revisionKey: string;
  disabled?: boolean;
  onUpdated?: () => void;
  sourceLabel?: string;
  assetLabel?: (assetId: string) => string;
}) {
  const { t } = useI18n();
  const [view, setView] = useState<SegmentIntelligenceView | null>(null);
  const [busy, setBusy] = useState(false),
    [failed, setFailed] = useState<MessageKey | null>(null);
  const epoch = useRef(0);
  const request = useRef<string | null>(null);
  const supported = Boolean(
    client.studioSegmentIntelligenceEvaluate && client.studioSegmentIntelligenceRead,
  );
  useEffect(() => {
    const current = ++epoch.current;
    setView(null);
    setBusy(false);
    setFailed(null);
    request.current = null;
    if (client.studioSegmentIntelligenceRead)
      void client
        .studioSegmentIntelligenceRead({ contentId, assemblyId, segmentId })
        .then((result) => {
          if (current === epoch.current) setView(result);
        })
        .catch((error: unknown) => {
          if (current === epoch.current) setFailed(technicalQcIntentErrorKey(error) ?? 'si.failed');
        });
    return () => {
      epoch.current++;
    };
  }, [client, contentId, assemblyId, segmentId, revisionKey]);
  const evaluate = async () => {
    if (!client.studioSegmentIntelligenceEvaluate || busy || disabled) return;
    const current = ++epoch.current;
    request.current ??= 'si_' + crypto.randomUUID();
    setBusy(true);
    setFailed(null);
    try {
      const result = await client.studioSegmentIntelligenceEvaluate({
        contentId,
        assemblyId,
        segmentId,
        clientRequestId: request.current,
      });
      if (epoch.current !== current) return;
      setView(result);
      request.current = null;
      onUpdated?.();
    } catch (error) {
      if (epoch.current === current) setFailed(technicalQcIntentErrorKey(error) ?? 'si.failed');
    } finally {
      if (epoch.current === current) setBusy(false);
    }
  };
  const e = view?.evaluation;
  return (
    <section aria-label={t('si.title')}>
      <h3>{t('si.title')}</h3>
      {sourceLabel && <p>{sourceLabel}</p>}
      <p>{t('si.technicalOnly')}</p>
      {!supported && <p role="status">{t('si.unsupported')}</p>}
      {failed && <p role="status">{t(failed)}</p>}
      <Button
        type="button"
        disabled={!supported || disabled || busy}
        onClick={() => void evaluate()}
      >
        {t('si.evaluate')}
      </Button>
      {e && (
        <div>
          <p>{e.decision.outcome}</p>
          <p>
            {t('si.quota', { used: e.directorBriefQuota.used, limit: e.directorBriefQuota.limit })}
          </p>
          {e.proposalReviewState && (
            <p>
              {t('si.reviewState')}: {t(`si.${e.proposalReviewState}`)}
            </p>
          )}
          <ul>
            {e.candidates.map((c) => (
              <li key={c.candidateId}>
                {assetLabel?.(c.assetId) ?? c.assetId}: {c.technical.status} · Pass 0 ·{' '}
                {Object.entries(c.axes)
                  .map(([axis, verdict]) => `${axis}: ${verdict}`)
                  .join(' · ')}
              </li>
            ))}
          </ul>
        </div>
      )}
    </section>
  );
}
