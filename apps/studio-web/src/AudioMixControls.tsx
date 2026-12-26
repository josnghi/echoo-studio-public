import { useEffect, useState } from 'react';
import type {
  EditorOperation,
  TimelineDocumentV1,
  FilmDocumentV1,
  EditorProbe,
} from '../../../packages/loopback-transport/src/contracts/index';
import type { StudioBrowserClient } from '../../../packages/loopback-transport/src/browser-client/index';
import { FilmAudioClipTiming, defaultFilmAudioFinishing } from './audio/FilmAudioControls';
import { newEditorId } from './editor-model';
import { roleName } from './EditorShell';

type Clip = TimelineDocumentV1['clips'][number];
type Track = TimelineDocumentV1['tracks'][number];
type Endpoint = { kind: 'track' | 'clip'; id: string };
type AudioEndpointOption = Endpoint & { label: string; trackId?: string };
export type AudioEdit = (operations: EditorOperation[]) => void;
const roles = ['source', 'dialogue', 'music', 'sfx'] as const;

/** One canonical editor, mounted only in its mode's audio-owning inspector tab. */
export function AudioMixControls({
  item,
  target,
  length,
  disabled,
  onEdit,
  originalShotAudio = false,
}: {
  item: Clip | Track;
  originalShotAudio?: boolean;
  target: Endpoint;
  length: string;
  disabled: boolean;
  onEdit: AudioEdit;
}) {
  const [gainDb, setGain] = useState(item.gainDb);
  const [audioRole, setRole] = useState(item.audioRole);
  const [fadeIn, setIn] = useState(item.fades.in?.length ?? '0');
  const [fadeOut, setOut] = useState(item.fades.out?.length ?? '0');
  const [inCurve, setInCurve] = useState(item.fades.in?.curve ?? 'linear');
  const [outCurve, setOutCurve] = useState(item.fades.out?.curve ?? 'linear');
  const valid =
    Number.isFinite(gainDb) &&
    gainDb >= -96 &&
    gainDb <= 24 &&
    /^\d+$/u.test(fadeIn) &&
    /^\d+$/u.test(fadeOut) &&
    BigInt(fadeIn) + BigInt(fadeOut) <= BigInt(length);
  return (
    <fieldset className="audio-mix-controls" disabled={disabled}>
      <legend>{target.kind === 'clip' ? 'Âm thanh clip' : 'Âm thanh track'}</legend>
      <label>
        Gain (dB)
        <input
          aria-label="Gain (dB)"
          type="number"
          min={-96}
          max={24}
          step="0.5"
          value={gainDb}
          onChange={(e) => setGain(e.target.valueAsNumber)}
        />
      </label>
      <button className="ui-button" data-size="sm" type="button" onClick={() => setGain(0)}>
        0 dB
      </button>
      <button
        className="ui-button"
        data-size="sm"
        type="button"
        aria-pressed={item.muted}
        onClick={() =>
          onEdit([
            {
              kind: 'setMix',
              target,
              mix: {
                gainDb: item.gainDb,
                muted: !item.muted,
                fades: item.fades,
                opacityFades: item.opacityFades,
              },
            },
          ])
        }
      >
        {originalShotAudio
          ? item.muted
            ? 'Bật tiếng gốc'
            : 'Tắt tiếng gốc'
          : `${item.muted ? 'Đang tắt tiếng' : 'Tắt tiếng'} ${target.kind === 'clip' ? 'clip' : 'track'}`}
      </button>
      <label>
        Vai trò âm thanh
        <select
          aria-label="Vai trò âm thanh"
          value={audioRole}
          onChange={(e) => setRole(e.target.value as typeof audioRole)}
        >
          {roles.map((role) => (
            <option key={role} value={role}>
              {roleName(role)}
            </option>
          ))}
        </select>
      </label>
      {(['in', 'out'] as const).map((edge) => (
        <div key={edge}>
          <label>
            {edge === 'in' ? 'Fade vào (khung)' : 'Fade ra (khung)'}
            <input
              aria-label={edge === 'in' ? 'Fade vào (khung)' : 'Fade ra (khung)'}
              type="number"
              min="0"
              max={length}
              step="1"
              value={edge === 'in' ? fadeIn : fadeOut}
              onChange={(e) => (edge === 'in' ? setIn : setOut)(e.target.value)}
            />
          </label>
          <label>
            Đường cong {edge === 'in' ? 'vào' : 'ra'}
            <select
              aria-label={`Đường cong ${edge === 'in' ? 'vào' : 'ra'}`}
              value={edge === 'in' ? inCurve : outCurve}
              onChange={(e) =>
                (edge === 'in' ? setInCurve : setOutCurve)(e.target.value as typeof inCurve)
              }
            >
              <option value="linear">Tuyến tính</option>
              <option value="equal_power">Đẳng năng lượng</option>
            </select>
          </label>
        </div>
      ))}
      {!valid && (
        <p role="alert">
          Gain từ −96 đến +24 dB; tổng fade không vượt quá độ dài ({length} khung).
        </p>
      )}
      <button
        className="ui-button"
        data-size="sm"
        type="button"
        disabled={!valid}
        onClick={() =>
          onEdit([
            {
              kind: 'setMix',
              target,
              mix: {
                gainDb,
                muted: item.muted,
                opacityFades: item.opacityFades,
                fades: {
                  in: BigInt(fadeIn)
                    ? { length: BigInt(fadeIn).toString(), unit: 'frames', curve: inCurve }
                    : null,
                  out: BigInt(fadeOut)
                    ? { length: BigInt(fadeOut).toString(), unit: 'frames', curve: outCurve }
                    : null,
                },
              },
            },
            { kind: 'setAudioRole', target, audioRole },
          ])
        }
      >
        Lưu âm thanh
      </button>
    </fieldset>
  );
}

export function AudioCrossfades({
  document: d,
  client,
  onEdit,
  disabled,
  toClipId,
}: {
  document: TimelineDocumentV1;
  client: StudioBrowserClient;
  onEdit: AudioEdit;
  disabled: boolean;
  toClipId?: string;
}) {
  const audio = d.clips.filter((c) => !c.archived && c.lanes.includes('audio'));
  const pairs = audio.flatMap((a) =>
    audio
      .filter(
        (b) =>
          b.id !== a.id &&
          (!toClipId || b.id === toClipId) &&
          BigInt(a.startFrame) + BigInt(a.durationFrames) === BigInt(b.startFrame) &&
          ((a.trackId === b.trackId &&
            a.compositionGroupId === null &&
            b.compositionGroupId === null) ||
            (a.compositionGroupId !== null &&
              b.compositionGroupId !== null &&
              a.compositionGroupId !== b.compositionGroupId)),
      )
      .map((b) => ({ a, b })),
  );
  return (
    <section className="audio-crossfades">
      <h4>Crossfade âm thanh</h4>
      {pairs.length ? (
        pairs.map(({ a, b }, i) => (
          <CrossfadeBoundary
            key={`${a.id}:${String(a.revision)}:${b.id}:${String(b.revision)}:${d.transitions.find((t) => t.fromClipId === a.id && t.toClipId === b.id)?.id ?? ''}`}
            {...{ a, b, d, client, onEdit, disabled }}
            index={i + 1}
          />
        ))
      ) : (
        <p>Chọn hai clip âm thanh liền kề để tạo crossfade.</p>
      )}
    </section>
  );
}
function CrossfadeBoundary({
  a,
  b,
  d,
  client,
  onEdit,
  disabled,
  index,
}: {
  a: Clip;
  b: Clip;
  d: TimelineDocumentV1;
  client: StudioBrowserClient;
  onEdit: AudioEdit;
  disabled: boolean;
  index: number;
}) {
  const existing = d.transitions.find(
    (t) => t.kind === 'audio_crossfade' && t.fromClipId === a.id && t.toClipId === b.id,
  );
  const [duration, setDuration] = useState(
    existing?.kind === 'audio_crossfade' ? existing.durationSamples : '4800',
  );
  const [curve, setCurve] = useState<'linear' | 'equal_power'>(
    existing?.kind === 'audio_crossfade' ? existing.curve : 'equal_power',
  );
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
      const range = row
        ? { sourceId: row.source_id, timebase: { num: row.timebase_num, den: row.timebase_den } }
        : undefined;
      if (!range) throw Error('Chưa đọc được nguồn âm thanh');
      const source = await client.studioEditorRead?.({ kind: 'source', id: range.sourceId });
      const probes = source?.data.probes as EditorProbe[] | undefined;
      const stream = probes
        ?.filter((p) => p.profileDigest === row?.probe_profile_digest)
        .flatMap((p) => p.streams)
        .find((s) => s.kind === 'audio' && c.streams.includes(s.index) && s.endPTS !== null);
      if (!stream?.endPTS) throw Error('Chưa xác minh được phần dư âm thanh');
      const samples = (pts: string, tb: { num: number; den: number }) =>
        (BigInt(pts) * BigInt(tb.num) * BigInt(d.output.sampleRate)) / BigInt(tb.den);
      return {
        before: samples(c.sourceInPTS, range.timebase),
        after: samples(stream.endPTS, stream.timebase) - samples(c.sourceOutPTS, range.timebase),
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
  }, [a, b, client, d.output.sampleRate]);
  const dur = /^\d+$/u.test(duration) ? BigInt(duration) : 0n;
  const pre = dur / 2n,
    post = dur - pre;
  const frameSamples = (frames: string) =>
    (BigInt(frames) * BigInt(d.output.sampleRate) * BigInt(d.output.fps.den)) /
    BigInt(d.output.fps.num);
  const valid =
    dur > 0n &&
    !!handles &&
    handles.pre >= pre &&
    handles.post >= post &&
    pre <= frameSamples(b.startFrame) &&
    dur <= frameSamples(a.durationFrames) &&
    dur <= frameSamples(b.durationFrames);
  const locked =
    disabled ||
    a.locked ||
    b.locked ||
    d.tracks.some((t) => [a.trackId, b.trackId].includes(t.id) && t.locked);
  return (
    <fieldset disabled={locked}>
      <legend>Ranh giới âm thanh {index}</legend>
      <label>
        Độ dài (mẫu)
        <input
          aria-label="Độ dài crossfade (mẫu)"
          type="number"
          min="1"
          step="1"
          value={duration}
          onChange={(e) => setDuration(e.target.value)}
        />
      </label>
      <label>
        Đường cong crossfade
        <select
          aria-label="Đường cong crossfade"
          value={curve}
          onChange={(e) => setCurve(e.target.value as typeof curve)}
        >
          <option value="linear">Tuyến tính</option>
          <option value="equal_power">Đẳng năng lượng</option>
        </select>
      </label>
      {!valid && (
        <p>
          Cần cắt bớt điểm ra/vào của hai clip liền kề để có phần dư (handle) cho crossfade âm thanh
        </p>
      )}
      <button
        className="ui-button"
        data-size="sm"
        type="button"
        disabled={!valid}
        onClick={() =>
          onEdit([
            {
              kind: 'setTransition',
              transition: {
                id: existing?.id ?? newEditorId('audio_crossfade'),
                kind: 'audio_crossfade',
                fromClipId: a.id,
                toClipId: b.id,
                durationSamples: dur.toString(),
                fromHandleSamples: dur.toString(),
                toHandleSamples: dur.toString(),
                curve,
              },
            },
          ])
        }
      >
        Lưu crossfade âm thanh
      </button>
      {existing && (
        <button
          className="ui-button"
          data-size="sm"
          type="button"
          onClick={() => onEdit([{ kind: 'removeTransition', transitionId: existing.id }])}
        >
          Gỡ crossfade âm thanh
        </button>
      )}
    </fieldset>
  );
}

type Route = FilmDocumentV1['ducking'][number];
export function AudioDucking({
  document: d,
  sceneOptions = [],
  onEdit,
  disabled,
}: {
  document: TimelineDocumentV1 | FilmDocumentV1;
  sceneOptions?: Array<{ id: string; label: string }>;
  onEdit: AudioEdit;
  disabled: boolean;
}) {
  const endpoints = (role: 'dialogue' | 'music') => [
    ...d.tracks
      .filter((t) => !t.archived && t.kind === 'audio' && t.audioRole === role)
      .map((t, i) => ({
        kind: 'track' as const,
        id: t.id,
        label: `Track ${String(i + 1)} · ${roleName(role)}`,
      })),
    ...d.clips
      .filter((c) => !c.archived && c.lanes.includes('audio') && c.audioRole === role)
      .map((c, i) => ({
        kind: 'clip' as const,
        id: c.id,
        trackId: c.trackId,
        label: `Clip ${String(i + 1)} · ${roleName(role)}`,
      })),
  ];
  const sources = endpoints('dialogue'),
    destinations = endpoints('music');
  const [adding, setAdding] = useState(false);
  const fresh: Route = {
    id: 'new',
    enabled: true,
    dialogueSources: [],
    destinations: [],
    profile: {
      id: 'dialogue_music',
      version: 1,
      thresholdDb: -30,
      ratio: 4,
      attackMs: 20,
      releaseMs: 250,
      rangeDb: 'refs' in d ? 10 : 12,
    },
  };
  return (
    <section className="audio-ducking">
      <h4>Thoại → Nhạc nền (ducking)</h4>
      {(!destinations.length || (!sources.length && !sceneOptions.length)) && (
        <p>Đặt vai trò track/clip thành Thoại và Nhạc nền trước khi tạo ducking.</p>
      )}
      {d.ducking.map((route) => (
        <DuckingRoute
          key={JSON.stringify(route)}
          {...{ route, sources, destinations, sceneOptions, onEdit, disabled }}
        />
      ))}
      {adding ? (
        <DuckingRoute
          key="new"
          route={fresh}
          {...{ sources, destinations, sceneOptions, onEdit, disabled }}
          onSaved={() => setAdding(false)}
        />
      ) : (
        <button
          className="ui-button"
          data-size="sm"
          type="button"
          disabled={disabled || !destinations.length || (!sources.length && !sceneOptions.length)}
          onClick={() => setAdding(true)}
        >
          Thêm ducking
        </button>
      )}
    </section>
  );
}
function DuckingRoute({
  route,
  sources,
  destinations,
  sceneOptions,
  onEdit,
  disabled,
  onSaved,
}: {
  route: Route;
  sources: AudioEndpointOption[];
  destinations: AudioEndpointOption[];
  sceneOptions: Array<{ id: string; label: string }>;
  onEdit: AudioEdit;
  disabled: boolean;
  onSaved?: () => void;
}) {
  const [draft, setDraft] = useState(route);
  const endpointChoices = (
    label: string,
    options: typeof sources,
    key: 'dialogueSources' | 'destinations',
  ) => (
    <fieldset>
      <legend>{label}</legend>
      {options.map((option) => (
        <label key={`${option.kind}:${option.id}`}>
          <input
            type="checkbox"
            checked={draft[key].some((e) => e.kind === option.kind && e.id === option.id)}
            onChange={(e) =>
              setDraft({
                ...draft,
                [key]: e.target.checked
                  ? [
                      ...draft[key].filter((v) =>
                        option.kind === 'track'
                          ? !(
                              v.kind === 'clip' &&
                              options.find((o) => o.kind === 'clip' && o.id === v.id)?.trackId ===
                                option.id
                            )
                          : !(v.kind === 'track' && v.id === option.trackId),
                      ),
                      { kind: option.kind, id: option.id },
                    ]
                  : draft[key].filter((v) => v.kind !== option.kind || v.id !== option.id),
              })
            }
          />
          {option.label}
        </label>
      ))}
    </fieldset>
  );
  const fields = [
    ['thresholdDb', 'Ngưỡng (dB)', -96, 0],
    ['ratio', 'Tỷ lệ nén', 1, 100],
    ['attackMs', 'Thời gian vào (ms)', 0, 10000],
    ['releaseMs', 'Thời gian nhả (ms)', 0, 10000],
    ['rangeDb', 'Giảm tối đa (dB)', 0, 96],
  ] as const;
  const overlapping = (points: Endpoint[], options: AudioEndpointOption[]) =>
    points.some(
      (p) =>
        p.kind === 'clip' &&
        points.some(
          (t) =>
            t.kind === 'track' &&
            t.id === options.find((o) => o.kind === 'clip' && o.id === p.id)?.trackId,
        ),
    );
  const hasOverlap =
    overlapping(draft.dialogueSources, sources) || overlapping(draft.destinations, destinations);
  const valid =
    !hasOverlap &&
    !!draft.destinations.length &&
    !!(draft.dialogueSources.length || draft.sceneDialogueRefIds?.length) &&
    fields.every(
      ([key, , min, max]) =>
        Number.isFinite(draft.profile[key]) &&
        draft.profile[key] >= min &&
        draft.profile[key] <= max,
    );
  return (
    <fieldset disabled={disabled}>
      <legend>Đường ducking</legend>
      <p>Chọn toàn bộ track hoặc từng clip trong track đó để mỗi nguồn chỉ được tính một lần.</p>
      {hasOverlap && (
        <p role="alert">
          Đường cũ đang chọn trùng track và clip. Chọn lại một phạm vi trước khi lưu.
        </p>
      )}
      <label>
        <input
          type="checkbox"
          checked={draft.enabled}
          onChange={(e) => setDraft({ ...draft, enabled: e.target.checked })}
        />
        Bật ducking
      </label>
      {endpointChoices('Nguồn thoại', sources, 'dialogueSources')}
      {endpointChoices('Nhạc được giảm', destinations, 'destinations')}
      {!!sceneOptions.length && (
        <fieldset>
          <legend>Thoại từ Cảnh đã ghim</legend>
          {sceneOptions.map((scene) => (
            <label key={scene.id}>
              <input
                type="checkbox"
                checked={draft.sceneDialogueRefIds?.includes(scene.id) ?? false}
                onChange={(e) =>
                  setDraft({
                    ...draft,
                    sceneDialogueRefIds: e.target.checked
                      ? [...(draft.sceneDialogueRefIds ?? []), scene.id]
                      : (draft.sceneDialogueRefIds?.filter((id) => id !== scene.id) ?? []),
                  })
                }
              />
              {scene.label}
            </label>
          ))}
        </fieldset>
      )}
      {fields.map(([key, label, min, max]) => (
        <label key={key}>
          {label}
          <input
            aria-label={label}
            type="number"
            min={min}
            max={max}
            value={draft.profile[key]}
            onChange={(e) =>
              setDraft({ ...draft, profile: { ...draft.profile, [key]: e.target.valueAsNumber } })
            }
          />
        </label>
      ))}
      <button
        className="ui-button"
        data-size="sm"
        type="button"
        disabled={!valid}
        onClick={() => {
          onEdit([
            {
              kind: 'setDucking',
              route: { ...draft, id: draft.id === 'new' ? newEditorId('ducking') : draft.id },
            },
          ]);
          onSaved?.();
        }}
      >
        Lưu ducking
      </button>
    </fieldset>
  );
}

export function AudioMixer({
  document: d,
  onEdit,
  disabled,
  client,
  sceneOptions,
  clipTimebase,
}: {
  document: TimelineDocumentV1 | FilmDocumentV1;
  clipTimebase?: (segmentId: string, revision: number) => { num: number; den: number } | undefined;
  onEdit: AudioEdit;
  disabled: boolean;
  client: StudioBrowserClient;
  sceneOptions?: Array<{ id: string; label: string }>;
}) {
  const [pinnedDialogue, setPinnedDialogue] = useState<Array<{ id: string; label: string }>>([]);
  const refsKey = 'refs' in d ? JSON.stringify(d.refs) : '';
  const finishing = 'refs' in d ? (d.audioFinishing ?? defaultFilmAudioFinishing) : null;
  useEffect(() => {
    let active = true;
    setPinnedDialogue([]);
    if (!refsKey) return;
    const refs = JSON.parse(refsKey) as FilmDocumentV1['refs'];
    void Promise.all(
      refs.map(async (ref, i) => {
        const record = await client.studioEditorRead?.({
          kind: 'timeline',
          id: ref.pin.timelineId,
          revision: ref.pin.timelineRevision,
        });
        const scene = record?.data.document as TimelineDocumentV1 | undefined;
        const dialogue = scene?.clips.some(
          (c) =>
            !c.archived &&
            c.lanes.includes('audio') &&
            (c.audioRole === 'dialogue' ||
              scene.tracks.some(
                (t) => !t.archived && t.id === c.trackId && t.audioRole === 'dialogue',
              )),
        );
        return dialogue ? [{ id: ref.refId, label: `Cảnh ${String(i + 1)} · thoại đã ghim` }] : [];
      }),
    )
      .then((options) => {
        if (active) setPinnedDialogue(options.flat());
      })
      .catch(() => {
        if (active) setPinnedDialogue([]);
      });
    return () => {
      active = false;
    };
  }, [client, refsKey]);
  const extent = d.clips
    .filter((c) => !c.archived)
    .reduce((end, c) => {
      const n = BigInt(c.startFrame) + BigInt(c.durationFrames);
      return n > end ? n : end;
    }, 0n)
    .toString();
  return (
    <div className="audio-mixer">
      {d.tracks
        .filter((t) => !t.archived && t.kind === 'audio')
        .map((track, i) => (
          <section key={track.id}>
            <h4>
              Track A{i + 1} · {roleName(track.audioRole)}
            </h4>
            {finishing && (
              <button
                className="ui-button"
                data-size="sm"
                type="button"
                disabled={disabled}
                aria-pressed={finishing.soloTrackIds.includes(track.id)}
                onClick={() =>
                  onEdit([
                    {
                      kind: 'setFilmAudioFinishing',
                      settings: {
                        ...finishing,
                        soloTrackIds: finishing.soloTrackIds.includes(track.id)
                          ? finishing.soloTrackIds.filter((id) => id !== track.id)
                          : [...finishing.soloTrackIds, track.id],
                      },
                    },
                  ])
                }
              >
                Solo
              </button>
            )}
            <AudioMixControls
              key={`${track.id}:${String(track.revision)}`}
              item={track}
              target={{ kind: 'track', id: track.id }}
              length={extent}
              disabled={disabled || track.locked}
              onEdit={onEdit}
            />
            {d.clips
              .filter((c) => !c.archived && c.trackId === track.id)
              .map((clip, j) => (
                <details key={clip.id}>
                  <summary>
                    Clip {j + 1} · {roleName(clip.audioRole)}
                  </summary>
                  {clip.compositionGroupId !== null ? (
                    <p>
                      Kế thừa Shot đã ghim: {clip.gainDb} dB ·{' '}
                      {clip.muted ? 'tắt tiếng' : 'có tiếng'} · fade {clip.fades.in?.length ?? '0'}/
                      {clip.fades.out?.length ?? '0'} khung. Chỉnh clip tại Chọn footage; Cập nhật
                      từ Shot để nhận bản mới.
                    </p>
                  ) : (
                    <>
                      {finishing && (
                        <FilmAudioClipTiming
                          key={`timing:${clip.id}:${clip.revision}`}
                          clip={clip}
                          fps={d.output.fps}
                          timebase={clipTimebase?.(clip.segmentId, clip.segmentRevision)}
                          disabled={disabled || track.locked || clip.locked}
                          onEdit={onEdit}
                        />
                      )}
                      <AudioMixControls
                        key={`${clip.id}:${String(clip.revision)}`}
                        item={clip}
                        target={{ kind: 'clip', id: clip.id }}
                        length={clip.durationFrames}
                        disabled={disabled || track.locked || clip.locked}
                        onEdit={onEdit}
                      />
                      <button
                        className="ui-button"
                        data-size="sm"
                        type="button"
                        disabled={disabled || track.locked || clip.locked}
                        onClick={() =>
                          onEdit([{ kind: 'delete', clipIds: [clip.id], linkedClipIds: [clip.id] }])
                        }
                      >
                        Xóa clip
                      </button>
                    </>
                  )}
                </details>
              ))}
          </section>
        ))}
      {'transitions' in d && <AudioCrossfades document={d} {...{ client, onEdit, disabled }} />}
      <AudioDucking
        document={d}
        {...{ onEdit, disabled }}
        sceneOptions={sceneOptions ?? pinnedDialogue}
      />
    </div>
  );
}
