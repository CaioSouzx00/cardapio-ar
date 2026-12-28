ALTER TABLE capture_processing_jobs
  ADD COLUMN IF NOT EXISTS current_stage text CHECK (
    current_stage IS NULL OR current_stage IN (
      'photo_validation',
      'ingest',
      'photogrammetry',
      'mesh_optimize',
      'compress_export',
      'validate',
      'store'
    )
  ),
  ADD COLUMN IF NOT EXISTS progress_percent integer CHECK (
    progress_percent IS NULL OR (progress_percent BETWEEN 0 AND 100)
  ),
  ADD COLUMN IF NOT EXISTS progress_updated_at timestamptz;

ALTER TABLE capture_processing_jobs
  DROP CONSTRAINT IF EXISTS capture_processing_jobs_progress_status_check;

ALTER TABLE capture_processing_jobs
  ADD CONSTRAINT capture_processing_jobs_progress_status_check CHECK (
    (status = 'processing')
    OR (current_stage IS NULL AND progress_percent IS NULL)
  );
