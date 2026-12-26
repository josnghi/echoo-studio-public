/**
 * The stable error code a control-plane refusal carries, or `''` when the failure was not one.
 *
 * The Studio must tell a lost-update refusal apart from every other failure, because the two need
 * opposite handling: an ordinary error is reported and the user tries again, while a revision
 * conflict must keep the draft and refuse to retry on its own. Matching on the message text would
 * make that distinction depend on wording, so it is read from `code`.
 *
 * It reads the property rather than testing `instanceof BrowserApplicationError` so a failure that
 * reaches a screen through a different transport still classifies correctly; a value without a
 * string `code` is simply not a coded refusal.
 */
export function errorCode(error: unknown): string {
  if (typeof error !== 'object' || error === null || !('code' in error)) return '';
  const { code } = error;
  return typeof code === 'string' ? code : '';
}
