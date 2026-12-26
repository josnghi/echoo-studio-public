import { useState } from 'react';
import type {
  EditorOperation,
  FilmView,
} from '../../../../packages/loopback-transport/src/contracts/index';
import {
  SUBTITLE_CUE_LIMIT,
  SUBTITLE_LINE_LENGTH,
  SUBTITLE_MINIMUM_MS,
  subtitleHasBurnInBraces,
} from '../../../../packages/loopback-transport/src/contracts/studio-production';
import { newEditorId } from '../editor-model';
import { Button } from '../ui';

type DraftCue = { id: string; start: string; end: string; text: string };
const reasons = {
  source_removed: 'Phần hình gốc đã bị cắt hoặc thay thế',
  ambiguous: 'Có nhiều vị trí phù hợp',
  discontinuous: 'Phần hình gốc không còn liền nhau',
  overlap: 'Bị chồng thời gian với phụ đề khác',
};

export function FilmSubtitles({
  view,
  disabled,
  time,
  onEdit,
}: {
  view: FilmView;
  disabled: boolean;
  time: number;
  onEdit: (op: EditorOperation) => void;
}) {
  const doc = view.document.subtitles;
  const setting = view.document.output.fps;
  const fps = setting.num / setting.den;
  const display = (frame: string) => (Number(frame) / fps).toFixed(3);
  const [draft, setDraft] = useState<DraftCue[]>(
    () =>
      doc?.cues.map((cue) => ({
        id: cue.id,
        start: display(cue.startFrame),
        end: display(cue.endFrame),
        text: cue.text,
      })) ?? [],
  );
  const [burnIn, setBurnIn] = useState(doc?.burnIn ?? false);
  const [error, setError] = useState('');
  const reconform = view.subtitleStatus?.reconform;
  const reconformSrtOnly =
    !!doc?.burnIn && !!reconform?.cues.some((cue) => subtitleHasBurnInBraces(cue.text));
  const extent = Number(view.spans.at(-1)?.endFrame ?? '0');
  const minimum = Math.ceil((SUBTITLE_MINIMUM_MS * fps) / 1000);
  if (view.subtitleStatus?.state === 'needs_reconform') {
    return (
      <section>
        <h3>Khớp lại phụ đề</h3>
        <p>
          Phụ đề đang ghim ở r{doc?.ref.filmRevision}. Hãy xác nhận kết quả khớp lại trước khi xuất
          bản Phim hiện tại.
        </p>
        {reconform && (
          <>
            <p>{reconform.cues.length} cue có thể giữ lại.</p>
            {reconformSrtOnly && (
              <p>
                Cue giữ lại có dấu ngoặc nhọn. Xác nhận khớp lại sẽ chuyển sang xuất SRT để giữ
                nguyên nội dung.
              </p>
            )}
            {reconform.dropped.length > 0 && (
              <ul>
                {reconform.dropped.map(({ cue, reason }) => (
                  <li key={cue.id}>
                    {display(cue.startFrame)}–{display(cue.endFrame)} s · {cue.text} ·{' '}
                    {reasons[reason]}
                  </li>
                ))}
              </ul>
            )}
            <Button
              disabled={disabled}
              onClick={() =>
                onEdit({
                  kind: 'reconformFilmSubtitles',
                  droppedCueIds: reconform.dropped.map(({ cue }) => cue.id),
                  ...(reconformSrtOnly ? { burnIn: false } : {}),
                })
              }
            >
              {reconformSrtOnly
                ? reconform.dropped.length
                  ? 'Khớp lại, bỏ các cue trên và chỉ xuất SRT'
                  : 'Khớp lại và chỉ xuất SRT'
                : reconform.dropped.length
                  ? 'Xác nhận khớp lại và bỏ các cue trên'
                  : 'Xác nhận khớp lại'}
            </Button>
          </>
        )}
      </section>
    );
  }

  function save() {
    const cues = draft.map((cue) => ({
      id: cue.id,
      startFrame: String(Math.round(Number(cue.start) * fps)),
      endFrame: String(Math.round(Number(cue.end) * fps)),
      text: cue.text.replaceAll('\r\n', '\n').trim(),
    }));
    if (burnIn && cues.some((cue) => subtitleHasBurnInBraces(cue.text))) {
      setError('Bỏ dấu ngoặc nhọn { } trong phụ đề hoặc tắt ghi trực tiếp lên hình để xuất SRT.');
      return;
    }
    const ordered = [...cues].sort((a, b) => Number(a.startFrame) - Number(b.startFrame));
    let endOfPrior = 0;
    for (const [index, cue] of ordered.entries()) {
      const source = draft.find((item) => item.id === cue.id);
      const start = Number(cue.startFrame),
        end = Number(cue.endFrame);
      if (
        !source?.start ||
        !source.end ||
        !Number.isSafeInteger(start) ||
        !Number.isSafeInteger(end) ||
        start < endOfPrior ||
        end - start < minimum ||
        end > extent ||
        cue.text
          .split('\n')
          .some(
            (line) =>
              !line.trim() || Array.from(line.normalize('NFC')).length > SUBTITLE_LINE_LENGTH,
          )
      ) {
        setError(
          `Cue tại vị trí ${index + 1} theo thời gian cần nằm trong Phim, dài ít nhất ${SUBTITLE_MINIMUM_MS} ms, không chồng cue khác và có tối đa ${SUBTITLE_LINE_LENGTH} ký tự mỗi dòng.`,
        );
        return;
      }
      endOfPrior = end;
    }
    setError('');
    onEdit({
      kind: 'setFilmSubtitles',
      subtitles: ordered.length ? { cues: ordered, burnIn } : null,
    });
  }

  const start = Math.max(0, Math.min(Math.round(time * fps), extent - minimum));
  return (
    <fieldset disabled={disabled}>
      <legend>Phụ đề Phim</legend>
      <p>
        Xuất tệp SRT cạnh MP4. Mỗi cue dài ít nhất {SUBTITLE_MINIMUM_MS} ms và tối đa{' '}
        {SUBTITLE_LINE_LENGTH} ký tự mỗi dòng.
      </p>
      {draft.map((cue, index) => {
        const update = (value: Partial<DraftCue>) =>
          setDraft((items) =>
            items.map((item) => (item.id === cue.id ? { ...item, ...value } : item)),
          );
        return (
          <fieldset key={cue.id}>
            <legend>Cue {index + 1}</legend>
            <label>
              Bắt đầu (giây){' '}
              <input
                type="number"
                min={0}
                step={0.001}
                value={cue.start}
                onChange={(e) => update({ start: e.target.value })}
              />
            </label>
            <label>
              Kết thúc (giây){' '}
              <input
                type="number"
                min={0}
                step={0.001}
                value={cue.end}
                onChange={(e) => update({ end: e.target.value })}
              />
            </label>
            <label>
              Nội dung{' '}
              <textarea
                maxLength={512}
                value={cue.text}
                onChange={(e) => update({ text: e.target.value })}
              />
            </label>
            <Button
              size="sm"
              onClick={() => setDraft((items) => items.filter((item) => item.id !== cue.id))}
            >
              Xóa cue
            </Button>
          </fieldset>
        );
      })}
      <Button
        size="sm"
        disabled={extent < minimum || draft.length >= SUBTITLE_CUE_LIMIT}
        onClick={() =>
          setDraft((items) => [
            ...items,
            {
              id: newEditorId('subtitle'),
              start: display(String(start)),
              end: display(String(Math.min(extent, start + Math.round(fps * 2)))),
              text: '',
            },
          ])
        }
      >
        Thêm cue tại vị trí phát
      </Button>
      <label>
        <input type="checkbox" checked={burnIn} onChange={(e) => setBurnIn(e.target.checked)} /> Ghi
        phụ đề trực tiếp lên hình
      </label>
      {error && <p role="alert">{error}</p>}
      <Button disabled={!draft.length && !doc} onClick={save}>
        Lưu phụ đề
      </Button>
    </fieldset>
  );
}
