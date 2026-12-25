const bcrypt = require('bcryptjs');
const { ROLE_TABLES } = require('../config/roles');
const { transaction, fail, id } = require('./database');
const { stopTimer } = require('./tasks');
const { date } = require('./businessTime');
const presence = require('../sockets/presenceStore');

const extras = {
  ceo: [],
  employee: ['position', 'department', 'joined_date', 'internal_cost_rate', 'manager_id'],
  team_manager: ['department'],
  qa: ['specialty'],
};

function credentials(fields) {
  if (typeof fields.name !== 'string' || !fields.name.trim() || fields.name.length > 150 ||
      typeof fields.email !== 'string' || fields.email.length > 150 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(fields.email) ||
      typeof fields.password !== 'string' || fields.password.length < 8 || bcrypt.truncates(fields.password)) {
    fail(400, 'Provide a valid name, email and password (minimum eight characters, maximum 72 bytes)');
  }
}

async function create(role, fields) {
  if (!Object.hasOwn(ROLE_TABLES, role)) fail(400, 'Invalid role');
  credentials(fields);
  const table = ROLE_TABLES[role];
  const row = { name: fields.name.trim(), email: fields.email.trim().toLowerCase(),
    password: await bcrypt.hash(fields.password, 12) };
  for (const field of extras[role]) {
    if (fields[field] !== undefined) row[field] = fields[field];
  }
  for (const field of ['position', 'department', 'specialty']) {
    if (row[field] != null && (typeof row[field] !== 'string' || row[field].length > 150)) fail(400, 'Invalid ' + field);
  }
  if (row.joined_date != null) date(row.joined_date);
  if (row.manager_id != null) row.manager_id = id(row.manager_id);
  if (row.internal_cost_rate !== undefined &&
      (!Number.isFinite(row.internal_cost_rate) || row.internal_cost_rate < 0 || row.internal_cost_rate > 99999999.99)) fail(400, 'Invalid internal cost rate');
  try {
    return await transaction(async connection => {
      const [result] = await connection.query('INSERT INTO ' + table + ' SET ?', row);
      await connection.execute(
        'INSERT INTO auth_index (email, role, role_table, role_id) VALUES (?, ?, ?, ?)',
        [row.email, role, table, result.insertId]
      );
      return { id: result.insertId, roleTable: table };
    });
  } catch (error) {
    if (error.code === 'ER_DUP_ENTRY') fail(409, 'Email already in use');
    throw error;
  }
}

async function changeActive(actor, role, accountId, active) {
  if (!Object.hasOwn(ROLE_TABLES, role) || typeof active !== 'boolean') fail(400, 'Invalid account or active state');
  if (actor.role !== 'ceo' && (actor.role !== 'team_manager' || role !== 'employee')) fail(403, 'Forbidden');
  const target = id(accountId);
  if (actor.role === role && actor.id === target && !active) fail(409, 'Cannot deactivate your own account');
  const table = ROLE_TABLES[role];
  await transaction(async connection => {
    const scope = actor.role === 'team_manager' ? ' AND manager_id = ?' : '';
    const values = scope ? [target, actor.id] : [target];
    const [[account]] = await connection.execute('SELECT id FROM ' + table + ' WHERE id = ?' + scope + ' FOR UPDATE', values);
    if (!account) fail(404, 'Account not found');
    if (!active && role === 'employee') {
      const [running] = await connection.execute("SELECT * FROM task WHERE assignedTo = ? AND timerState = 'running' FOR UPDATE", [target]);
      for (const task of running) await stopTimer(connection, task, 'stopped', 'account-deactivated');
    }
    await connection.execute('UPDATE ' + table + ' SET is_active = ?, session_version = session_version + 1 WHERE id = ? AND is_active <> ?',
      [active ? 1 : 0, target, active ? 1 : 0]);
  });
  if (!active) presence.disconnectAccount(table, target);
}

module.exports = { create, changeActive };
