-- M05: a batch job is candidate generation, and every candidate carries its own disposition.
--
-- ## What this changes
--
-- Until now a generation had provider *results*, and a result existed only when it succeeded. A
-- batch that returned one good output and one failure therefore had no way to say so: the run
-- either produced the number of results it asked for, or it produced nothing anybody could read.
-- That is not the surface. An x2 returning one output and one failure is ordinary — Flow refunds
-- the failed one — and an x4 requested in order to choose among candidates is a first-class use
-- case rather than an edge.
--
-- So the durable record now carries the disposition of **every** provider output attempt, and the
-- job-level outcome is derived from them rather than asserted beside them. `provider_results` is
-- unchanged and still holds exactly the outputs that succeeded; `provider_candidates` holds what
-- happened to each slot, including the slots that produced nothing.

CREATE TABLE provider_candidates (
  id TEXT PRIMARY KEY,
  job_id TEXT NOT NULL REFERENCES jobs(id),
  provider_execution_id TEXT NOT NULL REFERENCES provider_executions(id),

  -- The slot's position inside the provider's own batch, 1-based. Every later operation — reuse as
  -- a reference, edit, upscale — addresses a specific candidate by this ordinal, never "the latest
  -- output".
  candidate_ordinal INTEGER NOT NULL,

  disposition TEXT NOT NULL,

  -- Set exactly when the candidate completed. A failure has no media and therefore no identity.
  provider_result_id TEXT,

  -- Which page session the disposition was observed in. Zero is the session that clicked Create.
  --
  -- The rule below is the durable form of the page-session invariant: a **terminal** disposition —
  -- completed, failed, or refused — may only be recorded from the session that submitted, because a
  -- reload destroys the evidence of failure. When an output fails mid-generation the failure state
  -- is on the page; reload and it is gone, and you learn neither that it failed nor why. That is
  -- exactly why the failed siblings of both paid x2 runs were invisible. `uncertain` is the one
  -- disposition that may be written later, because it asserts nothing about what happened.
  page_session_ordinal INTEGER NOT NULL,

  observed_at TEXT NOT NULL,

  -- Counts, booleans and closed-vocabulary classifications. Never provider text, never a prompt.
  evidence_json TEXT NOT NULL,

  created_at TEXT NOT NULL,

  UNIQUE (provider_execution_id, candidate_ordinal),
  CHECK (candidate_ordinal BETWEEN 1 AND 4),
  CHECK (page_session_ordinal >= 0),
  CHECK (disposition IN ('completed', 'provider_failed', 'rejected_provider', 'uncertain')),
  CHECK ((disposition = 'completed') = (provider_result_id IS NOT NULL)),
  CHECK (disposition = 'uncertain' OR page_session_ordinal = 0)
);

CREATE INDEX idx_provider_candidates_job
  ON provider_candidates (job_id, candidate_ordinal, id);

-- A candidate belongs to the execution its job authorized, exactly as a result does (016).
CREATE TRIGGER provider_candidates_execution_job_match_insert
BEFORE INSERT ON provider_candidates
WHEN NOT EXISTS (
  SELECT 1 FROM provider_executions
  WHERE id = NEW.provider_execution_id AND job_id = NEW.job_id
)
BEGIN
  SELECT RAISE(ABORT, 'PROVIDER_CANDIDATE_EXECUTION_JOB_MISMATCH');
END;

-- A completed candidate names a result of the same execution, and only that.
CREATE TRIGGER provider_candidates_result_match_insert
BEFORE INSERT ON provider_candidates
WHEN NEW.provider_result_id IS NOT NULL AND NOT EXISTS (
  SELECT 1 FROM provider_results
  WHERE id = NEW.provider_result_id
    AND job_id = NEW.job_id
    AND provider_execution_id = NEW.provider_execution_id
)
BEGIN
  SELECT RAISE(ABORT, 'PROVIDER_CANDIDATE_RESULT_MISMATCH');
END;

CREATE TRIGGER provider_candidates_no_update
BEFORE UPDATE ON provider_candidates
BEGIN
  SELECT RAISE(ABORT, 'PROVIDER_CANDIDATES_APPEND_ONLY');
END;

CREATE TRIGGER provider_candidates_no_delete
BEFORE DELETE ON provider_candidates
BEGIN
  SELECT RAISE(ABORT, 'PROVIDER_CANDIDATES_APPEND_ONLY');
END;

-- ---------------------------------------------------------------------------------------------
-- Content uniqueness, at the boundary that does not consult the provider's presentation.
-- ---------------------------------------------------------------------------------------------
--
-- Two paid x2 runs each wrote one asset that was not their output, and both wrong assets were the
-- **same file** — byte-identical, already stored under another job. Every gate before acquisition
-- reasoned about what the surface was showing. This one reasons only about what arrived: an
-- acquired provider file whose SHA-256 already exists against a different job is a definite
-- misattribution, whatever the page said, and it is refused before it can become an asset.
--
-- Restricted to `live_provider` origin because synthetic fake assets are deterministic by design
-- and are expected to repeat across jobs.
CREATE TRIGGER assets_live_content_unique_across_jobs
BEFORE INSERT ON assets
WHEN NEW.origin = 'live_provider' AND EXISTS (
  SELECT 1 FROM assets
  WHERE sha256 = NEW.sha256 AND origin = 'live_provider' AND job_id <> NEW.job_id
)
BEGIN
  SELECT RAISE(ABORT, 'ACQUIRED_MEDIA_CONTENT_DUPLICATE');
END;

-- ---------------------------------------------------------------------------------------------
-- Corrections to an acquisition that is now known to be wrong.
-- ---------------------------------------------------------------------------------------------
--
-- D-107 discipline: the record is not repaired, it is corrected by appending. `job_a5b7dc01…` and
-- `job_526293ae…` both report `succeeded` while holding a file that belongs to neither, and they
-- stay exactly as they are — the rows are the evidence. A correction row invalidates the
-- *acquisition*, quarantining the asset out of the job's usable outputs while leaving the asset,
-- the result, the job and the bytes untouched.
CREATE TABLE acquisition_corrections (
  id TEXT PRIMARY KEY,
  job_id TEXT NOT NULL REFERENCES jobs(id),
  asset_id TEXT NOT NULL REFERENCES assets(id),
  provider_result_id TEXT REFERENCES provider_results(id),
  correction TEXT NOT NULL,
  reason TEXT NOT NULL,

  -- The numbers the decision was made on, as numbers: the frame that arrived against the frame the
  -- approved settings describe. Never content, never a page.
  evidence_json TEXT NOT NULL,

  recorded_by TEXT NOT NULL,
  recorded_at TEXT NOT NULL,

  UNIQUE (asset_id, correction),
  CHECK (correction IN ('acquisition_invalidated'))
);

CREATE INDEX idx_acquisition_corrections_job
  ON acquisition_corrections (job_id, recorded_at, id);

-- A correction describes an asset the job actually holds. Without this, a correction could
-- quarantine somebody else's output.
CREATE TRIGGER acquisition_corrections_asset_job_match_insert
BEFORE INSERT ON acquisition_corrections
WHEN NOT EXISTS (
  SELECT 1 FROM assets WHERE id = NEW.asset_id AND job_id = NEW.job_id
)
BEGIN
  SELECT RAISE(ABORT, 'ACQUISITION_CORRECTION_ASSET_JOB_MISMATCH');
END;

CREATE TRIGGER acquisition_corrections_no_update
BEFORE UPDATE ON acquisition_corrections
BEGIN
  SELECT RAISE(ABORT, 'ACQUISITION_CORRECTIONS_APPEND_ONLY');
END;

CREATE TRIGGER acquisition_corrections_no_delete
BEFORE DELETE ON acquisition_corrections
BEGIN
  SELECT RAISE(ABORT, 'ACQUISITION_CORRECTIONS_APPEND_ONLY');
END;
