import { useEffect, useState } from 'react';
import type {
  AiQcKey,
  AiQcPreset,
  AiQcShotContext,
  AiQcView,
  StudioAiQcClient,
} from '../../../packages/loopback-transport/src/contracts/studio-production';
import type {
  PromptRepairRequest,
  StudioPromptAssistClient,
  StudioPromptAssistJob,
} from '../../../packages/loopback-transport/src/contracts/studio-production';
import { AI_QC_DEFAULT_FRAME_COUNT } from '../../../packages/loopback-transport/src/contracts/studio-production';
import { aiQcRepairDraft } from '../../../packages/loopback-transport/src/contracts/studio-production';
import { PromptLessonPanel } from './PromptLessonPanel';
import { stageShotPromptDraft } from './shot-prompt-draft';

const criterionLabels: Record<string, string> = {
  identity: 'Nhận dạng',
  anatomy_hands: 'Tay và giải phẫu',
  physics_motion: 'Vật lý và chuyển động',
  camera: 'Máy quay',
  lighting_colour: 'Ánh sáng và màu',
  text_artifact: 'Chữ và nhiễu hình',
  prompt_adherence: 'Bám sát prompt',
  product_fidelity: 'Đúng sản phẩm',
  performance_emotion: 'Diễn xuất và cảm xúc',
  continuity: 'Liền mạch',
};
const statusLabels = { ok: 'Ổn', defect: 'Có lỗi', insufficient_evidence: 'Chưa đủ bằng chứng' };

export function AiQcCard({
  client,
  contentId,
  assetId,
  projectId,
  shotContext,
  shotOptions,
  imported = false,
  onUse,
}: AiQcKey & {
  client: StudioAiQcClient & StudioPromptAssistClient;
  projectId: string;
  imported?: boolean;
  shotContext?: AiQcShotContext | undefined;
  shotOptions?: Array<AiQcShotContext & { label: string }>;
  onUse?: (text: string) => void;
}) {
  const [open, setOpen] = useState(false),
    [view, setView] = useState<AiQcView>({ job: null, historyCount: 0, decision: null });
  const [preset, setPreset] = useState<AiQcPreset>('film'),
    [count, setCount] = useState(AI_QC_DEFAULT_FRAME_COUNT);
  const [fullSkills, setFullSkills] = useState(false);
  const [contextShot, setContextShot] = useState(shotContext);
  useEffect(() => setContextShot(shotContext), [shotContext?.shotId, shotContext?.sceneOrder]);
  const [selected, setSelected] = useState<string[]>([]),
    [busy, setBusy] = useState(false),
    [error, setError] = useState(''),
    [message, setMessage] = useState('');
  const [repair, setRepair] = useState<StudioPromptAssistJob>();
  const [reason, setReason] = useState('');
  const [savingVerdict, setSavingVerdict] = useState<'Đạt' | 'Loại'>();
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    let alive = true;
    setView({ job: null, historyCount: 0, decision: null });
    setSelected([]);
    setRepair(undefined);
    setReason('');
    setError('');
    setMessage('');
    setOpen(false);
    void Promise.all([
      client.studioAiQcLatest?.({ contentId, assetId }),
      client.studioPromptAssistPresetGet?.({ projectId }).catch(() => undefined),
    ])
      .then(([latest, saved]) => {
        if (!alive) return;
        if (latest) {
          setView(latest);
          setPreset(latest.job?.input.preset ?? saved?.preset ?? 'film');
          setCount(latest.job?.input.frameCount ?? AI_QC_DEFAULT_FRAME_COUNT);
          setFullSkills(latest.job?.input.fullSkills ?? false);
          setOpen(!!latest.job);
        } else setPreset(saved?.preset ?? 'film');
      })
      .catch(() => {
        if (alive) setError('Chưa tải được QC — thử mở lại');
      });
    return () => {
      alive = false;
    };
  }, [client, contentId, assetId, projectId]);
  const job = view.job;
  const repairShotId = job?.facts?.shotId;
  useEffect(() => {
    if (!job?.id || !repairShotId) return;
    let alive = true;
    void client
      .studioPromptAssistLatest?.({
        projectId,
        contentId,
        shotId: repairShotId,
        repairQcJobId: job.id,
      })
      .then((latest) => {
        if (alive && latest) setRepair(latest);
      })
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, [client, contentId, projectId, job?.id, repairShotId]);
  useEffect(() => {
    if (job?.state !== 'running') return;
    let alive = true;
    const timer = setInterval(() => {
      setNow(Date.now());
      void client
        .studioAiQcGet?.({ id: job.id })
        .then((next) => {
          if (alive && next) setView(next);
        })
        .catch(() => {
          if (alive) setError('Mất kết nối Studio — mở lại thẻ QC để tiếp tục');
        });
    }, 1000);
    return () => {
      alive = false;
      clearInterval(timer);
    };
  }, [client, job?.id, job?.state]);
  useEffect(() => {
    if (repair?.state !== 'running') return;
    let alive = true;
    const timer = setInterval(() => {
      setNow(Date.now());
      void client
        .studioPromptAssistGet?.({ id: repair.id })
        .then((next) => {
          if (alive) setRepair(next);
        })
        .catch(() => {
          if (alive) setError('Mất kết nối khi tải prompt sửa');
        });
    }, 1000);
    return () => {
      alive = false;
      clearInterval(timer);
    };
  }, [client, repair?.id, repair?.state]);
  const running = busy || job?.state === 'running';
  const repairing = repair?.state === 'running';
  const verdict = view.decision?.verdict;
  const writeRepair = async (findingIds: PromptRepairRequest['findingIds'], reason: string) => {
    if (!job || !client.studioPromptAssistRepair || repairing || busy || savingVerdict) return;
    setBusy(true);
    setError('');
    try {
      setRepair(await client.studioPromptAssistRepair({ qcJobId: job.id, findingIds, reason }));
      setNow(Date.now());
    } catch {
      setError('Chưa gửi được yêu cầu viết lại prompt');
    } finally {
      setBusy(false);
    }
  };
  const request = async () => {
    if (!client.studioAiQcRequest || running || savingVerdict) return;
    setBusy(true);
    setError('');
    setMessage('');
    setSelected([]);
    try {
      setView(
        await client.studioAiQcRequest({
          contentId,
          assetId,
          preset,
          frameCount: count,
          fullSkills,
          ...(imported && contextShot ? { shot: contextShot } : {}),
        }),
      );
      setNow(Date.now());
    } catch {
      setError('Không gửi được QC — thử Đánh giá lại');
    } finally {
      setBusy(false);
    }
  };
  const decide = async (verdict: 'Đạt' | 'Loại') => {
    if (!job || !client.studioAiQcDecide || running || savingVerdict) return;
    setSavingVerdict(verdict);
    setError('');
    try {
      setView(await client.studioAiQcDecide({ id: job.id, verdict }));
    } catch {
      setError('Chưa lưu được quyết định — thử lại');
    } finally {
      setSavingVerdict(undefined);
    }
  };
  const draft = job?.result ? aiQcRepairDraft(job.result, selected) : '';
  const tooLong = !!job?.facts && draft.length > job.facts.maxPromptChars;
  if (!client.studioAiQcRequest) return null;
  return (
    <section className="ai-qc-card" aria-label="AI gợi ý QC — người duyệt quyết định">
      <button type="button" onClick={() => setOpen(!open)}>
        Đánh giá bằng AI
      </button>
      {open && (
        <div className="panel">
          <strong>AI gợi ý QC — người duyệt quyết định</strong>
          {imported && (
            <label>
              Shot dùng làm ngữ cảnh
              <select
                aria-label="Shot dùng làm ngữ cảnh"
                value={contextShot ? JSON.stringify(contextShot) : ''}
                disabled={running}
                onChange={(event) => {
                  const option = shotOptions?.find(
                    (shot) =>
                      JSON.stringify({ sceneOrder: shot.sceneOrder, shotId: shot.shotId }) ===
                      event.target.value,
                  );
                  setContextShot(
                    option ? { sceneOrder: option.sceneOrder, shotId: option.shotId } : undefined,
                  );
                }}
              >
                <option value="">Chọn shot để đối chiếu prompt</option>
                {shotOptions?.map((shot) => (
                  <option
                    key={String(shot.sceneOrder) + ':' + shot.shotId}
                    value={JSON.stringify({ sceneOrder: shot.sceneOrder, shotId: shot.shotId })}
                  >
                    {shot.label}
                  </option>
                ))}
              </select>
            </label>
          )}
          <label>
            Bộ QC
            <select
              aria-label="Bộ QC"
              disabled={running}
              value={preset}
              onChange={(e) => setPreset(e.target.value as AiQcPreset)}
            >
              <option value="film">Phim</option>
              <option value="product">Sản phẩm</option>
              <option value="koc">KOC</option>
            </select>
          </label>
          <label>
            Số khung hình
            <select
              aria-label="Số khung hình"
              disabled={running}
              value={count}
              onChange={(e) => setCount(Number(e.target.value))}
            >
              {[4, 5, 6, 7, 8, 9, 10].map((n) => (
                <option key={n} value={n}>
                  {n}
                </option>
              ))}
            </select>
          </label>
          <label>
            <input
              type="checkbox"
              checked={fullSkills}
              disabled={running}
              onChange={(e) => setFullSkills(e.target.checked)}
            />
            Nạp đầy đủ skill QC
          </label>
          {running ? (
            <>
              <p>AI QC thường mất 2–4 phút</p>
              <p role="status">
                AI đang xem khung hình… Đã chờ{' '}
                {job ? Math.max(0, Math.floor((now - Date.parse(job.startedAt)) / 1000)) : 0} giây /
                600 giây
              </p>
              <button
                type="button"
                disabled={busy || !job}
                onClick={() => {
                  if (job)
                    void client
                      .studioAiQcCancel?.({ id: job.id })
                      .then((next) => {
                        if (next) setView(next);
                      })
                      .catch(() => setError('Chưa huỷ được — thử lại'));
                }}
              >
                Huỷ
              </button>
            </>
          ) : (
            <button type="button" disabled={!!savingVerdict} onClick={() => void request()}>
              {job ? 'Đánh giá lại' : 'Bắt đầu đánh giá'}
            </button>
          )}
          {(error || job?.message) && <p role="alert">{error || job?.message}</p>}
          {view.historyCount > 0 && <p>Lịch sử: {view.historyCount} lượt</p>}
          <section aria-label="Quyết định của người duyệt">
            <p role="status">
              {view.decision
                ? 'Đã lưu quyết định ' +
                  view.decision.verdict +
                  ' · ' +
                  new Date(view.decision.decidedAt).toLocaleString()
                : 'Người duyệt chưa lưu quyết định'}
              {savingVerdict && ' · Đang lưu ' + savingVerdict + '…'}
            </p>
            {job?.state === 'completed' && job.result && client.studioAiQcDecide && (
              <div className="form-actions">
                <button
                  type="button"
                  aria-pressed={verdict === 'Đạt'}
                  disabled={running || !!savingVerdict}
                  onClick={() => void decide('Đạt')}
                >
                  Đánh dấu Đạt
                </button>
                <button
                  type="button"
                  aria-pressed={verdict === 'Loại'}
                  disabled={running || !!savingVerdict}
                  onClick={() => void decide('Loại')}
                >
                  Đánh dấu Loại
                </button>
              </div>
            )}
            {client.studioPromptAssistRepair &&
              (verdict === 'Loại' || savingVerdict === 'Loại') && (
                <div>
                  <label>
                    Lý do loại take
                    <input
                      maxLength={500}
                      value={reason}
                      onChange={(event) => setReason(event.target.value)}
                    />
                  </label>
                  <button
                    type="button"
                    disabled={
                      job?.state !== 'completed' ||
                      running ||
                      repairing ||
                      !!savingVerdict ||
                      verdict !== 'Loại' ||
                      !reason.trim()
                    }
                    onClick={() => void writeRepair(selected, reason.trim())}
                  >
                    Viết lại prompt từ lý do loại
                  </button>
                </div>
              )}
          </section>
          {job?.missingFiles.length ? (
            <p>
              Thiếu {job.missingFiles.length} tệp kỹ năng:{' '}
              {job.missingFiles.map((f) => f.split('/').at(-2)).join(', ')}
            </p>
          ) : null}
          {job?.result && (
            <>
              <p>
                AI gợi ý: <strong>{job.result.verdict}</strong> · {job.result.score}/10 (chỉ tính
                lỗi rõ)
              </p>
              {!job.result.findings.some((f) => f.certainty === 'clear') && (
                <p>Chưa thấy lỗi rõ trong các ảnh mẫu; không phải tự động duyệt Đạt.</p>
              )}
              <ul>
                {job.result.findings.map((f) => (
                  <li key={f.id}>
                    <strong>
                      {f.certainty === 'possible'
                        ? 'AI nghi ngờ — kiểm tra khung hình'
                        : 'AI thấy lỗi rõ'}
                    </strong>{' '}
                    · {f.timecode} · {f.frameFile}
                    <p>{f.observed}</p>
                    <p>{f.whyItMatters}</p>
                    <p>Gợi ý sửa · {f.suggestedFix}</p>
                    {client.studioPromptAssistRepair && (
                      <button
                        type="button"
                        disabled={running || repairing || !!savingVerdict}
                        onClick={() => void writeRepair([...new Set([f.id, ...selected])], '')}
                      >
                        Viết lại prompt từ lỗi này
                      </button>
                    )}
                    {f.certainty === 'possible' && (
                      <label>
                        <input
                          type="checkbox"
                          checked={selected.includes(f.id)}
                          onChange={(e) =>
                            setSelected((previous) =>
                              e.target.checked
                                ? [...previous, f.id]
                                : previous.filter((id) => id !== f.id),
                            )
                          }
                        />
                        Đưa mục này vào prompt sửa
                      </label>
                    )}
                  </li>
                ))}
              </ul>
              <details>
                <summary>Tiêu chí</summary>
                <ul>
                  {Object.entries(job.result.criteria).map(([key, c]) => (
                    <li key={key}>
                      {criterionLabels[key] ?? key}: {statusLabels[c.status]} — {c.reason}
                    </li>
                  ))}
                </ul>
              </details>
              <label>
                Prompt sửa
                <textarea rows={5} readOnly value={draft} />
              </label>
              {tooLong && (
                <p role="alert">Prompt vượt giới hạn model — bỏ bớt mục đã chọn trước khi dùng</p>
              )}
              <button
                type="button"
                disabled={running || tooLong || !draft}
                onClick={() => {
                  if (!job.facts) return;
                  if (onUse) onUse(draft);
                  else stageShotPromptDraft(contentId, job.facts.shotId, draft);
                  setMessage(
                    'Đã đưa prompt sửa vào bản nháp shot — mở Tạo video và bấm Lưu khi muốn giữ.',
                  );
                }}
              >
                Dùng prompt sửa
              </button>
            </>
          )}
          {repairing && repair && (
            <p role="status">
              {repair.timings?.agyStartedAt ? 'AI đang viết lại prompt' : 'Đang chuẩn bị tư liệu'}…{' '}
              {Math.max(0, Math.floor((now - Date.parse(repair.startedAt)) / 1000))} giây
              <button
                type="button"
                onClick={() =>
                  void client
                    .studioPromptAssistCancel?.({ id: repair.id })
                    .then(setRepair)
                    .catch(() => setError('Chưa huỷ được lượt sửa'))
                }
              >
                Huỷ viết lại
              </button>
            </p>
          )}
          {repair?.message && <p role="alert">{repair.message}</p>}
          {repair?.assisted && (
            <section aria-label="Prompt AI đã sửa">
              <p>Thời gian viết lại · {(repair.durationMs / 1000).toFixed(1)} giây</p>
              <label>
                Prompt AI đã sửa
                <textarea rows={5} readOnly value={repair.assisted.renderedText} />
              </label>
              <strong>Đã sửa gì</strong>
              <ul>
                {repair.changes?.map((change, i) => (
                  <li key={i}>{change}</li>
                ))}
              </ul>
              <button
                type="button"
                onClick={() => {
                  if (!repair.assisted) return;
                  stageShotPromptDraft(contentId, repair.shotId, repair.assisted.renderedText, {
                    kind: 'ai_assist',
                    jobId: repair.id,
                    packageDigest: repair.assisted.packageDigest,
                    selectedAt: new Date().toISOString(),
                  });
                  setMessage('Đã đưa prompt AI vào bản nháp shot. Mở Tạo video và bấm Lưu để giữ.');
                }}
              >
                Dùng prompt AI đã sửa
              </button>
              <PromptLessonPanel key={repair.id} job={repair} client={client} />
            </section>
          )}
          {!!job?.frames.length && (
            <details>
              <summary>Xem khung hình</summary>
              <div className="ai-qc-frames">
                {job.frames.map((frame) => (
                  <figure key={frame.file}>
                    <img
                      loading="lazy"
                      src={client.studioAiQcFrameUrl?.(job.id, frame.file)}
                      alt={`${frame.file} · ${frame.timecode}`}
                    />
                    <figcaption>
                      {frame.file} · {frame.timecode}
                    </figcaption>
                  </figure>
                ))}
              </div>
            </details>
          )}
          {job?.state !== 'running' && job && (
            <p>Thời gian: {(job.durationMs / 1000).toFixed(1)} giây</p>
          )}
          {message && <p role="status">{message}</p>}
        </div>
      )}
    </section>
  );
}
