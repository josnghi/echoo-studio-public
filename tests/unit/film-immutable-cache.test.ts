import { describe, it, expect } from 'vitest';
import {
  ImmutableEditorIdentity,
  canonicalEditorJson,
  editorSha256,
  trustedImmutableEditorIdentity,
} from '../../packages/domain/src/editor-canonical';
import {
  immutableEditorRevision,
  resetImmutableEditorRevisions,
  EDITOR_REVISION_CACHE_LIMITS,
} from '../../packages/persistence/src/editor-revision-cache';
import type { EditorDatabase } from '../../packages/persistence/src/studio-editor';
import { emptyEditorDocument } from '../helpers/editor';

describe('M07 immutable revision and identity caches', () => {
  it('checks the current stored digest and returns independent document clones', () => {
    const db = {} as EditorDatabase,
      doc = emptyEditorDocument(),
      json = JSON.stringify(doc);
    let validations = 0;
    const read = (digest: string) =>
      immutableEditorRevision(db, 'timeline', 1, digest, json, () => {
        validations++;
        return structuredClone(doc);
      });
    const first = read('a'.repeat(64));
    first.output.width = 320;
    expect(read('a'.repeat(64)).output.width).toBe(1080);
    expect(validations).toBe(1);
    read('b'.repeat(64));
    expect(validations).toBe(2);
    resetImmutableEditorRevisions(db);
    read('b'.repeat(64));
    expect(validations).toBe(3);
  });
  it('evicts by both entry count and serialized byte budget', () => {
    for (const bytes of [false, true]) {
      const db = {} as EditorDatabase,
        doc = emptyEditorDocument();
      if (bytes)
        doc.markers = Array.from({ length: 512 }, (_, i) => ({
          id: `marker_${i}`,
          revision: 1,
          archived: false,
          frame: String(i),
          endFrame: String(i + 1),
          label: 'x'.repeat(256),
          category: 'edit',
        }));
      const json = JSON.stringify(doc),
        capacity = bytes
          ? Math.floor(EDITOR_REVISION_CACHE_LIMITS.bytes / Buffer.byteLength(json))
          : EDITOR_REVISION_CACHE_LIMITS.entries;
      expect(capacity).toBeGreaterThan(1);
      if (bytes) expect(capacity).toBeLessThan(EDITOR_REVISION_CACHE_LIMITS.entries);
      let validations = 0;
      const read = (id: string) =>
        immutableEditorRevision(db, id, 1, 'a'.repeat(64), json, () => {
          validations++;
          return structuredClone(doc);
        });
      for (let i = 0; i <= capacity; i++) read(`t_${i}`);
      const before = validations;
      read(`t_${capacity}`);
      expect(validations).toBe(before);
      read('t_0');
      expect(validations).toBe(before + 1);
    }
  });
  it('canonicalizes/hashes once per immutable object and rejects forged or byte-corrupted identities', () => {
    const memo = new ImmutableEditorIdentity(),
      value = { b: [2, 1], a: 1 },
      identity = memo.identity(value);
    expect(memo.identity(value)).toBe(identity);
    expect(memo.stats).toEqual({ canonicalizations: 1, hashes: 1, hits: 1 });
    expect(identity.canonical).toBe(canonicalEditorJson(value));
    expect(identity.digest).toBe(editorSha256(value));
    expect(() => value.b.push(3)).toThrow();
    expect(
      trustedImmutableEditorIdentity(identity, identity.canonical, identity.digest, value),
    ).toBe(true);
    expect(
      trustedImmutableEditorIdentity({ ...identity }, identity.canonical, identity.digest, value),
    ).toBe(false);
    expect(
      trustedImmutableEditorIdentity(identity, identity.canonical, identity.digest, { ...value }),
    ).toBe(false);
    identity.bytes[0] = 0;
    expect(
      trustedImmutableEditorIdentity(
        identity,
        new TextDecoder().decode(identity.bytes),
        identity.digest,
        value,
      ),
    ).toBe(false);
  });
});
