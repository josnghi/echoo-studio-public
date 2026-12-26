import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it } from 'vitest';
import {
  auditUncertainBatchHistory,
  BATCH_UNCERTAIN_AUDIT_CUTOFF,
} from '../helpers/batch-uncertain-audit';

/**
 * The §1.4 history classification over synthetic shapes. Only the columns the audit reads exist,
 * so each case is exactly the evidence it names and nothing else.
 */
function database() {
  const db = new DatabaseSync(':memory:');
  db.exec(`
    CREATE TABLE jobs (id TEXT, state TEXT, created_at TEXT, execution_class TEXT);
    CREATE TABLE assets (id TEXT, job_id TEXT);
    CREATE TABLE provider_executions (id TEXT, job_id TEXT, state TEXT, created_at TEXT);
    CREATE TABLE request_ledger (job_id TEXT, state TEXT, result_ref TEXT, created_at TEXT);
    CREATE TABLE studio_workspace_generation_links (job_id TEXT, scene_order INTEGER);
    CREATE TABLE job_events (job_id TEXT, sequence INTEGER, event_type TEXT, safe_payload_json TEXT);
  `);
  return db;
}

type Shape = {
  id: string;
  state?: string;
  createdAt?: string;
  assets?: number;
  execution?: string | null;
  ledger?: string | null;
  resultRef?: string | null;
  diagnostics?: Array<{ failureKind: string; elementKey?: string }>;
};

function insert(db: DatabaseSync, shape: Shape) {
  const createdAt = shape.createdAt ?? '2026-10-01T00:00:00.000Z';
  db.prepare('INSERT INTO jobs VALUES (?, ?, ?, ?)').run(
    shape.id,
    shape.state ?? 'succeeded',
    createdAt,
    'live_google_flow',
  );
  for (let index = 0; index < (shape.assets ?? 0); index += 1)
    db.prepare('INSERT INTO assets VALUES (?, ?)').run(
      `asset_${shape.id}_${String(index)}`,
      shape.id,
    );
  if (shape.execution)
    db.prepare('INSERT INTO provider_executions VALUES (?, ?, ?, ?)').run(
      `exec_${shape.id}`,
      shape.id,
      shape.execution,
      createdAt,
    );
  if (shape.ledger)
    db.prepare('INSERT INTO request_ledger VALUES (?, ?, ?, ?)').run(
      shape.id,
      shape.ledger,
      shape.resultRef ?? null,
      createdAt,
    );
  db.prepare('INSERT INTO studio_workspace_generation_links VALUES (?, ?)').run(shape.id, 2);
  (shape.diagnostics ?? []).forEach((diagnostic, index) =>
    db
      .prepare('INSERT INTO job_events VALUES (?, ?, ?, ?)')
      .run(shape.id, index + 1, 'browser_operation_failed', JSON.stringify(diagnostic)),
  );
}

const UNPROVABLE =
  'flow.compose.result:outcome=uncertain:cohort=not_observed:expected=1:usable=0:failed=0:slots=0:attribution=window_unprovable:corroborated=1:rereads=0:percent=none:ms=30051';

describe('BATCH-UNCERTAIN-01 history audit (read-only, diagnostic)', () => {
  it('history_audit_does_not_flag_provider_result_only_legacy_success', () => {
    const db = database();
    // M04 (D-104): a provider result reference only, no execution row, no asset — by design. Placed
    // both before and after the cutoff, to show the date never makes it suspect.
    insert(db, {
      id: 'job_m04_before',
      createdAt: '2026-09-02T00:00:00.000Z',
      ledger: 'succeeded',
      resultRef: 'fe_id_a8fba0ee-4915-4631-9ece-ecf1655e2db2',
    });
    insert(db, {
      id: 'job_m04_after',
      createdAt: '2026-10-02T00:00:00.000Z',
      ledger: 'succeeded',
      resultRef: 'fe_id_d341e968-12e6-4334-bf3d-e6da032d035b',
    });
    const rows = auditUncertainBatchHistory(db);
    expect(rows.map((row) => [row.jobId, row.group])).toEqual([
      ['job_m04_before', 'legacy'],
      ['job_m04_after', 'legacy'],
    ]);
    expect(rows.every((row) => row.basis.startsWith('M04 (D-104)'))).toBe(true);
    expect(rows.some((row) => row.group === 'suspect')).toBe(false);
  });

  it('separates suspect, explicit, legacy and indeterminate shapes and ignores real successes', () => {
    const db = database();
    // (a) the old worker's shape after the cutoff: an uncertain ledger under a "succeeded" job.
    insert(db, { id: 'job_a_ledger', execution: 'completed', ledger: 'uncertain' });
    // (a) the same with a succeeded ledger but an unprovable key as the last diagnostic.
    insert(db, {
      id: 'job_a_key',
      execution: 'completed',
      ledger: 'succeeded',
      diagnostics: [{ failureKind: 'batch_partial', elementKey: UNPROVABLE }],
    });
    // (c) the same shape before the cutoff: explicit, not suspect.
    insert(db, {
      id: 'job_c_before',
      createdAt: '2026-09-21T00:00:00.000Z',
      execution: 'completed',
      ledger: 'uncertain',
      diagnostics: [
        {
          failureKind: 'batch_partial',
          elementKey:
            'flow.compose.result:outcome=uncertain:cohort=detached:expected=1:usable=0:failed=0:slots=1:corroborated=1:rereads=0:percent=24:ms=40502',
        },
      ],
    });
    // (c) an explicit uncertainty on a job that did not succeed.
    insert(db, {
      id: 'job_c_review',
      state: 'manual_review',
      execution: 'uncertain',
      ledger: 'uncertain',
      diagnostics: [{ failureKind: 'batch_partial', elementKey: UNPROVABLE }],
    });
    // (d) a zero-asset success with a definite ledger and no diagnostic: not enough to decide.
    insert(db, { id: 'job_d', execution: 'completed', ledger: 'succeeded' });
    // Not listed: a success with an asset, and a partial batch whose key is not uncertain.
    insert(db, { id: 'job_ok', execution: 'completed', ledger: 'succeeded', assets: 1 });
    insert(db, {
      id: 'job_partial_ok',
      execution: 'completed',
      ledger: 'succeeded',
      assets: 1,
      diagnostics: [
        { failureKind: 'batch_partial', elementKey: 'flow.compose.result:outcome=partial_success' },
      ],
    });

    const rows = auditUncertainBatchHistory(db);
    expect(Object.fromEntries(rows.map((row) => [row.jobId, row.group]))).toEqual({
      job_a_ledger: 'suspect',
      job_a_key: 'suspect',
      job_c_before: 'explicit',
      job_c_review: 'explicit',
      job_d: 'indeterminate',
    });
    expect(rows.find((row) => row.jobId === 'job_a_ledger')).toMatchObject({
      scene: 'scene 2',
      assetCount: 0,
      executionState: 'completed',
      ledgerState: 'uncertain',
    });
    expect(BATCH_UNCERTAIN_AUDIT_CUTOFF).toBe('2026-09-29T09:05:39.000Z');
  });

  it('only reads: the database is unchanged by an audit', () => {
    const db = database();
    insert(db, { id: 'job_a_ledger', execution: 'completed', ledger: 'uncertain' });
    const snapshot = () =>
      ['jobs', 'assets', 'provider_executions', 'request_ledger', 'job_events'].map((table) =>
        JSON.stringify(db.prepare(`SELECT * FROM ${table}`).all()),
      );
    const before = snapshot();
    const changes = () => (db.prepare('SELECT total_changes() AS n').get() as { n: number }).n;
    const changedBefore = changes();
    auditUncertainBatchHistory(db);
    expect(snapshot()).toEqual(before);
    expect(changes()).toBe(changedBefore);
  });
});
