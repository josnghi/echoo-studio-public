-- SYSTEM-SETTINGS-01: typed, non-secret global settings. An absent row is the reader default.

CREATE TABLE system_settings (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  provider_library_recon_enabled INTEGER NOT NULL,
  default_media_output_parent TEXT,
  revision INTEGER NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  CHECK (provider_library_recon_enabled IN (0, 1)),
  CHECK (revision >= 1)
);
