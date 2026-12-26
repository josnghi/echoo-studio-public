-- The versioned locator registry and its regression evidence (SYSTEM_ARCHITECTURE §23.2).
--
-- M03D's browser worker knew exactly one way to find an element. When a provider changed its
-- interface the worker died and nobody learned why. This table is the durable half of the fix: what
-- each interaction target looks like, at which version, and which version is currently trusted.
--
-- It is a table rather than a constant in code for two reasons. A locator has to be revisable
-- without a release, because a provider redesign does not wait for one; and a revision has to carry
-- evidence, which a constant cannot. The second reason is the load-bearing one — see the promotion
-- rule below.

CREATE TABLE locator_registry (
  id TEXT PRIMARY KEY,

  -- Which surface of which provider. `provider` is the adapter's own name for the service, not a
  -- hostname or a URL: those are resource bindings that change with deployment and would make the
  -- registry describe a location instead of a thing (§23.2).
  provider TEXT NOT NULL,
  surface TEXT NOT NULL,

  -- The adapter's stable name for the interaction target, such as `compose.submit`. It is what the
  -- code asks for, so it never changes when the page does — which is the point of having it.
  target_key TEXT NOT NULL,

  -- Which rung of the ladder this row supplies: `exact`, `semantic`, `fingerprint`, or
  -- `bounded_fallback`. One target has one row per rung per version.
  rung TEXT NOT NULL,

  -- The rung's payload: a selector for `exact`, a canonical JSON descriptor for the others.
  value TEXT NOT NULL,

  -- The deterministic fingerprint this row was captured with, from `buildPageFingerprint`.
  fingerprint TEXT NOT NULL,

  -- Versions are per target and monotonic. A new version is a *candidate* until it is promoted;
  -- creating one is deliberately unprivileged, because proposing is safe and only promoting is not.
  version INTEGER NOT NULL,

  -- Exactly one row per target may carry 1. Enforced by the partial unique index below rather than
  -- by the code that sets it: this is the invariant that stops a bad locator becoming the trusted
  -- one, so it is enforced where no future code path can forget it.
  is_last_known_good INTEGER NOT NULL DEFAULT 0,

  -- When the promotion happened, or NULL for a candidate that has never been promoted. Honest
  -- absence, as with `action_attempts.deadline_at`: a candidate has no promotion time, and zero or
  -- the empty string would be inventing one.
  promoted_at TEXT,

  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE UNIQUE INDEX idx_locator_registry_version
  ON locator_registry(provider, surface, target_key, rung, version);

-- At most one last-known-good per target. Two would mean the ladder had two answers to "what is
-- currently trusted", and whichever the query happened to return first would decide what gets
-- clicked. The database refuses the state rather than the application promising to avoid it.
CREATE UNIQUE INDEX idx_locator_registry_lkg
  ON locator_registry(provider, surface, target_key)
  WHERE is_last_known_good = 1;

CREATE INDEX idx_locator_registry_target
  ON locator_registry(provider, surface, target_key);

-- What a fixture regression actually observed for one candidate version.
--
-- Rows here are the only evidence promotion accepts. They are written from an *observation* — which
-- element the resolution chose, or none — and the verdict is derived by comparing that against the
-- target the fixture declares. A caller cannot report that its candidate passed; it can only report
-- what happened, and be judged.
--
-- That distinction is the reason this table exists separately from the registry. A later
-- agent-assisted repair process (§23.3) will be able to write candidates and run regressions, and
-- must still be unable to make anything live. Evidence it cannot forge is what makes that true.
CREATE TABLE locator_regression_runs (
  id TEXT PRIMARY KEY,
  provider TEXT NOT NULL,
  surface TEXT NOT NULL,
  target_key TEXT NOT NULL,

  -- The exact candidate version this run exercised. Promotion looks for evidence bound to the
  -- version being promoted, so evidence for an earlier candidate cannot carry a later one.
  candidate_version INTEGER NOT NULL,

  -- Which fixture variant it ran against, so the evidence names the world it was gathered in.
  fixture_key TEXT NOT NULL,

  -- `positive` or `negative`. Both are required for promotion: a positive control alone is passed
  -- by a locator loose enough to match anything.
  control_kind TEXT NOT NULL,

  -- `selected_intended`, `rejected_wrong`, or `failed`. Derived by `judgeRegressionRun`.
  outcome TEXT NOT NULL,

  created_at TEXT NOT NULL
);

CREATE INDEX idx_locator_regression_candidate
  ON locator_regression_runs(provider, surface, target_key, candidate_version);

-- Every step down the ladder, and every stop below the confidence threshold.
--
-- A fallback that works silently is a system degrading where nobody is looking: the exact locator
-- broke, the semantic one saved it, and the discovery comes when the last rung breaks too. These
-- rows make interface drift visible while it is still cheap.
--
-- The columns are deliberately narrow. `rung`, `reason`, and a confidence number describe what the
-- resolution did; nothing here records what the page said, because that is session content and this
-- table would be the easiest place to leak it.
CREATE TABLE locator_resolution_events (
  id TEXT PRIMARY KEY,
  job_id TEXT REFERENCES jobs(id),
  provider TEXT NOT NULL,
  surface TEXT NOT NULL,
  target_key TEXT NOT NULL,

  -- The rung that produced the outcome: which one resolved, or which one was the last to be tried.
  rung TEXT NOT NULL,

  -- `fallback_used` when a rung below the first resolved, `resolution_stopped` when none did.
  event_kind TEXT NOT NULL,

  -- The refusal code when stopping, or the empty string when a rung resolved. Empty is a real
  -- value here — a successful resolution has no refusal reason — rather than a missing one.
  reason TEXT NOT NULL DEFAULT '',

  -- Best confidence reached, scaled to an integer per mille so the durable value is exact.
  confidence_per_mille INTEGER NOT NULL DEFAULT 0,

  locator_version INTEGER NOT NULL,
  created_at TEXT NOT NULL
);

CREATE INDEX idx_locator_resolution_target
  ON locator_resolution_events(provider, surface, target_key, created_at);
