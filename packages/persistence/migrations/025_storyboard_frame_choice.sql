-- M06-1f §2 and §3: which candidate of a batch is the one the next step consumes.
--
-- ## What was missing
--
-- `studio_storyboard_frames` already holds one asset per scene, which is exactly "the media this
-- scene uses". What it did not hold is **how that asset came to be there**. With a batch of one that
-- never mattered; with a batch of two or four it decides which of several paid results the next
-- generation consumes, and a record that cannot say whether a person chose it or the machine took
-- the last one is not a record of a decision.
--
-- The Product Owner's question is the one this answers: if he asks for four images, the product must
-- show four and let him pick one, and the pick must survive a restart.
--
-- ## The two columns
--
-- `chosen_by` distinguishes the only two ways a frame is set. `generation` means the generation
-- produced exactly one usable candidate, so there was nothing to choose and the machine recorded the
-- only answer. `person` means somebody looked at several and picked. A scene whose candidates exist
-- and whose frame row is absent is the third state, and it is the important one: it means a choice
-- is owed, and the next step refuses rather than guessing.
--
-- `job_id` says which generation the chosen asset came from. It is nullable because rows written
-- before this migration cannot know, and unknown is recorded as unknown rather than backfilled from
-- whatever job happens to own the asset now.
--
-- Both are added rather than rebuilt: `ALTER TABLE … ADD COLUMN` is a schema change, so it does not
-- fire the table's own triggers and rewrites no existing row.

ALTER TABLE studio_storyboard_frames ADD COLUMN chosen_by TEXT NOT NULL DEFAULT 'generation';
ALTER TABLE studio_storyboard_frames ADD COLUMN job_id TEXT REFERENCES jobs(id);
