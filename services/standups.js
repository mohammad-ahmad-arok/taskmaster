const { db, fail } = require('./database');
const access = require('./access');
const time = require('./businessTime');

async function submit(actor, input) {
  const { doneYesterday, planToday, blockers } = input;
  if ([doneYesterday, planToday, blockers].some(value => typeof value !== 'string' || value.length > 4000) ||
      !doneYesterday.trim() || !planToday.trim()) fail(400, 'Provide completed work, a plan and blockers (which may be empty)');
  const now = new Date();
  const day = time.localDay(now);
  try {
    await db.execute('INSERT INTO employee_standups VALUES (?, ?, ?, ?, ?, ?)',
      [actor.id, day, doneYesterday.trim(), planToday.trim(), blockers.trim(), now]);
  } catch (error) {
    if (error.code === 'ER_DUP_ENTRY') fail(409, 'Standup already submitted for today');
    throw error;
  }
  return { employeeId: actor.id, workDate: day };
}

async function list(actor, query) {
  const date = time.date(query.date || time.localDay());
  if (query.employeeId != null || actor.role === 'employee') {
    const worker = await access.employee(actor, query.employeeId ?? actor.id);
    const [rows] = await db.execute('SELECT * FROM employee_standups WHERE work_date = ? AND employee_id = ?', [date, worker.id]);
    return rows;
  }
  const managed = actor.role === 'team_manager';
  const [rows] = await db.execute(
    'SELECT s.* FROM employee_standups s JOIN employees e ON e.id = s.employee_id WHERE s.work_date = ?' +
    (managed ? ' AND e.manager_id = ?' : '') + ' ORDER BY s.employee_id',
    managed ? [date, actor.id] : [date]
  );
  return rows;
}

module.exports = { submit, list };
