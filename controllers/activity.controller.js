const db = require('../config/db');
const { employee } = require('../services/access');
const presence = require('../sockets/presenceStore');

// Full activity feed — CEO / team managers / QA only (enforced by route).
exports.getActivityLog = (req, res) => {
  const limit = Math.max(1, Math.min(parseInt(req.query.limit, 10) || 100, 500));
  const scoped = req.user.role === 'team_manager';
  const filter = scoped ? "WHERE (role_table = 'team_managers' AND role_id = ?) OR (role_table = 'employees' AND EXISTS (SELECT 1 FROM employees e WHERE e.id = activity_log.role_id AND e.manager_id = ?)) " : '';
  db.query(
    'SELECT * FROM activity_log ' + filter + 'ORDER BY created_at DESC LIMIT ?',
    scoped ? [req.user.id, req.user.id, limit] : [limit],
    (err, rows) => {
      if (err) return res.status(500).json({ error: 'Database error' });
      res.json({ success: true, data: rows });
    }
  );
};

// Activity for a single account. Employees may only view their own;
// managers/QA/CEO may view anyone's (checked in controller since it
// depends on the :roleTable/:roleId params, not just the route role).
exports.getActivityForAccount = async (req, res) => {
  const { roleTable, roleId } = req.params;
  const requester = req.user;

  const isSelf = requester.roleTable === roleTable && String(requester.id) === String(roleId);
  let isPrivileged = ['ceo', 'qa'].includes(requester.role);
  if (requester.role === 'team_manager' && roleTable === 'employees') {
    await employee(requester, roleId);
    isPrivileged = true;
  }

  if (!isSelf && !isPrivileged) {
    return res.status(403).json({ error: 'Forbidden' });
  }

  db.query(
    'SELECT * FROM activity_log WHERE role_table = ? AND role_id = ? ORDER BY created_at DESC LIMIT 200',
    [roleTable, roleId],
    (err, rows) => {
      if (err) return res.status(500).json({ error: 'Database error' });
      res.json({ success: true, data: rows });
    }
  );
};

// Current online/offline snapshot for every account.
exports.getPresenceSnapshot = (req, res) => {
  presence.getAll((err, rows) => {
    if (err) return res.status(500).json({ error: 'Database error' });
    res.json({ success: true, data: rows });
  });
};
