const { db, fail } = require('./database');
const access = require('./access');
const attendance = require('./attendance');
const time = require('./businessTime');

function seconds(from, to) {
  return Math.max(0, Math.floor((to - from) / 1000));
}

function overlap(start, end, intervals) {
  return intervals.reduce((sum, interval) =>
    sum + seconds(Math.max(+start, +interval.started_at), Math.min(+end, +interval.ended_at)), 0);
}

async function report(actor, query) {
  const first = time.date(query.date || time.localDay());
  if (!['daily', 'weekly'].includes(query.period ?? 'daily')) fail(400, 'Invalid report period');
  const count = query.period === 'weekly' ? 7 : 1;
  const last = time.nextDay(first, count);
  let workers;
  if (query.employeeId != null || actor.role === 'employee') {
    workers = [await access.employee(actor, query.employeeId ?? actor.id)];
  } else {
    const scope = actor.role === 'team_manager';
    [workers] = await db.execute('SELECT id, name FROM employees' + (scope ? ' WHERE manager_id = ?' : '') + ' ORDER BY id',
      scope ? [actor.id] : []);
  }
  const now = new Date();
  const result = [];
  for (const worker of workers) {
    const [records] = await db.execute('SELECT * FROM attendance_days WHERE employee_id = ? AND work_date >= ? AND work_date < ?',
      [worker.id, first, last]);
    const byDate = new Map(records.map(row => [attendance.dayOf(row.work_date), row]));
    const days = [];
    for (let i = 0; i < count; i++) {
      const day = time.nextDay(first, i);
      const record = byDate.get(day);
      const config = record ? null : await attendance.schedule(db, worker.id, day);
      if (!record || record.attendance_status === 'absent') {
        const workday = record ? Boolean(record.scheduled_workday) : config.workday;
        const absent = Boolean(record && workday);
        days.push({ date: day, scheduledWorkday: workday,
          attendanceStatus: absent ? 'absent' : record ? 'excused' : 'unrecorded',
          arrival: null, departure: null, attendanceSeconds: absent ? 0 : null,
          lateMinutes: null, earlyLeaveMinutes: null, breakSeconds: absent ? 0 : null,
          breakOverrunSeconds: absent ? 0 : null, taskSeconds: absent ? 0 : null,
          unaccountedSeconds: absent ? 0 : null, needsReview: false });
        continue;
      }
      const [breaks] = await db.execute('SELECT started_at, ended_at FROM attendance_breaks WHERE attendance_id = ? ORDER BY started_at', [record.id]);
      const start = record.clock_in;
      const end = record.clock_out;
      const breakSeconds = breaks.reduce((sum, row) => sum + (row.ended_at ? seconds(row.started_at, row.ended_at) : 0), 0);
      let taskSeconds = null;
      if (end) {
        const [spans] = await db.execute(
          'SELECT started_at, COALESCE(ended_at, ?) AS ended_at FROM task_time_entries ' +
          'WHERE employee_id = ? AND started_at < ? AND (ended_at IS NULL OR ended_at > ?) ORDER BY started_at',
          [now, worker.id, end, start]
        );
        taskSeconds = 0;
        let through = +start;
        for (const span of spans) {
          const from = Math.max(through, +span.started_at);
          const to = Math.min(+end, +span.ended_at);
          if (to <= from) continue;
          taskSeconds += Math.max(0, seconds(from, to) - overlap(from, to, breaks.filter(row => row.ended_at)));
          through = to;
        }
      }
      const total = end ? seconds(start, end) : null;
      const allowedBreakSeconds = Math.min(breakSeconds, record.break_allowance_minutes * 60);
      const workday = Boolean(record.scheduled_workday);
      const late = Math.max(0, Math.floor((start - record.scheduled_start) / 60000) - record.grace_minutes);
      days.push({ date: day, scheduledWorkday: workday, attendanceStatus: 'present', arrival: start, departure: end, attendanceSeconds: total,
        lateMinutes: workday ? late : 0, earlyLeaveMinutes: end ? (workday ? Math.floor(seconds(end, record.scheduled_end) / 60) : 0) : null,
        breakSeconds: end ? breakSeconds : null, breakOverrunSeconds: end ? breakSeconds - allowedBreakSeconds : null,
        breakAllowanceMinutes: record.break_allowance_minutes, taskSeconds,
        unaccountedSeconds: end ? Math.max(0, total - allowedBreakSeconds - taskSeconds) : null,
        needsReview: Boolean(record.needs_review || (!end && now >= record.scheduled_end)) });
    }
    const keys = ['attendanceSeconds', 'lateMinutes', 'earlyLeaveMinutes', 'breakSeconds', 'breakOverrunSeconds', 'taskSeconds', 'unaccountedSeconds'];
    const totals = Object.fromEntries(keys.map(key => [key, days.reduce((sum, day) => sum + (day[key] ?? 0), 0)]));
    totals.absentDays = days.filter(day => day.attendanceStatus === 'absent').length;
    result.push({ employeeId: worker.id, name: worker.name, days, totals });
  }
  return result;
}

module.exports = { report };
