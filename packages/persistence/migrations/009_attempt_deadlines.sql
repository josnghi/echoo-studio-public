-- Durable execution deadlines and attempt fencing (KI-076).
--
-- Until now nothing stopped work when a wall-clock deadline passed. The runtime could classify a
-- deterministic timeout *result*, but a worker that simply hung held its lease, blocked the queue,
-- and — once a real provider exists — could keep costing money while the control plane believed it
-- had already given up. A deadline that lives only in the worker is no deadline at all: the case
-- that most needs one is a hung worker, and that is exactly when a timer inside it never fires.
-- So the deadline is written here, on the durable row, and the control plane is what detects it.

-- When this attempt must be classified as expired, or NULL when no deadline applies.
--
-- NULL is honest absence, not a "not yet written" sentinel. It means exactly one of two things,
-- and both are the same fact — no attempt is running under a deadline:
--
--   * the attempt has been created but never claimed, so it has not started and cannot be late;
--   * the attempt predates this migration, so it never had a deadline.
--
-- Backfilling a timestamp onto historical rows would have been the alternative, and it would have
-- been a fabrication: those attempts genuinely ran without a deadline, and inventing one would
-- make the durable record claim something that never happened. The sweep therefore only ever
-- considers rows where this is set, which is precisely the set of attempts that actually have a
-- deadline to miss.
ALTER TABLE action_attempts
  ADD COLUMN deadline_at TEXT;

-- Whether this attempt may still accept a result from its worker.
--
-- `open` is a real state rather than a sentinel — the same shape as `side_effect_state`, whose
-- `not_started` is likewise a state the row genuinely occupies. Once the control plane classifies
-- an attempt out from under a worker that is still running, the attempt is fenced and every
-- subsequent write for it is refused with a stable code. A late completion must never revive a
-- dead attempt or overwrite the outcome the classification already recorded.
ALTER TABLE action_attempts
  ADD COLUMN fence_state TEXT NOT NULL DEFAULT 'open';

-- When the fence closed, or NULL while the attempt is still open. Same honest-absence rule as
-- `deadline_at`: an attempt that was never fenced has no fencing time, and zero or the empty
-- string would be inventing one.
ALTER TABLE action_attempts
  ADD COLUMN fenced_at TEXT;

-- The sweep looks for running attempts whose deadline has passed and whose fence is still open.
-- Without this it is a full scan of every attempt ever run on every poll.
CREATE INDEX idx_action_attempt_deadline
  ON action_attempts(deadline_at)
  WHERE deadline_at IS NOT NULL;
