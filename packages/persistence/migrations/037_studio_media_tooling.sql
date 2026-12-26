-- M07 2a. One nullable, browser-principal setting: the user-installed ffmpeg.exe/ffprobe.exe directory.
-- NULL is the deliberate "not configured" state. No row, revision rule or earlier column changes.
ALTER TABLE system_settings ADD COLUMN ffmpeg_bin_directory TEXT
  CHECK (ffmpeg_bin_directory IS NULL OR length(ffmpeg_bin_directory) BETWEEN 3 AND 240);
