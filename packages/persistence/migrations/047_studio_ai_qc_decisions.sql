CREATE TABLE studio_ai_qc_decisions (
  id TEXT PRIMARY KEY,
  take_digest TEXT NOT NULL CHECK(length(take_digest) = 64),
  evaluation_id TEXT NOT NULL,
  verdict TEXT NOT NULL CHECK(verdict IN ('Đạt', 'Loại')),
  decided_at TEXT NOT NULL
) STRICT;
CREATE INDEX studio_ai_qc_decisions_take ON studio_ai_qc_decisions(take_digest, decided_at DESC);
