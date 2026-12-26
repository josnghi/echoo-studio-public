import { createHash } from 'node:crypto';
import { z } from 'zod';
import type { DirectorBlueprintSidecarV1 } from '../../contracts/src/director-blueprint';
import { MAX_SCRIPT_IMPORT_TEXT_BYTES } from '../../contracts/src/studio';
import { directorIntake, type DirectorIntakeOptions } from './director-intake-service';

/** Internal structural port: neither a concrete store import nor a transport contract. */
export interface DirectorSourcePersistencePort {
  readDirectorSourceBatches(contentId: string): {
    sources: Array<{
      content_id: string;
      script_id: string;
      script_revision: number;
      strategy: 'replace' | 'append';
      scene_order_offset: number;
      source_digest: string;
      source_text: string;
      byte_length: number;
      created_at: string;
    }>;
    audits: Array<{ operation: string; safe_payload_json: string }>;
    shots: Array<{
      shot_id: string;
      scene_order: number;
      shot_order: number | null;
      revision: number;
      archived_at: string | null;
    }>;
  };
}
type Snapshot = ReturnType<DirectorSourcePersistencePort['readDirectorSourceBatches']>;
type Source = Snapshot['sources'][number];
type BatchState = 'ready' | 'source_absent' | 'source_corrupt' | 'binding_inconsistent';
export type DirectorSourceShotState = 'current' | 'edited' | 'moved' | 'archived' | 'implicit';
export type DirectorSourceBatch = {
  scriptRevision: number | null;
  strategy: 'replace' | 'append' | null;
  sourceDigest: string | null;
  sceneOrderOffset: number | null;
  state: BatchState;
  sidecar: DirectorBlueprintSidecarV1 | null;
  specs: Array<{ shotSpecId: string; shotId: string | null; shotState: DirectorSourceShotState }>;
};
export type DirectorSourceReadResult = {
  state: BatchState;
  batches: DirectorSourceBatch[];
  unboundShotIds: string[];
};

const positive = z.number().int().min(1).max(Number.MAX_SAFE_INTEGER);
const auditSchema = z
  .object({
    schemaVersion: z.literal(1),
    revision: positive,
    strategy: z.enum(['replace', 'append']),
    sourceDigest: z.string().regex(/^[0-9a-f]{64}$/u),
    shotSpecs: z
      .array(
        z
          .object({
            shotId: z.string().regex(/^studio_shot_[0-9a-f]{32}$/u),
            sceneOrder: positive,
            sourceSceneOrder: positive,
            shotOrder: positive,
            shotSpecId: z.string(),
          })
          .strict(),
      )
      .min(1),
  })
  .strict();
type Audit = z.infer<typeof auditSchema>;
type History = { revision: number | null; audits: unknown[]; imports: number; source?: Source };
function parse(text: string): unknown {
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return null;
  }
}
function revision(value: unknown): number | undefined {
  if (value === null || typeof value !== 'object') return undefined;
  const result = positive.safeParse((value as Record<string, unknown>).revision);
  return result.success ? result.data : undefined;
}

/** Pure reconstruction over a coherent durable snapshot. No writes or hidden latest reads. */
export function directorSourceRead(input: {
  contentId: string;
  scriptId: string;
  scriptRevision: number;
  snapshot: Snapshot;
  intake: Omit<DirectorIntakeOptions, 'existingSceneCount'>;
}): DirectorSourceReadResult {
  const all: History[] = [];
  for (const event of input.snapshot.audits) {
    const payload = parse(event.safe_payload_json);
    if (event.operation === 'studio_script_import') {
      // The unchanged audit allowlist stores {} here today. The immediately following machine
      // provenance attests its revision. Never invent one for an unverified legacy import.
      all.push({ revision: revision(payload) ?? null, imports: 1, audits: [] });
    } else {
      let batch = all.at(-1);
      if (!batch) {
        batch = { revision: revision(payload) ?? null, imports: 0, audits: [] };
        all.push(batch);
      }
      batch.audits.push(payload);
      batch.revision = revision(payload) ?? batch.revision;
    }
  }
  for (const source of input.snapshot.sources) {
    const batch = all.find((entry) => entry.revision === source.script_revision);
    if (batch) batch.source = source;
    else all.push({ revision: source.script_revision, imports: 0, audits: [], source });
  }
  // A replace must be attested by the import provenance. Never let a tampered source strategy
  // hide an absent earlier batch. Unknown legacy batches stay visible after a known replace.
  let start = 0;
  for (const [index, batch] of all.entries()) {
    const audit = auditSchema.safeParse(batch.audits[0]);
    if (batch.audits.length === 1 && audit.success && audit.data.strategy === 'replace')
      start = index;
  }
  const effective = all.slice(start);
  const bound = new Set<string>();
  const shotById = new Map(input.snapshot.shots.map((shot) => [shot.shot_id, shot]));
  const batches = effective.map((batch): DirectorSourceBatch => {
    const parsed = auditSchema.safeParse(batch.audits[0]);
    const audit: Audit | undefined = parsed.success ? parsed.data : undefined;
    const source = batch.source;
    const result: DirectorSourceBatch = {
      scriptRevision: batch.revision,
      strategy: source?.strategy ?? audit?.strategy ?? null,
      sourceDigest: source?.source_digest ?? audit?.sourceDigest ?? null,
      sceneOrderOffset: source?.scene_order_offset ?? null,
      state: 'source_absent',
      sidecar: null,
      specs: [],
    };
    // Even an absent source may have authoritative audit bindings; do not relabel them unbound.
    if (audit) for (const entry of audit.shotSpecs) bound.add(entry.shotId);
    if (!source) return result;
    const fail = (state: BatchState) => {
      result.state = state;
      return result;
    };
    const bytes = Buffer.byteLength(source.source_text, 'utf8');
    const digest = createHash('sha256').update(source.source_text, 'utf8').digest('hex');
    if (
      bytes !== source.byte_length ||
      bytes < 1 ||
      bytes > MAX_SCRIPT_IMPORT_TEXT_BYTES ||
      digest !== source.source_digest ||
      (audit && digest !== audit.sourceDigest)
    )
      return fail('source_corrupt');
    if (
      !audit ||
      batch.audits.length !== 1 ||
      batch.imports !== 1 ||
      audit.revision !== source.script_revision ||
      source.script_revision > input.scriptRevision ||
      source.content_id !== input.contentId ||
      source.script_id !== input.scriptId ||
      source.strategy !== audit.strategy ||
      !Number.isSafeInteger(source.scene_order_offset) ||
      source.scene_order_offset < 0 ||
      source.scene_order_offset > 100 ||
      (source.strategy === 'replace' && source.scene_order_offset !== 0)
    )
      return fail('binding_inconsistent');
    try {
      result.sidecar = directorIntake(source.source_text, {
        ...input.intake,
        // The original pre-import count is irrelevant to IDs. For append it is the stored offset;
        // replace needs no existing scenes to rebuild its source-local sidecar.
        existingSceneCount: source.scene_order_offset,
      }).sidecar;
    } catch {
      return fail('source_corrupt');
    }
    const explicit = result.sidecar.scenes.flatMap((scene) =>
      scene.shots.filter((s) => !s.implicit),
    );
    if (audit.shotSpecs.length !== explicit.length) return fail('binding_inconsistent');
    const used = new Set<string>();
    for (const spec of explicit) {
      const entries = audit.shotSpecs.filter(
        (entry) =>
          entry.sourceSceneOrder === spec.sceneOrder &&
          entry.shotOrder === spec.shotOrder &&
          entry.shotSpecId === spec.shotSpecId,
      );
      const entry = entries[0];
      if (
        entries.length !== 1 ||
        !entry ||
        used.has(entry.shotId) ||
        entry.sceneOrder !== spec.sceneOrder + source.scene_order_offset
      )
        return fail('binding_inconsistent');
      used.add(entry.shotId);
      const shot = shotById.get(entry.shotId);
      if (!shot) return fail('binding_inconsistent');
      const shotState: DirectorSourceShotState =
        shot.archived_at !== null
          ? 'archived'
          : shot.scene_order !== entry.sceneOrder || shot.shot_order !== entry.shotOrder
            ? 'moved'
            : shot.revision !== 1
              ? 'edited'
              : 'current';
      result.specs.push({ shotSpecId: spec.shotSpecId, shotId: entry.shotId, shotState });
    }
    return fail('ready');
  });
  // The same durable shot cannot belong to two effective batches, even if each audit is locally valid.
  const owners = new Map<string, DirectorSourceBatch>();
  for (const batch of batches)
    for (const spec of batch.specs) {
      if (spec.shotId === null) continue;
      const previous = owners.get(spec.shotId);
      if (previous) {
        previous.state = 'binding_inconsistent';
        batch.state = 'binding_inconsistent';
      }
      owners.set(spec.shotId, batch);
    }
  // No import history (including pre-042 manually authored content) is explicitly absent.
  if (batches.length === 0)
    batches.push({
      scriptRevision: input.scriptRevision,
      strategy: null,
      sourceDigest: null,
      sceneOrderOffset: null,
      state: 'source_absent',
      sidecar: null,
      specs: [],
    });
  return {
    state: batches.find((batch) => batch.state !== 'ready')?.state ?? 'ready',
    batches,
    unboundShotIds: input.snapshot.shots
      .filter((shot) => !bound.has(shot.shot_id))
      .map((s) => s.shot_id),
  };
}
