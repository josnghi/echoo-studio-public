import { useEffect, useRef, useState } from 'react';
import type {
  GenerationPreparationView,
  PreparationBinding,
  PreparationRequest,
  StudioGenerationPreparationServices,
} from '../../../packages/loopback-transport/src/contracts/generation';
import { newClientRequestId } from '../../../packages/loopback-transport/src/contracts/client-request';
import { useI18n, type MessageKey } from './i18n';
import { useStudioErrors } from './StudioErrors';

/** Get is polled once per second while queued/running, never overlapping (E1 §5). */
export const PREPARATION_POLL_MS = 1_000;

export type PreparedReview = {
  binding: PreparationBinding;
  exactQuote: number;
  expiresAt: string;
};

const REFUSAL_COPY: Partial<Record<string, MessageKey>> = {
  PREPARATION_EXPIRED: 'prepare.expired',
  PREPARATION_INPUT_CHANGED: 'prepare.invalidated',
  PREPARATION_RUNTIME_CHANGED: 'prepare.invalidated',
  PREPARATION_SESSION_CHANGED: 'prepare.invalidated',
  PREPARATION_INTERRUPTED: 'prepare.invalidated',
  PREPARATION_CLOCK_INVALID: 'prepare.invalidated',
  PREPARATION_DURATION_DERIVED_MISMATCH: 'prepare.durationMismatch',
  PREPARATION_QUOTE_UNAVAILABLE: 'prepare.quoteChanged',
  PREPARATION_QUOTE_CHANGED: 'prepare.quoteChanged',
  PREPARATION_ACCOUNT_UNVERIFIABLE: 'prepare.provenance',
  PREPARATION_REFERENCE_PROVENANCE_REQUIRED: 'prepare.provenance',
  PREPARATION_PROJECT_MISMATCH: 'prepare.wrongProject',
  CHROME_NOT_ECHOO_OWNED: 'prepare.chromeGuard',
  PREPARATION_COMPOSER_NOT_EMPTY: 'prepare.composerNotEmpty',
  PREPARATION_CLEANUP_UNCONFIRMED: 'prepare.cleanupUnknown',
  PREPARATION_CANCELLED: 'prepare.cancelled',
};

function active(view: GenerationPreparationView | undefined): boolean {
  return view?.state === 'queued' || view?.state === 'running';
}

/**
 * The explicit, zero-Create "Chuẩn bị với Flow" step for the one prepared route (WS-B1-GEN E2, E1
 * §9). It only requests, reads and cancels a preparation; approval and start stay the surface's
 * existing explicit controls. Every call goes through the Studio error capture, so a 401/403 shows
 * "Tải lại phiên" and nothing is retried or replayed automatically.
 */
export function GenerationPreparationPanel({
  client,
  request,
  disabled = false,
  onReviewRequested,
  onInvalidated,
  savedDuration,
  onAcceptDuration,
}: {
  client: Partial<StudioGenerationPreparationServices>;
  /** The saved draft's request, or null while there are unsaved edits. Each click gets a new id. */
  request: Omit<PreparationRequest, 'clientRequestId'> | null;
  disabled?: boolean;
  onReviewRequested: (review: PreparedReview) => void;
  /** The saved length, shown beside Flow's derived one. */
  savedDuration?: string;
  /**
   * Saves Flow's derived length as the person's choice (one click). The panel then prepares again
   * with the newly saved draft; nothing changes without that click.
   */
  onAcceptDuration?: (observed: string) => Promise<boolean>;
  /** The shown preparation no longer stands; any review built on it must close. */
  onInvalidated?: () => void;
}) {
  const { t } = useI18n();
  const errors = useStudioErrors();
  const [view, setView] = useState<GenerationPreparationView>();
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const [now, setNow] = useState(() => Date.now());
  // Set after the person accepts Flow's length; the next saved request is prepared once.
  // Holds the request that was current when the person accepted Flow's length; the next, different
  // (newly saved) request is prepared once.
  const [prepareAfterSave, setPrepareAfterSave] = useState<string>();
  const mounted = useRef(true);
  const polling = useRef(false);
  useEffect(
    () => () => {
      mounted.current = false;
    },
    [],
  );

  // One Get at a time, only while the durable row is queued/running; stops on a terminal state,
  // unmount or any captured error (including 401/403). A timeout never mints a new request id.
  useEffect(() => {
    if (!active(view) || !view || !client.studioGenerationPreparationGet) return;
    const id = view.id;
    const timer = setTimeout(() => {
      if (polling.current) return;
      polling.current = true;
      void errors
        .capture(async () => client.studioGenerationPreparationGet?.({ id }), {})
        .then((next) => {
          polling.current = false;
          if (mounted.current) {
            setFailed(!next);
            if (next) setView(next);
          }
        });
    }, PREPARATION_POLL_MS);
    return () => clearTimeout(timer);
  }, [view, client, errors]);

  // The countdown is display only; eligibility is always the server's Get answer.
  useEffect(() => {
    if (view?.state !== 'ready' || view.eligibility !== 'eligible') return;
    const timer = setInterval(() => setNow(Date.now()), 1_000);
    return () => clearInterval(timer);
  }, [view]);

  useEffect(() => {
    if (view && view.eligibility !== 'eligible' && view.eligibility !== 'not_ready')
      onInvalidated?.();
  }, [view, onInvalidated]);

  useEffect(() => {
    if (prepareAfterSave === undefined || !request) return;
    if (JSON.stringify(request) === prepareAfterSave) return;
    setPrepareAfterSave(undefined);
    void start();
  }, [prepareAfterSave, request]);

  const start = async () => {
    if (!client.studioGenerationPreparationRequest || !request || busy || active(view)) return;
    setBusy(true);
    setFailed(false);
    const created = await errors.capture(
      async () =>
        client.studioGenerationPreparationRequest?.({
          ...request,
          clientRequestId: newClientRequestId(),
        }),
      {},
    );
    if (mounted.current) {
      setFailed(!created);
      if (created) setView(created);
      setBusy(false);
    }
  };
  const cancel = async () => {
    if (!view || busy || view.cancelRequested || !client.studioGenerationPreparationCancel) return;
    setBusy(true);
    setFailed(false);
    const next = await errors.capture(
      async () =>
        client.studioGenerationPreparationCancel?.({
          id: view.id,
          expectedRevision: view.revision,
        }),
      {},
    );
    if (mounted.current) {
      setFailed(!next);
      if (next) setView(next);
      setBusy(false);
    }
  };

  const observedDuration =
    view?.refusal?.code === 'PREPARATION_DURATION_DERIVED_MISMATCH'
      ? view.refusal.observedDuration
      : undefined;
  const acceptDuration = async () => {
    if (!observedDuration || !onAcceptDuration || busy) return;
    setBusy(true);
    const saved = await onAcceptDuration(observedDuration);
    if (mounted.current) {
      setBusy(false);
      if (saved) {
        setView(undefined);
        setPrepareAfterSave(JSON.stringify(request));
      }
    }
  };
  const review = view?.review;
  const eligible = view?.state === 'ready' && view.eligibility === 'eligible' && review;
  const refusalKey = view?.refusal ? REFUSAL_COPY[view.refusal.code] : undefined;
  const message = !view
    ? null
    : view.state === 'queued'
      ? t('prepare.queued')
      : view.state === 'running'
        ? t(
            view.cancelRequested
              ? 'prepare.cancelRequested'
              : view.refusal?.code === 'PREPARATION_CLEANUP_UNCONFIRMED'
                ? 'prepare.cleanupUnknown'
                : 'prepare.running',
          )
        : eligible
          ? t('prepare.ready')
          : view.eligibility === 'bound'
            ? t('prepare.bound')
            : view.eligibility === 'expired'
              ? t('prepare.expired')
              : observedDuration
                ? t('prepare.durationObserved', {
                    observed: observedDuration,
                    saved: savedDuration ?? '',
                  })
                : refusalKey
                  ? t(refusalKey)
                  : view.state === 'cancelled'
                    ? t('prepare.cancelled')
                    : view.refusal
                      ? t('prepare.refused', { reason: view.refusal.code })
                      : t('prepare.invalidated');
  const canStartAgain = !active(view) && !eligible && view?.eligibility !== 'bound';

  if (!client.studioGenerationPreparationRequest) return null;
  return (
    <section className="confirmation-panel" aria-label={t('prepare.action')}>
      {!view && <p>{t('prepare.help')}</p>}
      {!request && <p role="status">{t('prepare.saveFirst')}</p>}
      {failed && <p role="alert">{t('prepare.failed')}</p>}
      {message && (
        <p role="status" data-preparation-state={view?.state}>
          {message}
        </p>
      )}
      {view?.refusal && <p className="mono">{view.refusal.code}</p>}
      {eligible && review && (
        <dl aria-label={t('prepare.reviewTitle')}>
          <dt>{t('prepare.reviewPrompt')}</dt>
          <dd>{review.intent.prompt}</dd>
          {review.intent.settings.mediaType === 'video' && (
            <>
              <dd>
                {t('prepare.reviewModel', {
                  model: review.intent.settings.model,
                  mode: review.intent.settings.videoMode ?? '',
                  aspect: review.intent.settings.aspectRatio,
                  resolution: review.intent.settings.resolution,
                })}
              </dd>
              <dd>{t('prepare.reviewDuration', { duration: review.intent.settings.duration })}</dd>
            </>
          )}
          <dd>
            {t('prepare.reviewQuote', {
              quote: review.exactQuote,
              ceiling: review.authorizedCeiling,
            })}
          </dd>
          <dd>
            {t('prepare.reviewExpiry', {
              seconds: Math.max(0, Math.floor((Date.parse(review.expiresAt) - now) / 1_000)),
            })}
          </dd>
        </dl>
      )}
      {observedDuration && onAcceptDuration && (
        <button type="button" disabled={disabled || busy} onClick={() => void acceptDuration()}>
          {t('prepare.useObservedDuration', { observed: observedDuration })}
        </button>
      )}
      {(!view || canStartAgain) && (
        <button type="button" disabled={disabled || busy || !request} onClick={() => void start()}>
          {t(view ? 'prepare.again' : 'prepare.action')}
        </button>
      )}
      {active(view) && (
        <button
          type="button"
          className="button button-secondary"
          disabled={busy || view?.cancelRequested}
          onClick={() => void cancel()}
        >
          {t('prepare.cancel')}
        </button>
      )}
      {eligible && review && (
        <button
          type="button"
          disabled={disabled || busy}
          onClick={() =>
            onReviewRequested({
              binding: review.binding,
              exactQuote: review.exactQuote,
              expiresAt: review.expiresAt,
            })
          }
        >
          {t('prepare.reviewAction')}
        </button>
      )}
    </section>
  );
}
