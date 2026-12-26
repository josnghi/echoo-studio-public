import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { expect, it } from 'vitest';
import {
  appendPromptLesson,
  nextPromptLessonId,
} from '../../packages/adapters/src/supplier-cli/prompt-lesson-ledger';
import { PROMPT_SKILL_FILES } from '../../packages/adapters/src/supplier-cli/prompt-assist-storage';

it('appends to the KOC table, preserves BOM/CRLF and refuses to create an absent ledger', () => {
  const root = mkdtempSync(path.join(tmpdir(), 'echoo-lesson-'));
  const filename = path.join(root, PROMPT_SKILL_FILES.koc[1]);
  try {
    mkdirSync(path.dirname(filename), { recursive: true });
    const previous =
      '\uFEFF| ID | Hiện tượng | Nguyên nhân | Cách sửa | Trạng thái |\r\n' +
      '| :--- | :--- | :--- | :--- | :--- |\r\n' +
      '| **`KOC-ERR-18`** | Cửa | Chưa khóa cửa | Cửa mở sẵn | OPEN |';
    const trailing = '\r\n\r\nGhi chú chủ biên\r\n| ID | Dữ liệu khác |\r\n| --- | --- |\r\n';
    writeFileSync(filename, previous + trailing);
    const draft = {
      symptom: 'Cửa mọc thêm',
      rootCause: 'Hình học mất liền mạch',
      fix: 'Cắt | dùng cửa mở sẵn',
    };
    expect(nextPromptLessonId(root, 'koc')).toBe('KOC-ERR-19');
    const result = appendPromptLesson(root, 'koc', draft);
    expect(result).toMatchObject({
      id: 'KOC-ERR-19',
      file: PROMPT_SKILL_FILES.koc[1],
      row: expect.stringContaining('Cắt &#124; dùng cửa mở sẵn'),
      beforeSha256: expect.stringMatching(/^[a-f0-9]{64}$/u),
      afterSha256: expect.stringMatching(/^[a-f0-9]{64}$/u),
    });
    expect(result.beforeSha256).not.toBe(result.afterSha256);
    expect(readFileSync(filename, 'utf8')).toEqual(previous + '\r\n' + result.row + trailing);
    expect(nextPromptLessonId(root, 'koc')).toBe('KOC-ERR-20');
    expect(() => appendPromptLesson(root, 'product', draft)).toThrow('LESSON_LEDGER_MISSING');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

it('uses the highest Film ID across three tables and appends after the last row of its table', () => {
  const root = mkdtempSync(path.join(tmpdir(), 'echoo-lesson-tables-'));
  const filename = path.join(root, PROMPT_SKILL_FILES.film[1]);
  const separator = '| --- | --- | --- | --- | --- |';
  const columns = ' | Hiện tượng | Nguyên nhân | Cách sửa | Trạng thái |';
  const previous = [
    '\uFEFF| ID' + columns,
    separator,
    '| **`PE-ERR-34`** | Lỗi | Gốc | Sửa | OPEN |',
    '',
    '## Bổ sung',
    '| Mã Lỗi' + columns,
    separator,
    '| PE-ERR-35 | Lỗi | Gốc | Sửa | OPEN |',
    '',
    '## Pilot',
    '| Mã Lỗi' + columns,
    separator,
    '| **`PE-ERR-46`** | Lỗi | Gốc | Sửa | OPEN |',
    '| PE-ERR-44 | Dòng sau ID cao nhất | Gốc | Sửa | OPEN |',
  ].join('\r\n');
  const trailing = '\r\n\r\nGhi chú chứa ví dụ PE-ERR-99.\r\n';
  try {
    mkdirSync(path.dirname(filename), { recursive: true });
    writeFileSync(filename, previous + trailing);
    expect(nextPromptLessonId(root, 'film')).toBe('PE-ERR-47');
    const result = appendPromptLesson(root, 'film', {
      symptom: 'Xuất hiện cửa thứ hai',
      rootCause: 'Hình học cửa thay đổi',
      fix: 'Dùng một cửa mở sẵn',
    });
    expect(result.id).toBe('PE-ERR-47');
    expect(readFileSync(filename, 'utf8')).toBe(previous + '\r\n' + result.row + trailing);
    expect(nextPromptLessonId(root, 'film')).toBe('PE-ERR-48');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
