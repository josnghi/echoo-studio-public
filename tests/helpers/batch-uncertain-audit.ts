import type { DatabaseSync } from 'node:sqlite';
import { batchAttributionUnproven } from '../../apps/browser-worker/src/live-worker';

/**
 * BATCH-UNCERTAIN-01 §1.4: a read-only, diagnostic classification of live job history.
 *
 * It reads and never writes. Every group is a description of evidence, not a verdict: a zero-asset
 * success is only "suspect" when the record itself shows the shape the old worker produced for an
 * unprovable batch. Nothing here updates, deletes, reclassifies or retries anything.
 */

/** RESULT-INVENTORY-256A (`029abc6`): from here the session could return an uncertain batch. */
export const BATCH_UNCERTAIN_AUDIT_CUTOFF = '2026-09-29T09:05:39.000Z';

export type BatchAuditGroup = 'suspect' | 'legacy' | 'explicit' | 'indeterminate';

export type BatchAuditRow = {
  group: BatchAuditGroup;
  jobId: string;
  createdAt: string;
  state: string;
  scene: string | null;
  assetCount: number;
  executionState: string | null;
  ledgerState: string | null;
  diagnostic: string | null;
  /** Why the row is in its group, in a few words. */
  basis: string;
};

type JobFacts = {
  id: string;
  state: string;
  created_at: string;
  asset_count: number | bigint;
  execution_state: string | null;
  ledger_state: string | null;
  ledger_result_ref: string | null;
  scene_order: number | null;
};

/** An uncertainty the session itself recorded on the batch's own diagnostic. */
function explicitUncertainty(key: string): boolean {
  return key.split(':').includes('outcome=uncertain') || batchAttributionUnproven(key);
}

export function auditUncertainBatchHistory(db: DatabaseSync): BatchAuditRow[] {
  const jobs = db
    .prepare(
      `SELECT j.id, j.state, j.created_at,
              (SELECT COUNT(*) FROM assets a WHERE a.job_id = j.id) AS asset_count,
              (SELECT e.state FROM provider_executions e WHERE e.job_id = j.id
                ORDER BY e.created_at DESC, e.id DESC LIMIT 1) AS execution_state,
              (SELECT r.state FROM request_ledger r WHERE r.job_id = j.id
                ORDER BY r.created_at DESC LIMIT 1) AS ledger_state,
              (SELECT r.result_ref FROM request_ledger r WHERE r.job_id = j.id
                ORDER BY r.created_at DESC LIMIT 1) AS ledger_result_ref,
              (SELECT l.scene_order FROM studio_workspace_generation_links l
                WHERE l.job_id = j.id LIMIT 1) AS scene_order
         FROM jobs j
        WHERE j.execution_class = 'live_google_flow'
        ORDER BY j.created_at, j.id`,
    )
    .all() as JobFacts[];
  const diagnosticsFor = db.prepare(
    `SELECT safe_payload_json FROM job_events
      WHERE job_id = ? AND event_type = 'browser_operation_failed'
      ORDER BY sequence`,
  );
  const rows: BatchAuditRow[] = [];
  for (const job of jobs) {
    const diagnostics = (diagnosticsFor.all(job.id) as Array<{ safe_payload_json: string }>).map(
      (row) => JSON.parse(row.safe_payload_json) as { failureKind?: string; elementKey?: string },
    );
    const last = diagnostics.at(-1);
    const lastKey =
      last?.failureKind === 'batch_partial' && typeof last.elementKey === 'string'
        ? last.elementKey
        : null;
    const explicit = diagnostics.find(
      (diagnostic) =>
        diagnostic.failureKind === 'batch_partial' &&
        typeof diagnostic.elementKey === 'string' &&
        explicitUncertainty(diagnostic.elementKey),
    );
    const zeroAssetSuccess = job.state === 'succeeded' && Number(job.asset_count) === 0;
    const base = {
      jobId: job.id,
      createdAt: job.created_at,
      state: job.state,
      scene: job.scene_order === null ? null : `scene ${String(job.scene_order)}`,
      assetCount: Number(job.asset_count),
      executionState: job.execution_state,
      ledgerState: job.ledger_state,
    };
    const describe = (diagnostic: typeof last) =>
      diagnostic
        ? `${diagnostic.failureKind ?? '?'}:${diagnostic.elementKey ?? diagnostic.failureKind ?? ''}`
        : null;

    if (
      zeroAssetSuccess &&
      job.created_at >= BATCH_UNCERTAIN_AUDIT_CUTOFF &&
      job.execution_state === 'completed' &&
      (job.ledger_state !== 'succeeded' || (lastKey !== null && batchAttributionUnproven(lastKey)))
    ) {
      rows.push({
        ...base,
        group: 'suspect',
        diagnostic: describe(last),
        basis:
          job.ledger_state !== 'succeeded'
            ? 'succeeded with no asset while its request ledger is not succeeded'
            : 'succeeded with no asset after an unprovable or uncorroborated batch key',
      });
      continue;
    }
    if (explicit) {
      rows.push({
        ...base,
        group: 'explicit',
        diagnostic: describe(explicit),
        basis: 'the session recorded an uncertain or unattributable batch',
      });
      continue;
    }
    if (
      zeroAssetSuccess &&
      job.execution_state === null &&
      job.ledger_state === 'succeeded' &&
      job.ledger_result_ref !== null
    ) {
      rows.push({
        ...base,
        group: 'legacy',
        diagnostic: describe(last),
        basis: 'M04 (D-104): a provider result reference only; managed capture began in M05',
      });
      continue;
    }
    if (zeroAssetSuccess) {
      rows.push({
        ...base,
        group: 'indeterminate',
        diagnostic: describe(last),
        basis: 'a zero-asset success that no rule above explains',
      });
    }
  }
  return rows;
}
