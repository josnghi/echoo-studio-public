/**
 * What the operator is told when the control plane fails to start (M06-1d §3).
 *
 * The previous version caught the error and discarded it, printing one sentence that carried no
 * message, no code and no stack. The Product Owner had a precise SQLite error naming a trigger and a
 * column, and read "Echoo Studio control plane failed safely." Failing safely describes the
 * process's exit; it says nothing about the person's situation, and this is the one place that runs
 * before every other error surface in the product.
 *
 * The message and the code are printed always, because they are what make the failure actionable and
 * neither can carry a secret: the codes are this project's own stable identifiers, and a startup
 * failure is a schema or configuration complaint rather than user content. The stack is behind
 * `ECHOO_DEBUG_STARTUP=1`, because a stack is for whoever is changing the code, not for whoever is
 * trying to open the Studio.
 *
 * It lives in its own module, and is pure, so a test can read exactly what would be printed without
 * importing `main.ts` and thereby starting a control plane.
 */
export function startupFailureReport(
  error: unknown,
  environment: NodeJS.ProcessEnv = process.env,
): string {
  const debug = environment.ECHOO_DEBUG_STARTUP === '1';
  const lines = ['Echoo Studio control plane failed to start.'];
  if (error instanceof Error) {
    const code = (error as { code?: unknown }).code;
    lines.push(typeof code === 'string' && code ? `${code}: ${error.message}` : error.message);
    if (debug && error.stack) lines.push(error.stack);
  } else {
    lines.push(String(error));
  }
  if (!debug) lines.push('Run again with ECHOO_DEBUG_STARTUP=1 for the full stack.');
  return `${lines.join('\n')}\n`;
}
