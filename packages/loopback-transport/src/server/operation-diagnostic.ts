import { createHash } from 'node:crypto';
import path from 'node:path';
import { ZodError } from 'zod';

function safeMessage(error: Error): string {
  if (error instanceof ZodError)
    return `Schema validation failed (${String(error.issues.length)} issues)`;
  // These shapes contain engine/SQL structure, never row values or application input.
  if (
    [
      'Do not know how to serialize a BigInt',
      'FOREIGN KEY constraint failed',
      'database is locked',
      'cannot start a transaction within a transaction',
    ].includes(error.message)
  )
    return error.message;
  if (
    /^(?:UNIQUE|NOT NULL) constraint failed: (?:[a-z_]+\.[a-z_]+)(?:, [a-z_]+\.[a-z_]+)*$/u.test(
      error.message,
    )
  )
    return error.message;
  // Free-form exception messages can contain prompts, database values or authentication material.
  return '[redacted unexpected error message]';
}

/** One bounded JSON line. No request body/header or arbitrary error text is accepted as log data. */
export function operationDiagnostic(input: {
  timestamp: string;
  operation: string;
  requestId: string;
  error: unknown;
  repositoryRoot: string;
}): string {
  let errorClass = 'NonErrorThrown',
    message = '[redacted non-error exception]';
  const stack: string[] = [];
  try {
    if (input.error instanceof Error) {
      const name = input.error.constructor.name;
      errorClass = [
        'Error',
        'TypeError',
        'RangeError',
        'SyntaxError',
        'ReferenceError',
        'ZodError',
        'SqliteError',
      ].includes(name)
        ? name
        : 'UnexpectedError';
      message = safeMessage(input.error);
      const root = input.repositoryRoot.replaceAll('\\', '/').replace(/\/$/u, '') + '/';
      for (const line of (input.error.stack ?? '').split('\n').slice(1)) {
        const normalized = line.replaceAll('\\', '/');
        const at = normalized.toLowerCase().indexOf(root.toLowerCase());
        if (at < 0) continue;
        const frame =
          /^((?:apps|packages|tests|scripts|dist)\/[A-Za-z0-9_./-]+\.(?:[cm]?js|[cm]?ts|tsx)):(\d+):(\d+)/u.exec(
            normalized.slice(at + root.length),
          );
        const [, file, lineNumber, column] = frame ?? [];
        if (!file || !lineNumber || !column || file.split('/').includes('..')) continue;
        stack.push(`${file}:${lineNumber}:${column}`);
        if (stack.length === 8) break;
      }
    }
  } catch {
    errorClass = 'UnexpectedError';
    message = '[unreadable exception]';
  }
  const requestId = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/iu.test(input.requestId)
    ? input.requestId
    : 'sha256:' + createHash('sha256').update(input.requestId).digest('hex');
  return (
    JSON.stringify({
      timestamp: input.timestamp,
      operation: input.operation,
      requestId,
      errorClass,
      message,
      stack,
    }) + '\n'
  );
}

const moduleRoot = path.resolve(__dirname, '../../../..');
export const diagnosticRepositoryRoot =
  path.basename(moduleRoot) === 'dist' ? path.dirname(moduleRoot) : moduleRoot;
