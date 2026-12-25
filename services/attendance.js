const { db, transaction, fail, id } = require('./database');
const access = require('./access');
const time = require('./businessTime');
const tasks = require('./tasks');
const { activeBreak } = require('./attendanceState');

const defaults = { starts_at: '09:00:00', ends_at: '17:00:00', grace_minutes: 15, break_minutes: 30, day_off: 5 };
const dayOf = value => typeof value === 'string' ? value.slice(0, 10) : value.toISOString().slice(0, 10);
const asJson = value => typeof value === 'string' ? JSON.parse(value) : value;

async function audit(connection, actor, employeeId, day, action, changes, now = new Date()) {
  await connection.execute(
    'INSERT INTO attendance_audit (employee_id, work_date, actor_role, actor_id, action, changes, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
    [employeeId, day, actor.role, actor.id, action, JSON.stringify(changes), now]
  );
}

async function schedule(connection, employeeId, day) {
  const [[custom]] = await connection.execute('SELECT * FROM attendance_schedules WHERE employee_id = ?', [employeeId]);
  const [[exception]] = await connection.execute(
    'SELECT EXISTS(SELECT 1 FROM attendance_holidays WHERE work_date = ?) AS holiday, ' +
    'EXISTS(SELECT 1 FROM attendance_leave WHERE employee_id = ? AND work_date = ?) AS leave_day',
    [day, employeeId, day]
  );
  const setting = custom || defaults;
  return { ...setting, start: time.localInstant(day, setting.starts_at), end: time.localInstant(day, setting.ends_at),
    workday: new Date(day + 'T00:00:00Z').getUTCDay() !== setting.day_off && !exception.holiday && !exception.leave_day };
}

async function createDay(connection, employeeId, day, clockIn, clockOut = null, snapshot = null) {
  const config = snapshot || await schedule(connection, employeeId, day);
  const [result] = await connection.execute(
    'INSERT INTO attendance_days (employee_id, work_date, clock_in, clock_out, scheduled_start, scheduled_end, grace_minutes, ' +
    'break_allowance_minutes, scheduled_workday, attendance_status) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
    [employeeId, day, clockIn, clockOut, config.start, config.end, config.grace_minutes, config.break_minutes, config.workday ? 1 : 0, clockIn ? 'present' : 'absent']
  );
  return result.insertId;
}

async function punches(actor, action) {
  if (actor.role !== 'employee') fail(403, 'Employee role required');
  return transaction(async connection => {
    const account = await access.employee(actor, actor.id, connection, true);
    if (!account.is_active) fail(401, 'Authentication required');
    const now = new Date();
    const day = time.localDay(now);
    const [[record]] = await connection.execute('SELECT * FROM attendance_days WHERE employee_id = ? AND work_date = ? FOR UPDATE', [actor.id, day]);
    let recordId = record?.id;
    if (action === 'clock-in') {
      if (record?.attendance_status === 'present') fail(409, 'Attendance already exists for today');
      if (record) {
        await connection.execute("UPDATE attendance_days SET clock_in = ?, attendance_status = 'present' WHERE id = ?", [now, record.id]);
      } else {
        recordId = await createDay(connection, actor.id, day, now);
      }
    } else {
      if (!record?.clock_in || record.clock_out) fail(409, 'There is no open attendance for today');
      const breakRecord = await activeBreak(connection, recordId);
      if (action === 'break-start') {
        if (breakRecord) fail(409, 'A break is already active');
        await tasks.stopEmployeeTimers(connection, actor.id, 'break-start', now);
        await connection.execute('INSERT INTO attendance_breaks (attendance_id, started_at) VALUES (?, ?)', [recordId, now]);
      } else if (action === 'break-end') {
        if (!breakRecord) fail(409, 'There is no active break');
        await connection.execute('UPDATE attendance_breaks SET ended_at = ? WHERE id = ?', [now, breakRecord.id]);
      } else {
        if (breakRecord) fail(409, 'End the active break before clocking out');
        await tasks.stopEmployeeTimers(connection, actor.id, 'clock-out', now);
        await connection.execute('UPDATE attendance_days SET clock_out = ?, needs_review = ? WHERE id = ?',
          [now, record.needs_review || now > record.scheduled_end ? 1 : 0, recordId]);
      }
    }
    await audit(connection, actor, actor.id, day, action, { attendanceId: recordId, at: now, previousStatus: record?.attendance_status ?? null }, now);
    return { attendanceId: recordId, workDate: day, at: now };
  });
}

function reason(value, max = 1000) {
  if (typeof value !== 'string' || !value.trim() || value.length > max) fail(400, 'Reason is required');
  return value.trim();
}

async function setSchedule(actor, employeeId, input) {
  const { startsAt, endsAt, graceMinutes, breakMinutes, dayOff = 5 } = input;
  const clock = value => typeof value === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(value);
  if (!clock(startsAt) || !clock(endsAt) || startsAt >= endsAt ||
      !Number.isInteger(graceMinutes) || graceMinutes < 0 || graceMinutes > 120 ||
      !Number.isInteger(breakMinutes) || breakMinutes < 0 || breakMinutes > 480 ||
      !Number.isInteger(dayOff) || dayOff < 0 || dayOff > 6) fail(400, 'Invalid schedule');
  await transaction(async connection => {
    const worker = await access.employee(actor, employeeId, connection, true);
    const [[previous]] = await connection.execute('SELECT * FROM attendance_schedules WHERE employee_id = ?', [worker.id]);
    await connection.execute(
      'INSERT INTO attendance_schedules (employee_id, starts_at, ends_at, grace_minutes, break_minutes, day_off) VALUES (?, ?, ?, ?, ?, ?) ' +
      'ON DUPLICATE KEY UPDATE starts_at = VALUES(starts_at), ends_at = VALUES(ends_at), grace_minutes = VALUES(grace_minutes), ' +
      'break_minutes = VALUES(break_minutes), day_off = VALUES(day_off)',
      [worker.id, startsAt + ':00', endsAt + ':00', graceMinutes, breakMinutes, dayOff]
    );
    await audit(connection, actor, worker.id, null, 'schedule', { previous: previous || defaults, current: input });
  });
}

async function setException(actor, employeeId, day, input) {
  const workDate = time.date(day);
  const description = reason(input.reason, 250);
  return transaction(async connection => {
    const worker = employeeId == null ? null : await access.employee(actor, employeeId, connection, true);
    if (worker) {
      await connection.execute('INSERT INTO attendance_leave (employee_id, work_date, reason) VALUES (?, ?, ?) ' +
        'ON DUPLICATE KEY UPDATE reason = VALUES(reason)', [worker.id, workDate, description]);
      await connection.execute('UPDATE attendance_days SET scheduled_workday = FALSE WHERE employee_id = ? AND work_date = ?', [worker.id, workDate]);
      await audit(connection, actor, worker.id, workDate, 'approved-leave', { reason: description });
    } else {
      await connection.execute('INSERT INTO attendance_holidays (work_date, reason) VALUES (?, ?) ON DUPLICATE KEY UPDATE reason = VALUES(reason)',
        [workDate, description]);
      await connection.execute('UPDATE attendance_days SET scheduled_workday = FALSE WHERE work_date = ?', [workDate]);
      await audit(connection, actor, 0, workDate, 'holiday', { reason: description });
    }
  });
}

function correctionInput(day, input) {
  const clockIn = time.instant(input.clockIn);
  const clockOut = time.instant(input.clockOut);
  if (time.localDay(clockIn) !== day || clockOut <= clockIn || clockOut > new Date() ||
      clockOut - clockIn > 24 * 60 * 60 * 1000 || !Array.isArray(input.breaks) || input.breaks.length > 50) {
    fail(400, 'Invalid corrected work interval');
  }
  const breaks = input.breaks.map(item => ({ start: time.instant(item?.start), end: time.instant(item?.end) }))
    .sort((a, b) => a.start - b.start);
  let previous = clockIn;
  for (const interval of breaks) {
    if (interval.start < previous || interval.end <= interval.start || interval.end > clockOut) fail(400, 'Invalid break interval');
    previous = interval.end;
  }
  return { clockIn, clockOut, breaks };
}

async function requestCorrection(actor, input) {
  const day = time.date(input.workDate);
  const message = reason(input.reason);
  const proposed = correctionInput(day, input);
  return transaction(async connection => {
    await access.employee(actor, actor.id, connection, true);
    const [[pending]] = await connection.execute(
      "SELECT id FROM attendance_corrections WHERE employee_id = ? AND work_date = ? AND status = 'pending'", [actor.id, day]
    );
    if (pending) fail(409, 'A correction is already pending for this date');
    const [result] = await connection.execute(
      'INSERT INTO attendance_corrections (employee_id, work_date, reason, proposed, created_at) VALUES (?, ?, ?, ?, UTC_TIMESTAMP(3))',
      [actor.id, day, message, JSON.stringify(proposed)]
    );
    await audit(connection, actor, actor.id, day, 'correction-requested', { correctionId: result.insertId, proposed, reason: message });
    return result.insertId;
  });
}

async function decideCorrection(actor, correctionId, input) {
  const decision = input.decision;
  if (!['approved', 'rejected'].includes(decision)) fail(400, 'Invalid correction decision');
  const explanation = reason(input.reason);
  return transaction(async connection => {
    const [[initial]] = await connection.execute('SELECT employee_id FROM attendance_corrections WHERE id = ?', [id(correctionId)]);
    if (!initial) fail(404, 'Correction not found');
    await access.employee(actor, initial.employee_id, connection, true);
    const [[request]] = await connection.execute('SELECT * FROM attendance_corrections WHERE id = ? FOR UPDATE', [id(correctionId)]);
    if (request.status !== 'pending') fail(409, 'Correction already decided');
    const day = dayOf(request.work_date);
    let before = null;
    if (decision === 'approved') {
      const proposed = correctionInput(day, asJson(request.proposed));
      const [[record]] = await connection.execute('SELECT * FROM attendance_days WHERE employee_id = ? AND work_date = ? FOR UPDATE',
        [request.employee_id, day]);
      if (record?.clock_in && !record.clock_out && !record.needs_review && day === time.localDay()) fail(409, 'Today has an active attendance record');
      let recordId = record?.id;
      if (recordId) {
        const [breaks] = await connection.execute('SELECT * FROM attendance_breaks WHERE attendance_id = ?', [recordId]);
        before = { record, breaks };
        await connection.execute('DELETE FROM attendance_breaks WHERE attendance_id = ?', [recordId]);
        await connection.execute("UPDATE attendance_days SET clock_in = ?, clock_out = ?, attendance_status = 'present', needs_review = FALSE WHERE id = ?",
          [proposed.clockIn, proposed.clockOut, recordId]);
      } else {
        recordId = await createDay(connection, request.employee_id, day, proposed.clockIn, proposed.clockOut);
      }
      for (const interval of proposed.breaks) {
        await connection.execute('INSERT INTO attendance_breaks (attendance_id, started_at, ended_at) VALUES (?, ?, ?)',
          [recordId, interval.start, interval.end]);
      }
    }
    await connection.execute(
      'UPDATE attendance_corrections SET status = ?, decided_by_role = ?, decided_by_id = ?, decision_reason = ?, decided_at = UTC_TIMESTAMP(3) WHERE id = ?',
      [decision, actor.role, actor.id, explanation, request.id]
    );
    await audit(connection, actor, request.employee_id, day, 'correction-' + decision,
      { correctionId: request.id, reason: explanation, before, proposed: asJson(request.proposed) });
  });
}

async function list(actor, employeeId, kind) {
  const globalAudit = kind === 'audit' && actor.role === 'ceo' && employeeId === '0';
  const worker = globalAudit ? { id: 0 } : await access.employee(actor, employeeId ?? actor.id);
  const table = kind === 'audit' ? 'attendance_audit' : 'attendance_corrections';
  const [rows] = await db.execute('SELECT * FROM ' + table + ' WHERE employee_id = ? ORDER BY id DESC LIMIT 100', [worker.id]);
  return rows;
}

module.exports = { punches, setSchedule, setException, requestCorrection, decideCorrection, list, schedule, createDay, audit, dayOf };
