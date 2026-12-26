import type { EditorDatabase as DatabaseSync } from './studio-editor';
import type { TimelineDocumentV1 } from '../../contracts/src/studio-editor';

/** Only validated immutable documents. Each lookup's digest comes from SQLite, never a head.
 * No archive, eligibility, owner, active assembly or toolchain state enters this cache. */
export const EDITOR_REVISION_CACHE_LIMITS = { entries: 2048, bytes: 16 * 1024 * 1024 } as const;
type Entry = { digest: string; document: TimelineDocumentV1; bytes: number };
let caches = new WeakMap<DatabaseSync, { entries: Map<string, Entry>; bytes: number }>();
export function immutableEditorRevision(
  db: DatabaseSync,
  id: string,
  revision: number,
  digest: string,
  json: string,
  validate: () => TimelineDocumentV1,
) {
  const cache = caches.get(db) ?? { entries: new Map<string, Entry>(), bytes: 0 };
  caches.set(db, cache);
  const key = JSON.stringify([id, revision]),
    old = cache.entries.get(key);
  if (old?.digest === digest) {
    cache.entries.delete(key);
    cache.entries.set(key, old);
    return structuredClone(old.document);
  }
  if (old) {
    cache.bytes -= old.bytes;
    cache.entries.delete(key);
  }
  const document = validate(),
    bytes = Buffer.byteLength(json);
  if (bytes <= EDITOR_REVISION_CACHE_LIMITS.bytes) {
    while (
      cache.entries.size >= EDITOR_REVISION_CACHE_LIMITS.entries ||
      cache.bytes + bytes > EDITOR_REVISION_CACHE_LIMITS.bytes
    ) {
      const first = cache.entries.entries().next().value;
      if (!first) break;
      cache.entries.delete(first[0]);
      cache.bytes -= first[1].bytes;
    }
    cache.entries.set(key, { digest, document: structuredClone(document), bytes });
    cache.bytes += bytes;
  }
  return document;
}
/** Test diagnostics; no transport or production operation exposes this cache. */
export function resetImmutableEditorRevisions(db?: DatabaseSync) {
  if (db) caches.delete(db);
  else caches = new WeakMap();
}
