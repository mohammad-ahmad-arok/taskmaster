const { db, transaction, fail, id } = require('./database');
const access = require('./access');
const { queue } = require('./noticeQueue');
const time = require('./businessTime');
const text = require('./notificationText');

const levels = Object.keys(text.levels);
const lateFormula = 'TIMESTAMPDIFF(MINUTE, scheduled_start, clock_in) - CAST(grace_minutes AS SIGNED)';
const incident = "(attendance_status = 'absent' OR " + lateFormula + ' > 0)';
const incidentKind = "CASE WHEN attendance_status = 'absent' THEN 'absence' ELSE 'lateness' END";

async function evaluate() {
  const earliest = time.nextDay(time.localDay(), -365);
  const [candidates] = await db.execute(
    'SELECT a.id, a.employee_id FROM attendance_days a JOIN employees e ON e.id = a.employee_id AND e.is_active = 1 ' +
    'LEFT JOIN notification_events n ON n.event_key = CONCAT(' + incidentKind + ', CHAR(58), a.id) WHERE a.scheduled_workday = TRUE ' +
    'AND a.work_date >= ? AND n.event_key IS NULL AND ' + incident + ' ORDER BY a.work_date, a.id LIMIT 100', [earliest]
  );
  for (const candidate of candidates) {
    const proposal = await transaction(async connection => {
      const [[employee]] = await connection.execute('SELECT id FROM employees WHERE id = ? AND is_active = 1 FOR UPDATE', [candidate.employee_id]);
      if (!employee) return;
      const [[record]] = await connection.execute(
        'SELECT id, DATE_FORMAT(work_date, \'%Y-%m-%d\') AS work_date, ' + lateFormula + ' AS minutes, ' + incidentKind + ' AS kind ' +
        'FROM attendance_days WHERE id = ? AND scheduled_workday = TRUE AND ' + incident + ' FOR UPDATE', [candidate.id]
      );
      if (!record) return;
      return registerIncident(connection, employee.id, record);
    });
    if (proposal) await require('../utils/notificationHelper').warningChanged(null, 'proposed', proposal, candidate.employee_id);
  }
}

async function registerIncident(connection, employeeId, record) {
  const registered = await queue(connection, record.kind + ':' + record.id, {
    roleId: employeeId,
    type: record.kind === 'absence' ? 'attendance_absent' : 'attendance_late',
    ...text.attendanceNotice(record.kind, record),
  });
  if (!registered) return;
  const [policy] = await connection.execute('SELECT * FROM warning_policy WHERE enabled = TRUE ORDER BY minimum_events DESC');
  for (const rule of policy) {
    const since = time.nextDay(record.work_date, 1 - rule.lookback_days);
    const [events] = await connection.execute('SELECT id, ' + incidentKind + ' AS kind FROM attendance_days WHERE employee_id = ? AND scheduled_workday = TRUE ' +
      'AND work_date BETWEEN ? AND ? AND ' + incident + ' ORDER BY work_date', [employeeId, since, record.work_date]);
    if (events.length < rule.minimum_events) continue;
    const [[previous]] = await connection.execute('SELECT id FROM workplace_warnings WHERE employee_id = ? AND level = ? ' +
      "AND status IN ('proposed','approved') AND created_at >= DATE_SUB(UTC_TIMESTAMP(), INTERVAL ? DAY) LIMIT 1",
      [employeeId, rule.level, rule.lookback_days]);
    if (previous) break;
    const [insert] = await connection.execute('INSERT INTO workplace_warnings (employee_id, attendance_id, level, evidence, created_at) VALUES (?, ?, ?, ?, UTC_TIMESTAMP(3)) ON DUPLICATE KEY UPDATE id = id',
      [employeeId, record.id, rule.level, JSON.stringify({ datesFrom: since, datesTo: record.work_date, attendanceIds: events.map(event => event.id), attendanceEvents: events })]);
    return insert.insertId;
  }
}

async function policy(level, input) {
  const { minimumEvents, lookbackDays, enabled } = input;
  if (!levels.includes(level) || !Number.isInteger(minimumEvents) || minimumEvents < 1 || minimumEvents > 365 ||
      !Number.isInteger(lookbackDays) || lookbackDays < minimumEvents || lookbackDays > 365 || typeof enabled !== 'boolean') fail(400, 'إعدادات سياسة التنبيهات غير صالحة');
  await db.execute('UPDATE warning_policy SET minimum_events = ?, lookback_days = ?, enabled = ? WHERE level = ?',
    [minimumEvents, lookbackDays, enabled ? 1 : 0, level]);
}

async function list(actor, employeeId) {
  const self = actor.role === 'employee';
  const worker = self || employeeId != null ? await access.employee(actor, employeeId ?? actor.id) : null;
  const managed = actor.role === 'team_manager';
  const condition = worker ? ' AND w.employee_id = ?' : managed ? ' AND e.manager_id = ?' : '';
  const [rows] = await db.execute('SELECT w.* FROM workplace_warnings w JOIN employees e ON e.id = w.employee_id WHERE ' +
    (self ? "w.status = 'approved'" : '1 = 1') + condition + ' ORDER BY w.id DESC LIMIT 100',
    worker ? [worker.id] : managed ? [actor.id] : []);
  for (const row of rows) {
    const [responses] = await db.execute('SELECT * FROM warning_responses WHERE warning_id = ? ORDER BY id', [row.id]);
    row.responses = responses.map(response => ({ ...response, kindLabel: response.kind === 'appeal' ? 'اعتراض' : 'رد' }));
    row.levelLabel = text.levels[row.level];
    row.statusLabel = text.warningStatuses[row.status];
  }
  return rows;
}

async function decide(actor, warningId, input) {
  const { decision, reason } = input;
  if (!['approved', 'rejected'].includes(decision) || typeof reason !== 'string' || !reason.trim() || reason.length > 1000) {
    fail(400, 'يجب تحديد القرار وذكر السبب');
  }
  return transaction(async connection => {
    const [[initial]] = await connection.execute('SELECT employee_id FROM workplace_warnings WHERE id = ?', [id(warningId)]);
    if (!initial) fail(404, 'لم يُعثر على التنبيه');
    await access.employee(actor, initial.employee_id, connection, true);
    const [[warning]] = await connection.execute('SELECT * FROM workplace_warnings WHERE id = ? FOR UPDATE', [id(warningId)]);
    if (warning.status !== 'proposed') fail(409, 'سبق البت في هذا التنبيه');
    if (decision === 'approved') {
      const stored = typeof warning.evidence === 'string' ? JSON.parse(warning.evidence) : warning.evidence;
      const evidence = stored.attendanceEvents || stored.attendanceIds.map(id => ({ id, kind: 'lateness' }));
      const [current] = await connection.query(
        'SELECT id, ' + incidentKind + ' AS kind FROM attendance_days WHERE employee_id = ? AND scheduled_workday = TRUE ' +
        'AND id IN (?) AND ' + incident, [warning.employee_id, evidence.map(event => event.id)]
      );
      const expected = new Map(evidence.map(event => [event.id, event.kind]));
      if (current.length !== expected.size || current.some(event => expected.get(event.id) !== event.kind)) {
        fail(409, 'تغيّر سجل الحضور المرتبط بهذا التنبيه. ارفض المقترح وراجع السجل المصحّح.');
      }
    }
    await connection.execute('UPDATE workplace_warnings SET status = ?, reviewer_role = ?, reviewer_id = ?, decision_reason = ?, decided_at = UTC_TIMESTAMP(3) WHERE id = ?',
      [decision, actor.role, actor.id, reason.trim(), warning.id]);
    if (decision === 'approved') {
      await queue(connection, 'warning:' + warning.id, { roleId: warning.employee_id, type: 'attendance_warning',
        ...text.warningNotice(warning.level) });
    }
    return warning.employee_id;
  });
}

async function respond(actor, warningId, input) {
  const { kind, body } = input;
  if (!['response', 'appeal'].includes(kind) || typeof body !== 'string' || !body.trim() || body.length > 3000) fail(400, 'الرد أو الاعتراض غير صالح');
  return transaction(async connection => {
    const [[warning]] = await connection.execute(
      "SELECT id FROM workplace_warnings WHERE id = ? AND employee_id = ? AND status = 'approved' FOR UPDATE", [id(warningId), actor.id]
    );
    if (!warning) fail(404, 'لم يُعثر على التنبيه');
    const [result] = await connection.execute('INSERT IGNORE INTO warning_responses (warning_id, kind, body, created_at) VALUES (?, ?, ?, UTC_TIMESTAMP(3))',
      [warning.id, kind, body.trim()]);
    if (!result.affectedRows) fail(409, 'سبق تقديم رد من هذا النوع');
  });
}

module.exports = { evaluate, registerIncident, policy, list, decide, respond };
