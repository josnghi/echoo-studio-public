import { useRef, useState } from 'react';
import type {
  AiCutJob,
  AiCutShotKey,
} from '../../../packages/loopback-transport/src/contracts/studio-production';
import type { EditorLibraryView } from '../../../packages/loopback-transport/src/contracts/studio-production';
import type { PromptAssistPreset } from '../../../packages/loopback-transport/src/contracts/studio-production';
import type { StudioBrowserClient } from '../../../packages/loopback-transport/src/browser-client/index';
import { Button } from './ui';
import { SequencePreview } from './SequencePreview';
import { aiCutActive, useAiCutJobs } from './ai-cut-jobs';

export function AiCutSuggestions({
  client,
  library,
  shots,
  filmAssemblyId = null,
  reload,
  label = 'Nhờ AI chọn điểm cắt',
  showResults = true,
}: {
  client: StudioBrowserClient;
  library: EditorLibraryView;
  shots: AiCutShotKey[];
  filmAssemblyId?: string | null;
  reload: () => Promise<unknown>;
  label?: string;
  showResults?: boolean;
}) {
  const { jobs, loadError, update } = useAiCutJobs(client, library.contentId);
  const [busy, setBusy] = useState(false),
    [applying, setApplying] = useState<string | null>(null),
    [preset, setPreset] = useState<PromptAssistPreset | ''>(''),
    [error, setError] = useState<string | null>(null),
    [preview, setPreview] = useState<string | null>(null);
  const lock = useRef(false);
  if (!client.studioAiCutRequest || !client.studioAiCutList) return null;
  const relevant = jobs.filter(
    (j) =>
      shots.some((s) => s.sceneOrder === j.shot.sceneOrder && s.key === j.shot.key) &&
      (!filmAssemblyId || j.filmAssemblyId === filmAssemblyId),
  );
  const latest = relevant.filter(
    (j, index) =>
      relevant.findIndex(
        (other) => other.shot.sceneOrder === j.shot.sceneOrder && other.shot.key === j.shot.key,
      ) === index,
  );
  const running = latest.some(aiCutActive);
  const message = error ?? loadError;
  const act = async (
    action: 'request' | 'cancel' | 'resume' | 'apply' | 'reject' | 'undo',
    job?: AiCutJob,
  ) => {
    if (lock.current) return;
    lock.current = true;
    setBusy(true);
    setError(null);
    if (action === 'apply' && job) setApplying(job.id);
    try {
      if (action === 'request') {
        const selectedPreset =
          preset ||
          ((await client.studioPromptAssistPresetGet?.({ projectId: library.projectId }))?.preset ??
            'film');
        const next = await client.studioAiCutRequest?.({
          contentId: library.contentId,
          preset: selectedPreset,
          shots,
          filmAssemblyId,
        });
        if (next) update(next);
      } else if (job) {
        const next =
          action === 'cancel'
            ? await client.studioAiCutCancel?.({ id: job.id })
            : action === 'resume'
              ? await client.studioAiCutResume?.({ id: job.id })
              : await client.studioAiCutReview?.({ id: job.id, action });
        if (next) update([next]);
      }
      if (action === 'apply' || action === 'undo') await reload();
    } catch (e) {
      setError((e as { message?: string }).message ?? 'Không thực hiện được yêu cầu điểm cắt');
    } finally {
      lock.current = false;
      setBusy(false);
      setApplying(null);
    }
  };
  const takeLabel = (j: AiCutJob, id: string | null | undefined) => {
    const imported = library.importedSources?.find((source) => source.importedAssetId === id);
    if (imported) return `Video nhập · ${imported.originalBasename}`;
    const shot = library.scenes
      .find((s) => s.sceneOrder === j.shot.sceneOrder)
      ?.shots.find((s) => s.key === j.shot.key);
    const index = shot?.takes.findIndex((t) => t.assetId === id) ?? -1;
    return index < 0 ? 'Chưa chọn take' : `Take ${String(index + 1)}`;
  };
  return (
    <section className="ai-cut-suggestions" aria-label={label}>
      <label>
        Bộ QC{' '}
        <select
          value={preset}
          disabled={busy || running || !shots.length}
          onChange={(event) => setPreset(event.target.value as PromptAssistPreset | '')}
        >
          <option value="">Theo bộ prompt của dự án</option>
          <option value="film">Phim</option>
          <option value="product">Sản phẩm</option>
          <option value="koc">KOC</option>
        </select>
      </label>{' '}
      <Button disabled={busy || running || !shots.length} onClick={() => void act('request')}>
        {running ? 'AI đang chọn điểm cắt…' : label}
      </Button>
      {message && <p role="alert">{message}</p>}
      {showResults &&
        latest.map((job) => (
          <div key={job.id} className="ai-cut-proposal">
            {shots.length > 1 && (
              <strong>
                Cảnh {job.shot.sceneOrder} · Shot{' '}
                {library.scenes
                  .find((s) => s.sceneOrder === job.shot.sceneOrder)
                  ?.shots.find((s) => s.key === job.shot.key)?.shotOrder ?? 1}
              </strong>
            )}
            {aiCutActive(job) && (
              <p role="status">
                {job.state === 'queued'
                  ? 'Đang chờ · các Shot chạy lần lượt'
                  : 'Đang xem ảnh và chọn điểm cắt · tối đa 600 s'}{' '}
                <Button disabled={busy} onClick={() => void act('cancel', job)}>
                  Huỷ
                </Button>
              </p>
            )}
            {job.message && <p role={job.state === 'failed' ? 'alert' : 'status'}>{job.message}</p>}
            {['failed', 'paused', 'cancelled'].includes(job.state) && (
              <Button disabled={busy} onClick={() => void act('resume', job)}>
                Tiếp tục
              </Button>
            )}
            {job.proposal && job.review !== 'rejected' && (
              <details open>
                <summary>
                  Part A cut ↔ AI proposal ·{' '}
                  {job.review === 'applied'
                    ? 'Đã áp dụng'
                    : job.review === 'undone'
                      ? 'Đã Undo'
                      : 'Chờ bạn duyệt'}
                </summary>
                <p>
                  Áp dụng vào{' '}
                  {library.filmAssemblies?.find((f) => f.assemblyId === job.filmAssemblyId)
                    ?.title ?? 'bản Nháp AI mới'}
                </p>
                <table>
                  <thead>
                    <tr>
                      <th>Bản Part A / nháp hiện tại</th>
                      <th>AI đề xuất</th>
                    </tr>
                  </thead>
                  <tbody>
                    <tr>
                      <td>
                        {takeLabel(job, job.evidence?.partA?.assetId)} ·{' '}
                        {job.evidence?.partA?.inSeconds?.toFixed(2) ?? '—'}–
                        {job.evidence?.partA?.outSeconds?.toFixed(2) ?? '—'} s
                        <p>{job.evidence?.partA?.reasons.join('; ')}</p>
                      </td>
                      <td>
                        {takeLabel(job, job.proposal.takeId)} · {job.proposal.inSec.toFixed(2)}–
                        {job.proposal.outSec.toFixed(2)} s<p>{job.proposal.reasons.join('; ')}</p>
                        <p>
                          Rủi ro: {job.proposal.risks.join('; ') || 'Không ghi nhận'} · Tin cậy:{' '}
                          {job.proposal.confidence}
                        </p>
                      </td>
                    </tr>
                  </tbody>
                </table>
                <Button onClick={() => setPreview(preview === job.id ? null : job.id)}>
                  Xem thử điểm cắt AI
                </Button>
                {preview === job.id && (
                  <SequencePreview
                    key={job.id}
                    client={client}
                    autoPlay={false}
                    items={[
                      {
                        assetId: job.proposal.takeId,
                        start: job.proposal.inSec,
                        end: job.proposal.outSec,
                      },
                    ]}
                  />
                )}
                {job.review === 'pending' && (
                  <>
                    <Button disabled={busy} onClick={() => void act('apply', job)}>
                      Áp dụng
                    </Button>
                    <Button disabled={busy} onClick={() => void act('reject', job)}>
                      Bỏ qua
                    </Button>
                    {applying === job.id && <p role="status">Đang áp dụng…</p>}
                  </>
                )}
                {job.review === 'applied' && (
                  <Button disabled={busy} onClick={() => void act('undo', job)}>
                    Undo điểm cắt AI
                  </Button>
                )}
                <details>
                  <summary>Evidence và thời gian</summary>
                  <p>
                    Evidence: {job.evidenceHash} · Model: {job.model}
                  </p>
                  {job.supplierIdentity && (
                    <p>
                      agy {job.supplierIdentity.version} · SHA-256 {job.supplierIdentity.sha256}
                    </p>
                  )}
                  <p>
                    Ảnh {job.timings.evidenceMs} ms · staging {job.timings.contextStagingMs} ms ·
                    khởi động {job.timings.startupMs ?? '—'} ms · xử lý{' '}
                    {job.timings.processingMs ?? '—'} ms · tổng {job.timings.totalMs} ms
                  </p>
                  <ul>
                    {job.skills.map((s) => (
                      <li key={s.file}>
                        {s.file} · {s.sha256}
                      </li>
                    ))}
                  </ul>
                </details>
              </details>
            )}
          </div>
        ))}
    </section>
  );
}
