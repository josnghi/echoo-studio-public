import { useState } from 'react';
import type {
  StudioPromptAssistJob,
  StudioPromptAssistClient,
} from '../../../packages/loopback-transport/src/contracts/studio-production';

export function PromptLessonPanel({
  job,
  client,
}: {
  job: StudioPromptAssistJob;
  client: StudioPromptAssistClient;
}) {
  const [draft, setDraft] = useState(job.lesson);
  const [saved, setSaved] = useState(job.lessonAppended);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  if (!draft || !client.studioPromptLessonAppend) return null;
  if (saved) return <p role="status">Đã thêm bài học {saved.id}</p>;
  const save = async () => {
    setBusy(true);
    setError('');
    try {
      const { symptom, rootCause, fix } = draft;
      const result = await client.studioPromptLessonAppend?.({
        jobId: job.id,
        lesson: { symptom, rootCause, fix },
      });
      setSaved(result?.lessonAppended);
    } catch (error) {
      const code = error && typeof error === 'object' && 'code' in error ? error.code : undefined;
      setError(
        code === 'LESSON_LEDGER_MISSING'
          ? 'Chưa tìm thấy sổ bài học cho bộ prompt này trong thư mục Skills.'
          : 'Chưa ghi được bài học. Kiểm tra tệp và quyền ghi trong thư mục Skills.',
      );
    } finally {
      setBusy(false);
    }
  };
  return (
    <section aria-label="Đề xuất bài học">
      <strong>Đề xuất bài học</strong>
      <p>{draft.id ?? 'Chưa xác định mã bài học'} · OPEN</p>
      {(
        [
          ['symptom', 'Hiện tượng'],
          ['rootCause', 'Nguyên nhân gốc'],
          ['fix', 'Cách sửa'],
        ] as const
      ).map(([field, label]) => (
        <label key={field}>
          {label}
          <textarea
            rows={2}
            maxLength={500}
            value={draft[field]}
            disabled={busy}
            onChange={(event) => setDraft({ ...draft, [field]: event.target.value })}
          />
        </label>
      ))}
      {error && <p role="alert">{error}</p>}
      <button
        type="button"
        disabled={busy || !draft.symptom.trim() || !draft.rootCause.trim() || !draft.fix.trim()}
        onClick={() => void save()}
      >
        Thêm vào bài học
      </button>
      <button type="button" disabled={busy} onClick={() => setDraft(undefined)}>
        Bỏ
      </button>
    </section>
  );
}
