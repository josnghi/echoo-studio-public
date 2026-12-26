-- M06-1g §4: `chosen_by` is a closed vocabulary, so the database says so.
--
-- ## What 025 left open
--
-- `025` added `chosen_by TEXT NOT NULL DEFAULT 'generation'` with no `CHECK`, in a schema that
-- constrains closed vocabularies everywhere else — `CHECK (requirement_type IN (…))` sits in `022`,
-- three migrations back, on a neighbouring table. Two things followed from the absence:
--
--  * any string could be stored in a column whose entire purpose is to distinguish two cases; and
--  * an insert that omitted the column recorded `'generation'`, so a writer that forgot the field
--    recorded *"the machine chose"* rather than failing.
--
-- The second is the one that matters. Both of 025's leniencies resolve an unknown toward *the
-- machine decided*, and that is the direction that quietly loses a person's decision rather than
-- the direction that refuses. A column that records who decided something must not have a default,
-- because there is no such thing as a decision nobody made.
--
-- ## Why a rebuild rather than an ALTER
--
-- SQLite cannot add a `CHECK` to an existing column, and cannot drop a `DEFAULT`. The table is
-- rebuilt and renamed, which is the pattern `023` established here for exactly this reason. The
-- table carries no triggers, so unlike `023` there is nothing to drop and recreate around the swap.
--
-- `025` is **not** edited. It has been applied to the Product Owner's database and its recorded
-- content hash must keep matching its file (M06-1d, D-133).
--
-- ## What happens to existing rows
--
-- They are copied verbatim. Every row in this table was written by one of two call sites, both of
-- which pass a value of the TypeScript union, and rows predating 025 carry that migration's default
-- `'generation'` — which is correct for them, because nothing had chosen anything. A row that
-- somehow held a third value would fail the `CHECK` and roll this migration back whole, which is
-- the right outcome: a migration that rewrote a value it did not understand would be inventing a
-- decision, which is the defect this constraint exists to prevent.

CREATE TABLE studio_storyboard_frames_m06g (
  content_id TEXT NOT NULL,
  scene_order INTEGER NOT NULL,
  asset_id TEXT NOT NULL REFERENCES assets(id),
  provider_id TEXT NOT NULL,
  model TEXT NOT NULL,
  created_at TEXT NOT NULL,
  chosen_by TEXT NOT NULL,
  job_id TEXT REFERENCES jobs(id),
  PRIMARY KEY (content_id, scene_order),
  FOREIGN KEY (content_id, scene_order)
    REFERENCES studio_scene_creative_details(content_id, scene_order),
  CHECK (scene_order >= 1),
  CHECK (chosen_by IN ('generation', 'person'))
);

INSERT INTO studio_storyboard_frames_m06g (
  content_id, scene_order, asset_id, provider_id, model, created_at, chosen_by, job_id
)
SELECT content_id, scene_order, asset_id, provider_id, model, created_at, chosen_by, job_id
  FROM studio_storyboard_frames;

DROP TABLE studio_storyboard_frames;
ALTER TABLE studio_storyboard_frames_m06g RENAME TO studio_storyboard_frames;
