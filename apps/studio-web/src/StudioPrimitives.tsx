import type {
  StudioCandidateView,
  StudioGenerationResultView,
} from '../../../packages/loopback-transport/src/contracts/studio';
import {
  projectStudioJob,
  studioAttentionResolution,
  studioJobActions,
  studioJobLabels,
} from '../../../packages/loopback-transport/src/contracts/studio';
import type { StudioBrowserClient } from '../../../packages/loopback-transport/src/browser-client/index';
import { useEffect, useMemo, useState } from 'react';
import type {
  GenerationCapabilityRequest,
  GenerationPreflightView,
  ProviderCapabilityView,
} from '../../../packages/loopback-transport/src/contracts/studio';
import { providerCapabilityMatch } from '../../../packages/loopback-transport/src/contracts/studio';
import {
  optionalMessageKey,
  providerMessage,
  stateMessageKey,
  useI18n,
  type MessageKey,
} from './i18n';
import { useStudioErrors } from './StudioErrors';

export function ReadinessBadge({ provider }: { provider: ProviderCapabilityView }) {
  const { t } = useI18n();
  if (provider.readiness.state === 'ready')
    return <span className="readiness readiness-ready">{t('provider.ready')}</span>;
  if (provider.readiness.state === 'not_ready')
    return (
      <span className="readiness readiness-not-ready">
        {t('provider.notReady', { reason: provider.readiness.reason })}
      </span>
    );
  return <span className="readiness readiness-unknown">{t('provider.unknown')}</span>;
}

function capabilityReasonKey(reason: string): MessageKey {
  const supported: Record<string, MessageKey> = {
    'media_type:image': 'provider.reason.media_type:image',
    'media_type:video': 'provider.reason.media_type:video',
    'aspect_ratio:9:16': 'provider.reason.aspect_ratio:9:16',
    'aspect_ratio:16:9': 'provider.reason.aspect_ratio:16:9',
  };
  return supported[reason] ?? 'provider.reason.generic';
}

export function ProviderChoices({
  providers,
  request,
  selectedId,
  onSelect,
}: {
  providers: ProviderCapabilityView[];
  request: GenerationCapabilityRequest;
  selectedId: string;
  onSelect: (id: string) => void;
}) {
  const { t } = useI18n();
  return (
    <fieldset className="provider-choices">
      <legend>{t('provider.title')}</legend>
      {providers.map((provider) => {
        const match = providerCapabilityMatch(provider, request);
        return (
          <label
            className={`provider-choice ${match.available ? '' : 'provider-unavailable'}`}
            key={provider.id}
          >
            <input
              type="radio"
              name="provider"
              checked={selectedId === provider.id}
              disabled={!match.available}
              onChange={() => onSelect(provider.id)}
            />
            <span>
              <strong>{provider.displayName}</strong>
              {match.available ? (
                <ReadinessBadge provider={provider} />
              ) : (
                <small>
                  {t('provider.unavailable', {
                    reason: t(capabilityReasonKey(match.reason)),
                  })}
                </small>
              )}
            </span>
          </label>
        );
      })}
    </fieldset>
  );
}

export function GenerationConfirmation({
  open,
  preflight,
  description,
  onClose,
  onConfirm,
}: {
  open: boolean;
  preflight: GenerationPreflightView;
  description: string;
  onClose: () => void;
  onConfirm: () => void;
}) {
  const { t } = useI18n();
  if (!open) return null;
  const quote = preflight.quote;
  return (
    <div className="dialog-backdrop" role="presentation">
      <section
        className="generation-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="generation-dialog-title"
      >
        <header>
          <p className="eyebrow">{t('confirm.title')}</p>
          <h2 id="generation-dialog-title">{description}</h2>
        </header>
        <dl className="confirmation-grid">
          <div>
            <dt>{t('confirm.what')}</dt>
            <dd>{description}</dd>
          </div>
          <div>
            <dt>{t('confirm.outputs', { count: preflight.request.batchCount })}</dt>
            <dd>{String(preflight.request.batchCount)}</dd>
          </div>
          <div>
            <dt>{t('confirm.settings')}</dt>
            <dd>
              {[
                preflight.request.mediaType,
                preflight.request.aspectRatio,
                // Only a video has these two; an image request does not carry them at all
                // (M06-1c §1c), so the line simply does not mention them.
                ...(preflight.request.mediaType === 'video'
                  ? [preflight.request.resolution, preflight.request.duration]
                  : []),
                preflight.request.model,
              ].join(' · ')}
            </dd>
          </div>
          <div>
            <dt>{t('confirm.quote')}</dt>
            <dd>
              {quote.state === 'not_requested'
                ? t('confirm.notRequested')
                : quote.state === 'unreadable'
                  ? t('confirm.unreadable')
                  : quote.noCharge
                    ? t('confirm.free')
                    : `${String(quote.amount)} ${quote.unit}`}
            </dd>
          </div>
          <div>
            <dt>{t('confirm.budget')}</dt>
            <dd>{`${String(preflight.authorizedBudget.amount)} ${preflight.authorizedBudget.unit}`}</dd>
          </div>
        </dl>
        <footer className="dialog-actions">
          <button type="button" className="button-secondary" onClick={onClose}>
            {t('confirm.cancel')}
          </button>
          <button
            type="button"
            className="button-primary"
            disabled={quote.state !== 'readable' || !preflight.canSubmit}
            onClick={onConfirm}
          >
            {t('confirm.submit')}
          </button>
        </footer>
      </section>
    </div>
  );
}

export function HumanState({
  state,
  reason,
  onAction,
}: {
  state: string;
  reason?: string | null;
  onAction?: () => void;
}) {
  const { locale, t } = useI18n();
  const action = useMemo<MessageKey | null>(() => {
    if (state === 'running') return 'action.cancel';
    if (state === 'waiting_for_user') return 'action.review';
    if (state === 'manual_review') return 'action.review';
    if (state === 'rejected') return 'action.fixPrompt';
    return null;
  }, [state]);
  if (state === 'uncertain') return <UncertainCard {...(onAction ? { onCheck: onAction } : {})} />;
  return (
    <div className={`human-state human-state-${state}`}>
      <p>
        {t(stateMessageKey(state))}
        {reason ? ` — ${providerMessage(locale, reason)}` : ''}
      </p>
      {action && onAction && (
        <button type="button" onClick={onAction}>
          {t(action)}
        </button>
      )}
    </div>
  );
}

export function UncertainCard({ onCheck }: { onCheck?: (() => void) | undefined }) {
  const { t } = useI18n();
  return (
    <aside className="uncertain-card">
      <span className="uncertain-mark" aria-hidden="true">
        ?
      </span>
      <p>{t('state.uncertain')}</p>
      {/* Enabled only where a caller wired a real check behind it. Without one it says why it is
          unavailable instead of being a button that does nothing (M06-1i §12). Never a retry. */}
      {onCheck ? (
        <button type="button" onClick={onCheck}>
          {t('action.checkAgain')}
        </button>
      ) : (
        <>
          <button type="button" disabled>
            {t('action.checkAgain')}
          </button>
          <small>{t('results.checkAgainUnavailable')}</small>
        </>
      )}
    </aside>
  );
}

/**
 * One human sentence for a generation that failed inside the worker, plus the error report.
 *
 * One component, placed everywhere a failed generation can appear, for the same reason there is one
 * generation surface and one placeholder: a failure that is rendered three ways is a failure that is
 * fixed in one of them (M06-1c §2).
 *
 * The Vietnamese sentence comes from the failure **code**, never from the worker's own text. The
 * worker's text is shown beneath it, verbatim and unlocalised, because for a settings readback it
 * carries the requested and observed composer signatures and those are the diagnosis. Every failure
 * carries **Sao chép mã lỗi** with the §7 report block.
 */
export function GenerationFailureNotice({
  code,
  detail,
  fields,
  candidates = [],
  onEdit,
  uncertain = false,
}: {
  candidates?: StudioCandidateView[];
  uncertain?: boolean;
  onEdit?: () => void;
  code: string;
  detail: string;
  fields: ErrorReportFields;
}) {
  const { locale, t } = useI18n();
  const sentence: Record<string, MessageKey> = {
    LIVE_SETTINGS_READBACK_MISMATCH: 'jobFailure.readbackMismatch',
    LIVE_SETTINGS_NOT_VERIFIED: 'jobFailure.readbackMismatch',
    GENERATION_MODEL_RETIRED: 'generation.modelRetired',
    LIVE_PROMPT_NOT_VERIFIED: 'jobFailure.promptNotVerified',
    LIVE_SURFACE_CHANGED: 'jobFailure.surfaceChanged',
    LIVE_SIGN_IN_REQUIRED: 'jobFailure.signInRequired',
    LIVE_PROJECT_CONTEXT_MISMATCH: 'jobFailure.projectContext',
    LIVE_WORKER_ERROR: 'jobFailure.workerError',
    LIVE_ATTACH_UNREACHABLE: 'jobFailure.chromeWorker',
    LIVE_ATTACH_NO_CONTEXT: 'jobFailure.chromeWorker',
    CHROME_NOT_ECHOO_OWNED: 'jobFailure.chromeNotOwned',
    LIVE_REFERENCE_UNRESOLVED: 'jobFailure.referenceUnresolved',
    LIVE_PROVIDER_REFERENCE_ATTACH_FAILED: 'jobFailure.providerReferenceAttachFailed',
    LIVE_SUBMIT_NOT_READY: 'jobFailure.submitNotReady',
    LIVE_CREDIT_QUOTE_UNREADABLE: 'jobFailure.quoteUnreadable',
    LIVE_CREDIT_BUDGET_EXCEEDED: 'jobFailure.budgetExceeded',
    LIVE_MEDIA_ACQUISITION_FAILED: 'jobFailure.acquisitionFailed',
    LIVE_OPERATION_REJECTED: 'jobFailure.providerRejected',
    // The durable attempt-deadline sweep's own code. Any control-plane worker's poll runs that
    // sweep, so a live worker blocked inside one operation does not stop the deadline from being
    // enforced — but nothing was telling the person about it (M06-1c §3).
    ATTEMPT_DEADLINE_EXCEEDED: 'jobFailure.deadlineExceeded',
  };
  // Whichever sub-step the refusal names: an attachment stage or a prompt stage (M06-1h §6).
  const stage =
    optionalMessageKey(`attach.stage.${referenceAttachStage(detail)}`) ||
    optionalMessageKey(`prompt.stage.${promptRefusalStage(detail)}`);
  return (
    <aside className="generation-failure" role="alert">
      <p>
        {uncertain
          ? locale === 'vi'
            ? 'Chưa rõ kết quả — kiểm tra trong Flow'
            : 'Outcome unknown — check Flow'
          : code === 'LIVE_BATCH_ALL_CANDIDATES_FAILED'
            ? locale === 'vi'
              ? 'Nhà cung cấp không tạo được phương án nào. Dưới đây là phản hồi của họ.'
              : 'The provider produced no successful options. Its response is below.'
            : code === 'LIVE_AUTHORIZATION_STALE'
              ? locale === 'vi'
                ? 'Nội dung hoặc cấu hình đã thay đổi sau lần phê duyệt trước.'
                : 'Content or configuration changed after the previous approval.'
              : t(
                  code === 'LIVE_SETTINGS_NOT_VERIFIED' &&
                    /flow\.compose\.settings:(?:open_interaction_failed|cold_start_settings_unavailable)/u.test(
                      detail,
                    )
                    ? 'jobFailure.settingsUnavailable'
                    : detail.includes('flow.compose.cold_start:')
                      ? 'jobFailure.coldComposer'
                      : (sentence[code] ?? 'jobFailure.generic'),
                )}
      </p>
      <ProviderReasons candidates={candidates} />
      {candidates.some((candidate) =>
        /(?:not been charged|no credits? (?:were|was) (?:used|consumed)|kh[oô]ng[^.]*?(?:credit|t[ií]n d[uụ]ng|t[oố]n ph[ií]))/iu.test(
          candidate.providerMessage ?? '',
        ),
      ) && (
        <p>
          {locale === 'vi'
            ? 'Nhà cung cấp xác nhận lần này không tốn phí.'
            : 'The provider confirms there was no charge for this attempt.'}
        </p>
      )}
      {onEdit && candidates.some((candidate) => candidate.disposition === 'rejected_provider') && (
        <button type="button" onClick={onEdit}>
          {locale === 'vi' ? 'Điều chỉnh & thử lại' : 'Adjust and try again'}
        </button>
      )}
      {/* Which sub-step stopped, in the person's own language (M06-1g §3). "A reference could not
          be attached" is true of fourteen different failures and actionable for none of them; the
          stage is the difference between reading the screen and opening the evidence directory. */}
      {stage !== '' && <p className="failure-stage">{t(stage)}</p>}
      <details>
        <summary>{locale === 'vi' ? 'Xem chi tiết' : 'View details'}</summary>
        {detail && <p className="provider-verbatim">{detail}</p>}
        {/* The code, visibly, beside the worker's own text (M06-1k2 §2).
            A disclosure that opens onto a bare code is the code pretending to be a report; one that
            opens onto nothing but a copy button is worse. What belongs on screen is the code and
            what was being attempted. The rest of the report — the correlation id, the locator
            version and the placeholders for what this build cannot fill — stays inside
            **Sao chép mã lỗi**, because `not_available` is a machine word for a technician's clipboard
            and not for a surface a person reads (M06-1i §12, and its sweep test). */}
        <p className="failure-code">
          <code>{code}</code>
        </p>
        <ErrorReportButton fields={fields} />
      </details>
    </aside>
  );
}

/**
 * The attachment sub-step named inside a reference refusal, or `''` (M06-1g §3).
 *
 * The worker puts its own `flow.compose.reference:<stage>` key into the failure detail, so this
 * reads a string Echoo produced with a constant prefix over a closed vocabulary — never provider
 * text and never a person's words. An unrecognised shape yields `''` and the detail is still shown
 * verbatim beneath, so a refusal this build does not know about is not hidden by failing to parse.
 */
export function referenceAttachStage(detail: string): string {
  const match = /flow\.compose\.reference:([a-z_]+)/u.exec(detail);
  return match?.[1] ?? '';
}

/**
 * The prompt sub-step named inside a prompt refusal, or `''` (M06-1h §6).
 *
 * The same shape as `referenceAttachStage` and for the same reason: the worker writes its own
 * `flow.compose.prompt:<reason>` key over a closed vocabulary, and the six numbers after it are
 * shown verbatim beneath the sentence rather than translated.
 */
export function promptRefusalStage(detail: string): string {
  const match = /flow\.compose\.prompt:([a-z_]+)/u.exec(detail);
  return match?.[1] ?? '';
}

export type ErrorReportFields = {
  time: string;
  project: string;
  scene: string;
  errorCode: string;
  correlationId: string;
  jobId: string;
  provider: string;
  locatorVersion: string;
  appVersion: string;
};

export function errorReportBlock(fields: ErrorReportFields): string {
  return [
    'Echoo error report',
    `time: ${fields.time}`,
    `project: ${fields.project}`,
    `scene: ${fields.scene}`,
    `error code: ${fields.errorCode}`,
    `correlation id: ${fields.correlationId}`,
    `job id: ${fields.jobId}`,
    `provider: ${fields.provider}`,
    `locator version: ${fields.locatorVersion}`,
    `app version: ${fields.appVersion}`,
  ].join('\n');
}

export function ErrorReportButton({ fields }: { fields: ErrorReportFields }) {
  const { t } = useI18n();
  const [copied, setCopied] = useState(false);
  return (
    <button
      type="button"
      onClick={() => {
        void navigator.clipboard.writeText(errorReportBlock(fields)).then(() => setCopied(true));
      }}
    >
      {t(copied ? 'error.copied' : 'error.copy')}
    </button>
  );
}

/* ------------------------------------------------------------------------------------------------
 * A generation's own presentation of what happened to it (M06-1k2 §2).
 *
 * These live here, in the leaf presentation module, rather than beside one of the three surfaces that
 * show them. Kết quả, Hoạt động and the Job Center all render the same job, and a failure rendered
 * three ways is a failure fixed in one of them — which is exactly what happened: the Job Center
 * computed a waiting job's reason-specific action and then rendered a bare error code instead.
 *
 * Moving `ProviderReasons` out of `GenerationLifecycle` also severs the one import edge that made
 * this impossible: that module now depends on this one, in a single direction, so the surface that
 * hosts Hoạt động can render the same components the other two do.
 * ---------------------------------------------------------------------------------------------- */

function ProviderReasons({ candidates }: { candidates: readonly StudioCandidateView[] }) {
  const { locale, t } = useI18n();
  const failed = candidates.filter((candidate) => !candidate.usable);
  const reasons = new Map<string, StudioCandidateView>();
  for (const candidate of failed) {
    const message = candidate.providerMessage?.trim();
    if (message && message.toLowerCase() !== 'unknown')
      reasons.set(JSON.stringify([message, candidate.providerMessageSource]), candidate);
  }
  const missing = failed.filter(
    (candidate) =>
      !candidate.providerMessage?.trim() ||
      candidate.providerMessage.trim().toLowerCase() === 'unknown',
  );
  return (
    <>
      {[...reasons.values()].map((candidate) => (
        <blockquote
          className="provider-verbatim"
          key={JSON.stringify([candidate.providerMessage, candidate.providerMessageSource])}
        >
          <small>
            {candidate.providerMessageSource
              ? t('results.providerSaid', { provider: candidate.providerMessageSource })
              : t('results.providerSaidUnattributed')}
          </small>
          <p>{candidate.providerMessage}</p>
        </blockquote>
      ))}
      {missing.map((candidate) => (
        <p key={String(candidate.ordinal)}>
          {locale === 'vi'
            ? `Phương án ${String(candidate.ordinal)}: nhà cung cấp chưa cung cấp lý do.`
            : `Option ${String(candidate.ordinal)}: the provider supplied no reason.`}
        </p>
      ))}
    </>
  );
}

const attentionExplanations: Record<string, MessageKey> = {
  LIVE_AUTHORIZATION_STALE: 'attention.explain.authorizationStale',
  LIVE_REFERENCE_UNRESOLVED: 'attention.explain.referenceUnresolved',
  LIVE_PROVIDER_REFERENCE_ATTACH_FAILED: 'attention.explain.providerReferenceAttachFailed',
  LIVE_SPEND_CAP_EXCEEDED: 'attention.explain.spendCapExceeded',
  LIVE_SURFACE_CHANGED: 'attention.explain.surfaceChanged',
};

/**
 * A waiting job's card (M06-1j2 §4).
 *
 * The action is chosen by the cause, and every one of them is a navigation. None approves, rebinds or
 * resumes this job: it is immutable, and a generation started from where the action leads is a new
 * job with a new approval (D-151). Discard is the existing cancellation path.
 */
export function GenerationAttention({
  generation,
  onOpen,
  onRefresh,
  client,
}: {
  generation: StudioGenerationResultView;
  onOpen: () => void;
  onRefresh: () => Promise<void>;
  client: StudioBrowserClient;
}) {
  const { locale, t } = useI18n();
  const errors = useStudioErrors();
  const projected = projectStudioJob(generation);
  if (projected.status !== 'attention') return null;
  const code = generation.failure?.code;
  const resolution = studioAttentionResolution(code);
  const eligibility = studioJobActions(
    { ...projected, job: generation },
    {
      hasSceneTarget:
        generation.targetKind === 'storyboard' || generation.targetKind === 'content_result',
      ...(generation.canDiscard === undefined ? {} : { canDiscard: generation.canDiscard }),
    },
  );
  return (
    <aside className="generation-attention">
      <strong>{studioJobLabels.attention[locale]}</strong>
      <p>{t(attentionExplanations[code ?? ''] ?? 'attention.explain.generic')}</p>
      <p className="field-note">{t('attention.notResumable')}</p>
      <div className="attention-actions">
        <button
          className={
            eligibility.primary === 'attention'
              ? 'button button-primary'
              : 'button button-secondary'
          }
          type="button"
          onClick={onOpen}
        >
          {t(`attention.action.${resolution.action}`)}
        </button>
        {generation.canDiscard && (
          <button
            className="button button-quiet"
            type="button"
            onClick={() =>
              void errors.capture(
                async () => {
                  await client.fakeJobsCancel(generation.jobId);
                  await onRefresh();
                },
                { project: generation.projectId, jobId: generation.jobId },
              )
            }
          >
            {t('attention.discard')}
          </button>
        )}
      </div>
    </aside>
  );
}

/**
 * Everything one job says about what happened to it, in the order a person needs it (M06-1k2 §2).
 *
 * One component, rendered in the same slot by Kết quả, Hoạt động and the Job Center, so the three
 * cannot disagree about what a failure or a waiting job looks like. Before this, each surface had its
 * own block: two of them showed a bare error code with no sentence, and the Job Center — which
 * already computed a waiting job's reason-specific action — never rendered it at all, leaving that
 * job with no primary action on the one surface built to resolve it.
 *
 * The order is deliberate. A waiting job is not a failed one: it is waiting for a person, so its card
 * leads with what to do about it. A failed job leads with the sentence that says what went wrong,
 * then the provider's own words, then the stage, and only then — behind *Xem chi tiết* — the
 * technical report. The raw code is the thing behind the disclosure, never the whole of it.
 *
 * Nothing here decides which actions exist; `studioJobActions` does, and each surface renders a
 * subset of that one eligibility.
 */
/**
 * The advisory in-flight credit warning (D-191): held X + this job Y > ceiling Z, and it still runs.
 * One sentence wherever it appears — the confirmation card and the job's own notice area.
 */
export function CreditCeilingNotice({
  warning,
}: {
  warning: StudioGenerationResultView['creditCeilingWarning'];
}) {
  const { t } = useI18n();
  if (!warning) return null;
  return (
    <p className="field-note credit-ceiling-notice" role="status">
      {t('credit.ceilingWarning', {
        held: warning.held,
        requested: warning.requested,
        ceiling: warning.ceiling,
      })}
    </p>
  );
}

export function JobResolution({
  generation,
  sceneOrder,
  client,
  onOpen,
  onRefresh,
}: {
  generation: StudioGenerationResultView;
  /** The scene this job belongs to, for the error report. Absent for a job no scene owns. */
  sceneOrder?: number;
  client: StudioBrowserClient;
  onOpen: () => void;
  onRefresh: () => Promise<void>;
}) {
  const { locale } = useI18n();
  const [chromeUnavailable, setChromeUnavailable] = useState(false);
  const watchLiveBrowser = generation.needsLiveBrowser && projectStudioJob(generation).moving;
  useEffect(() => {
    if (!watchLiveBrowser) {
      setChromeUnavailable(false);
      return;
    }
    let disposed = false;
    const check = async () => {
      try {
        const status = await client.systemStatus();
        if (!disposed) setChromeUnavailable(status.liveWorkerIssue === 'chrome_unavailable');
      } catch {
        if (!disposed) setChromeUnavailable(false);
      }
    };
    void check();
    const timer = setInterval(() => void check(), 4000);
    return () => {
      disposed = true;
      clearInterval(timer);
    };
  }, [client, generation.jobId, watchLiveBrowser]);
  return (
    <>
      {watchLiveBrowser && chromeUnavailable && (
        <p role="status">
          {locale === 'vi'
            ? 'Chrome của Echoo chưa mở — chạy start-echoo'
            : 'Echoo Chrome is not open — run start-echoo'}
        </p>
      )}
      <GenerationAttention
        generation={generation}
        client={client}
        onOpen={onOpen}
        onRefresh={onRefresh}
      />
      <CreditCeilingNotice warning={generation.creditCeilingWarning} />
      {generation.failure && (
        <GenerationFailureNotice
          candidates={generation.candidates}
          uncertain={projectStudioJob(generation).status === 'unknown'}
          code={generation.failure.code}
          detail={generation.failure.detail}
          fields={{
            time: generation.updatedAt,
            project: generation.projectId,
            scene: sceneOrder === undefined ? 'not_available' : String(sceneOrder),
            errorCode: generation.failure.code,
            correlationId: 'not_available',
            jobId: generation.jobId,
            provider: generation.providerId ?? 'not_available',
            locatorVersion: 'not_available',
            appVersion: '1',
          }}
        />
      )}
    </>
  );
}
