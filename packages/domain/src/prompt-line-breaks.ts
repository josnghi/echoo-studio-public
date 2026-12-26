/** Collapse only runs of LF/CRLF; retain spaces, tabs and every other character verbatim. */
export function normalizePromptLineBreaks(text: string): string {
  return text.replace(/(?:\r?\n)+/gu, ' ');
}
