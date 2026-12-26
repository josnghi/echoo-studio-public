-- Human-presence proof and `uncertain` reconciliation (KI-104, KI-105; D-080, D-081, D-082).
--
-- Two halves of one boundary. Before an action, a Studio session is no longer sufficient to approve
-- a consequential one: the approval must additionally spend evidence issued over a channel the
-- browser does not control. After an action, an `uncertain` ledger row finally has a place where a
-- person can record what they found when they checked it against the provider — a place, not an
-- automatic path, because D-073 remains exactly as it was.

-- The evidence itself. Written once, never modified, never deleted.
--
-- There is deliberately no `consumed_at` column here. Single use is recorded in a second table, so
-- this one can be append-only in the strong sense the triggers below enforce: a proof row is a
-- statement about what was issued, and a statement about the past does not change.
CREATE TABLE human_presence_proofs (
  id TEXT PRIMARY KEY,

  -- 'approval_decision' | 'ledger_reconciliation'. Evidence minted for one kind of decision can
  -- never be spent on the other, and that is checked against this column.
  purpose TEXT NOT NULL,

  -- What the proof is about: an approval request id, or a `request_ledger.idempotency_key`. It is
  -- not a foreign key because the two purposes point at two different tables, and a column that
  -- could reference either references neither.
  subject_id TEXT NOT NULL,

  -- The revision of that subject at the moment the proof was minted.
  subject_revision INTEGER NOT NULL,

  -- The exact decision the person was answering: 'approve' | 'reject' for an approval,
  -- 'effect_occurred' | 'effect_did_not_occur' for a reconciliation. Binding it means evidence
  -- produced to approve something cannot be turned around and used to reject it.
  decision TEXT NOT NULL,

  -- The digest of the consequential content as it stood when the proof was minted. Recomputed at
  -- the moment the proof is spent; a difference voids the proof. This is what makes an approval a
  -- decision about *this* content rather than about a row id.
  snapshot_digest TEXT NOT NULL,

  -- SHA-256 of the proof id and the out-of-band code. The code itself is never stored anywhere and
  -- never crosses the loopback transport: it exists in the issuance channel and in the person's
  -- hands, and nowhere else.
  code_hash TEXT NOT NULL,

  -- Single-use randomness, so two proofs for identical content are still distinct records.
  nonce TEXT NOT NULL,

  issued_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,

  -- The label of the channel the code was delivered over. A label, never a location: no column here
  -- may describe a filesystem path.
  channel TEXT NOT NULL,

  created_at TEXT NOT NULL
);

CREATE INDEX idx_human_presence_proofs_subject
  ON human_presence_proofs (purpose, subject_id, issued_at DESC);

CREATE TRIGGER human_presence_proofs_no_update
BEFORE UPDATE ON human_presence_proofs
BEGIN
  SELECT RAISE(ABORT, 'HUMAN_PRESENCE_PROOFS_APPEND_ONLY');
END;

CREATE TRIGGER human_presence_proofs_no_delete
BEFORE DELETE ON human_presence_proofs
BEGIN
  SELECT RAISE(ABORT, 'HUMAN_PRESENCE_PROOFS_APPEND_ONLY');
END;

-- Single use, enforced by the database rather than by a read-then-write in application code.
--
-- `proof_id` is the primary key, so a second consumption cannot be inserted at all. The row is
-- written inside the same transaction as the decision it authorized, so a decision that commits
-- always burned its proof, and a proof that was burned always produced a decision.
CREATE TABLE human_presence_proof_consumptions (
  proof_id TEXT PRIMARY KEY REFERENCES human_presence_proofs(id),
  purpose TEXT NOT NULL,
  subject_id TEXT NOT NULL,
  consumed_at TEXT NOT NULL
);

CREATE TRIGGER human_presence_proof_consumptions_no_update
BEFORE UPDATE ON human_presence_proof_consumptions
BEGIN
  SELECT RAISE(ABORT, 'HUMAN_PRESENCE_CONSUMPTIONS_APPEND_ONLY');
END;

CREATE TRIGGER human_presence_proof_consumptions_no_delete
BEFORE DELETE ON human_presence_proof_consumptions
BEGIN
  SELECT RAISE(ABORT, 'HUMAN_PRESENCE_CONSUMPTIONS_APPEND_ONLY');
END;

-- What a person concluded about an `uncertain` ledger row, and the evidence they relied on.
--
-- Append-only for the same reason `approval_decisions` is (D-063): this is the record of a human
-- judgement about whether the user was charged, and it is the one record that must never be quietly
-- rewritten. `from_state` is stored explicitly so the row remembers that it *was* `uncertain` even
-- after `request_ledger.state` has moved on — closing a row must never erase the provenance that
-- made it worth closing.
CREATE TABLE ledger_reconciliations (
  id TEXT PRIMARY KEY,
  idempotency_key TEXT NOT NULL REFERENCES request_ledger(idempotency_key),
  sequence INTEGER NOT NULL,
  from_state TEXT NOT NULL,

  -- 'effect_occurred' | 'effect_did_not_occur'. There is deliberately no value meaning "still
  -- unknown": a row nobody could settle stays `uncertain`, which is what recording nothing means.
  observed_outcome TEXT NOT NULL,

  resulting_state TEXT NOT NULL,
  reconciled_by TEXT NOT NULL,

  -- Explanatory text for a person to read later. It never enters a digest, an idempotency key, a
  -- replay decision, or any automated state transition, and it never reaches an audit row.
  note TEXT NOT NULL DEFAULT '',

  presence_proof_id TEXT NOT NULL REFERENCES human_presence_proofs(id),
  reconciled_at TEXT NOT NULL,
  UNIQUE (idempotency_key, sequence)
);

CREATE INDEX idx_ledger_reconciliations_key
  ON ledger_reconciliations (idempotency_key, sequence);

CREATE TRIGGER ledger_reconciliations_no_update
BEFORE UPDATE ON ledger_reconciliations
BEGIN
  SELECT RAISE(ABORT, 'LEDGER_RECONCILIATIONS_APPEND_ONLY');
END;

CREATE TRIGGER ledger_reconciliations_no_delete
BEFORE DELETE ON ledger_reconciliations
BEGIN
  SELECT RAISE(ABORT, 'LEDGER_RECONCILIATIONS_APPEND_ONLY');
END;

-- Which recorded conclusion closed this row, or NULL while none has.
--
-- Honest absence rather than a sentinel, exactly like `request_ledger.result_ref`: a row nobody has
-- reconciled has no reconciliation, and `''` would be claiming an empty one. The append-only row it
-- points at is the authoritative record; this column exists so the ledger row and the conclusion
-- that closed it cannot drift apart, and it is written in the same transaction as the state change.
ALTER TABLE request_ledger ADD COLUMN reconciliation_id TEXT REFERENCES ledger_reconciliations(id);
