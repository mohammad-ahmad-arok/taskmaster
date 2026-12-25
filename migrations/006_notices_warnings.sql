CREATE TABLE warning_policy (
  level ENUM('notice','written-warning','formal-action') PRIMARY KEY,
  minimum_events SMALLINT UNSIGNED NOT NULL,
  lookback_days SMALLINT UNSIGNED NOT NULL,
  enabled BOOLEAN NOT NULL DEFAULT TRUE
) ENGINE=InnoDB;

INSERT INTO warning_policy VALUES ('notice', 3, 30, TRUE), ('written-warning', 5, 30, TRUE), ('formal-action', 8, 30, TRUE);

CREATE TABLE workplace_warnings (
  id INT AUTO_INCREMENT PRIMARY KEY,
  employee_id INT NOT NULL,
  attendance_id INT NOT NULL,
  level ENUM('notice','written-warning','formal-action') NOT NULL,
  status ENUM('proposed','approved','rejected') NOT NULL DEFAULT 'proposed',
  evidence JSON NOT NULL,
  reviewer_role VARCHAR(30) NULL,
  reviewer_id INT NULL,
  decision_reason VARCHAR(1000) NULL,
  created_at DATETIME(3) NOT NULL,
  decided_at DATETIME(3) NULL,
  UNIQUE KEY uq_warning_event_level (employee_id, attendance_id, level),
  INDEX idx_warning_employee (employee_id, created_at)
) ENGINE=InnoDB;

CREATE TABLE warning_responses (
  id INT AUTO_INCREMENT PRIMARY KEY,
  warning_id INT NOT NULL,
  kind ENUM('response','appeal') NOT NULL,
  body VARCHAR(3000) NOT NULL,
  created_at DATETIME(3) NOT NULL,
  UNIQUE KEY uq_warning_response_type (warning_id, kind),
  FOREIGN KEY (warning_id) REFERENCES workplace_warnings(id)
) ENGINE=InnoDB;

CREATE TABLE notification_events (
  event_key VARCHAR(190) PRIMARY KEY,
  created_at DATETIME(3) NOT NULL
) ENGINE=InnoDB;

CREATE TABLE notification_dispatch (
  id INT AUTO_INCREMENT PRIMARY KEY,
  event_key VARCHAR(190) NOT NULL,
  medium ENUM('email','push') NOT NULL,
  role_table VARCHAR(30) NOT NULL,
  role_id INT NOT NULL,
  title VARCHAR(200) NOT NULL,
  body TEXT NOT NULL,
  task_id INT NULL,
  status ENUM('queued','attempting','delivered','skipped','failed') NOT NULL DEFAULT 'queued',
  attempted_at DATETIME(3) NULL,
  UNIQUE KEY uq_dispatch_event_medium (event_key, medium),
  INDEX idx_dispatch_queue (status, id)
) ENGINE=InnoDB;
