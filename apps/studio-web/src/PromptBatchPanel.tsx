import { useEffect, useState } from 'react';
import {
  PROMPT_BATCH_SHOT_ID,
  type PromptAssistPreset,
  type PromptBatchShot,
  type StudioPromptAssistClient,
  type StudioPromptAssistJob,
} from '../../../packages/loopback-transport/src/contracts/studio-production';
import { stageShotPromptDraft } from './shot-prompt-draft';

type Shot = { id: string; label: string; revision: number | null };
const continuityLabels = {
  character: 'Nhân vật',
  wardrobe: 'Trang phục',
  props: 'Đạo cụ',
  location: 'Địa điểm',
  light: 'Ánh sáng',
};

export function PromptBatchPanel({
  client,
  projectId,
  contentId,
  scriptRevision,
  shots,
  onRetry,
}: {
  client: StudioPromptAssistClient;
  projectId: string;
  contentId: string;
  scriptRevision: number;
  shots: Shot[];
  onRetry(shotId: string): void;
}) {
  const [open, setOpen] = useState(false);
  const [preset, setPreset] = useState<PromptAssistPreset>('film');
  const [job, setJob] = useState<StudioPromptAssistJob>();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');
  const [used, setUsed] = useState<string[]>([]);
  useEffect(() => {
    if (!open) return;
    let alive = true;
    setPending(true);
    void Promise.all([
      client.studioPromptAssistPresetGet?.({ projectId }),
      client.studioPromptAssistLatest?.({ projectId, contentId, shotId: PROMPT_BATCH_SHOT_ID }),
    ])
      .then(([saved, latest]) => {
        if (!alive) return;
        setPreset(latest?.input?.preset ?? saved?.preset ?? 'film');
        if (latest) setJob(latest);
      })
      .catch(() => {
        if (alive) setError('Chưa tải được lượt viết trước');
      })
      .finally(() => {
        if (alive) setPending(false);
      });
    return () => {
      alive = false;
    };
  }, [client, projectId, contentId, open]);
  useEffect(() => {
    if (!open || job?.state !== 'running') return;
    let alive = true;
    const timer = setInterval(() => {
      void client
        .studioPromptAssistGet?.({ id: job.id })
        .then((next) => {
          if (alive) setJob(next);
        })
        .catch(() => {
          if (alive) setError('Mất kết nối Studio');
        });
    }, 1500);
    return () => {
      alive = false;
      clearInterval(timer);
    };
  }, [client, job?.id, job?.state, open]);

  if (!client.studioPromptAssistBatch || !shots.length) return null;
  const running = job?.state === 'running';
  const start = async () => {
    setPending(true);
    setError('');
    setUsed([]);
    try {
      setJob(await client.studioPromptAssistBatch?.({ projectId, contentId, preset }));
    } catch {
      setError('Chưa gửi được yêu cầu viết prompt');
    } finally {
      setPending(false);
    }
  };
  const current = (draft: PromptBatchShot) =>
    shots.some(
      (shot) =>
        shot.id === draft.shotId &&
        shot.revision === draft.sourceRevision?.shotContentRevision &&
        scriptRevision === draft.sourceRevision?.scriptRevision,
    );
  const ready = (job?.batch?.shots ?? []).filter(
    (draft) => draft.text && draft.packageDigest && current(draft) && !used.includes(draft.shotId),
  );
  const use = (drafts: PromptBatchShot[]) => {
    if (!job) return;
    const selectedAt = new Date().toISOString();
    for (const draft of drafts) {
      if (!draft.text || !draft.packageDigest) continue;
      stageShotPromptDraft(contentId, draft.shotId, draft.text, {
        kind: 'ai_assist',
        jobId: job.id,
        packageDigest: draft.packageDigest,
        selectedAt,
      });
    }
    setUsed((prior) => [...prior, ...drafts.map((draft) => draft.shotId)]);
  };
  return (
    <section className="prompt-assist">
      <button type="button" aria-expanded={open} onClick={() => setOpen(!open)}>
        Viết prompt cho tất cả Shot
      </button>
      {open && (
        <div className="panel" aria-label="Viết prompt cho tất cả Shot">
          <label>
            Bộ prompt
            <select
              value={preset}
              disabled={pending || running}
              onChange={(event) => setPreset(event.target.value as PromptAssistPreset)}
            >
              <option value="film">Phim</option>
              <option value="product">Sản phẩm</option>
              <option value="koc">KOC</option>
            </select>
          </label>
          {running ? (
            <>
              <p role="status">
                {job.timings?.agyStartedAt ? 'AI đang viết prompt' : 'Đang chuẩn bị tư liệu'}…{' '}
                {Math.max(0, Math.floor((Date.now() - Date.parse(job.startedAt)) / 1000))} / 900
                giây
              </p>
              <button
                type="button"
                onClick={() =>
                  void client
                    .studioPromptAssistCancel?.({ id: job.id })
                    .then(setJob)
                    .catch(() => setError('Chưa huỷ được lượt viết'))
                }
              >
                Huỷ
              </button>
            </>
          ) : (
            <button type="button" disabled={pending} onClick={() => void start()}>
              {job ? 'Viết lại' : 'Viết'}
            </button>
          )}
          {job && !running && <p>Thời gian · {(job.durationMs / 1000).toFixed(1)} giây</p>}
          {(error || job?.message) && <p role="alert">{error || job?.message}</p>}
          {job?.imageDiagnostics?.map((diagnostic, i) => (
            <p key={i}>{diagnostic}</p>
          ))}
          {job?.batch?.continuity && (
            <>
              <h3>Bảng nhất quán giữa các Shot</h3>
              <dl>
                {Object.entries(job.batch.continuity).map(([key, value]) => (
                  <div key={key}>
                    <dt>{continuityLabels[key as keyof typeof continuityLabels]}</dt>
                    <dd>{value}</dd>
                  </div>
                ))}
              </dl>
              <button type="button" disabled={ready.length === 0} onClick={() => use(ready)}>
                Dùng tất cả
              </button>
              <ol>
                {job.batch.shots.map((draft, index) => (
                  <li key={draft.shotId}>
                    <strong>
                      {shots.find((shot) => shot.id === draft.shotId)?.label ??
                        'Shot ' + String(index + 1)}
                    </strong>
                    {draft.text && <p>{draft.text}</p>}
                    {used.includes(draft.shotId) ? (
                      <p>Đã đưa vào bản nháp. Bấm Lưu ở Shot để giữ.</p>
                    ) : ready.includes(draft) ? (
                      <button type="button" onClick={() => use([draft])}>
                        Dùng
                      </button>
                    ) : (
                      <button type="button" onClick={() => onRetry(draft.shotId)}>
                        Mở Shot để viết lại
                      </button>
                    )}
                    {draft.refusal && <p>{draft.refusal}</p>}
                    {!current(draft) && <p>Nội dung Shot đã thay đổi sau lượt viết.</p>}
                  </li>
                ))}
              </ol>
            </>
          )}
        </div>
      )}
    </section>
  );
}
