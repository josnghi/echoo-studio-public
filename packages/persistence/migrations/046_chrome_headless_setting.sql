-- Production mode (PO 2026-11-13): a system switch that lets Echoo drive a headless or windowless
-- Chrome on its configured debug port. Off by default; the headed/visible guard applies when off.
ALTER TABLE system_settings ADD COLUMN allow_headless_chrome INTEGER NOT NULL DEFAULT 0
  CHECK (allow_headless_chrome IN (0, 1));
