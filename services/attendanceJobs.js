const { db, transaction } = require('./database');
const { audit, createDay, dayOf, schedule } = require('./attendance');
const { activeBreak, openAttendance } = require('./attendanceState');
const { stopEmployeeTimers, stopTimer } = require('./tasks');
const time = require('./businessTime');
const { registerIncident } = require('./warnings');

const systemActor = { role: 'system', id: 0 };

async function flagMissingClockOuts(now = new Date()) {
  const [records] = await db.execute(
    "SELECT employee_id, work_date FROM attendance_days WHERE attendance_status = 'present' AND clock_out IS NULL " +
    'AND needs_review = FALSE AND scheduled_end <= ? ORDER BY scheduled_end, id LIMIT 100', [now]
  );
  for (const record of records) {
    await transaction(async connection => {
      await connection.execute('SELECT id FROM employees WHERE id = ? FOR UPDATE', [record.employee_id]);
      const day = dayOf(record.work_date);
      const row = await openAttendance(connection, record.employee_id, day, true);
      if (!row || row.needs_review || row.scheduled_end > now) return;
      await stopEmployeeTimers(connection, row.employee_id, 'shift-end', now, day);
      await connection.execute('UPDATE attendance_days SET needs_review = TRUE WHERE id = ?', [row.id]);
      await audit(connection, systemActor, row.employee_id, day, 'missing-clock-out',
        { attendanceId: row.id, timerCutoff: row.scheduled_end }, now);
    });
  }
}

async function reconcileRunningTimers(now = new Date()) {
  const [running] = await db.execute("SELECT id, assignedTo FROM task WHERE timerState = 'running'");
  for (const item of running) {
    await transaction(async connection => {
      await connection.execute('SELECT id FROM employees WHERE id = ? FOR UPDATE', [item.assignedTo]);
      const [[task]] = await connection.execute("SELECT * FROM task WHERE id = ? AND timerState = 'running' FOR UPDATE", [item.id]);
      if (!task?.timerStartedAt) return;
      const [[record]] = await connection.execute(
        "SELECT id, clock_in, clock_out, scheduled_end FROM attendance_days WHERE employee_id = ? AND work_date = ? AND attendance_status = 'present'",
        [task.assignedTo, time.localDay(task.timerStartedAt)]
      );
      if (!record || task.timerStartedAt < record.clock_in || (record.clock_out && task.timerStartedAt >= record.clock_out)) {
        await stopTimer(connection, task, 'stopped', 'attendance-missing', task.timerStartedAt);
        return;
      }
      const pause = await activeBreak(connection, record.id);
      if (pause && pause.started_at <= now && (!record.clock_out || pause.started_at <= record.clock_out)) {
        const stoppedAt = new Date(Math.max(+task.timerStartedAt, +pause.started_at));
        await stopTimer(connection, task, 'stopped', 'break-start', stoppedAt);
      } else if (record.clock_out || record.scheduled_end <= now) {
        await stopTimer(connection, task, 'stopped', record.clock_out ? 'clock-out' : 'shift-end', record.clock_out || now);
      }
    });
  }
}

async function detectDay(day, deployedAt, now) {
  const [employees] = await db.execute(
    'SELECT e.id FROM employees e WHERE e.is_active = 1 AND NOT EXISTS ' +
    '(SELECT 1 FROM attendance_days a WHERE a.employee_id = e.id AND a.work_date = ?) ORDER BY e.id', [day]
  );
  for (const { id } of employees) {
    const proposal = await transaction(async connection => {
      const [[employee]] = await connection.execute(
        'SELECT created_at, absence_eligible_since FROM employees WHERE id = ? AND is_active = 1 FOR UPDATE', [id]
      );
      if (!employee) return;
      const [[record]] = await connection.execute(
        'SELECT id FROM attendance_days WHERE employee_id = ? AND work_date = ? FOR UPDATE', [id, day]
      );
      if (record) return;
      const config = await schedule(connection, id, day);
      if (!config.workday || config.end > now || config.end <= deployedAt ||
          config.start < (employee.absence_eligible_since || employee.created_at)) return;
      const attendanceId = await createDay(connection, id, day, null, null, config);
      await audit(connection, systemActor, id, day, 'absence-recorded', { attendanceId }, now);
      return registerIncident(connection, id, { id: attendanceId, kind: 'absence', work_date: day });
    });
    if (proposal) await require('../utils/notificationHelper').warningChanged(null, 'proposed', proposal, id);
  }
}

async function detectAbsences(now = new Date()) {
  let [[state]] = await db.execute('SELECT deployed_at, next_work_date FROM attendance_job_state WHERE id = 1');
  if (state && !state.deployed_at) {
    await db.execute('UPDATE attendance_job_state SET deployed_at = ? WHERE id = 1 AND deployed_at IS NULL', [now]);
    [[state]] = await db.execute('SELECT deployed_at, next_work_date FROM attendance_job_state WHERE id = 1');
  }
  if (!state || now < state.deployed_at) return;
  const today = time.localDay(now);
  let day = state.next_work_date ? dayOf(state.next_work_date) : time.localDay(state.deployed_at);
  for (let count = 0; count < 7 && day < today; count++) {
    await detectDay(day, state.deployed_at, now);
    day = time.nextDay(day);
    await db.execute('UPDATE attendance_job_state SET next_work_date = ? WHERE id = 1 AND (next_work_date IS NULL OR next_work_date < ?)',
      [day, day]);
  }
  await detectDay(today, state.deployed_at, now);
}

module.exports = { flagMissingClockOuts, reconcileRunningTimers, detectAbsences };
