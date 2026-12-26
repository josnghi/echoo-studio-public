import { useEffect, useMemo, useRef, useState } from 'react';
import type { StudioBrowserClient } from '../../../packages/loopback-transport/src/browser-client/index';
import { BrowserApplicationError } from '../../../packages/loopback-transport/src/browser-client/index';
import type {
  EditorLibraryView,
  EditorAssemblyPin,
  RenderJobView,
  RenderReadiness,
  RenderBlocker,
} from '../../../packages/loopback-transport/src/contracts/index';
import { FILM_TRUE_PEAK_CEILING_DBTP } from '../../../packages/loopback-transport/src/contracts/studio-production';
import { Button } from './ui';
import { codeOf } from './editor-stage-state';
import { renderErrorText, renderBlockerText } from './render-status';
import { useRenderPreflight } from './useRenderPreflight';
import { RenderPreflightPanel, RenderBlockerRow, type RenderFix } from './RenderPreflightPanel';
import { nextEditorStep } from './editor-guidance';
import './render-export.css';

async function listRenderJobs(api: NonNullable<StudioBrowserClient['render']>, ownerId: string) {
  const controller = new AbortController();
  const timer = setTimeout(
    () =>
      controller.abort(
        Object.assign(new Error('Render history timeout'), { code: 'render_history_timeout' }),
      ),
    5000,
  );
  try {
    const jobs = await api.list({ ownerId }, controller.signal);
    controller.signal.throwIfAborted();
    return jobs;
  } catch (error) {
    controller.signal.throwIfAborted();
    throw error;
  } finally {
    clearTimeout(timer);
  }
}

export function ExportMode({
  client,
  library,
  preferredOwnerId,
  preferredFilmPin,
  readiness,
  filmScope = false,
  onFix = () => undefined,
  onAssemble = () => undefined,
  onLastRender,
  onOwnerChange,
}: {
  client: StudioBrowserClient;
  library: EditorLibraryView;
  preferredOwnerId?: string | undefined;
  preferredFilmPin?: EditorAssemblyPin | null | undefined;
  readiness: RenderReadiness;
  filmScope?: boolean;
  onFix?: RenderFix;
  onAssemble?: () => void;
  onLastRender?: (state: string | null) => void;
  onOwnerChange?: (ownerId: string) => void;
}) {
  const film =
    filmScope || Boolean(preferredOwnerId && library.filmOwner?.ownerId === preferredOwnerId);
  const choices = useMemo(
    () =>
      film
        ? (library.filmAssemblies ?? [])
            .filter((a) => a.timelineId && a.timelineRevision !== null)
            .map((a) => ({
              ownerId: library.filmOwner?.ownerId ?? '',
              active: library.filmOwner?.activeAssemblyId === a.assemblyId,
              label: `Phim · ${a.title}${a.archived ? ' · Đã lưu trữ' : ''}`,
              a,
            }))
        : library.scenes
            .flatMap((scene) => [
              ...scene.assemblies
                .filter((a) => !a.archived && a.timelineId && a.timelineRevision !== null)
                .map((a) => ({
                  ownerId: scene.owner?.ownerId ?? '',
                  active: scene.owner?.activeAssemblyId === a.assemblyId,
                  label: `Cảnh ${String(scene.sceneOrder)} · ${a.title}`,
                  a,
                })),
              ...scene.shots
                .filter((s) => !s.archived)
                .flatMap((shot) =>
                  shot.assemblies
                    .filter((a) => !a.archived && a.timelineId && a.timelineRevision !== null)
                    .map((a) => ({
                      ownerId: shot.owner?.ownerId ?? '',
                      active: shot.owner?.activeAssemblyId === a.assemblyId,
                      label: `Shot ${String(scene.sceneOrder)}/${String(shot.shotOrder ?? 1)} · ${a.title}`,
                      a,
                    })),
                ),
            ])
            .filter((c) => c.ownerId),
    [library, film],
  );
  const [selected, setSelected] = useState(
    () =>
      (film ? preferredFilmPin?.assemblyId : undefined) ??
      choices.find((c) => c.ownerId === preferredOwnerId && c.active)?.a.assemblyId ??
      choices.find((c) => c.ownerId === preferredOwnerId)?.a.assemblyId ??
      choices.find((c) => c.active)?.a.assemblyId ??
      choices[0]?.a.assemblyId ??
      '',
  );
  const choice = choices.find((c) => c.a.assemblyId === selected) ?? choices[0];
  useEffect(() => {
    if (film) return;
    const preferred =
      choices.find((c) => c.ownerId === preferredOwnerId && c.active) ??
      choices.find((c) => c.ownerId === preferredOwnerId);
    if (preferred) setSelected(preferred.a.assemblyId);
  }, [preferredOwnerId, choices, film]);
  const [jobs, setJobs] = useState<RenderJobView[]>([]),
    [failure, setFailure] = useState<string | null>(null),
    [busy, setBusy] = useState(false);
  useEffect(() => {
    if (!film && choice?.ownerId) onOwnerChange?.(choice.ownerId);
  }, [film, choice?.ownerId, onOwnerChange]);
  const [refresh, setRefresh] = useState(0);
  const [normalizeLoudness, setNormalizeLoudness] = useState(true);
  const [failureBlockers, setFailureBlockers] = useState<RenderBlocker[]>([]);
  const selectedPin = (): EditorAssemblyPin | null =>
    choice?.a.timelineId && choice.a.timelineRevision !== null
      ? {
          assemblyId: choice.a.assemblyId,
          assemblyRevision: choice.a.revision,
          timelineId: choice.a.timelineId,
          timelineRevision: choice.a.timelineRevision,
        }
      : null;
  const [frozenFilmPin, setFrozenFilmPin] = useState<EditorAssemblyPin | null>(
    () => preferredFilmPin ?? selectedPin(),
  );
  useEffect(() => {
    if (film && preferredFilmPin) {
      setSelected(preferredFilmPin.assemblyId);
      setFrozenFilmPin(preferredFilmPin);
    }
  }, [
    film,
    preferredFilmPin?.assemblyId,
    preferredFilmPin?.assemblyRevision,
    preferredFilmPin?.timelineId,
    preferredFilmPin?.timelineRevision,
  ]);
  const pin = useMemo<EditorAssemblyPin | null>(
    () =>
      film
        ? frozenFilmPin
        : choice?.a.timelineId && choice.a.timelineRevision !== null
          ? {
              assemblyId: choice.a.assemblyId,
              assemblyRevision: choice.a.revision,
              timelineId: choice.a.timelineId,
              timelineRevision: choice.a.timelineRevision,
            }
          : null,
    [
      film,
      frozenFilmPin,
      choice?.a.assemblyId,
      choice?.a.revision,
      choice?.a.timelineId,
      choice?.a.timelineRevision,
    ],
  );
  const [audition, setAudition] = useState<RenderJobView | null>(null);
  const preflight = useRenderPreflight(client, pin, refresh);
  const scene = library.scenes.find(
    (s) =>
      s.owner?.ownerId === choice?.ownerId ||
      s.shots.some((v) => v.owner?.ownerId === choice?.ownerId),
  );
  const next = scene
    ? nextEditorStep(scene, library, preflight.value?.blockers, preflight.value?.ready)
    : null;
  const firstBlocker = preflight.value?.blockers.find((b) => b.severity === 'error');
  const disabledReason = busy
    ? 'Đang xử lý.'
    : !choice
      ? 'Chưa có bản dựng để xuất.'
      : preflight.loading
        ? 'Đang kiểm tra trước khi xuất.'
        : firstBlocker
          ? renderBlockerText(firstBlocker)
          : preflight.failure
            ? renderErrorText(preflight.failure)
            : !preflight.value?.ready
              ? !readiness.ready
                ? renderErrorText(readiness.reason ?? 'render_not_supported')
                : 'Chưa kiểm tra được bản dựng.'
              : undefined;
  const lock = useRef(false),
    scope = film ? library.filmOwner?.ownerId : choice?.ownerId;
  const api = client.render;
  useEffect(() => {
    onLastRender?.(jobs[0]?.state ?? null);
  }, [jobs, onLastRender]);
  useEffect(() => {
    let active = true,
      running = false;
    setJobs([]);
    const poll = async () => {
      if (running || !api || !scope) return;
      running = true;
      try {
        const list = await listRenderJobs(api, scope);
        if (active) {
          setJobs(list);
          setFailure((current) => (current === 'render_history_timeout' ? null : current));
        }
      } catch (e) {
        if (active) setFailure(codeOf(e));
      } finally {
        running = false;
      }
    };
    void poll();
    const timer = setInterval(() => void poll(), 500);
    return () => {
      active = false;
      clearInterval(timer);
    };
  }, [api, scope]);
  const action = async (fn: () => Promise<unknown> | undefined) => {
    if (lock.current) return;
    lock.current = true;
    setBusy(true);
    setFailure(null);
    setFailureBlockers([]);
    try {
      await fn();
      if (api && scope) setJobs(await listRenderJobs(api, scope));
    } catch (e) {
      setFailure(codeOf(e));
      if (e instanceof BrowserApplicationError) setFailureBlockers(e.details);
    } finally {
      lock.current = false;
      setBusy(false);
      setRefresh((v) => v + 1);
    }
  };
  const submit = async () => {
    if (!api || !pin) return;
    const prepared = await api.prepare({
      pin,
      presetId: 'auto',
      presetVersion: 1,
      outputRole: 'muxed',
      normalizeLoudness,
    });
    await api.submit({ specDigest: prepared.specDigest });
  };
  return (
    <section className="render-export" aria-label={film ? 'Xuất Phim' : 'Xuất bản dựng'}>
      <header>
        <label>
          <input
            type="checkbox"
            checked={normalizeLoudness}
            onChange={(e) => setNormalizeLoudness(e.target.checked)}
          />{' '}
          Chuẩn hoá âm lượng (−14 LUFS)
        </label>
        <h2>{film ? 'Xuất Phim' : 'Xuất bản dựng'}</h2>
        <p>
          {choice?.label ?? 'Chưa chọn bản dựng'} · r{pin?.timelineRevision ?? '—'}{' '}
          {preflight.value?.timeline &&
            `· ${((Number(preflight.value.timeline.durationFrames) * preflight.value.timeline.fps.den) / preflight.value.timeline.fps.num).toFixed(2)} s · ${String(preflight.value.timeline.width)}×${String(preflight.value.timeline.height)} · ${String(preflight.value.timeline.fps.num)}/${String(preflight.value.timeline.fps.den)} fps`}
        </p>
        <p>{preflight.value?.ready ? 'Đang dùng được' : 'Bị chặn'}</p>
      </header>
      {next && (
        <p className="editor-next">
          Việc tiếp theo: {next.text}{' '}
          <Button
            size="sm"
            onClick={() =>
              next.target === 'export'
                ? document.querySelector<HTMLButtonElement>('.render-submit')?.focus()
                : next.target === 'create'
                  ? onAssemble()
                  : onFix(next.target, next.id)
            }
          >
            {next.target === 'export' ? 'Đến Kết xuất' : next.action}
          </Button>
        </p>
      )}
      <div className="render-export-controls">
        <label>
          Bản dựng{' '}
          <select
            aria-label="Bản dựng cần xuất"
            value={choice?.a.assemblyId ?? ''}
            onChange={(e) => {
              const value = e.target.value;
              setSelected(value);
              if (film) {
                const a = choices.find((c) => c.a.assemblyId === value)?.a;
                setFrozenFilmPin(
                  a?.timelineId && a.timelineRevision !== null
                    ? {
                        assemblyId: a.assemblyId,
                        assemblyRevision: a.revision,
                        timelineId: a.timelineId,
                        timelineRevision: a.timelineRevision,
                      }
                    : null,
                );
              }
            }}
            disabled={busy || choices.length === 0}
          >
            {choices.map((c) => (
              <option key={c.a.assemblyId} value={c.a.assemblyId}>
                {c.label}
              </option>
            ))}
          </select>
        </label>
        {choice ? (
          <p>
            {choice.label} · Bản dựng r{pin?.assemblyRevision ?? choice.a.revision} · Timeline r
            {pin?.timelineRevision ?? choice.a.timelineRevision}
          </p>
        ) : (
          <p>
            {film
              ? 'Chưa có Phim để xuất. Tạo Phim trong Dựng.'
              : 'Chưa có bản dựng Shot hoặc Cảnh để xuất.'}
          </p>
        )}
      </div>
      {film &&
        pin &&
        choice &&
        (pin.timelineRevision !== choice.a.timelineRevision ||
          pin.assemblyRevision !== choice.a.revision) && (
          <p>
            Bạn đang xuất bản đã chọn r{pin.timelineRevision}.{' '}
            <Button onClick={() => setFrozenFilmPin(selectedPin())}>Chọn bản mới nhất</Button>
          </p>
        )}
      <section aria-label="Định dạng xuất">
        <h3>Định dạng xuất</h3>
        <p>
          {preflight.value?.preset
            ? `${({ delivery_vertical_9x16: 'Dọc 9:16', delivery_landscape_16x9: 'Ngang 16:9', delivery_square_1x1: 'Vuông 1:1' } as Record<string, string>)[preflight.value.preset.id] ?? preflight.value.preset.id} · ${String(preflight.value.preset.width)}×${String(preflight.value.preset.height)} · ${String(preflight.value.preset.fps.num / preflight.value.preset.fps.den)} fps · MP4 H.264/AAC`
            : 'Chưa có định dạng xuất phù hợp.'}
        </p>
      </section>
      <RenderPreflightPanel {...preflight} onFix={onFix} />
      <div className="render-export-controls">
        <Button
          className="render-submit"
          type="button"
          disabledReason={disabledReason}
          onClick={() => void action(submit)}
        >
          Kết xuất
        </Button>
      </div>
      {disabledReason && <p role="status">{disabledReason}</p>}
      {failure && (
        <div role="alert">
          {renderErrorText(failure)}{' '}
          <details>
            <summary>Chi tiết kỹ thuật</summary>
            <code>{failure}</code>
          </details>
        </div>
      )}
      {failureBlockers.map((b) => (
        <RenderBlockerRow key={b.code} blocker={b} onFix={onFix} />
      ))}
      {audition?.assetId && (
        <section aria-label="Xem bản kết xuất">
          <h3>
            Xem bản kết xuất #{audition.ordinal} · r{audition.timelineRevision}
          </h3>
          <p>Hình và tiếng từ tệp kết xuất hoàn chỉnh.</p>
          <video
            controls
            preload="metadata"
            src={client.studioManagedAssetUrl?.(audition.assetId)}
            aria-label="Bản kết xuất hoàn chỉnh"
            onError={() => setFailure('render_source_unavailable')}
            style={{ maxWidth: '100%', maxHeight: '60vh' }}
          />
          <Button onClick={() => setAudition(null)}>Đóng bản kết xuất</Button>
        </section>
      )}
      <h3>Lịch sử kết xuất</h3>
      {!jobs.length && <p>Chưa có lần kết xuất nào cho chủ thể này.</p>}
      <ol className="render-export-list">
        {jobs.map((job) => {
          const latest = job.exports[0],
            exported = latest?.state === 'exported' ? latest : undefined,
            copyFailed = latest?.state === 'failed';
          const active = ['queued', 'rendering', 'validating'].includes(job.state);
          const truePeak = job.audioReceipt?.finalLoudness.truePeakDbtp;
          const peakExceeded = truePeak != null && truePeak > FILM_TRUE_PEAK_CEILING_DBTP;
          const status = peakExceeded
            ? 'Kết xuất lỗi'
            : active && job.partProgress
              ? job.partProgress.completedParts < job.partProgress.totalParts
                ? `Đang dựng phần ${String(Math.min(job.partProgress.totalParts, job.partProgress.completedParts + 1))}/${String(job.partProgress.totalParts)}`
                : 'Ghép và trộn tiếng'
              : job.state === 'completed'
                ? copyFailed
                  ? 'Xuất tệp lỗi'
                  : exported
                    ? 'Hoàn tất'
                    : 'Đang xuất tệp'
                : job.state === 'queued'
                  ? 'Đang chờ'
                  : job.state === 'rendering'
                    ? 'Đang kết xuất'
                    : job.state === 'validating'
                      ? 'Đang kiểm tra'
                      : job.state === 'cancelled'
                        ? 'Đã hủy'
                        : 'Kết xuất lỗi';
          const code =
            job.safeErrorCode ??
            (peakExceeded ? 'render_true_peak_exceeded' : copyFailed ? latest.safeErrorCode : null);
          const blockerCode =
            !job.safeErrorCode && copyFailed && code === 'not_configured'
              ? 'export_destination_not_configured'
              : code;
          return (
            <li key={job.id}>
              <div>
                <strong>
                  #{job.ordinal} r{job.timelineRevision}
                </strong>{' '}
                <span role="status">{status}</span>
                {' · '}
                {Math.min(100, Math.floor((job.progressFrame / Number(job.frameCount)) * 100))}% ·{' '}
                <time>{job.createdAt}</time>
                {pin &&
                  (job.timelineRevision !== pin.timelineRevision ||
                    (film &&
                      (job.assemblyId !== pin.assemblyId ||
                        job.timelineId !== pin.timelineId))) && <span> · Bản cũ</span>}
              </div>
              <p>{exported?.fileName ?? job.exportName}</p>
              {exported?.subtitleFileName && <p>{exported.subtitleFileName}</p>}
              {job.audioReceipt && (
                <p>
                  {job.audioReceipt.finalLoudness.integratedLufs?.toFixed(2) ?? '−∞'} LUFS ·{' '}
                  {job.audioReceipt.finalLoudness.truePeakDbtp?.toFixed(2) ?? '−∞'} dBTP
                </p>
              )}
              {active && (
                <progress
                  aria-label={`Tiến độ kết xuất #${String(job.ordinal)}`}
                  value={Math.min(job.progressFrame, Number(job.frameCount))}
                  max={Number(job.frameCount)}
                />
              )}
              {job.cancelRequested && active && <p>Đang hủy…</p>}
              {blockerCode && (
                <RenderBlockerRow
                  blocker={{
                    code: blockerCode,
                    severity:
                      blockerCode === 'export_destination_not_configured' ? 'warning' : 'error',
                  }}
                  onFix={onFix}
                />
              )}
              <div className="render-export-actions">
                {job.state === 'completed' && job.assetId && job.outputRole === 'muxed' && (
                  <Button type="button" onClick={() => setAudition(job)}>
                    Xem bản kết xuất
                  </Button>
                )}
                {active && (
                  <Button
                    type="button"
                    disabled={busy || job.cancelRequested}
                    onClick={() =>
                      void action(() => api?.cancel({ id: job.id, expectedRevision: job.revision }))
                    }
                  >
                    Hủy
                  </Button>
                )}
                {['failed', 'cancelled'].includes(job.state) && (
                  <Button
                    type="button"
                    disabled={busy}
                    onClick={() =>
                      void action(() => api?.retry({ id: job.id, expectedRevision: job.revision }))
                    }
                  >
                    Thử kết xuất lại
                  </Button>
                )}
                {copyFailed && (
                  <Button
                    type="button"
                    disabled={busy}
                    onClick={() => void action(() => api?.exportRetry({ id: latest.id }))}
                  >
                    Thử xuất lại
                  </Button>
                )}
                {exported && (
                  <>
                    <Button
                      type="button"
                      disabled={busy}
                      onClick={() => void action(() => api?.openFile({ id: exported.id }))}
                    >
                      Mở tệp
                    </Button>
                    <Button
                      type="button"
                      disabled={busy}
                      onClick={() => void action(() => api?.openFolder({ id: exported.id }))}
                    >
                      Mở thư mục
                    </Button>
                  </>
                )}
              </div>
              <details>
                <summary>Chi tiết kỹ thuật</summary>
                <p>
                  Spec: <code>{job.specDigest}</code>
                </p>
                {code && <code>{code}</code>}
                <p>ID: {job.id}</p>
              </details>
            </li>
          );
        })}
      </ol>
    </section>
  );
}
