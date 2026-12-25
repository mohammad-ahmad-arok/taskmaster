const { localDay } = require('./businessTime');

async function openAttendance(connection, employeeId, workDate, lock = false) {
  const [[record]] = await connection.execute(
    "SELECT * FROM attendance_days WHERE employee_id = ? AND work_date = ? AND attendance_status = 'present' " +
    'AND clock_in IS NOT NULL AND clock_out IS NULL' + (lock ? ' FOR UPDATE' : ''),
    [employeeId, workDate]
  );
  return record;
}

async function activeBreak(connection, attendanceId) {
  const [[record]] = await connection.execute(
    'SELECT id, started_at FROM attendance_breaks WHERE attendance_id = ? AND ended_at IS NULL FOR UPDATE', [attendanceId]
  );
  return record;
}

async function timerEnd(connection, task, requestedEnd) {
  if (!task.timerStartedAt || !task.assignedTo) return requestedEnd;
  const [[record]] = await connection.execute(
    "SELECT scheduled_end FROM attendance_days WHERE employee_id = ? AND work_date = ? AND attendance_status = 'present'",
    [task.assignedTo, localDay(task.timerStartedAt)]
  );
  if (!record || record.scheduled_end >= requestedEnd) return requestedEnd;
  // A pre-enforcement timer may have started after the scheduled end. Credit zero in that case.
  return new Date(Math.max(+task.timerStartedAt, +record.scheduled_end));
}

module.exports = { openAttendance, activeBreak, timerEnd };
