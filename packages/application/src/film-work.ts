import { AsyncLocalStorage } from 'node:async_hooks';

export type FilmWorkMark = {
  kind: 'enter' | 'exit' | 'yield' | 'resume';
  label: string;
  at: number;
  id: number;
};
const observation = new AsyncLocalStorage<{ emit: (mark: FilmWorkMark) => void; next: number }>();
/** Private diagnostics, not a browser/MCP operation. No marks are retained in production. */
export function observeFilmWork<T>(emit: (mark: FilmWorkMark) => void, operation: () => T): T {
  return observation.run({ emit, next: 0 }, operation);
}
export function filmPhase<T>(label: string, operation: () => T): T {
  const context = observation.getStore();
  if (!context) return operation();
  const id = ++context.next;
  context.emit({ kind: 'enter', label, at: performance.now(), id });
  try {
    return operation();
  } finally {
    context.emit({ kind: 'exit', label, at: performance.now(), id });
  }
}
export async function filmYield(label: string) {
  const context = observation.getStore(),
    id = context ? ++context.next : 0;
  context?.emit({ kind: 'yield', label, at: performance.now(), id });
  await new Promise<void>((resolve) => setImmediate(resolve));
  context?.emit({ kind: 'resume', label, at: performance.now(), id });
}
export async function filmAsyncPhase<T>(label: string, operation: () => Promise<T>): Promise<T> {
  const context = observation.getStore();
  if (!context) return operation();
  const id = ++context.next;
  context.emit({ kind: 'enter', label, at: performance.now(), id });
  try {
    return await operation();
  } finally {
    context.emit({ kind: 'exit', label, at: performance.now(), id });
  }
}
