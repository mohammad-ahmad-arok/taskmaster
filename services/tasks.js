const { db, transaction, fail, id } = require('./database');
const access = require('./access');
const { deadline, localDay } = require('./businessTime');
const attendance = require('./attendanceState');

const transitions = {
  pending: ['in-progress', 'blocked'],
  'in-progress': ['pending-internal-review', 'blocked'],
  blocked: ['pending', 'in-progress'],
  rejected: ['in-progress', 'blocked'],
};
const categories = ['waiting-manager', 'client', 'material', 'technical'];
const priorities = ['low', 'normal', 'high', 'urgent'];

async function stopTimer(connection, task, state, reason, at = new Date()) {
  if (task.timerState !== 'running' || !task.timerStartedAt) return false;
  const endedAt = await attendance.timerEnd(connection, task, at);
  const capped = endedAt < at;
  const stopReason = capped ? 'shift-end' : reason;
  const elapsed = Math.max(0, Math.floor((endedAt - task.timerStartedAt) / 1000));
  const [entry] = await connection.execute(
    'UPDATE task_time_entries SET ended_at = ?, stop_reason = ? WHERE task_id = ? AND ended_at IS NULL',
    [endedAt, stopReason, task.id]
  );
  if (!entry.affectedRows && task.assignedTo) {
    await connection.execute(
      'INSERT INTO task_time_entries (task_id, employee_id, started_at, ended_at, stop_reason) VALUES (?, ?, ?, ?, ?)',
      [task.id, task.assignedTo, task.timerStartedAt, endedAt, stopReason]
    );
  }
  await connection.execute(
    'UPDATE task SET timerState = ?, timerStartedAt = NULL, actualTimeSpentSeconds = actualTimeSpentSeconds + ? WHERE id = ?',
    [capped ? 'stopped' : state, elapsed, task.id]
  );
  return true;
}

async function stopEmployeeTimers(connection, employeeId, reason, at, workDate = null) {
  const [running] = await connection.execute(
    "SELECT * FROM task WHERE assignedTo = ? AND timerState = 'running' FOR UPDATE", [employeeId]
  );
  for (const task of running) {
    if (!workDate || (task.timerStartedAt && localDay(task.timerStartedAt) === workDate)) {
      await stopTimer(connection, task, 'stopped', reason, at);
    }
  }
}

async function lockedTask(actor, taskId, connection) {
  const original = await access.task(actor, taskId, connection);
  if (original.assignedTo) {
    await connection.execute('SELECT id FROM employees WHERE id = ? FOR UPDATE', [original.assignedTo]);
  }
  return access.task(actor, taskId, connection, true);
}

async function changeStatus(actor, taskId, { status, reason, category }) {
  if (typeof status !== 'string') fail(400, 'Valid status required');
  if (['completed', 'pending-client-approval', 'rejected'].includes(status)) fail(403, 'Use the review endpoint');
  if (status === 'blocked' && (!categories.includes(category) || typeof reason !== 'string' || !reason.trim() || reason.length > 1000)) {
    fail(400, 'Blocked tasks require a category and reason');
  }
  if (!['employee', 'team_manager', 'ceo'].includes(actor.role)) fail(403, 'Forbidden');

  return transaction(async connection => {
    const task = await lockedTask(actor, taskId, connection);
    if (task.isLocked && !['pending', 'blocked'].includes(status)) fail(423, 'Task dependency is incomplete');
    if (!transitions[task.status]?.includes(status)) fail(409, 'Invalid task status transition');
    const at = new Date();
    if (task.status === 'in-progress') await stopTimer(connection, task, 'stopped', 'status-change', at);
    if (task.status === 'blocked') {
      await connection.execute('UPDATE task_block_intervals SET ended_at = ? WHERE task_id = ? AND ended_at IS NULL', [at, task.id]);
    }
    if (status === 'blocked') {
      await connection.execute('INSERT INTO task_block_intervals (task_id, category, reason, started_at) VALUES (?, ?, ?, ?)',
        [task.id, category, reason.trim(), at]);
    }
    await connection.execute('UPDATE task SET status = ? WHERE id = ?', [status, task.id]);
    return task;
  });
}

async function review(actor, taskId, { decision, revisionNotes }) {
  if (!['qa', 'team_manager', 'ceo'].includes(actor.role)) fail(403, 'Forbidden');
  if (!['approve', 'reject'].includes(decision)) fail(400, 'Invalid review decision');
  if (decision === 'reject' && (typeof revisionNotes !== 'string' || !revisionNotes.trim() || revisionNotes.length > 10000)) {
    fail(400, 'Revision notes are required');
  }
  return transaction(async connection => {
    const task = await lockedTask(actor, taskId, connection);
    if (!['pending-internal-review', 'pending-client-approval'].includes(task.status)) fail(409, 'Task is not awaiting review');
    const status = decision === 'reject' ? 'rejected' :
      task.status === 'pending-internal-review' ? 'pending-client-approval' : 'completed';
    await connection.execute('UPDATE task SET status = ?, reviewerRole = ?, reviewerId = ?, revisionNotes = ? WHERE id = ?',
      [status, actor.role, actor.id, decision === 'reject' ? revisionNotes.trim() : null, task.id]);
    if (status === 'completed') await connection.execute('UPDATE task SET isLocked = 0 WHERE dependsOnTaskId = ?', [task.id]);
    return { taskId: task.id, status };
  });
}

async function timer(actor, taskId, action) {
  if (actor.role !== 'employee') fail(403, 'Only the assignee can operate a timer');
  return transaction(async connection => {
    const task = await lockedTask(actor, taskId, connection);
    if (action === 'start') {
      if (task.isLocked) fail(423, 'Task dependency is incomplete');
      if (task.status !== 'in-progress') fail(409, 'Task must be in progress');
      const at = new Date();
      const record = await attendance.openAttendance(connection, actor.id, localDay(at), true);
      if (!record || record.scheduled_end <= at) fail(409, 'يلزم تسجيل حضور مفتوح قبل نهاية الدوام لتشغيل المؤقت');
      if (await attendance.activeBreak(connection, record.id)) fail(409, 'لا يمكن تشغيل المؤقت أثناء الاستراحة');
      const [[running]] = await connection.execute(
        "SELECT id FROM task WHERE assignedTo = ? AND timerState = 'running' LIMIT 1 FOR UPDATE",
        [actor.id]
      );
      if (running) fail(409, 'A timer is already running');
      await connection.execute("UPDATE task SET timerState = 'running', timerStartedAt = ? WHERE id = ?", [at, task.id]);
      await connection.execute(
        'INSERT INTO task_time_entries (task_id, employee_id, started_at) VALUES (?, ?, ?)', [task.id, actor.id, at]
      );
    } else if (!await stopTimer(connection, task, action, action)) {
      fail(409, 'Timer is not currently running');
    }
    const [[state]] = await connection.execute(
      'SELECT timerState, timerStartedAt, actualTimeSpentSeconds, assignedTo FROM task WHERE id = ?', [task.id]
    );
    return state;
  });
}

async function settings(actor, taskId, input) {
  if (!['ceo', 'team_manager'].includes(actor.role)) fail(403, 'Forbidden');
  if (!priorities.includes(input.priority) ||
      (input.hardDeadline != null && typeof input.hardDeadline !== 'string')) fail(400, 'Invalid priority or hard deadline');
  const hard = input.hardDeadline == null ? null : deadline(input.hardDeadline);
  return transaction(async connection => {
    const task = await lockedTask(actor, taskId, connection);
    await connection.execute('UPDATE task SET priority = ?, hard_deadline = ? WHERE id = ?', [input.priority, hard, task.id]);
  });
}

async function estimate(actor, taskId, { minutes, approve }) {
  if (!Number.isInteger(minutes) || minutes < 1 || minutes > 525600) fail(400, 'Invalid estimate minutes');
  if (approve ? !['ceo', 'team_manager'].includes(actor.role) : actor.role !== 'employee') fail(403, 'Forbidden');
  return transaction(async connection => {
    const task = await lockedTask(actor, taskId, connection);
    if (approve && task.proposed_estimate_minutes === null) fail(409, 'No estimate has been submitted');
    const column = approve ? 'approved_estimate_minutes' : 'proposed_estimate_minutes';
    await connection.execute('UPDATE task SET ' + column + ' = ? WHERE id = ?', [minutes, task.id]);
  });
}

async function metrics(actor, taskId) {
  const task = await access.task(actor, taskId);
  const [[blocked]] = await db.execute(
    'SELECT COALESCE(SUM(TIMESTAMPDIFF(SECOND, started_at, COALESCE(ended_at, UTC_TIMESTAMP()))), 0) AS seconds ' +
    'FROM task_block_intervals WHERE task_id = ?', [id(taskId)]
  );
  const endedAt = task.timerStartedAt ? await attendance.timerEnd(db, task, new Date()) : null;
  return { proposedEstimateMinutes: task.proposed_estimate_minutes, approvedEstimateMinutes: task.approved_estimate_minutes,
    actualSeconds: task.actualTimeSpentSeconds + (task.timerStartedAt ? Math.max(0, Math.floor((endedAt - task.timerStartedAt) / 1000)) : 0),
    blockedSeconds: Number(blocked.seconds) };
}

module.exports = { changeStatus, review, timer, stopTimer, stopEmployeeTimers, settings, estimate, metrics };
