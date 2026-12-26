import { useEffect, useState, type ReactNode } from 'react';
import type { ProductionWorkspaceBoard } from '../../../../packages/loopback-transport/src/contracts/studio-production';
import type {
  StudioDraftConfiguration,
  StudioGenerationDraft,
  StudioDraftKey,
} from '../../../../packages/loopback-transport/src/contracts/studio-production';
import type { SceneGenerationPlan } from '../../../../packages/loopback-transport/src/contracts/studio-production';
import type { PresenceStateView } from '../../../../packages/loopback-transport/src/contracts/studio-production';
import {
  flowVideoQuote,
  isAllowedVideoEstimate,
} from '../../../../packages/loopback-transport/src/contracts/studio-production';
import { providerDurationValues } from '../../../../packages/loopback-transport/src/contracts/studio-production';

type Shot = ProductionWorkspaceBoard['shots'][number];
export type ProductionPlanningInputs = {
  defaults(shot: Shot): StudioDraftConfiguration;
  getDraft(key: StudioDraftKey): Promise<StudioGenerationDraft | null>;
  plan(shot: Shot, configuration: StudioDraftConfiguration): SceneGenerationPlan | undefined;
  preflight(): Promise<boolean>;
  models: string[];
  presence?: PresenceStateView;
  unlock?: ReactNode;
};

export function ProductionPlanning({
  board,
  inputs,
  busy,
  record,
  onError,
}: {
  board: ProductionWorkspaceBoard;
  inputs: ProductionPlanningInputs;
  busy: boolean;
  record: (kind: string, fields?: object) => Promise<boolean>;
  onError: (message: string) => void;
}) {
  const [drafts, setDrafts] = useState<
    Record<string, { configuration: StudioDraftConfiguration; revision: number }>
  >({});
  const [selected, setSelected] = useState<string[]>([]);
  const [quoteInputs, setQuoteInputs] = useState<Record<string, string>>({});
  const [pending, setPending] = useState<{ id: string; startedAt: string }>();
  const [cancelling, setCancelling] = useState(false);
  const [seconds, setSeconds] = useState(0);
  const [confirmed, setConfirmed] = useState(false);
  const [checking, setChecking] = useState(false);
  const active = pending ?? board.promptJob;
  const startedAt = active?.startedAt;
  const batch = board.promptBatch;
  const rows = board.shots.filter(({ itemId }) =>
    board.items.some(
      ({ id, state }) =>
        id === itemId &&
        ['planned', 'prompt_ready', 'job_specified', 'retake_specified'].includes(state),
    ),
  );
  function keyFor(shot: Shot): StudioDraftKey {
    return {
      contentId: board.run.contentId,
      sceneOrder: shot.sceneOrder,
      targetKind: 'content_result',
      ...(shot.shotId ? { shotId: shot.shotId } : {}),
    };
  }
  useEffect(() => {
    let current = true;
    void Promise.all(
      rows.map(async (shot) => {
        const saved = await inputs.getDraft(keyFor(shot));
        return [
          shot.itemId,
          {
            configuration: saved?.configuration ?? inputs.defaults(shot),
            revision: saved?.revision ?? 0,
          },
        ] as const;
      }),
    ).then(
      (entries) => {
        if (current) {
          setDrafts(Object.fromEntries(entries));
          setQuoteInputs({});
        }
      },
      () => {
        if (current) onError('Chưa đọc được cấu hình Tiền kỳ.');
      },
    );
    setConfirmed(false);
    return () => {
      current = false;
    };
  }, [board.run.id, board.run.revision, board.run.state]);
  useEffect(() => {
    setSelected([]);
  }, [batch?.id]);
  useEffect(() => {
    setCancelling(false);
    if (!startedAt) return;
    const update = () =>
      setSeconds(Math.max(0, Math.floor((Date.now() - Date.parse(startedAt)) / 1000)));
    update();
    const timer = setInterval(update, 1000);
    return () => clearInterval(timer);
  }, [startedAt]);

  function update(itemId: string, fields: Partial<StudioDraftConfiguration>) {
    setQuoteInputs(({ [itemId]: _, ...rest }) => rest);
    setDrafts((before) => {
      const draft = before[itemId];
      return draft
        ? {
            ...before,
            [itemId]: {
              ...draft,
              configuration: { ...draft.configuration, ...fields, productionEstimate: undefined },
            },
          }
        : before;
    });
  }
  async function draftPrompts() {
    const id = crypto.randomUUID();
    setPending({ id, startedAt: new Date().toISOString() });
    setSeconds(0);
    try {
      await record('draft_prompts', { jobId: id });
    } finally {
      setPending(undefined);
    }
  }
  async function cancelPrompts() {
    if (!active) return;
    setCancelling(true);
    if (!(await record('cancel_prompts', { jobId: active.id }))) setCancelling(false);
  }
  const editing = board.run.state === 'preproduction';
  const selections = rows.flatMap((shot) => {
    const draft = drafts[shot.itemId];
    if (!draft) return [];
    const quote = flowVideoQuote(draft.configuration, board.run.creditCeiling);
    const storedAmount = draft.configuration.productionEstimate;
    const fallback =
      quote && storedAmount !== undefined && isAllowedVideoEstimate(quote, storedAmount)
        ? storedAmount
        : quote?.minimum;
    const quoteText = quoteInputs[shot.itemId] ?? (fallback === undefined ? '' : String(fallback));
    const amount = quoteText.trim() === '' ? NaN : Number(quoteText);
    const quoteValid = quote !== null && isAllowedVideoEstimate(quote, amount);
    const configuration = editing
      ? { ...draft.configuration, budget: quoteValid ? amount : 0 }
      : draft.configuration;
    const plan = inputs.plan(shot, configuration);
    return plan ? [{ shot, draft, plan, configuration, quote, quoteText, quoteValid }] : [];
  });
  const selectedDrafts = selections.filter(({ shot }) => selected.includes(shot.itemId));
  const available =
    batch?.shots.filter(({ itemId, text }) => text && rows.some((row) => row.itemId === itemId)) ??
    [];
  const ready = selections.filter(
    ({ shot, draft, plan, quoteValid, configuration }) =>
      quoteValid &&
      draft.configuration.budget === configuration.budget &&
      draft.revision > 0 &&
      board.items.some(
        ({ id, promptDraftRevision, state }) =>
          id === shot.itemId && promptDraftRevision === draft.revision && state === 'prompt_ready',
      ) &&
      (plan.canReview || (plan.refusals.length === 1 && plan.refusals[0] === 'references')),
  );
  const specified = board.jobs.filter(({ state }) => state === 'specified');
  const approvals = specified.flatMap((job) => {
    const entry = selections.find(({ shot }) => shot.itemId === job.itemId);
    return entry
      ? [
          {
            id: job.id,
            configDigest: job.configDigest,
            approvedMax: entry.plan.intent.authorizedCreditBudget,
            intent: entry.plan.intent,
          },
        ]
      : [];
  });
  const total = approvals.reduce((sum, job) => sum + job.approvedMax, 0);
  const estimated = specified.reduce((sum, job) => sum + job.estQuote, 0);
  const session = inputs.presence?.session;
  const presenceNeeded = inputs.presence?.policy.presenceRequired;
  const canApprove =
    !busy &&
    !checking &&
    !!board.liveAvailable &&
    !!inputs.presence &&
    confirmed &&
    (!presenceNeeded || (session && Date.parse(session.expiresAt) > Date.now())) &&
    approvals.length > 0 &&
    approvals.length === specified.length &&
    total <= board.credits.headroom;

  async function approve() {
    if (!canApprove) return;
    setChecking(true);
    try {
      if (!(await inputs.preflight())) {
        onError('Kịch bản chưa qua kiểm tra trước khi duyệt.');
        return;
      }
      await record('approve_batch', {
        jobs: approvals,
        ...(presenceNeeded && session ? { presence: { sessionId: session.id } } : {}),
      });
    } catch {
      onError('Chưa kiểm tra được kịch bản để duyệt lô.');
    } finally {
      setChecking(false);
    }
  }
  return (
    <section className="production-panel">
      <h3>Tiền kỳ</h3>
      {editing && (
        <>
          <div className="production-actions">
            <button
              type="button"
              className="button-secondary"
              disabled={busy || !!active || !rows.length}
              onClick={() => void draftPrompts()}
            >
              Soạn prompt toàn kịch bản
            </button>
            {active && (
              <>
                <p role="status">
                  {cancelling ? 'Đang huỷ soạn prompt…' : 'Đang soạn prompt… (agy)'}{' '}
                  <time>
                    {Math.floor(seconds / 60)}:{String(seconds % 60).padStart(2, '0')}
                  </time>
                </p>
                <button
                  type="button"
                  className="button-secondary"
                  disabled={cancelling}
                  onClick={() => void cancelPrompts()}
                >
                  Huỷ
                </button>
              </>
            )}
          </div>
          {batch && (
            <>
              {batch.shots.map(({ itemId, text }) => {
                const item = board.items.find(({ id }) => id === itemId);
                return (
                  <details key={itemId}>
                    <summary>
                      Prompt Shot {item?.ordinal}
                      {selected.includes(itemId) ? ' · Đã chọn' : ''}
                    </summary>
                    <p>{text ?? 'Chưa có prompt hợp lệ.'}</p>
                  </details>
                );
              })}
              <div className="production-actions">
                <button
                  type="button"
                  className="button-secondary"
                  disabled={busy || !!active || !available.length}
                  onClick={() => setSelected(available.map(({ itemId }) => itemId))}
                >
                  Dùng tất cả
                </button>
                <button
                  type="button"
                  className="button-primary"
                  disabled={
                    busy ||
                    !!active ||
                    !selected.length ||
                    selectedDrafts.length !== selected.length ||
                    selectedDrafts.some(({ quoteValid }) => !quoteValid)
                  }
                  onClick={() =>
                    void record('save_prompt_batch', {
                      jobId: batch.id,
                      drafts: selectedDrafts.map(({ shot, draft, configuration }) => ({
                        ...keyFor(shot),
                        expectedRevision: draft.revision,
                        configuration,
                      })),
                    })
                  }
                >
                  Lưu tất cả
                </button>
              </div>
            </>
          )}
          {selections.length > 0 && (
            <div className="production-grid">
              <table>
                <caption>Cấu hình generation</caption>
                <thead>
                  <tr>
                    <th>Shot</th>
                    <th>Model</th>
                    <th>Mode</th>
                    <th>Tham chiếu</th>
                    <th>Thời lượng</th>
                    <th>Số lượng</th>
                    <th>Quote dự kiến</th>
                  </tr>
                </thead>
                <tbody>
                  {selections.map(
                    ({
                      shot,
                      draft: { configuration: config },
                      plan,
                      quote,
                      quoteText,
                      quoteValid,
                    }) => {
                      const ordinal = board.items.find(({ id }) => id === shot.itemId)?.ordinal;
                      const label = 'Shot ' + String(ordinal);
                      const locked = busy || !!active;
                      return (
                        <tr key={shot.itemId}>
                          <th scope="row">{label}</th>
                          <td>
                            <select
                              aria-label={'Model ' + label}
                              value={config.model}
                              disabled={locked}
                              onChange={(event) =>
                                update(shot.itemId, { model: event.target.value })
                              }
                            >
                              {[...new Set([config.model, ...inputs.models])].map((model) => (
                                <option key={model}>{model}</option>
                              ))}
                            </select>
                          </td>
                          <td>
                            <select
                              aria-label={'Mode ' + label}
                              value={config.videoMode ?? 'Frames'}
                              disabled={locked}
                              onChange={(event) =>
                                update(shot.itemId, {
                                  videoMode:
                                    event.target.value === 'Ingredients' ? 'Ingredients' : 'Frames',
                                })
                              }
                            >
                              <option>Frames</option>
                              <option>Ingredients</option>
                            </select>
                          </td>
                          <td>
                            {plan.confirmationReferences.map((ref) => (
                              <small key={ref.key}>{ref.label}</small>
                            ))}
                            {plan.pickable.length > 0 ? (
                              <select
                                multiple
                                aria-label={'Tham chiếu ' + label}
                                value={config.pickedReferenceKeys}
                                disabled={locked}
                                onChange={(event) => {
                                  const { referenceSlots: _slots, ...rest } = config;
                                  setDrafts((previous) => ({
                                    ...previous,
                                    [shot.itemId]: {
                                      revision: previous[shot.itemId]!.revision,
                                      configuration: {
                                        ...rest,
                                        pickedReferenceKeys: Array.from(
                                          event.target.selectedOptions,
                                          ({ value }) => value,
                                        ),
                                      },
                                    },
                                  }));
                                }}
                              >
                                {plan.pickable.map(({ key, label: name }) => (
                                  <option key={key} value={key}>
                                    {name}
                                  </option>
                                ))}
                              </select>
                            ) : (
                              <small>
                                {plan.confirmationReferences.length === 0 ? 'Không có' : null}
                              </small>
                            )}
                          </td>
                          <td>
                            <select
                              aria-label={'Thời lượng ' + label}
                              disabled={locked}
                              value={config.duration}
                              onChange={(event) =>
                                update(shot.itemId, { duration: event.target.value })
                              }
                            >
                              {[
                                ...new Set([
                                  config.duration,
                                  ...providerDurationValues(
                                    plan.selectedCapability,
                                    config.videoMode ?? 'Frames',
                                  ),
                                ]),
                              ].map((duration) => (
                                <option key={duration}>{duration}</option>
                              ))}
                            </select>
                          </td>
                          <td>
                            <input
                              aria-label={'Số lượng ' + label}
                              type="number"
                              min="1"
                              max="4"
                              disabled={locked}
                              value={config.batchCount}
                              onChange={(event) =>
                                update(shot.itemId, { batchCount: event.target.valueAsNumber || 1 })
                              }
                            />
                          </td>
                          <td>
                            {quote ? (
                              <>
                                <input
                                  aria-label={'Quote dự kiến ' + label}
                                  aria-invalid={!quoteValid}
                                  type="number"
                                  min={quote.minimum}
                                  max={quote.maximum}
                                  step="1"
                                  required
                                  disabled={locked}
                                  readOnly={quote.minimum === quote.maximum}
                                  value={quoteText}
                                  onChange={(event) =>
                                    setQuoteInputs({
                                      ...quoteInputs,
                                      [shot.itemId]: event.target.value,
                                    })
                                  }
                                />{' '}
                                credit
                                <small>
                                  Nguồn {quote.source} · {config.resolution} · {quote.minimum}{' '}
                                  credit
                                </small>
                                {!quoteValid && (
                                  <small>
                                    Nhập số nguyên từ {quote.minimum} đến {quote.maximum} credit.
                                  </small>
                                )}
                              </>
                            ) : (
                              <small>Chưa có quote trong profile cho cấu hình này.</small>
                            )}
                          </td>
                        </tr>
                      );
                    },
                  )}
                </tbody>
              </table>
            </div>
          )}
          <button
            type="button"
            className="button-primary"
            disabled={busy || !!active || !ready.length || ready.length !== rows.length}
            onClick={() =>
              void record('specify_jobs', {
                jobs: ready.map(({ shot, plan }) => ({
                  itemId: shot.itemId,
                  intent: plan.intent,
                  estQuote: plan.intent.authorizedCreditBudget,
                })),
              })
            }
          >
            Chốt cấu hình job
          </button>
        </>
      )}
      {specified.length > 0 && (
        <section aria-label="Duyệt hàng loạt">
          <h4>Duyệt hàng loạt</h4>
          <p>
            {specified.length} job · Ước tính {estimated} credit · Duyệt tối đa {total} /{' '}
            {board.credits.headroom} credit còn khả dụng
          </p>
          <p>Hiệu lực duyệt {board.run.approvalValidityHours} giờ kể từ lúc xác nhận.</p>
          {!board.liveAvailable && <p>Studio đang chạy offline.</p>}
          {presenceNeeded && inputs.unlock}
          <label>
            <input
              type="checkbox"
              checked={confirmed}
              onChange={(event) => setConfirmed(event.target.checked)}
            />{' '}
            Tôi đang có mặt và xác nhận duyệt lô này
          </label>
          <button
            type="button"
            className="button-primary"
            disabled={!canApprove}
            onClick={() => void approve()}
          >
            Xác nhận duyệt hàng loạt
          </button>
        </section>
      )}
    </section>
  );
}
