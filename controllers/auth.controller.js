const jwt = require('jsonwebtoken');
const bcrypt = require('bcryptjs');
const db = require('../config/db');
const { db: sql } = require('../services/database');
const { ROLE_TABLES } = require('../config/roles');
const { logActivity } = require('../utils/activityLogger');


const roleModels = {
  ceo: require('../models/ceo.model'),
  team_manager: require('../models/teamManager.model'),
  qa: require('../models/qa.model'),
  employee: require('../models/employee.model'),
};

const dummyHash = bcrypt.hashSync('unused login timing comparison', 12);

exports.login = async (req, res) => {
  const { email, password } = req.body || {};
  const reject = () => res.status(401).json({ error: 'Invalid email or password' });
  if (typeof email !== 'string' || !email.trim() || email.length > 150 ||
      typeof password !== 'string' || !password || bcrypt.truncates(password)) return reject();

  const [[index]] = await sql.execute('SELECT role, role_table, role_id FROM auth_index WHERE email = ?', [email.trim()]);
  let account;
  const role = index?.role;
  const roleTable = Object.hasOwn(ROLE_TABLES, role) ? ROLE_TABLES[role] : null;
  if (roleTable && roleTable === index.role_table) {
    [[account]] = await sql.execute(
      'SELECT id, name, email, password, is_active, session_version FROM ' + roleTable + ' WHERE id = ? AND email = ?',
      [index.role_id, email.trim()]
    );
  }
  const valid = await bcrypt.compare(password, account?.password || dummyHash);
  if (!account?.is_active || !valid) return reject();

  await sql.execute('UPDATE ' + roleTable + ' SET last_login = UTC_TIMESTAMP() WHERE id = ?', [account.id]);
  const token = jwt.sign({ id: account.id, email: account.email, role, roleTable, version: account.session_version }, process.env.JWT_SECRET, {
    algorithm: 'HS256', expiresIn: '1d',
  });
  logActivity({ roleTable, roleId: account.id, actorName: account.name, actionType: 'login' });
  res.json({ success: true, data: { token, user: { id: account.id, name: account.name, email: account.email, role } } });
};

// get current user info from the role-specific table
exports.getCurrentUser = (req, res) => {
  const { id, role } = req.user;
  const model = roleModels[role];
  if (!model) return res.status(500).json({ error: 'Account routing error' });

  model.getById(id, (err, results) => {
    if (err) return res.status(500).json({ message: 'Database error' });
    if (results.length === 0) return res.status(404).json({ message: 'User not found' });

    model.updateLastLogin(id, () => {});

    res.json({ success: true, data: { ...results[0], role } });
  });
};

exports.logout = (req, res) => {
  if (req.user) {
    const { roleTable, id, email } = req.user;
    logActivity({ roleTable, roleId: id, actorName: email, actionType: 'logout' });
  }
  res.json({ message: 'Logged out' });
};

// Self-service password change — any authenticated role, own account only.
exports.changePassword = async (req, res) => {
  const { currentPassword, newPassword } = req.body;
  const { id, role, roleTable } = req.user;

  if (typeof currentPassword !== 'string' || !currentPassword || typeof newPassword !== 'string' ||
      bcrypt.truncates(currentPassword) || bcrypt.truncates(newPassword)) {
    return res.status(400).json({ error: 'currentPassword and newPassword are required' });
  }
  if (newPassword.length < 8) {
    return res.status(400).json({ error: 'New password must be at least 8 characters' });
  }

  const model = roleModels[role];
  if (!model) return res.status(500).json({ error: 'Account routing error' });

  model.getByEmailWithSecret(req.user.email, async (err, rows) => {
    if (err) return res.status(500).json({ error: 'Database error' });
    if (rows.length === 0) return res.status(404).json({ error: 'Account not found' });

    const account = rows[0];
    const isMatch = await bcrypt.compare(currentPassword, account.password);
    if (!isMatch) return res.status(401).json({ error: 'Current password is incorrect' });

    const hashed = await bcrypt.hash(newPassword, 10);
    db.query(`UPDATE \`${roleTable}\` SET password = ?, session_version = session_version + 1 WHERE id = ?`, [hashed, id], (updateErr) => {
      if (updateErr) return res.status(500).json({ error: 'Failed to update password' });
      require('../sockets/presenceStore').disconnectAccount(roleTable, id);
      logActivity({ roleTable, roleId: id, actorName: account.name, actionType: 'login', metadata: { event: 'password_changed' } });
      res.json({ success: true, message: 'Password updated successfully' });
    });
  });
};
