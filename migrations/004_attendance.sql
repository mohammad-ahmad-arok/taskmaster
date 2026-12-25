CREATE TABLE attendance_schedules (
  employee_id INT PRIMARY KEY,
  starts_at TIME NOT NULL DEFAULT '09:00:00',
  ends_at TIME NOT NULL DEFAULT '17:00:00',
  grace_minutes SMALLINT UNSIGNED NOT NULL DEFAULT 15,
  break_minutes SMALLINT UNSIGNED NOT NULL DEFAULT 30,
  day_off TINYINT UNSIGNED NOT NULL DEFAULT 5
) ENGINE=InnoDB;

CREATE TABLE attendance_holidays (
  work_date DATE PRIMARY KEY,
  reason VARCHAR(250) NOT NULL
) ENGINE=InnoDB;

CREATE TABLE attendance_leave (
  employee_id INT NOT NULL,
  work_date DATE NOT NULL,
  reason VARCHAR(250) NOT NULL,
  PRIMARY KEY (employee_id, work_date)
) ENGINE=InnoDB;

CREATE TABLE attendance_days (
  id INT AUTO_INCREMENT PRIMARY KEY,
  employee_id INT NOT NULL,
  work_date DATE NOT NULL,
  clock_in DATETIME(3) NOT NULL,
  clock_out DATETIME(3) NULL,
  scheduled_start DATETIME(3) NOT NULL,
  scheduled_end DATETIME(3) NOT NULL,
  grace_minutes SMALLINT UNSIGNED NOT NULL,
  break_allowance_minutes SMALLINT UNSIGNED NOT NULL,
  scheduled_workday BOOLEAN NOT NULL,
  needs_review BOOLEAN NOT NULL DEFAULT FALSE,
  UNIQUE KEY uq_attendance_day (employee_id, work_date)
) ENGINE=InnoDB;

CREATE TABLE attendance_breaks (
  id INT AUTO_INCREMENT PRIMARY KEY,
  attendance_id INT NOT NULL,
  started_at DATETIME(3) NOT NULL,
  ended_at DATETIME(3) NULL,
  FOREIGN KEY (attendance_id) REFERENCES attendance_days(id)
) ENGINE=InnoDB;

CREATE TABLE attendance_corrections (
  id INT AUTO_INCREMENT PRIMARY KEY,
  employee_id INT NOT NULL,
  work_date DATE NOT NULL,
  reason VARCHAR(1000) NOT NULL,
  proposed JSON NOT NULL,
  status ENUM('pending','approved','rejected') NOT NULL DEFAULT 'pending',
  decided_by_role VARCHAR(30) NULL,
  decided_by_id INT NULL,
  decision_reason VARCHAR(1000) NULL,
  created_at DATETIME(3) NOT NULL,
  decided_at DATETIME(3) NULL,
  INDEX idx_corrections_employee (employee_id, work_date)
) ENGINE=InnoDB;

CREATE TABLE attendance_audit (
  id BIGINT AUTO_INCREMENT PRIMARY KEY,
  employee_id INT NOT NULL,
  work_date DATE NULL,
  actor_role VARCHAR(30) NOT NULL,
  actor_id INT NOT NULL,
  action VARCHAR(40) NOT NULL,
  changes JSON NOT NULL,
  created_at DATETIME(3) NOT NULL,
  INDEX idx_attendance_audit (employee_id, work_date)
) ENGINE=InnoDB;
