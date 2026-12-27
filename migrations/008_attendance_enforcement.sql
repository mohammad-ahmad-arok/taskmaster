ALTER TABLE attendance_days
  MODIFY clock_in DATETIME(3) NULL,
  ADD COLUMN attendance_status ENUM('present','absent') NOT NULL DEFAULT 'present',
  ADD CONSTRAINT chk_attendance_punches CHECK ((attendance_status = 'present' AND clock_in IS NOT NULL) OR
    (attendance_status = 'absent' AND clock_in IS NULL AND clock_out IS NULL)),
  ADD INDEX idx_attendance_open_shift (attendance_status, clock_out, needs_review, scheduled_end);

ALTER TABLE employees ADD COLUMN absence_eligible_since DATETIME(3) NULL;

CREATE TABLE attendance_job_state (
  id TINYINT PRIMARY KEY,
  deployed_at DATETIME(3) NULL,
  next_work_date DATE NULL
) ENGINE=InnoDB;

INSERT INTO attendance_job_state (id) VALUES (1);
