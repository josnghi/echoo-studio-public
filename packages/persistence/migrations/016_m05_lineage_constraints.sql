-- M05: make cross-job provider/result/asset lineage invalid at the durable boundary.

CREATE TRIGGER provider_results_execution_job_match_insert
BEFORE INSERT ON provider_results
WHEN NOT EXISTS (
  SELECT 1 FROM provider_executions
  WHERE id = NEW.provider_execution_id AND job_id = NEW.job_id
)
BEGIN
  SELECT RAISE(ABORT, 'PROVIDER_RESULT_EXECUTION_JOB_MISMATCH');
END;

CREATE TRIGGER provider_results_asset_job_match_insert
BEFORE INSERT ON provider_results
WHEN NEW.asset_id IS NOT NULL AND NOT EXISTS (
  SELECT 1 FROM assets WHERE id = NEW.asset_id AND job_id = NEW.job_id
)
BEGIN
  SELECT RAISE(ABORT, 'PROVIDER_RESULT_ASSET_JOB_MISMATCH');
END;

CREATE TRIGGER provider_results_asset_job_match_update
BEFORE UPDATE OF asset_id ON provider_results
WHEN NEW.asset_id IS NOT NULL AND NOT EXISTS (
  SELECT 1 FROM assets WHERE id = NEW.asset_id AND job_id = NEW.job_id
)
BEGIN
  SELECT RAISE(ABORT, 'PROVIDER_RESULT_ASSET_JOB_MISMATCH');
END;

CREATE TRIGGER media_operations_source_lineage_match_insert
BEFORE INSERT ON media_operations
WHEN NOT EXISTS (
  SELECT 1
  FROM provider_results AS result
  JOIN assets AS asset ON asset.id = NEW.source_asset_id
  WHERE result.id = NEW.source_provider_result_id
    AND result.job_id = NEW.source_generation_job_id
    AND result.asset_id = NEW.source_asset_id
    AND asset.job_id = NEW.source_generation_job_id
)
BEGIN
  SELECT RAISE(ABORT, 'MEDIA_OPERATION_SOURCE_LINEAGE_MISMATCH');
END;

CREATE TRIGGER media_operations_provider_execution_match_insert
BEFORE INSERT ON media_operations
WHEN NEW.provider_execution_id IS NOT NULL AND NOT EXISTS (
  SELECT 1 FROM provider_executions
  WHERE id = NEW.provider_execution_id AND job_id = NEW.source_generation_job_id
)
BEGIN
  SELECT RAISE(ABORT, 'MEDIA_OPERATION_EXECUTION_JOB_MISMATCH');
END;

CREATE TRIGGER media_operations_result_asset_match_insert
BEFORE INSERT ON media_operations
WHEN NEW.result_asset_id IS NOT NULL AND NOT EXISTS (
  SELECT 1 FROM assets
  WHERE id = NEW.result_asset_id AND job_id = NEW.source_generation_job_id
)
BEGIN
  SELECT RAISE(ABORT, 'MEDIA_OPERATION_RESULT_ASSET_JOB_MISMATCH');
END;

