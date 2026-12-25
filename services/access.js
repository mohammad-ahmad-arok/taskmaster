const { db, fail, id } = require('./database');

function taskScope(actor, alias = 't') {
  if (actor.role === 'employee') return { sql: alias + '.assignedTo = ?', values: [actor.id] };
  if (actor.role === 'team_manager') return {
    sql: 'EXISTS (SELECT 1 FROM employees team WHERE team.id = ' + alias + '.assignedTo AND team.manager_id = ?)',
    values: [actor.id],
  };
  return { sql: '1 = 1', values: [] };
}

async function task(actor, taskId, connection = db, lock = false) {
  const scope = taskScope(actor);
  const [[row]] = await connection.execute(
    'SELECT t.* FROM task t WHERE t.id = ? AND ' + scope.sql + (lock ? ' FOR UPDATE' : ''),
    [id(taskId), ...scope.values]
  );
  if (!row) fail(404, 'Task not found');
  return row;
}

async function employee(actor, employeeId, connection = db, lock = false) {
  const target = id(employeeId);
  const scope = actor.role === 'team_manager' ? ' AND manager_id = ?' : '';
  if (actor.role === 'employee' && actor.id !== target) fail(404, 'Employee not found');
  const [[row]] = await connection.execute(
    'SELECT id, name, email, manager_id, is_active FROM employees WHERE id = ?' + scope + (lock ? ' FOR UPDATE' : ''),
    scope ? [target, actor.id] : [target]
  );
  if (!row) fail(404, 'Employee not found');
  return row;
}

module.exports = { taskScope, task, employee };
