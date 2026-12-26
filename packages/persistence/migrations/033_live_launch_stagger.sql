-- LAUNCH-STAGGER-01 (D-193): additive spacing between live generations opening their tab.
ALTER TABLE system_settings ADD COLUMN live_launch_stagger_ms INTEGER NOT NULL DEFAULT 500
  CHECK (typeof(live_launch_stagger_ms) = 'integer' AND live_launch_stagger_ms BETWEEN 0 AND 10000);
