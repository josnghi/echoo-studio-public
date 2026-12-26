/**
 * The provider's own words for why a candidate failed, kept verbatim (M06-1i §6).
 *
 * Flow writes its reason on the failed tile — *"This prompt might violate our policies about
 * generating prominent people. …"* — and Echoo used to keep only which of two shapes it matched. The
 * Product Owner then spent a sitting guessing at what the provider had already said.
 *
 * The rule this module holds:
 *
 *   provider reason → stored verbatim → attributed to the provider → Echoo may add its own reading
 *   beside it → Echoo never replaces, paraphrases or distorts the original.
 *
 * And one rule it inherits and does not relax: a failure card may quote the person's prompt, and the
 * durable record must never carry one. So a message that shares a run of the prompt's characters is
 * withheld whole — never trimmed, because a trimmed message is no longer the provider's.
 *
 * A reason is not a media identity. It belongs to the candidate that failed, and a refusal settles no
 * identity at all (FLOW_TAB_ISOLATION_OBSERVATION.md §7).
 *
 * Pure, so the rule is tested without a browser. It is **not** part of the attribution path: it reads
 * nothing that decides which result belongs to which job.
 */

/** Who said it, as the durable evidence names it. */
export const GOOGLE_FLOW_PROVIDER_REASON_SOURCE = 'google_flow';

/** Longest provider reason kept. Longer is withheld rather than cut. */
export const PROVIDER_REASON_MAX_LENGTH = 512;

/** A run this long shared with the prompt means the message may be quoting the prompt. */
export const PROVIDER_REASON_PROMPT_OVERLAP = 20;

const ORDINARY_WHITESPACE = /[\t\n\f\r ]+/gu;

function normalizeReasonText(value: string): string {
  return value.normalize('NFKC').replace(ORDINARY_WHITESPACE, ' ').trim();
}

/** Whether `message` contains any run of `window` characters that also occurs in `prompt`. */
export function sharesPromptRun(
  message: string,
  prompt: string,
  window = PROVIDER_REASON_PROMPT_OVERLAP,
): boolean {
  const haystack = normalizeReasonText(message).toLowerCase();
  const source = Array.from(normalizeReasonText(prompt).toLowerCase());
  if (source.length === 0) return false;
  if (source.length < window) return haystack.includes(source.join(''));
  for (let start = 0; start + window <= source.length; start += 1) {
    if (haystack.includes(source.slice(start, start + window).join(''))) return true;
  }
  return false;
}

/**
 * The provider's reason for one candidate, from the message fragments its failed tile rendered.
 *
 * Fragments are joined in the provider's order with duplicates removed. `null` when there is nothing,
 * when the result would be longer than the bound, or when it may quote the prompt.
 */
export function providerReasonFromFragments(
  fragments: readonly string[],
  prompt: string,
): string | null {
  const unique: string[] = [];
  for (const fragment of fragments) {
    const text = normalizeReasonText(fragment);
    if (text.length > 0 && !unique.includes(text)) unique.push(text);
  }
  const reason = unique.join(' ');
  if (reason.length === 0 || reason.length > PROVIDER_REASON_MAX_LENGTH) return null;
  if (sharesPromptRun(reason, prompt)) return null;
  return reason;
}
