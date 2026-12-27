const { db, fail, id } = require('./database');
const access = require('./access');

let broadcast = async () => {};

async function membership(actor, channel) {
  if (channel === 'general') return channel;
  const match = typeof channel === 'string' && /^project-([1-9]\d*)$/.exec(channel);
  if (!match) fail(400, 'Invalid chat channel');
  const project = id(match[1]);
  if (actor.role === 'qa') fail(404, 'Chat channel not found');
  const scope = access.taskScope(actor);
  const owner = actor.role === 'team_manager' ? 'p.owner_manager_id = ? OR ' : '';
  const filter = actor.role === 'ceo' ? '1 = 1' :
    owner + 'EXISTS (SELECT 1 FROM task t WHERE t.projectId = p.id AND ' + scope.sql + ')';
  const values = actor.role === 'ceo' ? [] : [...(owner ? [actor.id] : []), ...scope.values];
  const [[row]] = await db.execute('SELECT p.id FROM project p WHERE p.id = ? AND (' + filter + ')', [project, ...values]);
  if (!row) fail(404, 'Chat channel not found');
  return channel;
}

function cursor(value) {
  const input = String(value);
  if (!/^[1-9]\d{0,18}$/.test(input) || BigInt(input) > 9223372036854775807n) fail(400, 'Invalid message identifier');
  return input;
}

async function history(actor, channel, query) {
  await membership(actor, channel);
  const before = query.before == null ? null : cursor(query.before);
  const limit = Number(query.limit ?? 50);
  if (!Number.isInteger(limit) || limit < 1 || limit > 100) fail(400, 'Invalid history limit');
  const [rows] = await db.execute(
    'SELECT CAST(id AS CHAR) AS id, channel, sender_table, sender_id, body, created_at FROM chat_messages ' +
    'WHERE channel = ? AND (? IS NULL OR id < CAST(? AS UNSIGNED)) ORDER BY chat_messages.id DESC LIMIT ?',
    [channel, before, before, limit + 1]
  );
  const page = rows.slice(0, limit);
  return { messages: page, nextBefore: rows.length > limit ? page.at(-1).id : null };
}

async function send(actor, channel, body) {
  await membership(actor, channel);
  if (typeof body !== 'string' || !body.trim() || body.length > 4000) fail(400, 'Invalid message');
  const at = new Date();
  const [result] = await db.execute(
    'INSERT INTO chat_messages (channel, sender_table, sender_id, body, created_at) VALUES (?, ?, ?, ?, ?)',
    [channel, actor.roleTable, actor.id, body.trim(), at]
  );
  const event = { id: String(result.insertId), channel, sender_table: actor.roleTable, sender_id: actor.id, body: body.trim(), created_at: at };
  broadcast(event).catch(error => console.error('Chat broadcast failed:', error.code || error.name));
  return event;
}

async function read(actor, channel, messageId) {
  await membership(actor, channel);
  const target = cursor(messageId);
  const [[row]] = await db.execute('SELECT id FROM chat_messages WHERE channel = ? AND id = ?', [channel, target]);
  if (!row) fail(404, 'Message not found');
  await db.execute(
    'INSERT INTO chat_read_cursors (channel, role_table, role_id, message_id) VALUES (?, ?, ?, ?) ' +
    'ON DUPLICATE KEY UPDATE message_id = GREATEST(message_id, VALUES(message_id))',
    [channel, actor.roleTable, actor.id, target]
  );
  require('../sockets/updates').signal(actor.roleTable, actor.id, 'chat');
}

async function unread(actor, channel) {
  await membership(actor, channel);
  const [[row]] = await db.execute(
    'SELECT COUNT(*) AS count FROM chat_messages m LEFT JOIN chat_read_cursors r ' +
    'ON r.channel = m.channel AND r.role_table = ? AND r.role_id = ? ' +
    'WHERE m.channel = ? AND m.id > COALESCE(r.message_id, 0) AND NOT (m.sender_table = ? AND m.sender_id = ?)',
    [actor.roleTable, actor.id, channel, actor.roleTable, actor.id]
  );
  return Number(row.count);
}

async function channels(actor) {
  if (actor.role === 'qa') return [{ channel: 'general', name: 'General' }];
  const scope = access.taskScope(actor);
  const owns = actor.role === 'team_manager';
  const conditions = actor.role === 'ceo' ? '1 = 1' :
    (owns ? 'p.owner_manager_id = ? OR ' : '') + 'EXISTS (SELECT 1 FROM task t WHERE t.projectId = p.id AND ' + scope.sql + ')';
  const [projects] = await db.execute('SELECT p.id, p.name FROM project p WHERE ' + conditions + ' ORDER BY p.id',
    [...(owns ? [actor.id] : []), ...scope.values]);
  return [{ channel: 'general', name: 'General' }, ...projects.map(row => ({ channel: 'project-' + row.id, name: row.name }))];
}

module.exports = { membership, history, send, read, unread, channels, attachBroadcast: fn => { broadcast = fn; } };
