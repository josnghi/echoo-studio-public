/** M06's folder sanitizer, shared with derived render names without changing its output. */
export function safeProjectFolderName(name: string): string {
  const invalidCharacters = '<>:"/\\|?*';
  let safe = Array.from(name, (character) => {
    const codePoint = character.codePointAt(0) ?? 0;
    return invalidCharacters.includes(character) || codePoint <= 31 || codePoint === 127
      ? ' '
      : character;
  })
    .join('')
    .replace(/\s+/gu, ' ')
    .trim()
    .replace(/[. ]+$/gu, '');
  if (/^(?:CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])(?:\.|$)/iu.test(safe)) safe += '-project';
  safe = safe
    .slice(0, 80)
    .trim()
    .replace(/[. ]+$/gu, '');
  return safe || 'Project';
}
