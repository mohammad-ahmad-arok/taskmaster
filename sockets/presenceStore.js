const db = require('../config/db');
let io;
const pending = new Map();
const counts = new Map();
const key = (table, id) => table + ':' + id;

function update(table, id, change) {
  const account = key(table, id);
  const previous = counts.get(account) || 0;
  const count = Math.max(0, previous + change);
  if (count) counts.set(account, count);
  else counts.delete(account);
  const status = count ? 'online' : 'offline';
  if (Boolean(previous) !== Boolean(count)) {
    io.emit('presence:update', { roleTable: table, roleId: id, status, at: new Date().toISOString() });
  }
  const operation = (pending.get(account) || Promise.resolve()).then(() => db.promise().execute(
    'INSERT INTO presence_status (role_table, role_id, status, last_seen, socket_count) VALUES (?, ?, ?, UTC_TIMESTAMP(), ?) ' +
    'ON DUPLICATE KEY UPDATE status = VALUES(status), last_seen = UTC_TIMESTAMP(), socket_count = VALUES(socket_count)',
    [table, id, status, count]
  )).catch(error => console.error('Presence update failed:', error.code));
  pending.set(account, operation);
  operation.finally(() => { if (pending.get(account) === operation) pending.delete(account); });
  return Boolean(previous) !== Boolean(count);
}

module.exports = {
  attachIO(server) { io = server; },
  async reset() {
    counts.clear();
    await db.promise().execute("UPDATE presence_status SET status = 'offline', socket_count = 0");
  },
  disconnectAccount(table, id) { io?.in('user:' + key(table, id)).disconnectSockets(true); },
  markOnline: (table, id) => update(table, id, 1),
  markOffline: (table, id) => update(table, id, -1),
  getAll: callback => db.query('SELECT role_table, role_id, status, last_seen FROM presence_status', callback),
};
