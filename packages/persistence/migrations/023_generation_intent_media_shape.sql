-- M06-1c §1c: a generation intent carries only the settings its media type actually has.
--
-- ## What was wrong
--
-- `015` gave `generation_intents` a `resolution` and a `duration`, both `NOT NULL`, for every row.
-- Google Flow's Image composer exposes neither control — M04 recorded its settings chip as model,
-- aspect and batch and nothing else — so every image intent had to write something into two columns
-- that did not apply to it. What it wrote was a placeholder string belonging to neither value set.
-- That string then reached the composer readback, which compared it against a signature the provider
-- can never render, and the confirmation panel, which showed it to the person about to spend money.
--
-- ## What this changes
--
-- The two columns become nullable and a `CHECK` makes the media type decide which rows may fill
-- them: a video row has both, an image row has neither. That is the same discriminated union the
-- `GenerationSettings` type and `generationSettingsSchema` now state, expressed where no future
-- caller can bypass it — a store method that forgot the rule would be refused by the database.
--
-- NULL here means "this kind of request has no such value", not "not yet written". It is the same
-- distinction `studio_content_formats` already makes for an image content item, and it is why the
-- rule is a `CHECK` rather than a convention: a NULL that meant "unwritten" would be exactly the
-- sentinel this migration exists to remove.
--
-- Existing rows are carried over unchanged except that an image row's two invented values become
-- NULL. Their `intent_digest` is **not** recomputed: a digest is a statement about what was hashed
-- at the time, and rewriting one would make a historical record describe a request that was never
-- made. Every video row keeps both values and hashes identically, because the canonical serializer's
-- video branch still emits the same keys in the same order.
--
-- The append-only triggers are dropped and recreated around the table swap. `DROP TABLE` does not
-- fire a `BEFORE DELETE` trigger in SQLite, and the rows are copied before the drop, so no row is
-- lost and no trigger is weakened: the replacement carries the same two triggers.

CREATE TABLE generation_intents_m06c (
  job_id TEXT PRIMARY KEY REFERENCES jobs(id),
  contract_version INTEGER NOT NULL,
  intent_digest TEXT NOT NULL,
  prompt TEXT NOT NULL,
  media_type TEXT NOT NULL,
  model TEXT NOT NULL,
  aspect_ratio TEXT NOT NULL,
  resolution TEXT,
  duration TEXT,
  batch_count INTEGER NOT NULL,
  references_json TEXT NOT NULL,
  output_delivery TEXT NOT NULL,
  authorized_credit_budget INTEGER NOT NULL,
  created_at TEXT NOT NULL,
  CHECK (authorized_credit_budget >= 0),
  CHECK (batch_count BETWEEN 1 AND 4),
  CHECK (media_type IN ('image', 'video')),
  CHECK (
    (media_type = 'video' AND resolution IS NOT NULL AND duration IS NOT NULL)
    OR (media_type = 'image' AND resolution IS NULL AND duration IS NULL)
  )
);

INSERT INTO generation_intents_m06c (
  job_id, contract_version, intent_digest, prompt, media_type, model, aspect_ratio,
  resolution, duration, batch_count, references_json, output_delivery,
  authorized_credit_budget, created_at
)
SELECT job_id, contract_version, intent_digest, prompt, media_type, model, aspect_ratio,
       CASE WHEN media_type = 'video' THEN resolution END,
       CASE WHEN media_type = 'video' THEN duration END,
       batch_count, references_json, output_delivery, authorized_credit_budget, created_at
  FROM generation_intents;

DROP TRIGGER generation_intents_no_update;
DROP TRIGGER generation_intents_no_delete;
DROP TABLE generation_intents;
ALTER TABLE generation_intents_m06c RENAME TO generation_intents;

CREATE TRIGGER generation_intents_no_update
BEFORE UPDATE ON generation_intents
BEGIN
  SELECT RAISE(ABORT, 'GENERATION_INTENT_IMMUTABLE');
END;

CREATE TRIGGER generation_intents_no_delete
BEFORE DELETE ON generation_intents
BEGIN
  SELECT RAISE(ABORT, 'GENERATION_INTENT_IMMUTABLE');
END;
