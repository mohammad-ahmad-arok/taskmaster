ALTER TABLE project ADD COLUMN owner_manager_id INT NULL;
ALTER TABLE task MODIFY deadline DATETIME NOT NULL;
UPDATE task
SET deadline = COALESCE(CONVERT_TZ(CONCAT(DATE(deadline), ' 17:00:00'), 'Asia/Damascus', '+00:00'),
                        TIMESTAMP(DATE(deadline), '14:00:00'))
WHERE TIME(deadline) = '00:00:00';

ALTER TABLE task
  ADD COLUMN priority ENUM('low','normal','high','urgent') NOT NULL DEFAULT 'normal',
  ADD COLUMN hard_deadline DATETIME NULL,
  ADD COLUMN proposed_estimate_minutes INT UNSIGNED NULL,
  ADD COLUMN approved_estimate_minutes INT UNSIGNED NULL;

CREATE TABLE task_time_entries (
  id BIGINT AUTO_INCREMENT PRIMARY KEY,
  task_id INT NOT NULL,
  employee_id INT NOT NULL,
  started_at DATETIME(3) NOT NULL,
  ended_at DATETIME(3) NULL,
  stop_reason VARCHAR(40) NULL,
  INDEX idx_time_employee (employee_id, started_at, ended_at),
  INDEX idx_time_task (task_id, ended_at)
) ENGINE=InnoDB;

CREATE TABLE task_block_intervals (
  id BIGINT AUTO_INCREMENT PRIMARY KEY,
  task_id INT NOT NULL,
  category ENUM('waiting-manager','client','material','technical') NOT NULL,
  reason VARCHAR(1000) NOT NULL,
  started_at DATETIME(3) NOT NULL,
  ended_at DATETIME(3) NULL,
  INDEX idx_block_task (task_id, ended_at)
) ENGINE=InnoDB;


-- Keep only the latest active timer for an in-progress assigned task. Retain other recorded starts for review.
CREATE TEMPORARY TABLE legacy_timer_keep AS
SELECT id FROM (
  SELECT id, ROW_NUMBER() OVER (PARTITION BY assignedTo ORDER BY timerStartedAt DESC, id DESC) AS position
  FROM task WHERE timerState = 'running' AND timerStartedAt IS NOT NULL AND assignedTo IS NOT NULL AND status = 'in-progress'
) ranked WHERE ranked.position = 1;

INSERT INTO task_time_entries (task_id, employee_id, started_at, ended_at, stop_reason)
SELECT t.id, COALESCE(t.assignedTo, 0), t.timerStartedAt,
       IF(k.id IS NULL, t.timerStartedAt, NULL),
       IF(k.id IS NULL, 'legacy-review', NULL)
FROM task t LEFT JOIN legacy_timer_keep k ON k.id = t.id
WHERE t.timerState = 'running' AND t.timerStartedAt IS NOT NULL;

UPDATE task t LEFT JOIN legacy_timer_keep k ON k.id = t.id
SET t.timerState = 'stopped', t.timerStartedAt = NULL
WHERE t.timerState = 'running' AND k.id IS NULL;

DROP TEMPORARY TABLE legacy_timer_keep;

ALTER TABLE task
  MODIFY timerStartedAt DATETIME(3) NULL,
  ADD COLUMN running_employee_id INT GENERATED ALWAYS AS
    (CASE WHEN timerState = 'running' THEN assignedTo ELSE NULL END) STORED,
  ADD UNIQUE KEY uq_running_timer_employee (running_employee_id);
