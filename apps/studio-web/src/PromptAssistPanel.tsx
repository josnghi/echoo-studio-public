import { promptAssistInputSignature } from '../../../packages/loopback-transport/src/contracts/studio-production';
import { useEffect, useRef, useState } from 'react';
import type {
  StudioPromptAssistClient,
  StudioPromptAssistRequest,
  StudioPromptAssistJob,
  PromptAssistPreset,
  PromptSource,
} from '../../../packages/loopback-transport/src/contracts/studio-production';

export function PromptAssistPanel({
  client,
  input,
  onUse,
}: {
  client: StudioPromptAssistClient;
  input: Omit<StudioPromptAssistRequest, 'preset' | 'note'>;
  onUse: (text: string, source?: PromptSource) => void;
}) {
  const [open, setOpen] = useState(false);
  const [preset, setPreset] = useState<PromptAssistPreset>('film');
  const [note, setNote] = useState('');
  const [job, setJob] = useState<StudioPromptAssistJob>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const signature = promptAssistInputSignature(input);
  const [recovering, setRecovering] = useState(
    typeof client.studioPromptAssistLatest === 'function',
  );
  const current = useRef(signature);
  current.current = signature;
  const requested = useRef(signature);
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);
  useEffect(() => {
    let disposed = false;
    setRecovering(typeof client.studioPromptAssistLatest === 'function');
    void Promise.allSettled([
      client.studioPromptAssistPresetGet?.({ projectId: input.projectId }),
      client.studioPromptAssistLatest?.({
        projectId: input.projectId,
        contentId: input.contentId,
        shotId: input.shotId,
      }),
    ]).then(([saved, recovered]) => {
      if (disposed) return;
      const latest = recovered.status === 'fulfilled' ? recovered.value : null;
      if (latest) {
        setJob(latest);
        setOpen(true);
        setPreset(
          latest.input?.preset ??
            (saved.status === 'fulfilled' ? saved.value?.preset : undefined) ??
            'film',
        );
        setNote(latest.input?.note ?? '');
        requested.current = latest.input
          ? promptAssistInputSignature(latest.input)
          : 'legacy-unversioned';
      } else if (saved.status === 'fulfilled' && saved.value) setPreset(saved.value.preset);
      if (recovered.status === 'rejected')
        setError('Chưa tải được lượt viết trước — tải lại Studio để thử lại');
      setRecovering(false);
    });
    return () => {
      disposed = true;
    };
  }, [client, input.projectId, input.contentId, input.shotId]);
  useEffect(() => {
    if (!open || job?.state !== 'running' || !client.studioPromptAssistGet) return;
    const timer = setTimeout(() => {
      void client
        .studioPromptAssistGet?.({ id: job.id })
        .then((next) => {
          if (alive.current && next) setJob(next);
        })
        .catch(() => {
          if (alive.current) setError('Mất kết nối Studio — thử mở lại bảng viết prompt');
        });
    }, 1000);
    return () => clearTimeout(timer);
  }, [client, job, open]);
  const write = async () => {
    if (busy || job?.state === 'running' || !client.studioPromptAssistRequest) return;
    requested.current = signature;
    setBusy(true);
    setError('');
    try {
      const next = await client.studioPromptAssistRequest({ ...input, preset, note });
      if (alive.current) {
        requested.current = next.input ? promptAssistInputSignature(next.input) : signature;
        setJob(next);
      }
    } catch {
      if (alive.current) setError('Không gửi được yêu cầu — kiểm tra kết nối Studio rồi thử lại');
    } finally {
      if (alive.current) setBusy(false);
    }
  };
  const cancel = async () => {
    if (!job || !client.studioPromptAssistCancel) return;
    setBusy(true);
    try {
      const next = await client.studioPromptAssistCancel({ id: job.id });
      if (alive.current) setJob(next);
    } catch {
      if (alive.current) setError('Chưa huỷ được — kiểm tra kết nối Studio rồi thử lại');
    } finally {
      if (alive.current) setBusy(false);
    }
  };
  const running = busy || job?.state === 'running';
  const elapsed = job
    ? Math.max(0, Math.round((Date.now() - Date.parse(job.startedAt)) / 1000))
    : 0;
  const sourceMoved =
    input.sourceRevision && job?.context
      ? input.sourceRevision.scriptRevision !== job.context.source.scriptRevision ||
        input.sourceRevision.shotContentRevision !== job.context.source.shotRevision
      : false;
  const stale = requested.current !== current.current || sourceMoved;
  return (
    <section className="prompt-assist">
      <button type="button" onClick={() => setOpen(!open)}>
        Viết prompt bằng AI
      </button>
      {open && (
        <div className="panel" aria-label="Viết prompt bằng AI">
          <label>
            Bộ prompt
            <select
              value={preset}
              disabled={running || recovering}
              onChange={(e) => setPreset(e.target.value as PromptAssistPreset)}
            >
              <option value="film">Phim</option>
              <option value="product">Sản phẩm</option>
              <option value="koc">KOC</option>
            </select>
          </label>
          <label>
            Ghi chú cho AI
            <textarea
              rows={2}
              maxLength={2000}
              value={note}
              disabled={running}
              onChange={(e) => setNote(e.target.value)}
            />
          </label>
          {recovering && <p role="status">Đang tìm lượt viết gần nhất…</p>}
          {running ? (
            <>
              <p>AI thường mất 3–4 phút</p>
              <p role="status">
                {job?.timings && !job.timings.agyStartedAt
                  ? 'Đang chuẩn bị tư liệu…'
                  : 'AI đang viết prompt…'}{' '}
                Đã chờ {elapsed} giây
              </p>
              <button type="button" disabled={busy || !job} onClick={() => void cancel()}>
                Huỷ
              </button>
            </>
          ) : (
            <button
              type="button"
              onClick={() => void write()}
              disabled={recovering || !client.studioPromptAssistRequest}
            >
              {job ? 'Viết lại' : 'Viết'}
            </button>
          )}
          {(error || job?.message) && <p role="alert">{error || job?.message}</p>}
          {job?.imageDiagnostics?.map((diagnostic, i) => (
            <p key={i}>{diagnostic}</p>
          ))}
          {job?.missingFiles.length ? (
            <p className="field-note">
              Thiếu {job.missingFiles.length} tệp kỹ năng; AI dùng các tệp còn lại:{' '}
              {job.missingFiles.map((file) => file.split('/').at(-1)).join(', ')}
            </p>
          ) : null}
          {job && job.state !== 'running' && (
            <p className="field-note">Thời gian: {(job.durationMs / 1000).toFixed(1)} giây</p>
          )}
          {job &&
            (job.rawSupplierText !== '' ||
              job.refusal !== undefined ||
              job.supplier !== undefined) && (
              <details>
                <summary>Nhật ký AI</summary>
                {job.input && (
                  <p>
                    Bộ: {job.input.preset} · Mô hình: {job.input.target.model} · Ghi chú:{' '}
                    {job.input.note || 'Không có'}
                  </p>
                )}
                {job.skills?.map((skill) => (
                  <p key={skill.file}>
                    {skill.file.split('/').at(-1)} · {skill.sha256.slice(0, 12)}
                  </p>
                ))}
                {job.images?.map((image, i) => (
                  <p key={i}>
                    {image.label} · {image.role} · {image.sha256.slice(0, 12)}
                  </p>
                ))}
                <pre>{job.rawSupplierText}</pre>
                {job.refusal && (
                  <p>
                    {job.refusal.code}: {job.refusal.detail}
                  </p>
                )}
                {job.supplier && (
                  <pre>
                    {[job.supplier.status, job.supplier.error, ...job.supplier.diagnostics]
                      .filter(Boolean)
                      .join('\n')}
                  </pre>
                )}
              </details>
            )}
          {job?.assisted && (
            <>
              <div className="prompt-assist-comparison">
                <label>
                  Prompt hiện tại
                  <textarea readOnly value={input.currentPrompt} rows={7} />
                </label>
                <label>
                  Prompt AI
                  <textarea readOnly value={job.assisted.renderedText} rows={7} />
                </label>
              </div>
              {stale && (
                <p role="status">
                  Shot hoặc prompt đã thay đổi — bấm Viết lại để dùng thông tin mới
                </p>
              )}
              <button
                type="button"
                disabled={stale || running}
                onClick={() => {
                  if (job.assisted)
                    onUse(job.assisted.renderedText, {
                      kind: 'ai_assist',
                      jobId: job.id,
                      packageDigest: job.assisted.packageDigest,
                      selectedAt: new Date().toISOString(),
                    });
                  setOpen(false);
                }}
              >
                Dùng prompt này
              </button>
            </>
          )}
          {!running && (
            <button
              type="button"
              onClick={() => {
                setOpen(false);
                setJob(undefined);
                setError('');
              }}
            >
              Bỏ
            </button>
          )}
        </div>
      )}
    </section>
  );
}
