-- Run against the existing UNI-NEXUS database after taking a backup.
SET @production_extension = IF(
  EXISTS(SELECT 1 FROM information_schema.columns
    WHERE table_schema = DATABASE() AND table_name = 'production_jobs' AND column_name = 'assigned_qc_id'),
  'SELECT 1',
  'ALTER TABLE production_jobs
    ADD COLUMN assigned_qc_id BIGINT UNSIGNED NULL,
    ADD COLUMN completed_quantity INT UNSIGNED NULL,
    ADD INDEX idx_production_jobs_workspace_qc (workspace_id, assigned_qc_id),
    ADD INDEX idx_production_jobs_assigned_qc (assigned_qc_id),
    ADD CONSTRAINT fk_production_jobs_assigned_qc FOREIGN KEY (assigned_qc_id)
      REFERENCES users(id) ON DELETE SET NULL ON UPDATE RESTRICT'
);
PREPARE production_extension FROM @production_extension;
EXECUTE production_extension;
DEALLOCATE PREPARE production_extension;

CREATE TABLE IF NOT EXISTS ai_generation_jobs (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  workspace_id BIGINT UNSIGNED NOT NULL,
  created_by_id BIGINT UNSIGNED NULL,
  order_id BIGINT UNSIGNED NULL,
  design_asset_id BIGINT UNSIGNED NULL,
  product_id BIGINT UNSIGNED NULL,
  name VARCHAR(180) NOT NULL,
  provider VARCHAR(30) NOT NULL,
  provider_job_id VARCHAR(190) NULL,
  dedupe_key CHAR(64) NOT NULL,
  status VARCHAR(24) NOT NULL DEFAULT 'WAITING',
  `options` JSON NOT NULL,
  image_key VARCHAR(120) NULL,
  image_mime VARCHAR(30) NULL,
  model_key VARCHAR(120) NULL,
  model_size INT UNSIGNED NULL,
  mesh_report JSON NULL,
  error VARCHAR(500) NULL,
  retryable BOOLEAN NOT NULL DEFAULT FALSE,
  reserved_credits INT UNSIGNED NOT NULL DEFAULT 0,
  attempts INT UNSIGNED NOT NULL DEFAULT 0,
  provider_started_at DATETIME(0) NULL,
  next_check_at DATETIME(0) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  created_at DATETIME(0) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at DATETIME(0) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE KEY uq_ai_generation_design_asset (design_asset_id),
  UNIQUE KEY uq_ai_generation_workspace_dedupe (workspace_id, dedupe_key),
  KEY idx_ai_generation_workspace_date (workspace_id, created_at, id),
  KEY idx_ai_generation_queue (provider, status, next_check_at),
  KEY idx_ai_generation_user (created_by_id),
  KEY idx_ai_generation_order (order_id),
  KEY idx_ai_generation_product (product_id),
  CONSTRAINT fk_ai_generation_workspace FOREIGN KEY (workspace_id)
    REFERENCES workspaces(id) ON DELETE CASCADE ON UPDATE RESTRICT,
  CONSTRAINT fk_ai_generation_user FOREIGN KEY (created_by_id)
    REFERENCES users(id) ON DELETE SET NULL ON UPDATE RESTRICT,
  CONSTRAINT fk_ai_generation_order FOREIGN KEY (order_id)
    REFERENCES orders(id) ON DELETE SET NULL ON UPDATE RESTRICT,
  CONSTRAINT fk_ai_generation_design_asset FOREIGN KEY (design_asset_id)
    REFERENCES design_assets(id) ON DELETE SET NULL ON UPDATE RESTRICT,
  CONSTRAINT fk_ai_generation_product FOREIGN KEY (product_id)
    REFERENCES products(id) ON DELETE SET NULL ON UPDATE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE IF NOT EXISTS cost_calculations (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  workspace_id BIGINT UNSIGNED NOT NULL,
  product_id BIGINT UNSIGNED NULL,
  generation_id BIGINT UNSIGNED NULL,
  created_by_id BIGINT UNSIGNED NULL,
  name VARCHAR(180) NOT NULL,
  input_snapshot JSON NOT NULL,
  result_snapshot JSON NOT NULL,
  created_at DATETIME(0) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  KEY idx_cost_calculations_workspace_date (workspace_id, created_at, id),
  KEY idx_cost_calculations_product (product_id),
  KEY idx_cost_calculations_generation (generation_id),
  KEY idx_cost_calculations_user (created_by_id),
  CONSTRAINT fk_cost_calculations_workspace FOREIGN KEY (workspace_id)
    REFERENCES workspaces(id) ON DELETE CASCADE ON UPDATE RESTRICT,
  CONSTRAINT fk_cost_calculations_product FOREIGN KEY (product_id)
    REFERENCES products(id) ON DELETE SET NULL ON UPDATE RESTRICT,
  CONSTRAINT fk_cost_calculations_generation FOREIGN KEY (generation_id)
    REFERENCES ai_generation_jobs(id) ON DELETE SET NULL ON UPDATE RESTRICT,
  CONSTRAINT fk_cost_calculations_user FOREIGN KEY (created_by_id)
    REFERENCES users(id) ON DELETE SET NULL ON UPDATE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;
