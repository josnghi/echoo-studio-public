import { useState } from 'react';
import type {
  FilmDocumentV1,
  FilmView,
  TimelineDocumentV1,
} from '../../../../packages/loopback-transport/src/contracts/index';
import type { AudioEdit } from '../AudioMixControls';
import { Button } from '../ui';

type Settings = NonNullable<FilmDocumentV1['audioFinishing']>;
export const defaultFilmAudioFinishing: Settings = {
  defaultTransition: 'cut',
  joins: [],
  soloTrackIds: [],
};
const presets = [
  ['cut', 'Cắt thẳng'],
  ['dissolve', 'Hòa tan · 0,25 s'],
  ['fadeblack', 'Mờ qua đen'],
] as const;

export function FilmTransitions({
  view,
  onEdit,
  disabled,
}: {
  view: FilmView;
  onEdit: AudioEdit;
  disabled: boolean;
}) {
  const settings = view.document.audioFinishing ?? defaultFilmAudioFinishing;
  const save = (next: Settings) => onEdit([{ kind: 'setFilmAudioFinishing', settings: next }]);
  const joins = view.spans.flatMap((to, i) => {
    const from = view.spans[i - 1];
    return from?.kind === 'scene' && to.kind === 'scene' && from.endFrame === to.startFrame
      ? [{ from: from.id, to: to.id, at: to.startFrame }]
      : [];
  });
  return (
    <fieldset disabled={disabled}>
      <legend>Chuyển cảnh trong Phim</legend>
      <label>
        Chuyển cảnh mặc định
        <select
          value={settings.defaultTransition}
          onChange={(e) =>
            save({
              ...settings,
              defaultTransition: e.target.value as Settings['defaultTransition'],
            })
          }
        >
          {presets.map(([value, label]) => (
            <option key={value} value={value}>
              {label}
            </option>
          ))}
        </select>
      </label>
      {joins.map(({ from, to, at }) => {
        const applies = (join: Settings['joins'][number]) =>
          join.fromRefId === from && join.toRefId === to;
        const value = settings.joins.find(applies)?.preset ?? '';
        const fps = view.document.output.fps;
        return (
          <label key={from + ':' + to}>
            Điểm nối tại {((Number(at) * fps.den) / fps.num).toFixed(2)} s
            <select
              value={value}
              onChange={(e) => {
                const next = e.target.value as Settings['defaultTransition'] | '';
                const joins = settings.joins.filter((join) => !applies(join));
                if (next) joins.push({ fromRefId: from, toRefId: to, preset: next });
                save({ ...settings, joins });
              }}
            >
              <option value="">Theo mặc định</option>
              {presets.map(([preset, label]) => (
                <option key={preset} value={preset}>
                  {label}
                </option>
              ))}
            </select>
          </label>
        );
      })}
      <p>Chuyển cảnh hình được áp dụng khi xuất Phim.</p>
    </fieldset>
  );
}

type Clip = TimelineDocumentV1['clips'][number];
export function FilmAudioClipTiming({
  clip,
  fps,
  timebase,
  onEdit,
  disabled,
}: {
  clip: Clip;
  fps: { num: number; den: number };
  timebase: { num: number; den: number } | undefined;
  onEdit: AudioEdit;
  disabled: boolean;
}) {
  const [start, setStart] = useState(String((Number(clip.startFrame) * fps.den) / fps.num));
  return (
    <fieldset disabled={disabled}>
      <legend>Vị trí và điểm cắt</legend>
      <label>
        Bắt đầu trên Phim (giây)
        <input
          type="number"
          min={0}
          step="any"
          value={start}
          onChange={(e) => setStart(e.target.value)}
        />
      </label>
      <Button
        size="sm"
        disabled={!start || Number(start) < 0}
        onClick={() =>
          onEdit([
            {
              kind: 'move',
              moves: [
                {
                  clipId: clip.id,
                  trackId: clip.trackId,
                  startFrame: String(Math.round((Number(start) * fps.num) / fps.den)),
                },
              ],
              linkedClipIds: [clip.id],
              rippleTrackIds: [],
              rippleFromFrame: '0',
              rippleDeltaFrames: '0',
            },
          ])
        }
      >
        Đặt vị trí
      </Button>
      {timebase && <FilmAudioTrim {...{ clip, timebase, onEdit }} />}
    </fieldset>
  );
}

function FilmAudioTrim({
  clip,
  timebase,
  onEdit,
}: {
  clip: Clip;
  timebase: { num: number; den: number };
  onEdit: AudioEdit;
}) {
  const asSeconds = (ticks: string) => String((Number(ticks) * timebase.num) / timebase.den);
  const [sourceIn, setSourceIn] = useState(asSeconds(clip.sourceInPTS));
  const [sourceOut, setSourceOut] = useState(asSeconds(clip.sourceOutPTS));
  return (
    <>
      {(['in', 'out'] as const).map((edge) => {
        const value = edge === 'in' ? sourceIn : sourceOut;
        const tickValue = Math.round((Number(value) * timebase.den) / timebase.num);
        const from = edge === 'in' ? String(tickValue) : clip.sourceInPTS;
        const to = edge === 'out' ? String(tickValue) : clip.sourceOutPTS;
        return (
          <div key={edge}>
            <label>
              Điểm {edge === 'in' ? 'vào' : 'ra'} của nguồn (giây)
              <input
                type="number"
                min={0}
                step="any"
                value={value}
                onChange={(e) => (edge === 'in' ? setSourceIn : setSourceOut)(e.target.value)}
              />
            </label>
            <Button
              size="sm"
              disabled={
                !value ||
                !Number.isSafeInteger(tickValue) ||
                tickValue < 0 ||
                Number(from) >= Number(to)
              }
              onClick={() =>
                onEdit([
                  {
                    kind: 'trim',
                    clipId: clip.id,
                    edge,
                    sourceInPTS: from,
                    sourceOutPTS: to,
                    rippleTrackIds: [],
                  },
                ])
              }
            >
              Lưu điểm {edge === 'in' ? 'vào' : 'ra'}
            </Button>
          </div>
        );
      })}
    </>
  );
}
