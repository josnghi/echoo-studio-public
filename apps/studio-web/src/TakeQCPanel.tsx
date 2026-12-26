import { useEffect, useRef, useState } from 'react';
import type { StudioBrowserClient } from '../../../packages/loopback-transport/src/browser-client/index';
import type { TechnicalQcView } from '../../../packages/loopback-transport/src/contracts/browser';
import { Button } from './ui';
import { technicalQcIntentErrorKey } from './technical-qc-error';
import { useI18n, type MessageKey } from './i18n';
const active = (state: string) => state === 'queued' || state === 'running';
const stateKey = (state: string): MessageKey =>
  (
    ({
      queued: 'qc.queued',
      running: 'qc.running',
      completed: 'qc.completed',
      completed_with_issues: 'qc.completed_with_issues',
      failed: 'qc.failed',
      needs_review: 'qc.needs_review',
      cancelled: 'qc.cancelled',
      insufficient: 'qc.insufficient',
      blocked: 'qc.blocked',
    }) as Record<string, MessageKey>
  )[state] ?? 'qc.unknown';
const outcomeKey = {
  TECHNICAL_PASS: 'qc.pass',
  TECHNICAL_WARN: 'qc.warn',
  TECHNICAL_FAIL: 'qc.fail',
  INSUFFICIENT_EVIDENCE: 'qc.evidence',
} as const;
function toolingErrorKey(code: unknown): MessageKey | null {
  if (code === 'WORKFLOW_TOOLING_MISSING') return 'qc.toolingMissing';
  if (code === 'WORKFLOW_TOOLING_UNSUPPORTED') return 'qc.toolingUnsupported';
  if (code === 'WORKFLOW_TOOLING_CHANGED') return 'qc.toolingChanged';
  return null;
}
function errorKey(error: unknown): MessageKey {
  const code = error && typeof error === 'object' && 'code' in error ? String(error.code) : '';
  const intent = technicalQcIntentErrorKey(error);
  if (intent) return intent;
  if (code === 'TECHNICAL_QC_DURATION_MISMATCH') return 'qc.duration';
  const tooling = toolingErrorKey(code);
  if (tooling) return tooling;
  if (code === 'TECHNICAL_QC_BINDING_UNAVAILABLE' || code === 'TECHNICAL_QC_UNAVAILABLE')
    return 'qc.unavailable';
  return 'qc.retry';
}
export function TakeQCPanel({
  client,
  contentId,
  assemblyId,
  segmentId,
  revisionKey,
  disabled = false,
  onUpdated,
  sourceLabel,
}: {
  client: Pick<StudioBrowserClient, 'studioTechnicalQcStart' | 'studioTechnicalQcRead'>;
  contentId: string;
  assemblyId: string;
  segmentId: string;
  revisionKey: string;
  disabled?: boolean;
  onUpdated?: () => void;
  sourceLabel?: string;
}) {
  const { t } = useI18n();
  const [view, setView] = useState<TechnicalQcView | null>(null),
    [runId, setRunId] = useState<string | null>(null),
    [starting, setStarting] = useState(false),
    [error, setError] = useState<MessageKey | null>(null);
  const epoch = useRef(0),
    requestId = useRef<string | null>(null),
    updated = useRef(onUpdated),
    announced = useRef<string | null>(null);
  updated.current = onUpdated;
  useEffect(() => {
    const current = ++epoch.current;
    let alive = true,
      timer: ReturnType<typeof setTimeout> | undefined;
    let tracked = runId;
    setView(null);
    setError(null);
    setStarting(false);
    requestId.current = null;
    const poll = async () => {
      if (!client.studioTechnicalQcRead || !client.studioTechnicalQcStart) {
        setError('qc.unsupported');
        return;
      }
      try {
        const next = await client.studioTechnicalQcRead({
          contentId,
          assemblyId,
          segmentId,
          ...(tracked ? { runId: tracked } : {}),
        });
        if (!alive || epoch.current !== current) return;
        setView(next);
        setError(null);
        tracked = next.run?.runId ?? tracked;
        if (next.run && active(next.run.state)) timer = setTimeout(() => void poll(), 1500);
        else if (next.run && announced.current !== next.run.runId) {
          announced.current = next.run.runId;
          updated.current?.();
        }
      } catch (e) {
        if (alive && epoch.current === current) setError(errorKey(e));
      }
    };
    void poll();
    return () => {
      alive = false;
      epoch.current++;
      if (timer !== undefined) clearTimeout(timer);
    };
  }, [client, contentId, assemblyId, segmentId, revisionKey, runId]);
  const start = async () => {
    if (!client.studioTechnicalQcStart || !client.studioTechnicalQcRead) {
      setError('qc.unsupported');
      return;
    }
    const current = ++epoch.current;
    setStarting(true);
    setError(null);
    requestId.current ??= 'tqc_' + crypto.randomUUID();
    try {
      const run = await client.studioTechnicalQcStart({
        contentId,
        assemblyId,
        segmentId,
        clientRequestId: requestId.current,
      });
      if (epoch.current !== current) return;
      requestId.current = null;
      setRunId(run.runId);
      setView({ contractVersion: 1, run, results: [], conformState: null });
    } catch (e) {
      if (epoch.current === current) setError(errorKey(e));
    } finally {
      if (epoch.current === current) setStarting(false);
    }
  };
  const result = view?.results.find((r) => r.runId === view.run?.runId && r.result)?.result;
  const insufficient = view?.run?.outputs.some(
    (o) => o.kind === 'outcome' && o.reason === 'INSUFFICIENT_FOOTAGE',
  );
  const toolingRefusal = view?.run?.steps
    .map((step) => toolingErrorKey(step.reason))
    .find((key) => key !== null);
  return (
    <section aria-label={t('qc.title')}>
      <h3>{t('qc.title')}</h3>
      {sourceLabel && <p>{sourceLabel}</p>}
      <Button
        type="button"
        disabled={
          disabled ||
          !client.studioTechnicalQcStart ||
          !client.studioTechnicalQcRead ||
          starting ||
          !!(view?.run && active(view.run.state))
        }
        onClick={() => void start()}
      >
        {t('qc.start')}
      </Button>
      {error && <p role={error === 'qc.unsupported' ? 'status' : 'alert'}>{t(error)}</p>}
      {!error && toolingRefusal && <p role="alert">{t(toolingRefusal)}</p>}
      {view?.run ? (
        <p role="status">{t(stateKey(view.run.state))}</p>
      ) : (
        !error && <p>{t('qc.idle')}</p>
      )}
      {insufficient && <p>{t('qc.insufficient')}</p>}
      {result?.state === 'report_corrupt' && <p role="alert">{t('qc.corrupt')}</p>}
      {result?.state === 'published' && (
        <div>
          <strong>{t('qc.stored')}</strong>
          <p>{t(outcomeKey[result.outcome])}</p>
          <p>{t(result.coverage.coverageComplete ? 'qc.covered' : 'qc.partial')}</p>
          <p>
            {t('qc.range', {
              in: result.coverage.clipRange.inPTS,
              out: result.coverage.clipRange.outPTS,
              num: result.coverage.clipRange.timebase.num,
              den: result.coverage.clipRange.timebase.den,
            })}
          </p>
          <ul>
            {result.findings.map((f, i) => (
              <li key={i}>
                {t('qc.finding', {
                  kind: t(('qc.' + f.kind) as MessageKey),
                  severity: t(('qc.' + f.severity) as MessageKey),
                  in: f.inPTS,
                  out: f.outPTS,
                  num: f.timebase.num,
                  den: f.timebase.den,
                })}
              </li>
            ))}
          </ul>
        </div>
      )}
      {view?.conformState === 'CONFORM_NOT_AVAILABLE' && <p>{t('qc.conform')}</p>}
    </section>
  );
}
