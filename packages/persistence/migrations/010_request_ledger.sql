-- The durable client-request ledger (KI-077).
--
-- `action_attempts.idempotency_key` existed from migration 001, but nothing ever consulted it. It
-- was a string recorded beside the work, not a ledger: no lookup happened before the work was done,
-- so a legitimate retry would submit the same logical request a second time. With a deterministic
-- fake adapter that is invisible. With a real provider it is the user paying twice for one video.
--
-- M03B stopped an attempt that may already have reached outside from being rerun automatically.
-- This table stops even a *legitimate* rerun from creating the external work a second time.

CREATE TABLE request_ledger (
  -- The logical external request. Derived deterministically from the job and the request scope,
  -- never from `attempt_number` and never randomly, so every attempt at the same work produces the
  -- same key. See `deriveIdempotencyKey` in `packages/contracts/src/idempotency.ts`.
  idempotency_key TEXT PRIMARY KEY,

  job_id TEXT NOT NULL REFERENCES jobs(id),

  -- Which external request within the job this is. Today one per node, so this is the workflow node
  -- id; it exists as its own column because a later milestone will make more than one external call
  -- per job, and at that point the key must stay stable per call rather than per job.
  scope TEXT NOT NULL,

  -- The content hash of the immutable compiled payload sent for this request.
  --
  -- Deliberately **separate from the key**, not folded into it. If the digest were part of the key,
  -- a changed payload would simply produce a different key and quietly become a second request —
  -- exactly the silent duplicate this table exists to prevent — and the "same key, different
  -- payload" invariant would be unrepresentable rather than enforced.
  request_digest TEXT NOT NULL,

  -- `in_flight` | `succeeded` | `failed` | `uncertain`. Every one is a state the row genuinely
  -- occupies, the same shape as `action_attempts.side_effect_state`, not a "not yet" placeholder.
  state TEXT NOT NULL DEFAULT 'in_flight',

  -- The recorded outcome, or NULL while there is not one yet. Honest absence rather than a
  -- sentinel: an in-flight request has no result, and `''` would be claiming it produced an empty
  -- one. A replay returns this rather than re-executing.
  result_ref TEXT,

  -- Which attempt currently owns this request. It moves when a safe recovery hands the request to a
  -- replacement attempt, so it records who is responsible now, not who was first.
  action_attempt_id TEXT NOT NULL REFERENCES action_attempts(id),

  revision INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

-- One logical request per job and scope. Redundant with the primary key while the key is derived
-- from exactly those two fields, and kept anyway: it is the constraint that stays true if the
-- derivation ever changes, and it makes the intended cardinality readable from the schema.
CREATE UNIQUE INDEX idx_request_ledger_scope ON request_ledger(job_id, scope);

-- Recovery and the human-review surface both look rows up by job.
CREATE INDEX idx_request_ledger_job ON request_ledger(job_id);
