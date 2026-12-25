const { db, transaction } = require('../services/database');
const { enqueue, drain } = require('../services/noticeQueue');
const { evaluate } = require('../services/warnings');
const { audit, dayOf } = require('../services/attendance');
const { localDay } = require('../services/businessTime');

async function flagMissingClockOuts() {
  const today = localDay();
  const [records] = await db.execute(
    'SELECT id FROM attendance_days WHERE clock_out IS NULL AND needs_review = FALSE AND work_date < ? ORDER BY id LIMIT 100', [today]
  );
  for (const record of records) {
    await transaction(async connection => {
      const [[row]] = await connection.execute(
        'SELECT * FROM attendance_days WHERE id = ? AND clock_out IS NULL AND needs_review = FALSE FOR UPDATE', [record.id]
      );
      if (!row) return;
      await connection.execute('UPDATE attendance_days SET needs_review = TRUE WHERE id = ?', [record.id]);
      await audit(connection, { role: 'system', id: 0 }, row.employee_id, dayOf(row.work_date), 'missing-clock-out', { attendanceId: row.id });
    });
  }
}

async function deadlineReminders() {
  const [tasks] = await db.execute(
    "SELECT t.id, t.title, t.deadline, t.hard_deadline, t.assignedTo, e.manager_id, " +
    'TIMESTAMPDIFF(MINUTE, UTC_TIMESTAMP(), LEAST(t.deadline, COALESCE(t.hard_deadline, t.deadline))) AS minutes ' +
    "FROM task t JOIN employees e ON e.id = t.assignedTo AND e.is_active = 1 WHERE t.status NOT IN ('completed', 'blocked') " +
    'AND LEAST(t.deadline, COALESCE(t.hard_deadline, t.deadline)) BETWEEN DATE_SUB(UTC_TIMESTAMP(), INTERVAL 30 DAY) ' +
    'AND DATE_ADD(UTC_TIMESTAMP(), INTERVAL 3 HOUR) ORDER BY t.id'
  );
  for (const task of tasks) {
    const type = task.minutes < 0 ? 'task_overdue' : task.minutes < 60 ? 'deadline_1h' :
      task.minutes < 120 ? 'deadline_2h' : 'deadline_3h';
    const date = Math.min(+task.deadline, task.hard_deadline ? +task.hard_deadline : Infinity);
    const key = 'deadline:' + task.id + ':' + date + ':' + type;
    const title = task.minutes < 0 ? 'Task overdue' : 'Task deadline approaching';
    const message = task.title;
    await enqueue(key + ':employee:' + task.assignedTo, { type, title, message, taskId: task.id,
      roleId: task.assignedTo, email: task.minutes < 0 });
    if (task.manager_id) {
      await enqueue(key + ':manager:' + task.manager_id, { type, title, message, taskId: task.id,
        roleTable: 'team_managers', roleId: task.manager_id, email: task.minutes < 0 });
    }
  }
}

async function tick() {
  await flagMissingClockOuts();
  await evaluate();
  await deadlineReminders();
  await drain();
}

function start() {
  let running = false;
  const run = async () => {
    if (running) return;
    running = true;
    try { await tick(); }
    catch (error) { console.error('Scheduled notification job failed:', error.code || error.name); }
    finally { running = false; }
  };
  const timer = setInterval(run, 60_000);
  timer.unref();
  void run();
  return () => clearInterval(timer);
}

module.exports = { start, tick };
