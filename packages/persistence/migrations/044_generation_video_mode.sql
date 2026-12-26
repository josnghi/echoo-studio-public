ALTER TABLE generation_intents ADD COLUMN video_mode TEXT
  CHECK (
    video_mode IS NULL OR
    (media_type = 'video' AND video_mode IN ('Frames', 'Ingredients'))
  );
