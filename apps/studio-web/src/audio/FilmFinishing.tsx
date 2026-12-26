import type { StudioContentView } from '../../../../packages/loopback-transport/src/contracts/studio-production';
import { useEffect, useState } from 'react';
import type {
  EditorLibraryImportedSourceView,
  EditorLibraryView,
  FilmView,
  RenderJobView,
  TimelineDocumentV1,
} from '../../../../packages/loopback-transport/src/contracts/index';
import type { StudioBrowserClient } from '../../../../packages/loopback-transport/src/browser-client/index';
import {
  voiceLineMatches,
  voiceLinesForScene,
  type VoiceLine,
} from '../../../../packages/loopback-transport/src/contracts/studio-production';
import { Button } from '../ui';

export function FilmRenderLoudness({
  client,
  ownerId,
  assemblyId,
}: {
  client: StudioBrowserClient;
  ownerId: string | undefined;
  assemblyId: string | undefined;
}) {
  const [result, setResult] = useState<{ job: RenderJobView | null; failed: boolean }>();
  useEffect(() => {
    if (!client.render || !ownerId || !assemblyId) return;
    let active = true;
    void client.render.list({ ownerId }).then(
      (jobs) => {
        const job =
          jobs
            .filter(
              (item) =>
                item.assemblyId === assemblyId &&
                item.outputRole === 'muxed' &&
                item.state === 'completed' &&
                !item.purpose,
            )
            .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt) || b.ordinal - a.ordinal)[0] ??
          null;
        if (active) setResult({ job, failed: false });
      },
      () => {
        if (active) setResult({ job: null, failed: true });
      },
    );
    return () => {
      active = false;
    };
  }, [client, ownerId, assemblyId]);
  const loudness = result?.job?.audioReceipt?.finalLoudness;
  return (
    <section aria-label="Âm lượng lần kết xuất gần nhất">
      <h4>Âm lượng lần kết xuất gần nhất</h4>
      {loudness ? (
        <p>
          r{result?.job?.timelineRevision} · {loudness.integratedLufs?.toFixed(2) ?? '−∞'} LUFS ·{' '}
          {loudness.truePeakDbtp?.toFixed(2) ?? '−∞'} dBTP
        </p>
      ) : result?.failed ? (
        <p>Không đọc được lịch sử kết xuất.</p>
      ) : result?.job ? (
        <p>r{result.job.timelineRevision} chưa có số đo âm lượng.</p>
      ) : result || !client.render || !ownerId || !assemblyId ? (
        <p>Chưa có bản kết xuất.</p>
      ) : (
        <p role="status">Đang đọc lịch sử kết xuất…</p>
      )}
    </section>
  );
}

export function FilmVoiceLines({
  client,
  view,
  library,
  content,
  disabled,
  onPlace,
  notice,
}: {
  client: StudioBrowserClient;
  view: FilmView;
  library: EditorLibraryView;
  content: StudioContentView;
  disabled: boolean;
  onPlace: (line: VoiceLine, source: EditorLibraryImportedSourceView) => void;
  notice: string;
}) {
  const refKey = JSON.stringify(view.document.refs);
  const [pinned, setPinned] = useState<{ key: string; docs: Map<string, TimelineDocumentV1> }>();
  const [selected, setSelected] = useState<Record<string, string>>({});
  useEffect(() => {
    let active = true;
    const refs = JSON.parse(refKey) as FilmView['document']['refs'];
    const unique = new Map(refs.map((ref) => [JSON.stringify(ref.pin), ref.pin]));
    void Promise.allSettled(
      [...unique].map(async ([key, pin]) => {
        const record = await client.studioEditorRead?.({
          kind: 'timeline',
          id: pin.timelineId,
          revision: pin.timelineRevision,
        });
        const doc = record?.data.document as TimelineDocumentV1 | undefined;
        return doc?.compositionGroups ? ([key, doc] as const) : null;
      }),
    ).then((results) => {
      if (active)
        setPinned({
          key: refKey,
          docs: new Map(
            results.flatMap((result) =>
              result.status === 'fulfilled' && result.value ? [result.value] : [],
            ),
          ),
        });
    });
    return () => {
      active = false;
    };
  }, [client, refKey]);

  const recordings = (library.importedSources ?? []).filter(
    (source) =>
      source.mediaKind === 'audio' &&
      source.archivedAt === null &&
      source.probeStatus === 'supported',
  );
  const ready = pinned?.key === refKey;
  const scenes = content.sceneDetails;
  const lines = view.spans.flatMap((span) => {
    const order = view.refs.find((ref) => ref.refId === span.id)?.sceneOrder;
    const scene = order === undefined ? undefined : scenes?.[String(order)];
    return scene && span.pin
      ? voiceLinesForScene(
          span,
          scene,
          library.scenes.find((entry) => entry.sceneOrder === order),
          ready ? pinned.docs.get(JSON.stringify(span.pin)) : undefined,
        )
      : [];
  });
  const fps = view.document.output.fps.num / view.document.output.fps.den;
  return (
    <section aria-label="Câu thoại từ kịch bản">
      <h4>Câu thoại từ kịch bản</h4>
      <p>TTS đang tắt. Kết nối nhà cung cấp cần rà soát dữ liệu và PO phê duyệt.</p>
      {!!lines.length && !recordings.length && <p>Nhập bản thu âm từ kho tư liệu của Phim.</p>}
      {!lines.length && <p>Chưa có câu thoại hoặc lời dẫn trong các Cảnh của Phim.</p>}
      {notice && <p role="status">{notice}</p>}
      {lines.map((line) => {
        const key = JSON.stringify([line.refId, line.shotKey, line.kind]);
        const source = recordings.find((item) => item.sourceId === selected[key]) ?? recordings[0];
        const clip = view.document.clips.find(
          (item) =>
            !item.archived &&
            item.audioRole === 'dialogue' &&
            voiceLineMatches(item.voiceLine, line),
        );
        return (
          <details key={key}>
            <summary>
              Cảnh {line.sceneOrder} · Shot {line.shotOrder} ·{' '}
              {line.kind === 'dialogue' ? 'Thoại' : 'Lời dẫn'}
              {clip ? ' · Đã có bản thu' : ''}
            </summary>
            <p>{line.text}</p>
            {!ready ? (
              <p>Đang đọc Shot đã ghim…</p>
            ) : line.range ? (
              <p>Vị trí Shot {(Number(line.range.startFrame) / fps).toFixed(2)} s</p>
            ) : (
              <p>Chưa tìm thấy Shot trong bản Cảnh đã ghim.</p>
            )}
            {recordings.length > 0 && (
              <label>
                Bản thu
                <select
                  value={source?.sourceId ?? ''}
                  disabled={disabled}
                  onChange={(event) =>
                    setSelected((prev) => ({ ...prev, [key]: event.target.value }))
                  }
                >
                  {recordings.map((item) => (
                    <option key={item.sourceId} value={item.sourceId}>
                      {item.originalBasename}
                    </option>
                  ))}
                </select>
              </label>
            )}
            <Button
              size="sm"
              disabled={disabled || !source || !line.range}
              onClick={() => source && onPlace(line, source)}
            >
              {clip ? 'Thay bản thu' : 'Đặt bản thu vào Shot'}
            </Button>
          </details>
        );
      })}
    </section>
  );
}
