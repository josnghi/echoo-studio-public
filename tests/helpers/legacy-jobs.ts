import { DatabaseSync } from 'node:sqlite';
import { randomUUID } from 'node:crypto';

/**
 * Writes a job the way a build **before** migration `014` wrote one.
 *
 * Every earlier migration added tables, so `SqliteStore.enqueue` kept working unchanged against an
 * older schema and the upgrade tests could simply call the application to produce a pre-existing
 * row. Migration `014` is the first to add columns to `jobs`, so today's `enqueue` can no longer
 * write into a database that predates it — which is correct, and is also the point: a build only
 * ever writes the schema it was built for.
 *
 * So the pre-existing row is written here, in the shape the old build produced: no
 * `execution_class`, no `origin`. That is a more faithful simulation than calling current code
 * against an old schema ever was, and it is what lets the upgrade tests assert what the backfill
 * actually does to a row nothing knew about.
 *
 * It lives under `tests/helpers` for the same reason the fixture lab does (D-075): it is an
 * instrument, not something the product ships, and this directory is outside the build and outside
 * the runtime boundary scan.
 */
export type LegacyJobIds = {
  jobId: string;
  runId: string;
  nodeRunId: string;
  actionAttemptId: string;
  workflowId: string;
  inputHash: string;
};

function legacyId(prefix: string): string {
  return `${prefix}_${randomUUID().replaceAll('-', '')}`;
}

/**
 * Seeds one `queued` job, its run, node run, action attempt, `prepared` checkpoint, and queued
 * event — the exact set `enqueue` has written since migration `001`.
 *
 * The database must not be open elsewhere: callers close the legacy store first, seed, then reopen
 * against the canonical migrations directory to exercise the upgrade.
 */
export function seedLegacyJob(
  databasePath: string,
  input: {
    projectId: string;
    now?: string;
    snapshot?: unknown;
    /** When set, a `request_ledger` row is seeded in that state alongside the job. */
    ledgerState?: 'in_flight' | 'succeeded' | 'failed' | 'uncertain';
  },
): LegacyJobIds {
  const now = input.now ?? '2026-08-21T00:00:00.000Z';
  const ids: LegacyJobIds = {
    jobId: legacyId('job'),
    runId: legacyId('run'),
    nodeRunId: legacyId('node'),
    actionAttemptId: legacyId('action'),
    workflowId: legacyId('workflow'),
    inputHash: 'legacyinputhash',
  };
  const snapshot = JSON.stringify(input.snapshot ?? { contractVersion: 1, legacy: true });
  const database = new DatabaseSync(databasePath);
  try {
    database.exec('PRAGMA foreign_keys = ON');
    database.exec('BEGIN IMMEDIATE');
    database
      .prepare(
        `INSERT INTO workflow_definitions (id, project_id, contract_version, input_hash, snapshot_json, plan_json, created_at)
         VALUES (?, ?, 1, ?, ?, ?, ?)`,
      )
      .run(
        ids.workflowId,
        input.projectId,
        ids.inputHash,
        snapshot,
        JSON.stringify({ orderedNodeIds: ['fake_artifact'] }),
        now,
      );
    // No `execution_class` and no `origin`: the columns did not exist when this row was written.
    database
      .prepare(
        `INSERT INTO jobs (id, project_id, workflow_id, state, input_hash, input_snapshot_json, cost_estimate_json, fake_scenario, created_at, updated_at)
         VALUES (?, ?, ?, 'queued', ?, ?, ?, 'success', ?, ?)`,
      )
      .run(
        ids.jobId,
        input.projectId,
        ids.workflowId,
        ids.inputHash,
        snapshot,
        JSON.stringify({
          kind: 'free',
          amount: 0,
          unit: 'fake_operation',
          confidence: 'exact',
          estimatedAt: now,
          source: 'echoo.fake.v1',
        }),
        now,
        now,
      );
    database
      .prepare(`INSERT INTO runs (id, job_id, attempt_number, state) VALUES (?, ?, 1, 'queued')`)
      .run(ids.runId, ids.jobId);
    database
      .prepare(`INSERT INTO node_runs (id, run_id, node_id, state) VALUES (?, ?, ?, 'queued')`)
      .run(ids.nodeRunId, ids.runId, 'fake_artifact');
    database
      .prepare(
        `INSERT INTO action_attempts (id, node_run_id, attempt_number, idempotency_key, state, created_at)
         VALUES (?, ?, 1, ?, 'queued', ?)`,
      )
      .run(ids.actionAttemptId, ids.nodeRunId, `req:${ids.jobId}:fake_artifact`, now);
    database
      .prepare(
        `INSERT INTO checkpoints (id, job_id, run_id, node_run_id, action_attempt_id, phase, data_json, created_at)
         VALUES (?, ?, ?, ?, ?, 'prepared', ?, ?)`,
      )
      .run(
        legacyId('checkpoint'),
        ids.jobId,
        ids.runId,
        ids.nodeRunId,
        ids.actionAttemptId,
        JSON.stringify({ inputHash: ids.inputHash }),
        now,
      );
    database
      .prepare(
        `INSERT INTO job_events (job_id, sequence, event_type, state, progress, correlation_id, safe_payload_json, created_at)
         VALUES (?, 1, 'job_queued', 'queued', 0, ?, '{}', ?)`,
      )
      .run(ids.jobId, 'corr_legacy_seed', now);
    if (input.ledgerState !== undefined) {
      // A ledger row written by the build of the day. Seeded here rather than by claiming the job
      // through the legacy store, because claiming now filters on a column that database has never
      // had — which is the correct behaviour of the new build and not something to work around.
      database
        .prepare(
          `INSERT INTO request_ledger (
             idempotency_key, job_id, scope, request_digest, state, result_ref,
             action_attempt_id, revision, created_at, updated_at
           ) VALUES (?, ?, 'fake_artifact', ?, ?, NULL, ?, 1, ?, ?)`,
        )
        .run(
          `req:${ids.jobId}:fake_artifact`,
          ids.jobId,
          ids.inputHash,
          input.ledgerState,
          ids.actionAttemptId,
          now,
          now,
        );
    }
    database.exec('COMMIT');
  } catch (error) {
    database.exec('ROLLBACK');
    throw error;
  } finally {
    database.close();
  }
  return ids;
}
