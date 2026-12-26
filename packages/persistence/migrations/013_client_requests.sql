-- Client request identity: at most one job per intention (KI-107).
--
-- Migration 010 gave the system a request ledger keyed on the logical external request, which stops
-- a *retry inside one job* from calling a provider twice. The layer in front of it was still
-- missing. A user double-clicks Enqueue, a network retransmits, a client reconnects and re-POSTs:
-- two jobs are created, so two idempotency keys exist, so the ledger sees two genuinely different
-- requests and permits both. It is right to permit both — at the level it looks, they are different
-- jobs. The duplicate has to be caught one layer up, where the two requests are still recognizably
-- one intention.
--
-- The two layers together:
--
--   client_request_id      -> at most one job                    (this table)
--   job_id + scope         -> at most one external request       (request_ledger, migration 010)

CREATE TABLE client_requests (
  -- Minted by the client, never derived from the payload. See `packages/contracts/src/client-request.ts`
  -- for why a payload hash is wrong in both directions: it would forbid a user from deliberately
  -- creating two identical jobs, and it would make "same identity, different payload" a state that
  -- cannot occur and therefore cannot be tested.
  client_request_id TEXT PRIMARY KEY,

  -- Which job-creation operation this identity named. Stored so one id reused across two different
  -- creation paths is a refusal rather than a silent replay of whichever arrived first.
  operation TEXT NOT NULL,

  -- What the client asked for, as identity and content hashes only: no field content ever lands
  -- here. Compared on every arrival of the same id. Deliberately **separate** from the id, exactly
  -- as `request_ledger.request_digest` is separate from `idempotency_key` — folding the digest into
  -- the identity would turn a changed payload into a quietly created second job, which is the
  -- silent duplicate this table exists to prevent.
  request_digest TEXT NOT NULL,

  -- The one job this intention produced. `NOT NULL` because a row is only written in the same
  -- transaction that creates the job: there is no state where an intention is recorded and its job
  -- is not, so there is no need for a sentinel meaning "not yet".
  job_id TEXT NOT NULL REFERENCES jobs(id),

  -- No `revision` and no `updated_at`. This is a record of something that happened, not a mutable
  -- entity: the triggers below make it append-only, so a revision column could only ever hold `1`,
  -- and an `updated_at` could only ever equal `created_at`. The same shape as
  -- `human_presence_proofs` and `approval_decisions`.
  created_at TEXT NOT NULL
);

-- One job per intention, from the other direction. Redundant with the primary key today and kept
-- anyway: it states the intended cardinality in the schema rather than leaving it to be inferred
-- from application code, and it is what would still hold if the lookup ever changed shape.
CREATE UNIQUE INDEX idx_client_requests_job ON client_requests(job_id);

-- Written once, in the transaction that creates the job, and never modified or removed afterwards.
--
-- Append-only in the strong sense, enforced by the database rather than by discipline, on the same
-- pattern as `human_presence_proofs` in migration 012. A row here is the answer to "did this
-- intention already produce a job?", and an answer that can be edited or deleted is a mechanism a
-- second charge can be laundered through.
CREATE TRIGGER client_requests_no_update
BEFORE UPDATE ON client_requests
BEGIN
  SELECT RAISE(ABORT, 'CLIENT_REQUESTS_APPEND_ONLY');
END;

CREATE TRIGGER client_requests_no_delete
BEFORE DELETE ON client_requests
BEGIN
  SELECT RAISE(ABORT, 'CLIENT_REQUESTS_APPEND_ONLY');
END;
