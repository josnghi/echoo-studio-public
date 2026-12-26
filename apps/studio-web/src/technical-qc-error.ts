import type { MessageKey } from './i18n';

/** Only known state identifiers become copy; arbitrary transport/error text is never displayed. */
export function technicalQcIntentErrorKey(error: unknown): MessageKey | null {
  if (
    !error ||
    typeof error !== 'object' ||
    !('code' in error) ||
    error.code !== 'TECHNICAL_QC_INTENT_UNAVAILABLE'
  )
    return null;
  const detail =
    'detail' in error && typeof error.detail === 'string'
      ? error.detail
      : 'message' in error && typeof error.message === 'string'
        ? /^TECHNICAL_QC_INTENT_UNAVAILABLE: ([a-z_]+)$/u.exec(error.message)?.[1]
        : undefined;
  const keys: Record<string, MessageKey> = {
    implicit: 'qc.intentImplicit',
    source_absent: 'qc.intentAbsent',
    source_corrupt: 'qc.intentCorrupt',
    binding_inconsistent: 'qc.intentBinding',
    unbound: 'qc.intentUnbound',
    edited: 'qc.intentEdited',
    moved: 'qc.intentMoved',
    archived: 'qc.intentArchived',
  };
  return detail && Object.hasOwn(keys, detail) ? (keys[detail] ?? 'qc.intent') : 'qc.intent';
}
