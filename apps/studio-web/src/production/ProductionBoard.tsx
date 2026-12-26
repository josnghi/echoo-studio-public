import { useCallback, useEffect, useState, type FormEvent } from 'react';
import {
  productionWorkspaceBoardSchema,
  type ProductionWorkspaceBoard,
} from '../../../../packages/loopback-transport/src/contracts/studio-production';
import { EDITOR_LIMITS } from '../../../../packages/loopback-transport/src/contracts/studio-production';
import { productionRunSchema } from '../../../../packages/loopback-transport/src/contracts/studio-production';
import type { ProductionBrowserOperation } from '../../../../packages/loopback-transport/src/contracts';
import {
  creditLabels,
  nextProductionAction,
  productionItemLabels,
  productionRunLabels,
  productionStageRail,
  qcLabels,
  qcFailureLabel,
} from './production-board-view';
import type { StudioBrowserClient } from '../../../../packages/loopback-transport/src/browser-client/index';
import { PreviewTile } from '../PreviewTile';
import { ProductionPlanning, type ProductionPlanningInputs } from './ProductionPlanning';
import './production-board.css';

export type ProductionBoardClient = {
  productionAction(operation: ProductionBrowserOperation, input: unknown): Promise<unknown>;
};

type Decision =
  | { itemId: string; kind: 'omit'; ordinal: number }
  | { itemId: string; kind: 'verdict'; ordinal: number; takeId: string; verdict: 'Đạt' | 'Loại' };

export function ProductionBoard({
  client,
  previewClient,
  contentId,
  title,
  onFilm,
  planning,
  onScriptSaved,
}: {
  client: ProductionBoardClient;
  previewClient?: StudioBrowserClient;
  contentId: string;
  title: string;
  onFilm: (assemblyId?: string) => void;
  planning?: ProductionPlanningInputs;
  onScriptSaved?: () => Promise<void>;
}) {
  const [board, setBoard] = useState<ProductionWorkspaceBoard | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [decision, setDecision] = useState<Decision | null>(null);
  const [reason, setReason] = useState('');
  const [confirmCancel, setConfirmCancel] = useState(false);
  const [takeSelection, setTakeSelection] = useState<Record<string, string>>({});
  const [selectedCuts, setSelectedCuts] = useState<string[]>([]);
  const [brief, setBrief] = useState('');
  const [pendingBrief, setPendingBrief] = useState<{ id: string; startedAt: string } | null>(null);
  const [elapsedMs, setElapsedMs] = useState(0);
  const [cancellingBrief, setCancellingBrief] = useState(false);
  const briefPreview = board?.briefPreview;
  const readBoard = useCallback(async () => {
    const data = await client.productionAction('production/board', { contentId });
    return data === null ? null : productionWorkspaceBoardSchema.parse(data);
  }, [client, contentId]);

  useEffect(() => {
    let active = true;
    setLoading(true);
    setError(null);
    void readBoard().then(
      (value) => {
        if (!active) return;
        setBoard(value);
        setLoading(false);
      },
      (failure: unknown) => {
        if (!active) return;
        setError(errorLabel(failure));
        setLoading(false);
      },
    );
    return () => {
      active = false;
    };
  }, [readBoard]);

  const boardBrief = board?.briefJob;
  const activeBrief = pendingBrief ?? (boardBrief?.status === 'running' ? boardBrief : null);
  const briefStartedAt = activeBrief?.startedAt;
  useEffect(() => {
    setCancellingBrief(false);
    if (!briefStartedAt) return;
    const started = Date.parse(briefStartedAt);
    const tick = () => setElapsedMs(Math.max(0, Date.now() - started));
    tick();
    const timer = setInterval(tick, 1_000);
    return () => clearInterval(timer);
  }, [briefStartedAt]);

  const running =
    boardBrief?.status === 'running' ||
    Boolean(board?.promptJob) ||
    board?.run.state === 'producing' ||
    board?.run.state === 'editing' ||
    Boolean(board?.qualityPending?.length) ||
    board?.items.some(({ state }) => ['qc_pending', 'qc_running'].includes(state)) ||
    (board &&
      ['preproduction', 'awaiting_batch_approval', 'awaiting_review'].includes(board.run.state) &&
      board.items.length > 0 &&
      board.items.every(({ state }) => ['accepted', 'omitted_by_decision'].includes(state))) ||
    board?.cutProposals.some(({ state }) => ['queued', 'running'].includes(state));
  useEffect(() => {
    if (!running || busy) return;
    let current = true;
    const timer = setInterval(() => {
      void readBoard().then(
        (next) => {
          if (current && next)
            setBoard((previous) =>
              previous?.run.id === next.run.id && previous.run.revision > next.run.revision
                ? previous
                : next,
            );
        },
        () => undefined,
      );
    }, 4_000);
    return () => {
      current = false;
      clearInterval(timer);
    };
  }, [running, busy, readBoard]);

  const refreshBoard = useCallback(async () => {
    const next = await readBoard();
    setBoard((previous) =>
      previous &&
      next &&
      previous.run.id === next.run.id &&
      previous.run.revision > next.run.revision
        ? previous
        : next,
    );
  }, [readBoard]);

  async function act(operation?: ProductionBrowserOperation, input?: unknown) {
    setBusy(true);
    setError(null);
    try {
      if (!operation) {
        await refreshBoard();
        return true;
      }
      const updated = productionRunSchema.safeParse(
        await client.productionAction(operation, input),
      );
      if (updated.success)
        setBoard((previous) =>
          previous?.run.id === updated.data.id && updated.data.revision > previous.run.revision
            ? { ...previous, run: updated.data }
            : previous,
        );
      void refreshBoard().catch((failure: unknown) => setError(errorLabel(failure)));
      return true;
    } catch (failure) {
      if (errorCode(failure) === 'PRODUCTION_STALE_REVISION') {
        try {
          await refreshBoard();
          setError('Board đã cập nhật — bấm lại');
        } catch {
          setError('Board đã thay đổi. Chưa đọc được dữ liệu mới.');
        }
      } else {
        setError(errorLabel(failure));
      }
      return false;
    } finally {
      setBusy(false);
    }
  }

  async function recordPlanning(kind: string, fields: object = {}) {
    if (!board) return false;
    if (kind === 'cancel_prompts') {
      try {
        const result = (await client.productionAction('production/record-decision', {
          kind,
          runId: board.run.id,
          ...fields,
        })) as { cancelled: boolean };
        return result.cancelled;
      } catch (failure) {
        setError(errorLabel(failure));
        return false;
      }
    }
    const done = await act('production/record-decision', {
      kind,
      runId: board.run.id,
      expectedRevision: board.run.revision,
      ...fields,
    });
    if (!done && kind === 'draft_prompts') setBoard(await readBoard().catch(() => board));
    return done;
  }

  function create(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const values = new FormData(event.currentTarget);
    void act('production/create', {
      contentId,
      preset: values.get('preset'),
      creditCeiling: Number(values.get('ceiling')),
      approvalValidityHours: Number(values.get('validity')),
    });
  }

  async function draftBrief(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!board || board.scriptRevision === null || !brief.trim() || activeBrief) return;
    const jobId = crypto.randomUUID();
    setPendingBrief({ id: jobId, startedAt: new Date().toISOString() });
    setElapsedMs(0);
    setBusy(true);
    setError(null);
    try {
      await client.productionAction('production/record-decision', {
        runId: board.run.id,
        expectedRevision: board.run.revision,
        kind: 'draft_brief',
        jobId,
        brief,
      });
      setBoard(await readBoard());
    } catch (failure) {
      const latest = await readBoard().catch(() => board);
      setBoard(latest);
      const saved = latest?.briefJob;
      if (!saved || saved.status === 'running' || saved.code !== errorCode(failure))
        setError(errorLabel(failure));
    } finally {
      setPendingBrief(null);
      setBusy(false);
    }
  }

  async function cancelBrief() {
    if (!board || !activeBrief) return;
    setCancellingBrief(true);
    try {
      const result = (await client.productionAction('production/record-decision', {
        kind: 'cancel_brief',
        runId: board.run.id,
        jobId: activeBrief.id,
      })) as { cancelled: boolean };
      if (!result.cancelled) setCancellingBrief(false);
    } catch (failure) {
      setError(errorLabel(failure));
      setCancellingBrief(false);
    }
  }

  function choose(action: Decision) {
    setReason('');
    setDecision(action);
  }

  async function commitDecision(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!board || !decision || !reason.trim()) return;
    const input = {
      runId: board.run.id,
      expectedRevision: board.run.revision,
      itemId: decision.itemId,
      reason: reason.trim(),
    };
    const completed =
      decision.kind === 'omit'
        ? await act('production/omit-item', input)
        : await act('production/record-decision', {
            ...input,
            kind: 'verdict_ref',
            takeId: decision.takeId,
            verdict: decision.verdict,
          });
    if (completed) setDecision(null);
  }

  const terminal =
    board &&
    ['completed', 'completed_with_omissions', 'cancelled', 'failed'].includes(board.run.state);
  const revision = board && { runId: board.run.id, expectedRevision: board.run.revision };
  const mayDecide = board && !terminal && board.run.state !== 'paused';
  const evidence = board?.report.creditByClass ?? [];
  const readyCuts = board?.cutProposals.filter(({ applicable }) => applicable) ?? [];
  const cutsToApply = readyCuts.filter(({ workflowRunId }) => selectedCuts.includes(workflowRunId));
  const unresolved = board?.approvals.reduce(
    (total, approval) =>
      total + (approval.hold?.disposition === 'unresolved' ? approval.hold.amount : 0),
    0,
  );
  return (
    <section className="production-workspace" aria-label="Sản xuất">
      <header className="production-workspace-header">
        <div>
          <p className="eyebrow">Sản xuất</p>
          <h2>{title}</h2>
        </div>
        <div className="production-actions">
          <button
            type="button"
            className="button-secondary"
            disabled={busy || loading}
            onClick={() => void act()}
          >
            Làm mới
          </button>
          {board && revision && !terminal && (
            <>
              <button
                type="button"
                className="button-secondary"
                disabled={busy}
                onClick={() =>
                  void act(
                    board.run.state === 'paused' ? 'production/resume' : 'production/pause',
                    revision,
                  )
                }
              >
                {board.run.state === 'paused' ? 'Tiếp tục' : 'Tạm dừng'}
              </button>
              <button
                type="button"
                className="button-secondary"
                disabled={busy}
                onClick={() => setConfirmCancel(true)}
              >
                Hủy run
              </button>
            </>
          )}
        </div>
      </header>
      {loading && <p role="status">Đang tải bảng sản xuất…</p>}
      {error && <p role="alert">{error}</p>}
      {!loading && !board && !error && (
        <form className="production-panel production-create" onSubmit={create}>
          <label>
            Preset{' '}
            <select name="preset" defaultValue="film">
              <option value="film">Phim</option>
              <option value="product">Sản phẩm</option>
              <option value="koc">KOC</option>
            </select>
          </label>
          <label>
            Trần credit{' '}
            <input name="ceiling" type="number" min="0" defaultValue="0" step="1" required />
          </label>
          <label>
            Hiệu lực duyệt (giờ){' '}
            <input name="validity" type="number" min="1" max="72" defaultValue="24" required />
          </label>
          <button className="button-primary" disabled={busy}>
            Tạo run
          </button>
        </form>
      )}
      {board && (
        <>
          <ol className="production-stage-rail" aria-label="Các bước sản xuất">
            {productionStageRail(board).map(({ label, state }) => (
              <li
                key={label}
                data-state={state}
                aria-current={state === 'active' ? 'step' : undefined}
              >
                {label}
              </li>
            ))}
          </ol>
          <div className="production-overview">
            <section className="production-panel" aria-label="Việc tiếp theo">
              <h3>Việc tiếp theo</h3>
              <p>{nextProductionAction(board)}</p>
              {board.pauseFailure && (
                <p role="status">
                  Run đã tạm dừng sau {board.pauseFailure.count} lỗi liên tiếp (
                  {board.pauseFailure.code}).
                </p>
              )}
              <small>
                {productionRunLabels[board.run.state]} · {board.items.length} shot ·{' '}
                {board.run.preset}
              </small>
            </section>
            <section className="production-panel" aria-label="Credit">
              <h3>Credit</h3>
              <dl className="production-credit">
                <div>
                  <dt>Trần</dt>
                  <dd>{board.run.creditCeiling}</dd>
                </div>
                <div>
                  <dt>Giữ trước tạo</dt>
                  <dd>{board.credits.reserved}</dd>
                </div>
                <div>
                  <dt>Đã tính vào trần</dt>
                  <dd>{board.credits.consumed}</dd>
                </div>
                <div>
                  <dt>Còn lại</dt>
                  <dd>{board.credits.headroom}</dd>
                </div>
                <div>
                  <dt>Hold chưa đối soát</dt>
                  <dd>{unresolved}</dd>
                </div>
              </dl>
              {!evidence.some(
                (item) => item.kind === 'confirmed_debit' && item.amount !== null,
              ) && <p className="field-note">Credit trừ thực tế chưa xác định.</p>}
            </section>
          </div>
          {['draft', 'planning', 'plan_review'].includes(board.run.state) && revision && (
            <section className="production-panel">
              <h3>Kịch bản</h3>
              {board.canUseExistingScript && (
                <button
                  type="button"
                  className="button-primary"
                  disabled={busy || Boolean(activeBrief)}
                  onClick={() =>
                    void act('production/record-decision', {
                      ...revision,
                      kind: 'plan_approved',
                      reason: 'Dùng kịch bản hiện có',
                    })
                  }
                >
                  Dùng kịch bản hiện có
                </button>
              )}
              <form className="production-decision" onSubmit={(event) => void draftBrief(event)}>
                <label>
                  Brief{' '}
                  <textarea
                    value={brief}
                    maxLength={16000}
                    disabled={busy || Boolean(activeBrief)}
                    onChange={(event) => setBrief(event.target.value)}
                    required
                  />
                </label>
                <div>
                  <button
                    className="button-secondary"
                    disabled={
                      busy || Boolean(activeBrief) || !brief.trim() || board.scriptRevision === null
                    }
                  >
                    Soạn bản nháp kịch bản
                  </button>
                </div>
              </form>
              {activeBrief && (
                <div className="production-actions">
                  <p role="status">
                    {cancellingBrief ? 'Đang huỷ soạn kịch bản…' : 'Đang soạn kịch bản… (agy)'}{' '}
                    <time>
                      {Math.floor(elapsedMs / 60_000)}:
                      {String(Math.floor(elapsedMs / 1_000) % 60).padStart(2, '0')}
                    </time>
                  </p>
                  <button
                    type="button"
                    className="button-secondary"
                    disabled={cancellingBrief}
                    onClick={() => void cancelBrief()}
                  >
                    Huỷ
                  </button>
                </div>
              )}
              {!activeBrief && boardBrief && boardBrief.status !== 'running' && (
                <p role={boardBrief.status === 'cancelled' ? 'status' : 'alert'}>
                  {briefFailureLabel(
                    boardBrief.code,
                    boardBrief.importerError,
                    boardBrief.status === 'timeout',
                  ) ?? errorLabel(boardBrief)}
                </p>
              )}
              {briefPreview && !activeBrief && board.run.state === 'plan_review' && (
                <div>
                  <h3>{briefPreview.preview.title}</h3>
                  <p>{briefPreview.preview.summary}</p>
                  <ol>
                    {briefPreview.preview.scenes.map((scene) => (
                      <li key={scene.sceneOrder}>
                        {scene.title}
                        <ul>
                          {scene.shots?.map((shot) => (
                            <li key={shot.shotOrder}>
                              {shot.visualDescription} · {shot.durationSeconds}s
                            </li>
                          ))}
                        </ul>
                      </li>
                    ))}
                  </ol>
                  <button
                    type="button"
                    className="button-primary"
                    disabled={busy}
                    onClick={() =>
                      void act('production/record-decision', {
                        ...revision,
                        kind: 'save_brief_script',
                        briefRevision: briefPreview.briefRevision,
                        scriptDigest: briefPreview.scriptDigest,
                        expectedScriptRevision: briefPreview.scriptRevision,
                        reason: 'Đã duyệt và lưu bản nháp kịch bản',
                      })
                        .then(async (saved) => {
                          if (saved) await onScriptSaved?.();
                        })
                        .catch((failure: unknown) => setError(errorLabel(failure)))
                    }
                  >
                    Duyệt và thêm vào kịch bản
                  </button>
                </div>
              )}
            </section>
          )}
          {planning &&
            ['preproduction', 'awaiting_batch_approval', 'producing'].includes(board.run.state) &&
            (board.run.state === 'preproduction' ||
              board.jobs.some(({ state }) => state === 'specified')) && (
              <ProductionPlanning
                board={board}
                inputs={planning}
                busy={busy}
                record={recordPlanning}
                onError={setError}
              />
            )}
          <div className="production-panel production-grid">
            <table>
              <caption>Tiến độ từng shot</caption>
              <thead>
                <tr>
                  <th scope="col">Shot</th>
                  <th scope="col">Cấu hình</th>
                  <th scope="col">Trạng thái</th>
                  <th scope="col">QC</th>
                  <th scope="col">Quyết định</th>
                </tr>
              </thead>
              <tbody>
                {board.items.map((item) => {
                  const shot = board.shots.find(({ itemId }) => itemId === item.id);
                  const jobs = board.jobs.filter(({ itemId }) => itemId === item.id);
                  const job = jobs.at(-1);
                  const approval = board.approvals.find(({ jobId }) => jobId === job?.id);
                  const [selected, ...earlier] = (board.quality ?? [])
                    .filter(({ itemId }) => itemId === item.id)
                    .reverse();
                  const earlierFailures = earlier.filter(({ failure }) => failure);
                  const visibleAdvice = selected
                    ? [selected, ...earlier.filter(({ failure }) => !failure)]
                    : [];
                  const qcPending = board.qualityPending?.includes(item.id);
                  const chosenTake = board.availableTakes?.find(
                    ({ id }) => id === takeSelection[item.id],
                  );
                  return (
                    <tr key={item.id}>
                      <th scope="row">{String(item.ordinal).padStart(2, '0')}</th>
                      <td>
                        {job ? (
                          <>
                            <strong>{job.config.model}</strong>
                            <small>
                              {job.config.durationSeconds}s ·{' '}
                              {job.config.referenceIdentityDigests.length} tham chiếu
                            </small>
                            <small>
                              {job.config.provider} · {job.config.mode} · {job.config.resolution} ·{' '}
                              {job.config.aspectRatio} · {job.config.quantity} take
                            </small>
                            <small>
                              {job.approvedMax === null
                                ? `Ước tính ${job.estQuote}`
                                : `Duyệt tối đa ${job.approvedMax}`}{' '}
                              credit
                            </small>
                            {approval && (
                              <small>
                                Hiệu lực đến{' '}
                                <time dateTime={approval.expiresAt}>
                                  {new Intl.DateTimeFormat('vi-VN', {
                                    dateStyle: 'short',
                                    timeStyle: 'short',
                                  }).format(new Date(approval.expiresAt))}
                                </time>
                              </small>
                            )}
                          </>
                        ) : item.promptDraftRevision ? (
                          `Prompt r${item.promptDraftRevision}`
                        ) : (
                          'Chưa có cấu hình'
                        )}
                      </td>
                      <td>
                        {productionItemLabels[item.state]}
                        {shot?.description && <small>{shot.description}</small>}
                        {job?.state === 'needs_reapproval' && <small>Cần duyệt lại</small>}
                      </td>
                      <td>
                        {visibleAdvice.map((entry) => (
                          <QcAdvisory key={entry.workflowRunId} entry={entry} />
                        ))}
                        {!selected && !qcPending && 'Chưa có kết quả'}
                        {earlierFailures.length > 0 && (
                          <details>
                            <summary>Lịch sử QC ({earlierFailures.length})</summary>
                            {earlierFailures.map((entry) => (
                              <QcAdvisory key={entry.workflowRunId} entry={entry} />
                            ))}
                          </details>
                        )}
                        {qcPending && <small role="status">Đang chạy QC (agy)…</small>}
                        {mayDecide &&
                          revision &&
                          !qcPending &&
                          selected?.failure &&
                          selected.takeId === shot?.takeId &&
                          ['awaiting_verdict', 'accepted', 'selected', 'rejected'].includes(
                            item.state,
                          ) && (
                            <button
                              type="button"
                              className="button-secondary"
                              disabled={busy}
                              onClick={() =>
                                void act('production/record-decision', {
                                  ...revision,
                                  kind: 'retry_qc',
                                  itemId: item.id,
                                  workflowRunId: selected.workflowRunId,
                                })
                              }
                            >
                              Chạy lại QC
                            </button>
                          )}
                      </td>
                      <td>
                        <div className="production-actions">
                          {mayDecide &&
                            item.state === 'awaiting_verdict' &&
                            (shot?.takeId ?? selected?.takeId) &&
                            (['Đạt', 'Loại'] as const).map((verdict) => (
                              <button
                                type="button"
                                className="button-secondary"
                                key={verdict}
                                disabled={busy}
                                onClick={() =>
                                  choose({
                                    kind: 'verdict',
                                    itemId: item.id,
                                    ordinal: item.ordinal,
                                    verdict,
                                    takeId: (shot?.takeId ?? selected?.takeId)!,
                                  })
                                }
                              >
                                {verdict}
                              </button>
                            ))}
                          {mayDecide &&
                            revision &&
                            board.availableTakes &&
                            board.availableTakes.length > 0 &&
                            ['planned', 'prompt_ready'].includes(item.state) &&
                            !job &&
                            !shot?.takeId && (
                              <>
                                <select
                                  aria-label={'Take có sẵn cho Shot ' + item.ordinal}
                                  disabled={busy}
                                  value={takeSelection[item.id] ?? ''}
                                  onChange={(event) =>
                                    setTakeSelection({
                                      ...takeSelection,
                                      [item.id]: event.target.value,
                                    })
                                  }
                                >
                                  <option value="">Chọn take</option>
                                  {[...board.availableTakes]
                                    .sort(
                                      (left, right) =>
                                        Number(
                                          Boolean(right.shotId && right.shotId === shot?.shotId),
                                        ) -
                                        Number(
                                          Boolean(left.shotId && left.shotId === shot?.shotId),
                                        ),
                                    )
                                    .map((take) => {
                                      const usedElsewhere = board.shots.some(
                                        ({ itemId, takeId }) =>
                                          itemId !== item.id && takeId === take.id,
                                      );
                                      return (
                                        <option key={take.id} value={take.id}>
                                          {take.label}
                                          {take.durationMs &&
                                            ` · ${take.durationEstimated ? '≈' : ''}${takeDuration.format(take.durationMs / 1000)} giây`}
                                          {usedElsewhere ? ' · Đã gắn cho shot khác' : ''}
                                        </option>
                                      );
                                    })}
                                </select>
                                {previewClient?.mediaPreviewStrip && chosenTake?.hasPreview && (
                                  <span className="production-take-preview">
                                    <PreviewTile
                                      key={chosenTake.id}
                                      client={previewClient}
                                      assetId={chosenTake.id}
                                    />
                                  </span>
                                )}
                                <button
                                  type="button"
                                  className="button-secondary"
                                  disabled={busy || !chosenTake}
                                  onClick={() => {
                                    const take = chosenTake;
                                    if (take)
                                      void act('production/record-decision', {
                                        ...revision,
                                        kind: 'attach_take',
                                        itemId: item.id,
                                        takeId: take.id,
                                        fileSha256: take.sha256,
                                      });
                                  }}
                                >
                                  Dùng take có sẵn
                                </button>
                              </>
                            )}
                          {mayDecide &&
                            !['in_film', 'omitted_by_decision'].includes(item.state) && (
                              <button
                                type="button"
                                className="button-secondary"
                                disabled={busy}
                                onClick={() =>
                                  choose({ kind: 'omit', itemId: item.id, ordinal: item.ordinal })
                                }
                              >
                                Bỏ qua
                              </button>
                            )}
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          {revision &&
            ['awaiting_edit_apply', 'finishing', 'final_review', 'exporting'].includes(
              board.run.state,
            ) && (
              <section className="production-panel">
                <h3>{board.draft?.title ?? 'Dựng phim'}</h3>
                {board.draft && (
                  <p className="field-note">Timeline r{board.draft.timelineRevision}</p>
                )}
                {board.finishing && board.run.state !== 'awaiting_edit_apply' && (
                  <div aria-label="Trạng thái hoàn thiện">
                    <p>
                      {board.finishing.audioPlanApplied
                        ? 'Đã áp dụng kế hoạch âm thanh'
                        : 'Chưa áp dụng kế hoạch âm thanh'}{' '}
                      · Film r{board.finishing.timelineRevision}
                    </p>
                    <p>
                      {board.finishing.subtitleState === 'needs_reconform'
                        ? 'Phụ đề cần khớp lại'
                        : board.finishing.subtitleState === 'current'
                          ? 'Phụ đề đã khớp revision'
                          : 'Chưa có phụ đề'}
                    </p>
                    <button
                      type="button"
                      className="button-secondary"
                      onClick={() => onFilm(board.draft?.assemblyId)}
                    >
                      Mở Hoàn thiện Phim
                    </button>
                  </div>
                )}
                {board.cutProposals.length > 0 && (
                  <ul>
                    {board.cutProposals.map((entry) => {
                      const shot = board.items.find(({ id }) => id === entry.itemId);
                      return (
                        <li key={entry.workflowRunId}>
                          {board.run.state === 'awaiting_edit_apply' &&
                            readyCuts.some(
                              ({ workflowRunId }) => workflowRunId === entry.workflowRunId,
                            ) && (
                              <input
                                type="checkbox"
                                aria-label={`Chọn đề xuất Shot ${shot?.ordinal}`}
                                checked={selectedCuts.includes(entry.workflowRunId)}
                                disabled={
                                  busy ||
                                  (!selectedCuts.includes(entry.workflowRunId) &&
                                    cutsToApply.length >= EDITOR_LIMITS.operations)
                                }
                                onChange={(event) =>
                                  setSelectedCuts((previous) =>
                                    event.target.checked
                                      ? [...previous, entry.workflowRunId]
                                      : previous.filter((id) => id !== entry.workflowRunId),
                                  )
                                }
                              />
                            )}
                          Shot {shot?.ordinal} ·{' '}
                          {entry.proposal
                            ? `${entry.proposal.inSec.toFixed(2)}–${entry.proposal.outSec.toFixed(2)}s · ${entry.proposal.reasons.join(', ')}`
                            : ['queued', 'running'].includes(entry.state)
                              ? 'Đang đề xuất'
                              : 'Chưa có đề xuất'}
                        </li>
                      );
                    })}
                  </ul>
                )}
                <div className="production-actions">
                  {board.run.state === 'awaiting_edit_apply' && (
                    <>
                      {board.draft &&
                        !board.cutProposals.some(
                          ({ filmRevision, applicable }) =>
                            applicable || filmRevision === board.draft?.timelineRevision,
                        ) && (
                          <button
                            type="button"
                            className="button-secondary"
                            disabled={busy}
                            onClick={() =>
                              void act('production/record-decision', {
                                ...revision,
                                kind: 'request_ai_cut',
                                itemIds: board.items
                                  .filter(({ state }) => state === 'selected')
                                  .map(({ id }) => id),
                              })
                            }
                          >
                            Đề xuất điểm cắt AI
                          </button>
                        )}
                      {board.draft && readyCuts.length > 0 && (
                        <button
                          type="button"
                          className="button-secondary"
                          disabled={busy || !cutsToApply.length}
                          onClick={() =>
                            void act('production/record-decision', {
                              ...revision,
                              kind: 'apply_ai_cuts',
                              expectedTimelineRevision: board.draft!.timelineRevision,
                              workflowRunIds: cutsToApply.map(({ workflowRunId }) => workflowRunId),
                            }).then((ok) => {
                              if (ok) setSelectedCuts([]);
                            })
                          }
                        >
                          Áp dụng đề xuất đã chọn
                        </button>
                      )}
                      {board.cutUndoCommand && (
                        <button
                          type="button"
                          className="button-secondary"
                          disabled={busy}
                          onClick={() =>
                            void act('production/record-decision', {
                              ...revision,
                              kind: 'undo_ai_cuts',
                              commandId: board.cutUndoCommand,
                            }).then((ok) => {
                              if (ok) setSelectedCuts([]);
                            })
                          }
                        >
                          Hoàn tác nhóm điểm cắt
                        </button>
                      )}
                      <button
                        type="button"
                        className="button-primary"
                        disabled={busy}
                        onClick={() =>
                          void act('production/record-decision', {
                            ...revision,
                            kind: 'use_draft',
                            assemblyId: board.draft?.assemblyId ?? null,
                            timelineRevision: board.draft?.timelineRevision ?? null,
                            reason: 'Đã duyệt bản dựng sản xuất',
                          })
                        }
                      >
                        {board.draft ? 'Duyệt bản dựng hiện tại' : 'Ghi nhận bỏ qua toàn bộ'}
                      </button>
                    </>
                  )}
                  {board.run.state === 'finishing' && (
                    <button
                      type="button"
                      className="button-secondary"
                      disabled={busy}
                      onClick={() =>
                        void act('production/record-decision', {
                          ...revision,
                          kind: 'request_final_review',
                          reason: 'Đã hoàn thiện để duyệt cuối',
                        })
                      }
                    >
                      Chuyển sang duyệt cuối
                    </button>
                  )}
                  {board.run.state === 'final_review' && (
                    <button
                      type="button"
                      className="button-primary"
                      disabled={busy}
                      onClick={() =>
                        void act('production/record-decision', {
                          ...revision,
                          kind: 'final_review',
                          reason: 'Đã duyệt phiên bản cuối',
                        })
                      }
                    >
                      Duyệt cuối
                    </button>
                  )}
                  {board.run.state === 'exporting' && (
                    <button
                      type="button"
                      className="button-primary"
                      disabled={busy}
                      onClick={() =>
                        void act('production/record-decision', {
                          ...revision,
                          kind: 'complete_run',
                          reason: 'Xác nhận hoàn thành run',
                        })
                      }
                    >
                      Xác nhận hoàn thành
                    </button>
                  )}
                </div>
              </section>
            )}
          <details className="production-panel">
            <summary>Báo cáo sản xuất</summary>
            <h3>Thời gian theo bước</h3>
            <ul>
              {board.report.stageTimes.map((entry) => (
                <li key={entry.state}>
                  {productionRunLabels[entry.state]} · {Math.round(entry.elapsedMs / 1_000)} giây
                </li>
              ))}
            </ul>
            <h3>Bằng chứng credit</h3>
            <ul>
              {evidence.map((entry) => (
                <li key={entry.kind}>
                  {creditLabels[entry.kind]} · {entry.amount ?? 'chưa xác định'} · {entry.jobs} job
                </li>
              ))}
            </ul>
            <h3>Retake và bỏ qua</h3>
            <p>
              {board.report.repairs.length} retake · {board.report.omissions.length} quyết định bỏ
              qua
            </p>
            {board.report.verdicts.length > 0 && (
              <>
                <h3>QC và quyết định theo take</h3>
                <ul>
                  {board.report.verdicts.map((entry) => {
                    const vote =
                      entry.refs[1] === 'accepted'
                        ? 'Đạt'
                        : entry.refs[1] === 'rejected'
                          ? 'Loại'
                          : 'Đã ghi nhận';
                    const advisory = board.report.quality
                      .filter((item) => item.takeId === entry.refs[0])
                      .map((item) =>
                        item.verdict
                          ? qcLabels[item.verdict]
                          : item.failure
                            ? 'QC lỗi (agy) — ' + qcFailureLabel(item.failure)
                            : '',
                      )
                      .join(' / ');
                    return (
                      <li key={entry.id}>
                        {advisory || 'Chưa có kết quả QC'} → {vote} · {entry.reason}
                      </li>
                    );
                  })}
                </ul>
              </>
            )}
            <h3>Quyết định</h3>
            <ul>
              {board.decisions.map((entry) => (
                <li key={entry.id}>{entry.reason}</li>
              ))}
            </ul>
          </details>
          <button type="button" className="button-secondary" onClick={() => onFilm()}>
            Mở Dựng phim
          </button>
        </>
      )}
      {decision && (
        <form
          className="production-panel production-decision"
          onSubmit={(event) => void commitDecision(event)}
        >
          <h3>
            {decision.kind === 'omit' ? 'Bỏ qua' : decision.verdict} · Shot {decision.ordinal}
          </h3>
          <label>
            Lý do{' '}
            <textarea value={reason} required onChange={(event) => setReason(event.target.value)} />
          </label>
          <div className="production-actions">
            <button
              type="button"
              className="button-secondary"
              disabled={busy}
              onClick={() => setDecision(null)}
            >
              Đóng
            </button>
            <button className="button-primary" disabled={busy || !reason.trim()}>
              Ghi quyết định
            </button>
          </div>
        </form>
      )}
      {confirmCancel && revision && (
        <div className="production-panel production-decision">
          <h3>Hủy run này?</h3>
          <p>Các job đã gửi vẫn được theo dõi để giữ kết quả và đối soát credit.</p>
          <div className="production-actions">
            <button
              type="button"
              className="button-secondary"
              disabled={busy}
              onClick={() => setConfirmCancel(false)}
            >
              Quay lại
            </button>
            <button
              type="button"
              className="button-primary"
              disabled={busy}
              onClick={() => {
                void act('production/cancel', revision).then((ok) => {
                  if (ok) setConfirmCancel(false);
                });
              }}
            >
              Xác nhận hủy
            </button>
          </div>
        </div>
      )}
    </section>
  );
}

const takeDuration = new Intl.NumberFormat('vi-VN', { maximumFractionDigits: 2 });

function QcAdvisory({
  entry,
}: {
  entry: NonNullable<ProductionWorkspaceBoard['quality']>[number];
}) {
  return (
    <div>
      <strong>
        {entry.failure
          ? 'QC lỗi (agy) — ' + qcFailureLabel(entry.failure)
          : entry.verdict &&
            (entry.kind === 'ai_qc_deep' ? 'Deep' : 'Quick') + ' · ' + qcLabels[entry.verdict]}
      </strong>
      {entry.coverage && (
        <small>
          {entry.coverage.inspectedRanges
            .map(
              ({ startSeconds, endSeconds }) =>
                `${startSeconds.toFixed(2)}–${endSeconds.toFixed(2)}s`,
            )
            .join(', ') || 'Chưa có khoảng quan sát'}
          {entry.coverage.sufficient ? '' : ' · phạm vi chưa đủ'}
        </small>
      )}
      {entry.finding && <small>{entry.finding}</small>}
      {entry.findingFrame && (
        <small>
          Frame {entry.findingFrame.file} · {entry.findingFrame.timecode}
        </small>
      )}
      {entry.frames?.length ? (
        <small>
          {entry.frames.length} frame · {entry.frames.map(({ timecode }) => timecode).join(' · ')}
        </small>
      ) : null}
      {entry.latencyMs !== undefined && (
        <small>Thời gian {(entry.latencyMs / 1_000).toFixed(1)} giây</small>
      )}
    </div>
  );
}

function errorCode(error: unknown): unknown {
  return error && typeof error === 'object' && 'code' in error ? error.code : undefined;
}

function briefFailureLabel(code: unknown, detail?: string | null, timedOut = false) {
  switch (code) {
    case 'PRODUCTION_SCRIPT_SUPPLIER_FAILED':
      return timedOut
        ? 'agy đã hết thời gian soạn kịch bản.'
        : 'agy không hoàn thành tác vụ soạn kịch bản.';
    case 'PRODUCTION_SCRIPT_NOT_JSON':
      return 'agy trả về nội dung không phải JSON hợp lệ.';
    case 'PRODUCTION_SCRIPT_SCHEMA_INVALID':
      return detail
        ? `Sai chuẩn Echoo Script v2. ${detail}`
        : 'Kịch bản sai chuẩn Echoo Script v2.';
    case 'PRODUCTION_SCRIPT_CANCELLED':
      return 'Đã huỷ soạn kịch bản.';
    default:
      return null;
  }
}

function errorLabel(error: unknown): string {
  const code = errorCode(error);
  const briefFailure = briefFailureLabel(code, error instanceof Error ? error.message : null);
  if (briefFailure) return briefFailure;
  if (code === 'PRODUCTION_SCHEMA_UNAVAILABLE')
    return 'Sản xuất sẽ dùng được khi DB đã có migration 049.';
  if (code === 'PRODUCTION_PROMPT_BATCH_CANCELLED') return 'Đã huỷ soạn prompt.';
  if (code === 'PRODUCTION_QUOTE_UNAVAILABLE')
    return 'Cấu hình này chưa có quote dự kiến trong profile.';
  if (code === 'PRODUCTION_QUOTE_OUT_OF_RANGE')
    return 'Quote phải từ mức dự kiến của profile đến giới hạn credit của run.';
  if (code === 'PRODUCTION_PINNED_SCRIPT_UNAVAILABLE')
    return 'Shot hoặc revision kịch bản đã ghim không còn khớp với run.';
  if (code === 'PRODUCTION_PROMPT_REFERENCE_SCOPE')
    return 'Ảnh tham chiếu ngoài phạm vi nội dung. Prompt chưa được gửi.';
  if (code === 'PRODUCTION_STALE_REVISION') return 'Board đã cập nhật — bấm lại';
  return typeof code === 'string'
    ? `Thao tác sản xuất chưa hoàn tất (${code}).`
    : 'Chưa đọc được bảng sản xuất.';
}
