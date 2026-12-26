import { useEffect, useState } from 'react';
import type {
  TimelineDocumentV1,
  EditorProbe,
  EditorOperation,
} from '../../../packages/loopback-transport/src/contracts/index';
import type { StudioBrowserClient } from '../../../packages/loopback-transport/src/browser-client/index';
import {
  VIDEO_TRANSITION_PRESETS,
  videoTransitionVerificationJson,
} from '../../../packages/loopback-transport/src/browser-client/index';
import { newEditorId } from './editor-model';
type Clip = TimelineDocumentV1['clips'][number];
type Props = {
  document: TimelineDocumentV1;
  client: StudioBrowserClient;
  onEdit: (ops: EditorOperation[]) => void;
  onSeek: (seconds: number) => void;
  disabled: boolean;
  scope: 'shot' | 'scene';
  handleRefused?: boolean;
};
/** Maximum duration uses floor(D/2) before the cut and ceil(D/2) after it. */
export function maxVideoTransitionFrames(
  d: TimelineDocumentV1,
  a: Clip,
  b: Clip,
  handles: { pre: bigint; post: bigint },
): bigint {
  const incoming = d.transitions.find((t) => t.kind === 'video' && t.toClipId === a.id);
  const outgoing = d.transitions.find((t) => t.kind === 'video' && t.fromClipId === b.id);
  const inR =
    incoming?.kind === 'video'
      ? BigInt(incoming.durationFrames) - BigInt(incoming.durationFrames) / 2n
      : 0n;
  const outL = outgoing?.kind === 'video' ? BigInt(outgoing.durationFrames) / 2n : 0n;
  return [
    BigInt(a.durationFrames),
    BigInt(b.durationFrames),
    2n * BigInt(b.startFrame) + 1n,
    2n * handles.pre + 1n,
    2n * handles.post,
    2n * (BigInt(a.durationFrames) - inR) + 1n,
    2n * (BigInt(b.durationFrames) - outL),
  ].reduce((m, n) => (n < m ? n : m));
}
export function VideoTransitionControls(props: Props) {
  const video = props.document.clips.filter((c) => !c.archived && c.lanes.includes('video'));
  const pairs = video
    .flatMap((a) =>
      video
        .filter(
          (b) =>
            b.id !== a.id &&
            BigInt(a.startFrame) + BigInt(a.durationFrames) === BigInt(b.startFrame) &&
            (a.trackId === b.trackId ||
              (a.compositionGroupId !== null &&
                b.compositionGroupId !== null &&
                a.compositionGroupId !== b.compositionGroupId)),
        )
        .map((b) => ({ a, b })),
    )
    .sort((x, y) => Number(BigInt(x.b.startFrame) - BigInt(y.b.startFrame)));
  return (
    <section className="video-transitions">
      <h4>
        {props.scope === 'shot'
          ? 'Chuyển cảnh hình giữa các đoạn cắt'
          : 'Chuyển cảnh hình giữa các Shot'}
      </h4>
      {pairs.length ? (
        pairs.map(({ a, b }, index) => (
          <VideoBoundary
            key={JSON.stringify([a, b, props.document.transitions])}
            {...props}
            {...{ a, b, index }}
          />
        ))
      ) : (
        <p>Cần hai đoạn phim liền kề để tạo chuyển cảnh hình.</p>
      )}
    </section>
  );
}
function VideoBoundary({
  document: d,
  client,
  onEdit,
  onSeek,
  disabled,
  scope,
  handleRefused,
  a,
  b,
  index,
}: Props & { a: Clip; b: Clip; index: number }) {
  const existing = d.transitions.find(
    (t) => t.kind === 'video' && t.fromClipId === a.id && t.toClipId === b.id,
  );
  const current = existing?.kind === 'video' ? existing : null;
  const [presetId, setPreset] = useState(current?.presetId ?? 'fade');
  const [direction, setDirection] = useState<'left' | 'right' | 'up' | 'down'>(
    current?.parameters.direction ?? 'left',
  );
  const [duration, setDuration] = useState(current?.durationFrames ?? '6');
  const [handles, setHandles] = useState<{ pre: bigint; post: bigint } | null>(null);
  useEffect(() => {
    let active = true;
    const read = async (c: Clip) => {
      const segment = await client.studioEditorRead?.({
        kind: 'segment',
        id: c.segmentId,
        revision: c.segmentRevision,
      });
      const row = segment?.data.snapshot as
        | {
            source_id: string;
            timebase_num: number;
            timebase_den: number;
            probe_profile_digest: string;
          }
        | undefined;
      if (!row) throw Error('missing_source');
      const source = await client.studioEditorRead?.({ kind: 'source', id: row.source_id });
      const stream = (source?.data.probes as EditorProbe[] | undefined)
        ?.filter((p) => p.profileDigest === row.probe_profile_digest)
        .flatMap((p) => p.streams)
        .find((s) => s.kind === 'video' && c.streams.includes(s.index));
      if (!stream?.endPTS) throw Error('missing_handle');
      const frame = (pts: string, tb: { num: number; den: number }) =>
        (BigInt(pts) * BigInt(tb.num) * BigInt(d.output.fps.num)) /
        (BigInt(tb.den) * BigInt(d.output.fps.den));
      const tb = { num: row.timebase_num, den: row.timebase_den };
      return {
        before: frame(c.sourceInPTS, tb),
        after: frame(stream.endPTS, stream.timebase) - frame(c.sourceOutPTS, tb),
      };
    };
    void Promise.all([read(a), read(b)])
      .then(([left, right]) => {
        if (active) setHandles({ pre: right.before, post: left.after });
      })
      .catch(() => {
        if (active) setHandles(null);
      });
    return () => {
      active = false;
    };
  }, [a, b, client, d.output.fps]);
  const max = handles ? maxVideoTransitionFrames(d, a, b, handles) : 0n;
  const dur = /^\d+$/u.test(duration) ? BigInt(duration) : 0n;
  const valid = dur >= 2n && dur <= max;
  const directional = presetId === 'wipe' || presetId === 'slide';
  const id = (part: string) => `${scope}-video-transition-${part}-${String(index)}`;
  const locked =
    disabled ||
    a.locked ||
    b.locked ||
    d.tracks.some((t) => [a.trackId, b.trackId].includes(t.id) && t.locked);
  return (
    <fieldset data-testid={id('pair')} disabled={locked}>
      <legend>Điểm cắt {index + 1}</legend>
      <label>
        Hiệu ứng
        <select
          data-testid={id('preset')}
          value={presetId}
          onChange={(e) => setPreset(e.target.value)}
        >
          {VIDEO_TRANSITION_PRESETS.map((p) => (
            <option key={p.presetId} value={p.presetId}>
              {p.label}
            </option>
          ))}
        </select>
      </label>
      {directional && (
        <label>
          Hướng
          <select
            data-testid={id('direction')}
            value={direction}
            onChange={(e) => setDirection(e.target.value as typeof direction)}
          >
            {[
              ['left', 'Trái'],
              ['right', 'Phải'],
              ['up', 'Lên'],
              ['down', 'Xuống'],
            ].map(([value, label]) => (
              <option key={value} value={value}>
                {label}
              </option>
            ))}
          </select>
        </label>
      )}
      <label>
        Thời lượng (khung hình)
        <input
          data-testid={id('duration')}
          type="number"
          min="2"
          step="1"
          value={duration}
          onChange={(e) => setDuration(e.target.value)}
        />
      </label>
      {(!valid || handleRefused) && (
        <div>
          <p>
            {max < 2n
              ? 'Cần thu ngắn điểm cắt (Trim) ở hai đầu đoạn phim để tạo phần dư nguồn (handle) cho chuyển cảnh hình'
              : 'Thời lượng vượt phần dư nguồn (handle) khả dụng.'}
          </p>
          {max >= 2n && (
            <button type="button" onClick={() => setDuration(String(max))}>
              Dùng thời lượng tối đa khả dụng ({String(max)} khung hình)
            </button>
          )}
        </div>
      )}
      <button
        type="button"
        data-testid={id('apply')}
        disabled={!valid}
        onClick={() => {
          const config = {
            presetId,
            presetVersion: 1,
            parameters: { direction: directional ? direction : null, softness: null },
          };
          void crypto.subtle
            .digest('SHA-256', new TextEncoder().encode(videoTransitionVerificationJson(config)))
            .then((bytes) =>
              onEdit([
                {
                  kind: 'setTransition',
                  transition: {
                    ...config,
                    id: current?.id ?? newEditorId('video_transition'),
                    kind: 'video',
                    fromClipId: a.id,
                    toClipId: b.id,
                    durationFrames: String(dur),
                    fromHandleFrames: String(dur),
                    toHandleFrames: String(dur),
                    verificationDigest: [...new Uint8Array(bytes)]
                      .map((n) => n.toString(16).padStart(2, '0'))
                      .join(''),
                  },
                },
              ]),
            );
        }}
      >
        {current ? 'Cập nhật chuyển cảnh hình' : 'Áp dụng chuyển cảnh hình'}
      </button>
      {current && (
        <button
          type="button"
          data-testid={id('remove')}
          onClick={() => onEdit([{ kind: 'removeTransition', transitionId: current.id }])}
        >
          Gỡ chuyển cảnh hình
        </button>
      )}
      <div data-testid={id('preview')}>
        <button
          type="button"
          data-testid={id('seek')}
          onClick={() =>
            onSeek((Number(BigInt(b.startFrame)) * d.output.fps.den) / d.output.fps.num)
          }
        >
          Xem điểm cắt
        </button>
        <p>
          Hiệu ứng:{' '}
          {
            VIDEO_TRANSITION_PRESETS.find((p) => p.presetId === (current?.presetId ?? presetId))
              ?.label
          }{' '}
          · Thời lượng: {current?.durationFrames ?? duration} khung hình
        </p>
        <p>
          Xem điểm cắt trên trình phát · Hiệu ứng chuyển cảnh hình chỉ được kết xuất đầy đủ trong
          bản Xuất MP4.
        </p>
      </div>
    </fieldset>
  );
}
