import { createHash, randomUUID } from 'node:crypto';
import { readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import type {
  PromptAssistPreset,
  PromptLessonDraft,
} from '../../../contracts/src/studio-prompt-assist';
import { promptLessonFile, replacePromptFile } from './prompt-assist-storage';

const prefixes = { film: 'PE-ERR-', koc: 'KOC-ERR-', product: 'MUSE-ERR-' };
const sha256 = (text: string) => createHash('sha256').update(text).digest('hex');

function readLedger(folder: string, preset: PromptAssistPreset) {
  const file = promptLessonFile(folder, preset);
  if (!file)
    throw Object.assign(new Error('LESSON_LEDGER_MISSING'), { code: 'LESSON_LEDGER_MISSING' });
  const root = realpathSync(folder);
  const destination = realpathSync(path.join(root, file));
  const relative = path.relative(root, destination);
  if (relative.startsWith('..') || path.isAbsolute(relative))
    throw new Error('LESSON_LEDGER_INVALID');
  const text = readFileSync(destination, 'utf8');
  const lines = [...text.matchAll(/[^\r\n]*(?:\r\n|\n|\r|$)/gu)]
    .filter(([line]) => line.length > 0)
    .map((match) => ({ line: match[0].replace(/[\r\n]+$/u, ''), offset: match.index }));
  const header = /^\uFEFF?\s*\|\s*(?:ID|Mã Lỗi)\s*(?:\|[^|]*){4}\|\s*$/iu;
  const separator = /^\s*\|(?:\s*:?-{3,}:?\s*\|){5}\s*$/u;
  const isLessonTable = (index: number) =>
    header.test(lines[index]?.line ?? '') && separator.test(lines[index + 1]?.line ?? '');
  let insertionLine: (typeof lines)[number] | undefined;
  let maxId = 0;
  let width = 2;
  let prefix = prefixes[preset];
  for (let i = 0; i < lines.length; i++) {
    if (!isLessonTable(i)) continue;
    const previousMax = maxId;
    i += 1;
    while (/^\s*\|/u.test(lines[i + 1]?.line ?? '') && !isLessonTable(i + 1)) {
      i += 1;
      const id = /^\s*\|\s*[*`]*([A-Z][A-Z0-9-]*-)(\d+)[*`]*\s*\|/u.exec(lines[i]!.line);
      if (!id) continue;
      if (maxId === 0 && preset === 'product') prefix = id[1]!;
      if (id[1] !== prefix) continue;
      maxId = Math.max(maxId, Number(id[2]));
      width = Math.max(width, id[2]!.length);
    }
    if (!insertionLine || maxId > previousMax) insertionLine = lines[i]!;
  }
  if (!insertionLine)
    throw Object.assign(new Error('LESSON_LEDGER_INVALID'), { code: 'LESSON_LEDGER_INVALID' });
  const id = prefix + String(maxId + 1).padStart(width, '0');
  const offset = insertionLine.offset + insertionLine.line.length;
  const eol =
    /^(?:\r\n|\n|\r)/u.exec(text.slice(offset))?.[0] ?? /\r\n|\n|\r/u.exec(text)?.[0] ?? '\n';
  return { file, destination, text, id, offset, eol };
}

export const nextPromptLessonId = (folder: string, preset: PromptAssistPreset) =>
  readLedger(folder, preset).id;

export function appendPromptLesson(
  folder: string,
  preset: PromptAssistPreset,
  draft: PromptLessonDraft,
) {
  const { file, destination, text, id, offset, eol } = readLedger(folder, preset);
  const cell = (value: string) => value.replace(/\r\n|\r|\n/gu, '<br>').replaceAll('|', '&#124;');
  const row =
    '| **`' +
    id +
    '`** | ' +
    [draft.symptom, draft.rootCause, draft.fix].map(cell).join(' | ') +
    ' | `OPEN` |';
  const updated = text.slice(0, offset) + eol + row + text.slice(offset);
  const temporary = destination + '.' + randomUUID() + '.tmp';
  try {
    writeFileSync(temporary, updated, { encoding: 'utf8', flag: 'wx' });
    replacePromptFile(temporary, destination);
  } finally {
    rmSync(temporary, { force: true });
  }
  return { file, id, row, beforeSha256: sha256(text), afterSha256: sha256(updated) };
}
