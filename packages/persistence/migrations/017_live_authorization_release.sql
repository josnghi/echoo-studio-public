-- M05: releasing a live authorization whose durable record proves it never reached the provider.
--
-- ## What changed and why
--
-- Migration `014` made one approval authorize exactly one live job, for ever, by two unconditional
-- unique indexes. That rule was right about the danger and wrong about one case, and the wrong case
-- happened on the first paid attempt: surface preparation outran a thirty-second lease, another
-- supervisor recovered the **safe** `before_external` checkpoint, and the replacement attempt was
-- refused by the append-only reservation. The durable record for that job says, and still says,
-- zero provider executions, zero provider results, zero managed assets, no quote, and
-- `side_effect_state = 'not_started'` on every attempt. Nothing left the browser — and the person's
-- authorization was consumed anyway.
--
-- So the ceiling is now anchored at an **epoch** rather than at a bare identity. One approval
-- authorizes at most one live job per epoch, and the only thing that can advance an epoch is a
-- durable release row proving the previous job never reached the provider. With no release row the
-- behaviour is byte-identical to `014`: the same two unique indexes, over `(identity, 0)`.
--
-- Nothing here mutates or deletes the failed job. Release is a new row; the evidence stays.

-- ---------------------------------------------------------------------------------------------
-- The epoch on the authorization, and the ceiling rewritten over it.
-- ---------------------------------------------------------------------------------------------
--
-- Every authorization written before this migration is epoch `0`, and that is true rather than a
-- sentinel: no release existed, so none of them can be anything else. `ADD COLUMN` is a schema
-- change and therefore does not fire the table's append-only update trigger, and no existing row's
-- content is rewritten.
ALTER TABLE live_job_authorizations ADD COLUMN authorization_epoch INTEGER NOT NULL DEFAULT 0;

DROP INDEX idx_live_job_authorizations_approval;
DROP INDEX idx_live_job_authorizations_proof;

CREATE UNIQUE INDEX idx_live_job_authorizations_approval
  ON live_job_authorizations (approval_request_id, authorization_epoch);
CREATE UNIQUE INDEX idx_live_job_authorizations_proof
  ON live_job_authorizations (presence_proof_id, authorization_epoch);

-- An epoch above zero exists only because a release opened it. Without this, the new indexes would
-- be a weaker ceiling than `014`'s: any caller that supplied a nonzero epoch could spend an approval
-- again. With it, the only way to reach epoch N is a release row at epoch N for the same approval
-- and the same presence proof.
CREATE TRIGGER live_job_authorizations_epoch_requires_release
BEFORE INSERT ON live_job_authorizations
WHEN NEW.authorization_epoch <> 0 AND NOT EXISTS (
  SELECT 1 FROM live_authorization_releases
   WHERE approval_request_id = NEW.approval_request_id
     AND presence_proof_id = NEW.presence_proof_id
     AND release_epoch = NEW.authorization_epoch
)
BEGIN
  SELECT RAISE(ABORT, 'LIVE_AUTHORIZATION_EPOCH_UNRELEASED');
END;

-- ---------------------------------------------------------------------------------------------
-- The release record.
-- ---------------------------------------------------------------------------------------------
--
-- Append-only like every other authorization row, and audited by construction: it names what was
-- released, when, on which evidence, and by whose action.
CREATE TABLE live_authorization_releases (
  id TEXT PRIMARY KEY,

  -- The job whose authorization is being released. One release per job, ever: `UNIQUE` rather than
  -- merely indexed, so a second release of the same job cannot advance the epoch twice.
  released_job_id TEXT NOT NULL REFERENCES jobs(id) UNIQUE,

  approval_request_id TEXT NOT NULL REFERENCES approval_requests(id),
  presence_proof_id TEXT NOT NULL REFERENCES human_presence_proofs(id),

  -- The epoch this release opens. A later authorization for the same approval must carry exactly
  -- this value, so "spendable again" is a durable consequence of the release rather than a claim
  -- made by whichever code path happened to create the next job.
  release_epoch INTEGER NOT NULL,

  -- The counts the decision was made on, as counts. Never content, never a page, never a prompt.
  evidence_json TEXT NOT NULL,

  -- Whose action. The Studio principal, exactly as the live route establishes it.
  released_by TEXT NOT NULL,
  released_at TEXT NOT NULL,

  UNIQUE (approval_request_id, release_epoch),
  UNIQUE (presence_proof_id, release_epoch),
  CHECK (release_epoch >= 1)
);

-- The evidence rule, enforced where no future caller can forget it.
--
-- The application layer checks the same facts and returns typed codes, because a driver message is
-- not an answer a caller can branch on. This is the second layer, and it is the one that makes the
-- rule a property of the database: a release cannot be written for a job that has any provider
-- execution, any provider result, or any managed asset, whatever the caller believes.
CREATE TRIGGER live_authorization_releases_require_clean_evidence
BEFORE INSERT ON live_authorization_releases
WHEN EXISTS (SELECT 1 FROM provider_executions WHERE job_id = NEW.released_job_id)
  OR EXISTS (SELECT 1 FROM provider_results WHERE job_id = NEW.released_job_id)
  OR EXISTS (SELECT 1 FROM assets WHERE job_id = NEW.released_job_id)
BEGIN
  SELECT RAISE(ABORT, 'LIVE_RELEASE_PROVIDER_EVIDENCE_PRESENT');
END;

-- A release must describe the authorization it claims to release.
CREATE TRIGGER live_authorization_releases_match_authorization
BEFORE INSERT ON live_authorization_releases
WHEN NOT EXISTS (
  SELECT 1 FROM live_job_authorizations
   WHERE job_id = NEW.released_job_id
     AND approval_request_id = NEW.approval_request_id
     AND presence_proof_id = NEW.presence_proof_id
     AND authorization_epoch = NEW.release_epoch - 1
)
BEGIN
  SELECT RAISE(ABORT, 'LIVE_RELEASE_AUTHORIZATION_MISMATCH');
END;

CREATE TRIGGER live_authorization_releases_no_update
BEFORE UPDATE ON live_authorization_releases
BEGIN
  SELECT RAISE(ABORT, 'LIVE_AUTHORIZATION_RELEASES_APPEND_ONLY');
END;

CREATE TRIGGER live_authorization_releases_no_delete
BEFORE DELETE ON live_authorization_releases
BEGIN
  SELECT RAISE(ABORT, 'LIVE_AUTHORIZATION_RELEASES_APPEND_ONLY');
END;
