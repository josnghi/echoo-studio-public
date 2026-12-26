import { readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { studioMessages } from './i18n';

/**
 * M06-1i §12. Two sweeps over the Studio's own source, because both defects are easier to write than
 * to notice on screen.
 *
 *  - An enabled button with nothing behind it. `Kiểm tra lại` on an uncertain candidate was one: it
 *    looked like the reconcile action and did nothing.
 *  - A machine placeholder on a product surface. `not_available` belongs in the copied error report
 *    a technician reads, and nowhere a person reads.
 */
const sourceDirectory = path.dirname(fileURLToPath(import.meta.url));
const sources = readdirSync(sourceDirectory)
  .filter((file) => file.endsWith('.tsx') && !file.includes('.test.'))
  .map((file) => ({ file, text: readFileSync(path.join(sourceDirectory, file), 'utf8') }));

/** Every `<button …>` opening tag that has no handler, is not a submit, and is not disabled. */
function inertButtons(text: string): string[] {
  const found: string[] = [];
  for (const match of text.matchAll(/<button\b[\s\S]*?>/gu)) {
    const tag = match[0];
    if (/onClick=|type="submit"|\bdisabled\b|\{\.\.\./u.test(tag)) continue;
    found.push(tag.replace(/\s+/gu, ' '));
  }
  return found;
}

/** Report fields the copied error block carries; the only place `not_available` may be written. */
const REPORT_FIELD =
  /^\s*(?:time|project|scene|errorCode|correlationId|jobId|provider|locatorVersion)\s*:/u;

describe('M06-1i §12 surface sweep', () => {
  it('reads the Studio sources it sweeps', () => {
    expect(sources.map((source) => source.file)).toEqual(
      expect.arrayContaining(['App.tsx', 'M06Studio.tsx', 'StudioPrimitives.tsx']),
    );
  });

  it('has no enabled button without a handler', () => {
    for (const { file, text } of sources) expect(inertButtons(text), file).toEqual([]);
    // Negative control: the detector fires on the exact shape the uncertain card used to have, and
    // not on the honest shapes beside it.
    expect(inertButtons('<button className="button button-secondary" type="button">')).toHaveLength(
      1,
    );
    expect(inertButtons('<button type="button" onClick={go}>')).toEqual([]);
    expect(inertButtons('<button type="button" disabled>')).toEqual([]);
    expect(inertButtons('<button type="submit">')).toEqual([]);
  });

  it('writes not_available only into the copied error report', () => {
    for (const { file, text } of sources) {
      const lines = text
        .split('\n')
        .filter((line) => line.includes("'not_available'"))
        .filter((line) => !REPORT_FIELD.test(line) && !/:\s*'not_available';\s*$/u.test(line));
      expect(lines, file).toEqual([]);
    }
    for (const locale of ['vi', 'en'] as const) {
      for (const [key, value] of Object.entries(studioMessages[locale])) {
        expect(value, `${locale}:${key}`).not.toMatch(/not_available/u);
      }
    }
    // Negative control: a rendered placeholder is caught.
    expect(REPORT_FIELD.test("      <span>{value ?? 'not_available'}</span>")).toBe(false);
  });
});
