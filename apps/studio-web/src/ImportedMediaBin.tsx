import { ensureImportedAudioSegment } from './audio/imported-audio-segment';
import { useRef, useState } from 'react';
import type { StudioBrowserClient } from '../../../packages/loopback-transport/src/browser-client/index';
import type {
  EditorLibraryView,
  EditorLibraryImportedSourceView,
  TimelineDocumentV1,
  FilmView,
} from '../../../packages/loopback-transport/src/contracts/index';
import type { EditorStageController } from './useEditorStage';
import { Button } from './ui';
import { newEditorId } from './editor-model';
import { planImportedAudio, type ImportAudioRole } from './import-audio';
import { FILM_BGM_REPEAT_LIMIT } from '../../../packages/loopback-transport/src/contracts/studio-production';
import { roleName } from './EditorShell';
import { codeOf } from './editor-stage-state';
import { EditorCommandRefused } from './editor-commands';
import { BgmFolder } from './audio/BgmFolder';
import { defaultFilmAudioFinishing } from './audio/FilmAudioControls';
import './imported-media.css';

const mimeFor = (file: File) =>
  ({ wav: 'audio/wav', mp3: 'audio/mpeg', m4a: 'audio/mp4', mp4: 'video/mp4', webm: 'video/webm' })[
    file.name.split('.').at(-1)?.toLowerCase() ?? ''
  ] ?? '';
export function ImportedMediaBin({
  client,
  controller,
  library,
  ownerId,
  timelineId,
  document,
  time,
  extent,
  film = false,
  filmBedFrames,
  videoOnly = false,
  onChanged,
}: {
  client: StudioBrowserClient;
  controller: Pick<EditorStageController, 'commands' | 'reload'>;
  library: EditorLibraryView;
  ownerId?: string | undefined;
  timelineId?: string | null | undefined;
  document?: Pick<TimelineDocumentV1, 'tracks' | 'clips' | 'output'> | undefined;
  time: number;
  extent: string;
  film?: boolean;
  filmBedFrames?: string | undefined;
  videoOnly?: boolean;
  onChanged: () => Promise<unknown>;
}) {
  const picker = useRef<HTMLInputElement>(null),
    [busy, setBusy] = useState(false),
    [failure, setFailure] = useState(''),
    [roles, setRoles] = useState<Record<string, ImportAudioRole>>({}),
    [pending, setPending] = useState<{ file: File; commandId: string } | null>(null);
  const action = async (work: () => Promise<void>) => {
    if (busy || controller.commands.pending) return;
    setBusy(true);
    setFailure('');
    try {
      await work();
    } catch (error) {
      setFailure(codeOf(error));
    } finally {
      setBusy(false);
    }
  };
  const upload = (intent: { file: File; commandId: string }) =>
    action(async () => {
      if (!client.uploadImportedMedia) return;
      if (videoOnly && !mimeFor(intent.file).startsWith('video/'))
        throw new EditorCommandRefused('EDITOR_IMPORT_MIME_UNSUPPORTED');
      setPending(intent);
      await client.uploadImportedMedia(
        {
          projectId: library.projectId,
          contentId: library.contentId,
          commandId: intent.commandId,
          originalBasename: intent.file.name,
          mimeType: mimeFor(intent.file),
        },
        intent.file,
      );
      await onChanged();
      setPending(null);
    });
  const insert = (source: EditorLibraryImportedSourceView, forceNew = false, musicBed = false) =>
    action(async () => {
      if (!timelineId || !ownerId) return;
      const audio = source.probe.streams.find((s) => s.kind === 'audio');
      if (!audio?.endPTS) throw Error('EDITOR_SOURCE_UNAVAILABLE');
      const fresh = await client.studioEditorRead?.({
        kind: film ? 'film' : 'timeline',
        id: timelineId,
      });
      if (!fresh) throw Error('EDITOR_NOT_FOUND');
      const filmView = film ? (fresh.data as unknown as FilmView) : null;
      const d = filmView?.document ?? (fresh.data.document as TimelineDocumentV1);
      const visualEnd =
        filmView?.spans?.filter((span) => span.kind !== 'gap').at(-1)?.endFrame ?? filmBedFrames;
      const plan = planImportedAudio({
        document: d,
        source,
        segmentId: 'pending',
        segmentRevision: 1,
        role: musicBed ? 'music' : (roles[source.sourceId] ?? 'music'),
        ...(musicBed ? { bedFrames: BigInt(visualEnd ?? '0') } : {}),
        startFrame: BigInt(Math.max(0, Math.round((time * d.output.fps.num) / d.output.fps.den))),
        timelineEnd: BigInt(filmView?.spans?.at(-1)?.endFrame ?? extent),
        film,
        forceNew,
        id: newEditorId,
      });
      const segment = await ensureImportedAudioSegment(controller.commands, ownerId, source);
      await controller.commands.run({
        route: 'command',
        input: {
          schemaVersion: 1,
          actorKind: 'person',
          commandId: newEditorId('import_insert'),
          timelineId,
          expectedTimelineRevision: fresh.revision,
          expectedHistoryCursorId: fresh.data.history_cursor_id,
          operations: [
            ...plan.operations.map((op) =>
              op.kind === 'insert'
                ? {
                    ...op,
                    clip: {
                      ...op.clip,
                      segmentId: segment.segmentId,
                      segmentRevision: segment.revision,
                    },
                  }
                : op,
            ),
            ...(film && !(d as FilmView['document']).audioFinishing
              ? [{ kind: 'setFilmAudioFinishing', settings: defaultFilmAudioFinishing }]
              : []),
          ],
        },
      });
      await onChanged();
    });
  if (!client.uploadImportedMedia) return null;
  return (
    <section
      className="imported-media-bin"
      aria-label={videoOnly ? 'Nhập video' : 'Tệp âm thanh & tư liệu nhập'}
    >
      {!videoOnly && <h3>Tệp âm thanh & tư liệu nhập</h3>}
      <input
        ref={picker}
        type="file"
        hidden
        aria-label={videoOnly ? 'Chọn video nhập' : 'Chọn tệp âm thanh hoặc video'}
        accept={
          videoOnly
            ? '.mp4,.webm,video/mp4,video/webm'
            : '.wav,.mp3,.m4a,.mp4,.webm,audio/wav,audio/mpeg,audio/mp4,video/mp4,video/webm'
        }
        onChange={(e) => {
          const file = e.target.files?.[0];
          e.currentTarget.value = '';
          if (file) void upload({ file, commandId: newEditorId('import_media') });
        }}
      />
      <Button
        size="sm"
        disabled={busy || controller.commands.pending}
        onClick={() => picker.current?.click()}
      >
        {videoOnly ? 'Nhập video' : '+ Nhập tệp âm thanh / video'}
      </Button>
      {film && (
        <BgmFolder
          disabled={busy || controller.commands.pending}
          onChoose={(file) => void upload({ file, commandId: newEditorId('import_media') })}
        />
      )}
      {busy && <p role="status">Đang xử lý tệp nhập…</p>}
      {failure && (
        <p role="alert">
          {failure === 'EDITOR_BGM_REPEAT_LIMIT'
            ? `Bản nhạc quá ngắn để phủ hết Phim trong một lần đặt (tối đa ${FILM_BGM_REPEAT_LIMIT} đoạn lặp). Hãy chọn tệp nhạc dài hơn.`
            : `Không thực hiện được: ${failure}`}
          {failure === 'EDITOR_SOURCE_PINNED' && ' · Tệp còn được bản dựng hoặc lịch sử ghim.'}
          {pending && (
            <Button size="sm" onClick={() => void upload(pending)}>
              Thử lại tệp đã chọn
            </Button>
          )}
        </p>
      )}
      {(videoOnly ? [] : (library.importedSources ?? [])).map((source) => {
        const role = roles[source.sourceId] ?? 'music';
        const used = document?.tracks.filter((track) => !track.archived).length ?? 0;
        const limit = film ? 16 : 32;
        let notice = 'Tạo bản dựng trước khi đưa âm thanh vào.';
        if (document && !source.archivedAt && source.mediaKind === 'audio')
          try {
            const plan = planImportedAudio({
              document,
              source,
              segmentId: 'preview',
              segmentRevision: 1,
              role,
              startFrame: BigInt(
                Math.max(0, Math.round((time * document.output.fps.num) / document.output.fps.den)),
              ),
              timelineEnd: BigInt(extent),
              film,
              id: (kind) => kind,
            });
            notice = plan.newTrack
              ? `Sẽ thêm 1 track · ${String(plan.usedTracks)}/${film ? '16' : '32'}${film ? '' : ` · còn chỗ cho ${String(Math.floor((32 - plan.usedTracks) / 2))} Shot có tiếng`}`
              : 'Dùng lại track cùng vai trò, không chồng clip.';
          } catch (error) {
            notice = codeOf(error);
          }
        return (
          <article key={source.sourceId} data-import-source={source.sourceId}>
            <strong title={source.originalBasename}>{source.originalBasename}</strong>
            <p>
              {source.mediaKind === 'video' ? 'Video' : roleName(role)} ·{' '}
              {(source.durationMs / 1000).toFixed(2)} s{source.archivedAt ? ' · Đã lưu trữ' : ''}
            </p>
            {source.mediaKind === 'audio' && (
              <p>
                {source.probe.streams.find((stream) => stream.kind === 'audio')?.sampleRate ?? '—'}{' '}
                Hz
                {source.probe.audioLoudness &&
                  ` · ${source.probe.audioLoudness.integratedLufs?.toFixed(1) ?? '−∞'} LUFS`}
              </p>
            )}
            {!source.archivedAt && source.mediaKind === 'video' && <p>Đã lưu trong thư viện</p>}
            {!source.archivedAt && source.mediaKind === 'audio' && (
              <>
                <label>
                  Vai trò{' '}
                  <select
                    aria-label={`Vai trò ${source.originalBasename}`}
                    value={role}
                    onChange={(e) =>
                      setRoles((v) => ({
                        ...v,
                        [source.sourceId]: e.target.value as ImportAudioRole,
                      }))
                    }
                  >
                    <option value="music">Nhạc nền</option>
                    <option value="dialogue">Lời dẫn (VO)</option>
                    <option value="sfx">Hiệu ứng (SFX)</option>
                  </select>
                </label>
                <p>{notice}</p>
                <Button
                  size="sm"
                  disabledReason={
                    !timelineId
                      ? 'Tạo bản dựng trước khi chèn.'
                      : busy || controller.commands.pending
                        ? 'Chờ thao tác hiện tại.'
                        : undefined
                  }
                  onClick={() => void insert(source)}
                >
                  + Đưa vào {film ? 'Phim' : 'Cảnh'}
                </Button>
                <Button
                  size="sm"
                  disabled={!timelineId || busy || controller.commands.pending || used >= limit}
                  title={
                    used >= limit
                      ? `Đã đủ ${String(limit)} track`
                      : `Track riêng: ${String(used + 1)}/${String(limit)}${film ? '' : ` · còn chỗ cho ${String(Math.floor((32 - used - 1) / 2))} Shot có tiếng`}`
                  }
                  onClick={() => void insert(source, true)}
                >
                  + Thêm track âm thanh
                </Button>
                {film && role === 'music' && (
                  <Button
                    size="sm"
                    disabled={
                      !timelineId ||
                      !filmBedFrames ||
                      filmBedFrames === '0' ||
                      busy ||
                      controller.commands.pending ||
                      used >= limit
                    }
                    onClick={() => void insert(source, true, true)}
                  >
                    Phủ nhạc nền hết Phim
                  </Button>
                )}
                {used < limit && (
                  <p>
                    Track riêng: {used + 1}/{limit}
                    {!film &&
                      ` · còn chỗ cho ${String(Math.floor((32 - used - 1) / 2))} Shot có tiếng`}
                  </p>
                )}
              </>
            )}
            <Button
              size="sm"
              disabledReason={
                busy
                  ? 'Chờ thao tác hiện tại.'
                  : source.isPinnedInTimelines && !source.archivedAt
                    ? 'Tệp còn được bản dựng hoặc lịch sử ghim.'
                    : undefined
              }
              onClick={() =>
                void action(async () => {
                  const input = {
                    projectId: library.projectId,
                    contentId: library.contentId,
                    sourceId: source.sourceId,
                    commandId: newEditorId('import_archive'),
                    expectedRevision: source.revision,
                  };
                  if (source.archivedAt) await client.restoreImportedMedia?.(input);
                  else await client.archiveImportedMedia?.(input);
                  await onChanged();
                })
              }
            >
              {source.archivedAt ? 'Khôi phục' : 'Lưu trữ'}
            </Button>
          </article>
        );
      })}
    </section>
  );
}
