const jwt = require('jsonwebtoken');
const { db, fail } = require('./database');
const { ROLE_TABLES } = require('../config/roles');

async function authenticate(token) {
  let claims;
  try {
    claims = jwt.verify(token, process.env.JWT_SECRET, { algorithms: ['HS256'] });
  } catch {
    fail(401, 'Authentication required');
  }
  const { id, email, role, roleTable, exp, version } = claims;
  if (!Object.hasOwn(ROLE_TABLES, role) || ROLE_TABLES[role] !== roleTable ||
      !Number.isInteger(version) || !Number.isSafeInteger(id) || typeof email !== 'string' || !Number.isFinite(exp)) {
    fail(401, 'Authentication required');
  }
  const [[account]] = await db.execute(
    'SELECT a.id, a.email FROM auth_index i JOIN ' + roleTable + ' a ON a.id = i.role_id AND a.email = i.email ' +
    'WHERE i.role_table = ? AND i.role = ? AND i.role_id = ? AND i.email = ? AND a.is_active = 1 AND a.session_version = ?',
    [roleTable, role, id, email, version]
  );
  if (!account) fail(401, 'Authentication required');
  return { ...account, role, roleTable, exp };
}

module.exports = { authenticate };
