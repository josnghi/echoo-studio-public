-- Records which capability registry produced a preflight report's capabilities and credit
-- estimate. Without it, changing the estimate formula makes every historical report
-- unexplainable: nobody can tell which rules produced the number. An estimate that cannot be
-- traced to its rules is not usable evidence in an argument about a charge.
--
-- Existing rows get 1, which is the version that actually produced them — the registry has only
-- ever been at version 1 — so this is a recorded fact, not a backfilled guess.
ALTER TABLE preflight_reports
  ADD COLUMN capability_registry_version INTEGER NOT NULL DEFAULT 1;

-- Opt-in burned-in subtitles. This is the input that makes a capability the deterministic fake
-- runtime cannot perform actually reachable, so the fake-mode gate is a rule that runs rather than
-- one that only exists on paper.
ALTER TABLE koc_scripts
  ADD COLUMN burn_subtitles INTEGER NOT NULL DEFAULT 0;
