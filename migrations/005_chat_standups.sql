CREATE TABLE chat_messages (
  id BIGINT AUTO_INCREMENT PRIMARY KEY,
  channel VARCHAR(40) NOT NULL,
  sender_table VARCHAR(30) NOT NULL,
  sender_id INT NOT NULL,
  body VARCHAR(4000) NOT NULL,
  created_at DATETIME(3) NOT NULL,
  INDEX idx_chat_channel (channel, id)
) ENGINE=InnoDB;

CREATE TABLE chat_read_cursors (
  channel VARCHAR(40) NOT NULL,
  role_table VARCHAR(30) NOT NULL,
  role_id INT NOT NULL,
  message_id BIGINT NOT NULL,
  PRIMARY KEY (channel, role_table, role_id)
) ENGINE=InnoDB;

CREATE TABLE employee_standups (
  employee_id INT NOT NULL,
  work_date DATE NOT NULL,
  done_yesterday VARCHAR(4000) NOT NULL,
  plan_today VARCHAR(4000) NOT NULL,
  blockers VARCHAR(4000) NOT NULL,
  created_at DATETIME(3) NOT NULL,
  PRIMARY KEY (employee_id, work_date)
) ENGINE=InnoDB;
