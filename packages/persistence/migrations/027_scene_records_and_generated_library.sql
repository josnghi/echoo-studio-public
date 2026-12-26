-- M06-1h §1 and §4: every scene has its record, and every image Echoo generated is in its library.
--
-- ## Scene records
--
-- `studio_scene_creative_details` was written by exactly two statements, both inside the JSON
-- imports. A content item built in the Studio had scenes in its script and no scene records, and
-- `studio_storyboard_frames` carries a foreign key to that record — so no storyboard frame could ever
-- be written for such a scene. On the Product Owner's database that is "Debut Tiểu Hoa": one scene,
-- zero records, four generations attached to it, and a "Dùng cho cảnh này" button that could only
-- ever be refused.
--
-- The runtime now writes the record wherever a scene is written. This backfills it for scenes that
-- already exist, and adds rows only.
--
-- What is **derived**, from facts already in the database:
--
--  * `content_id` — the content item that owns the script;
--  * `scene_order` — each scene's own `order` in that script's `scenes_json`;
--  * `created_at` and `updated_at` — the script's own `updated_at`, which is the latest moment the
--    scene is known to have existed as written. Not the migration's clock, which would describe
--    the migration rather than the scene.
--
-- What is **left empty**, because nothing in the database says it: `title`, `character_hints_json`
-- (`[]`), `dialogue`, `voice_over`, `on_screen_text`, `camera`, `audio_notes`, `storyboard_prompt`
-- and `generation_notes` (all `''`), and `duration_compatibility` (`'unknown'`). They take the
-- columns' own defaults. In particular the scene's visual description is **not** copied into
-- `storyboard_prompt`: it already lives in the script, the surface already falls back to it, and a
-- copy would be a second source that drifts the first time a person edits the script.
--
-- A scene that already has a record — every scene of an imported content item — is left exactly as
-- it is. `DISTINCT` guards a script that somehow names one order twice, which would otherwise fail
-- this migration on its own primary key.

INSERT INTO studio_scene_creative_details (content_id, scene_order, created_at, updated_at)
SELECT DISTINCT
       content.id,
       CAST(json_extract(scene.value, '$.order') AS INTEGER),
       script.updated_at,
       script.updated_at
  FROM studio_workspace_content_items AS content
  JOIN koc_scripts AS script ON script.id = content.script_id
  JOIN json_each(script.scenes_json) AS scene
 WHERE CAST(json_extract(scene.value, '$.order') AS INTEGER) >= 1
   AND NOT EXISTS (
         SELECT 1
           FROM studio_scene_creative_details AS existing
          WHERE existing.content_id = content.id
            AND existing.scene_order = CAST(json_extract(scene.value, '$.order') AS INTEGER)
       );

-- ## Generated images in the project library
--
-- `captureStudioGeneratedAsset` put an asset in the project library only when the generation was a
-- *library* generation. A look, a storyboard frame or a scene result existed in the store, showed in
-- Kết quả, and was absent from Thư viện — which is where a person goes to reuse it. The runtime now
-- files every one of them; this files the ones that already exist.
--
-- Derived: the project and the asset from the generation's own target and its stored asset; the label
-- from the model its immutable intent recorded, in the same `Generated · <model>` form the runtime
-- has always written; `created_at` from the asset, which is when the bytes arrived.
--
-- Only a **usable** result is filed: one that a provider result row points at and that no acquisition
-- correction has quarantined. A quarantined file is not one of the job's outputs, and putting it in
-- a library would offer it for reuse. A link row only — no bytes are copied, as for uploads.

INSERT INTO studio_project_library_items (project_id, asset_id, asset_origin, label, kind, created_at)
SELECT DISTINCT
       target.project_id,
       asset.id,
       'generated',
       'Generated · ' || intent.model,
       'generated',
       asset.created_at
  FROM assets AS asset
  JOIN studio_generation_targets AS target ON target.job_id = asset.job_id
  JOIN generation_intents AS intent ON intent.job_id = asset.job_id
  JOIN provider_results AS result ON result.asset_id = asset.id
 WHERE asset.project_id = target.project_id
   AND asset.mime_type LIKE 'image/%'
   AND NOT EXISTS (
         SELECT 1 FROM acquisition_corrections AS correction WHERE correction.asset_id = asset.id
       )
   AND NOT EXISTS (
         SELECT 1
           FROM studio_project_library_items AS existing
          WHERE existing.project_id = target.project_id
            AND existing.asset_id = asset.id
       );
