import { createHash, randomUUID } from 'node:crypto';
import type { ChromeOwnership } from '../../contracts/src/chrome-ownership';
import {
  canonicalPreparationJson,
  PREPARATION_ALREADY_BOUND,
  PreparationError,
  type FrozenPreparationRequest,
  type PreparationRecord,
  type PreparedSnapshot,
  type ReferenceUploadIntent,
  type UploadReconciliation,
  type VerifiedReferenceReceipt,
} from '../../contracts/src/generation-preparation';
import {
  frozenPreparationRequestSchema,
  referenceUploadIntentSchema,
  preparedSnapshotSchema,
  verifiedReferenceReceiptSchema,
} from '../../contracts/src/index';

export const preparationDigest = (domain: string, value: unknown): string =>
  createHash('sha256')
    .update(`echoo:${domain}:v1\n${canonicalPreparationJson(value)}`, 'utf8')
    .digest('hex');

type SqlValue = string | number | bigint | Uint8Array | null;
export interface PreparationDatabase {
  exec(sql: string): void;
  prepare(sql: string): {
    get(...values: SqlValue[]): Record<string, unknown> | undefined;
    all(...values: SqlValue[]): Array<Record<string, unknown>>;
    run(...values: SqlValue[]): { changes: number | bigint };
  };
}

const TERMINAL = new Set(['refused', 'cancelled', 'expired', 'invalidated', 'reconciled_absent']);

/** Outcome of runtime recovery: rows terminalized now, and running rows left behind live fences. */
export type PreparationRecovery = { recovered: string[]; heldByActiveFence: string[] };

/**
 * The single writer of `generation_preparations` (migration 045). Control-plane only; no transport
 * receives it. Every write is a revision CAS inside `BEGIN IMMEDIATE`; SQL triggers are the second
 * layer over the same lifecycle/immutability rules.
 */
export class GenerationPreparationRepository {
  public constructor(
    private readonly db: PreparationDatabase,
    private readonly now: () => string,
  ) {}

  private transaction<T>(work: () => T): T {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const value = work();
      this.db.exec('COMMIT');
      return value;
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
  }

  public get(id: string): PreparationRecord | null {
    const row = this.db.prepare('SELECT * FROM generation_preparations WHERE id = ?').get(id);
    if (!row) return null;
    const parse = <T>(value: unknown): T => JSON.parse(String(value)) as T;
    return {
      id: String(row.id),
      recordKind: row.record_kind as PreparationRecord['recordKind'],
      clientRequestId: String(row.client_request_id),
      requestDigest: String(row.request_digest),
      projectId: String(row.project_id),
      runtimeInstanceId: String(row.runtime_instance_id),
      request: parse(row.request_json),
      state: row.state as PreparationRecord['state'],
      cancelRequested: row.cancel_requested === 1,
      claim:
        row.claim_epoch === null
          ? null
          : {
              resourceId: String(row.claim_resource_id),
              owner: String(row.claim_owner),
              epoch: Number(row.claim_epoch),
            },
      startedAt: row.started_at as string | null,
      finishedAt: row.finished_at as string | null,
      snapshot: row.snapshot_json === null ? null : parse(row.snapshot_json),
      snapshotDigest: row.snapshot_digest as string | null,
      expiresAt: row.expires_at as string | null,
      refusalCode: row.refusal_code as string | null,
      reconciliation: row.reconciliation_json === null ? null : parse(row.reconciliation_json),
      reconciledAt: row.reconciled_at as string | null,
      revision: Number(row.revision),
      createdAt: String(row.created_at),
      updatedAt: String(row.updated_at),
    };
  }

  public findClient(clientRequestId: string): PreparationRecord | null {
    const row = this.db
      .prepare('SELECT id FROM generation_preparations WHERE client_request_id = ?')
      .get(clientRequestId);
    return row ? this.get(String(row.id)) : null;
  }

  /** The usable receipt row for these bytes in this Flow project (same predicate as the 045 index). */
  public findUpload(
    projectId: string,
    providerProjectId: string,
    sha256: string,
  ): PreparationRecord | null {
    const row = this.db
      .prepare(
        `SELECT id FROM generation_preparations
          WHERE record_kind = 'reference_upload' AND project_id = ?
            AND json_extract(request_json, '$.providerProjectId') = ?
            AND json_extract(request_json, '$.source.sha256') = ?
            AND state = 'ready'
          ORDER BY created_at DESC, id DESC LIMIT 1`,
      )
      .get(projectId, providerProjectId, sha256);
    return row ? this.get(String(row.id)) : null;
  }

  public createGeneration(frozen: FrozenPreparationRequest): PreparationRecord {
    if (!frozenPreparationRequestSchema.safeParse(frozen).success)
      throw new PreparationError('PREPARATION_INPUT_INVALID');
    return this.create('generation', frozen.request.clientRequestId, frozen);
  }

  public createUpload(clientRequestId: string, input: ReferenceUploadIntent): PreparationRecord {
    if (!referenceUploadIntentSchema.safeParse(input).success)
      throw new PreparationError('REFERENCE_UPLOAD_INPUT_INVALID');
    return this.create('reference_upload', clientRequestId, input);
  }

  private create(
    kind: PreparationRecord['recordKind'],
    clientRequestId: string,
    input: FrozenPreparationRequest | ReferenceUploadIntent,
  ): PreparationRecord {
    return this.transaction(() => {
      const requestDigest = preparationDigest(
        kind === 'generation' ? 'preparation-request' : 'reference-upload-intent',
        input,
      );
      const previous = this.findClient(clientRequestId);
      if (previous) {
        if (previous.recordKind !== kind || previous.requestDigest !== requestDigest)
          throw new PreparationError('CLIENT_REQUEST_CONFLICT');
        return previous;
      }
      const target = 'request' in input ? input.request.target : null;
      const projectId = target?.projectId ?? (input as ReferenceUploadIntent).projectId;
      if (kind === 'reference_upload') {
        const upload = input as ReferenceUploadIntent;
        if (this.findUpload(projectId, upload.providerProjectId, upload.source.sha256))
          throw new PreparationError('REFERENCE_UPLOAD_ALREADY_RECORDED');
        // An earlier unknown/failed attempt never blocks a new explicit upload (production mode).
      }
      const id = `prep_${randomUUID().replaceAll('-', '')}`;
      const now = this.now();
      this.db
        .prepare(
          `INSERT INTO generation_preparations
             (id, record_kind, client_request_id, request_digest, project_id, content_id, script_id,
              scene_order, shot_id, runtime_instance_id, request_json, state, revision, created_at,
              updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'queued', 1, ?, ?)`,
        )
        .run(
          id,
          kind,
          clientRequestId,
          requestDigest,
          projectId,
          target?.contentId ?? null,
          target?.scriptId ?? null,
          target?.sceneOrder ?? null,
          target?.shot.kind === 'explicit' ? target.shot.shotId : null,
          input.runtimeInstanceId,
          canonicalPreparationJson(input),
          now,
          now,
        );
      return this.require(id);
    });
  }

  public require(id: string): PreparationRecord {
    const row = this.get(id);
    if (!row) throw new PreparationError('PREPARATION_NOT_FOUND');
    return row;
  }

  private fenceActive(token: ChromeOwnership, now: string): boolean {
    return Boolean(
      this.db
        .prepare(
          `SELECT 1 FROM chrome_attachment_owners
            WHERE resource_id = ? AND owner = ? AND epoch = ? AND expires_at > ?`,
        )
        .get(token.resourceId, token.owner, token.epoch, now),
    );
  }

  public assertFence(token: ChromeOwnership): void {
    if (!this.fenceActive(token, this.now()))
      throw new PreparationError('PREPARATION_CHROME_FENCE_LOST');
  }

  /**
   * queued → running under the exact live D-247 token. Refuses (BUSY, row stays queued) while any
   * paid lease or running preparation exists (production mode, PO 2026-11-12).
   */
  public claim(id: string, expectedRevision: number, token: ChromeOwnership): PreparationRecord {
    return this.transaction(() => {
      this.assertFence(token);
      const row = this.require(id);
      if (row.revision !== expectedRevision || row.state !== 'queued')
        throw new PreparationError('PREPARATION_REVISION_CONFLICT');
      const now = this.now();
      if (
        this.db
          .prepare(`SELECT 1 FROM generation_preparations WHERE state = 'running' LIMIT 1`)
          .get() ||
        this.db.prepare('SELECT 1 FROM worker_leases WHERE expires_at > ? LIMIT 1').get(now)
      )
        throw new PreparationError('PREPARATION_BUSY');
      this.db
        .prepare(
          `UPDATE generation_preparations SET state = 'running', claim_resource_id = ?, claim_owner = ?,
             claim_epoch = ?, started_at = ?, updated_at = ?, revision = revision + 1
           WHERE id = ? AND revision = ?`,
        )
        .run(token.resourceId, token.owner, token.epoch, now, now, id, expectedRevision);
      return this.require(id);
    });
  }

  /**
   * Records the upload intent and marks it running under the Prepare's own D-247 token, in one
   * transaction, before any byte reaches Flow. The user's Prepare click is the permission.
   */
  public beginUpload(
    clientRequestId: string,
    input: ReferenceUploadIntent,
    token: ChromeOwnership,
  ): PreparationRecord {
    const created = this.createUpload(clientRequestId, input);
    if (created.state !== 'queued') return created;
    return this.transaction(() => {
      this.assertFence(token);
      const now = this.now();
      this.db
        .prepare(
          `UPDATE generation_preparations SET state = 'running', claim_resource_id = ?, claim_owner = ?,
             claim_epoch = ?, started_at = ?, updated_at = ?, revision = revision + 1
           WHERE id = ? AND revision = ?`,
        )
        .run(token.resourceId, token.owner, token.epoch, now, now, created.id, created.revision);
      return this.require(created.id);
    });
  }

  /** The completed upload's receipt: the row becomes the usable receipt for these bytes. */
  public publishReceipt(
    id: string,
    revision: number,
    receipt: VerifiedReferenceReceipt,
  ): PreparationRecord {
    return this.publish(id, revision, receipt);
  }

  /** An upload whose outcome was not observed. It holds nothing; a later Prepare may upload again. */
  public markUploadUncertain(id: string, revision: number): PreparationRecord {
    return this.finish(id, revision, 'uncertain', 'REFERENCE_UPLOAD_UNCERTAIN');
  }

  /** A receipt whose Flow image can no longer be found: the next Prepare uploads again. */
  public invalidateReceipt(id: string): void {
    const row = this.get(id);
    if (row?.recordKind !== 'reference_upload' || row.state !== 'ready') return;
    this.finish(row.id, row.revision, 'invalidated', 'REFERENCE_RECEIPT_IMAGE_MISSING');
  }

  public finish(
    id: string,
    expectedRevision: number,
    state: 'refused' | 'cancelled' | 'expired' | 'invalidated' | 'uncertain',
    code: string,
  ): PreparationRecord {
    return this.transaction(() => this.finishRow(id, expectedRevision, state, code));
  }

  private finishRow(
    id: string,
    expectedRevision: number,
    state: 'refused' | 'cancelled' | 'expired' | 'invalidated' | 'uncertain',
    code: string,
  ): PreparationRecord {
    const row = this.require(id);
    if (row.revision !== expectedRevision)
      throw new PreparationError('PREPARATION_REVISION_CONFLICT');
    const now = this.now();
    this.db
      .prepare(
        `UPDATE generation_preparations SET state = ?, refusal_code = ?,
           finished_at = coalesce(finished_at, ?), updated_at = ?, revision = revision + 1
         WHERE id = ? AND revision = ?`,
      )
      .run(state, code, now, now, id, expectedRevision);
    return this.require(id);
  }

  /**
   * Studio Cancel. Queued/ready → cancelled; running → cooperative flag; a terminal row is returned
   * unchanged without a write. A row bound to a paid job is never cancelled here.
   */
  public cancel(id: string, expectedRevision: number): PreparationRecord {
    return this.transaction(() => {
      const row = this.require(id);
      if (row.recordKind !== 'generation') throw new PreparationError('PREPARATION_NOT_FOUND');
      if (TERMINAL.has(row.state)) return row;
      if (row.state === 'running' && row.cancelRequested) return row;
      if (row.revision !== expectedRevision)
        throw new PreparationError('PREPARATION_REVISION_CONFLICT');
      if (this.isBound(id)) throw new PreparationError(PREPARATION_ALREADY_BOUND);
      const now = this.now();
      if (row.state === 'running') {
        this.db
          .prepare(
            `UPDATE generation_preparations SET cancel_requested = 1, updated_at = ?,
               revision = revision + 1 WHERE id = ? AND revision = ?`,
          )
          .run(now, id, expectedRevision);
      } else {
        this.db
          .prepare(
            `UPDATE generation_preparations SET state = 'cancelled', refusal_code = 'PREPARATION_CANCELLED',
               finished_at = coalesce(finished_at, ?), updated_at = ?, revision = revision + 1
             WHERE id = ? AND revision = ?`,
          )
          .run(now, now, id, expectedRevision);
      }
      return this.require(id);
    });
  }

  /** Records that cleanup is unknown; the row stays running and keeps the admission barrier. */
  public cleanupUnconfirmed(id: string, expectedRevision: number): PreparationRecord {
    return this.transaction(() => {
      const row = this.require(id);
      if (row.revision !== expectedRevision || row.state !== 'running')
        throw new PreparationError('PREPARATION_REVISION_CONFLICT');
      if (row.refusalCode !== 'PREPARATION_CLEANUP_UNCONFIRMED')
        this.db
          .prepare(
            `UPDATE generation_preparations SET refusal_code = 'PREPARATION_CLEANUP_UNCONFIRMED',
               updated_at = ?, revision = revision + 1 WHERE id = ? AND revision = ?`,
          )
          .run(this.now(), id, expectedRevision);
      return this.require(id);
    });
  }

  public isBound(id: string): boolean {
    return Boolean(
      this.db
        .prepare('SELECT 1 FROM live_job_authorizations WHERE generation_preparation_id = ?')
        .get(id),
    );
  }

  public publish(
    id: string,
    expectedRevision: number,
    snapshot: PreparedSnapshot | VerifiedReferenceReceipt,
    reconciliation?: UploadReconciliation,
  ): PreparationRecord {
    return this.transaction(() => {
      const row = this.require(id);
      if (row.revision !== expectedRevision)
        throw new PreparationError('PREPARATION_REVISION_CONFLICT');
      const schema =
        row.recordKind === 'generation' ? preparedSnapshotSchema : verifiedReferenceReceiptSchema;
      if (!schema.safeParse(snapshot).success)
        throw new PreparationError('PREPARATION_SNAPSHOT_INVALID');
      const now = this.now();
      const expiresAt = 'expiresAt' in snapshot ? snapshot.expiresAt : null;
      if (row.recordKind === 'generation' && (!expiresAt || now >= expiresAt))
        throw new PreparationError('PREPARATION_EXPIRED');
      const hash = preparationDigest(
        row.recordKind === 'generation' ? 'prepared-generation' : 'reference-upload-receipt',
        snapshot,
      );
      this.db
        .prepare(
          `UPDATE generation_preparations SET state = 'ready', snapshot_version = 1, snapshot_json = ?,
             snapshot_digest = ?, expires_at = ?, finished_at = coalesce(finished_at, ?),
             refusal_code = NULL, reconciliation_json = ?, reconciled_at = ?, updated_at = ?,
             revision = revision + 1
           WHERE id = ? AND revision = ?`,
        )
        .run(
          canonicalPreparationJson(snapshot),
          hash,
          expiresAt,
          now,
          reconciliation ? canonicalPreparationJson(reconciliation) : null,
          reconciliation ? now : null,
          now,
          id,
          expectedRevision,
        );
      return this.require(id);
    });
  }

  public reconcileAbsent(
    id: string,
    expectedRevision: number,
    marker: UploadReconciliation,
  ): PreparationRecord {
    return this.transaction(() => {
      const row = this.require(id);
      if (row.revision !== expectedRevision)
        throw new PreparationError('PREPARATION_REVISION_CONFLICT');
      const now = this.now();
      this.db
        .prepare(
          `UPDATE generation_preparations SET state = 'reconciled_absent', reconciliation_json = ?,
             reconciled_at = ?, updated_at = ?, revision = revision + 1 WHERE id = ? AND revision = ?`,
        )
        .run(canonicalPreparationJson(marker), now, now, id, expectedRevision);
      return this.require(id);
    });
  }

  /**
   * Terminalizes rows of another (dead) runtime. Queued/ready rows are invalidated at once. A
   * running row keeps the admission barrier while its D-247 claim is still live — the old process
   * may still drive its own tab — and is resolved only once that fence has expired: a generation
   * row becomes `invalidated / PREPARATION_INTERRUPTED`, an upload that reached running becomes
   * `uncertain` (its effect may have happened). Nothing is retried, released or deleted.
   */
  public recoverRuntime(runtimeInstanceId: string): PreparationRecovery {
    return this.transaction(() => {
      const now = this.now();
      const recovered: string[] = [];
      const heldByActiveFence: string[] = [];
      const rows = this.db
        .prepare(
          `SELECT id FROM generation_preparations
            WHERE runtime_instance_id <> ? AND state IN ('queued', 'running', 'ready')
            ORDER BY created_at, id`,
        )
        .all(runtimeInstanceId);
      for (const value of rows) {
        const row = this.require(String(value.id));
        if (row.state === 'running') {
          if (row.claim && this.fenceActive(row.claim, now)) {
            heldByActiveFence.push(row.id);
            continue;
          }
          if (row.recordKind === 'reference_upload')
            this.finishRow(row.id, row.revision, 'uncertain', 'REFERENCE_UPLOAD_UNCERTAIN');
          else this.finishRow(row.id, row.revision, 'invalidated', 'PREPARATION_INTERRUPTED');
        } else if (row.recordKind === 'generation') {
          this.finishRow(row.id, row.revision, 'invalidated', 'PREPARATION_RUNTIME_CHANGED');
        } else if (row.state === 'queued') {
          // An upload intent that never started has no effect; it stops without holding uniqueness.
          this.finishRow(row.id, row.revision, 'invalidated', 'PREPARATION_RUNTIME_CHANGED');
        } else {
          // A ready receipt names an image that stays in Flow; it remains usable after a restart.
          continue;
        }
        recovered.push(row.id);
      }
      return { recovered, heldByActiveFence };
    });
  }
}
