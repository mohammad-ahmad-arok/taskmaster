const { db, transaction } = require('./database');
const { sendPushToRecipient, sendEmail, buildEmailHtml } = require('../utils/pushService');
const { taskUrlForRoleTable } = require('../utils/taskUrl');
const { ROLE_TABLES } = require('../config/roles');

async function queue(connection, event, { roleTable = 'employees', roleId, type, title, message, taskId = null, email = true }) {
  const [registered] = await connection.execute(
    'INSERT IGNORE INTO notification_events (event_key, created_at) VALUES (?, UTC_TIMESTAMP(3))', [event]
  );
  if (!registered.affectedRows) return false;
  await connection.execute(
    'INSERT INTO notifications (role_table, role_id, type, title, message, task_id) VALUES (?, ?, ?, ?, ?, ?)',
    [roleTable, roleId, type, title, message, taskId]
  );
  for (const medium of email ? ['push', 'email'] : ['push']) {
    await connection.execute(
      'INSERT INTO notification_dispatch (event_key, medium, role_table, role_id, title, body, task_id) VALUES (?, ?, ?, ?, ?, ?, ?)',
      [event, medium, roleTable, roleId, title, message, taskId]
    );
  }
  return true;
}

async function drain() {
  const [rows] = await db.execute("SELECT * FROM notification_dispatch WHERE status = 'queued' ORDER BY id LIMIT 100");
  for (const row of rows) {
    const [claimed] = await db.execute(
      "UPDATE notification_dispatch SET status = 'attempting', attempted_at = UTC_TIMESTAMP(3) WHERE id = ? AND status = 'queued'", [row.id]
    );
    if (!claimed.affectedRows) continue;
    if (row.medium === 'push') require('../sockets/updates').signal(row.role_table, row.role_id, 'notifications');
    let status = 'skipped';
    try {
      if (!Object.values(ROLE_TABLES).includes(row.role_table)) throw new Error('Invalid dispatch account');
      const [[account]] = await db.execute('SELECT email FROM ' + row.role_table + ' WHERE id = ? AND is_active = 1', [row.role_id]);
      if (account) {
        const delivered = row.medium === 'push'
          ? await sendPushToRecipient(row.role_table, row.role_id, { title: row.title, body: row.body,
              data: { url: taskUrlForRoleTable(row.role_table, row.task_id), taskId: row.task_id, eventKey: row.event_key } })
          : await sendEmail(account.email, row.title, buildEmailHtml(row.title, row.body, row.task_id, row.role_table));
        status = delivered === true ? 'delivered' : delivered === false ? 'failed' : 'skipped';
      }
    } catch (error) {
      status = 'failed';
      console.error('Notice delivery failed:', row.id, error.code || error.name);
    }
    await db.execute("UPDATE notification_dispatch SET status = ? WHERE id = ? AND status = 'attempting'", [status, row.id]);
  }
}

const enqueue = (event, data) => transaction(connection => queue(connection, event, data));
module.exports = { queue, enqueue, drain };
