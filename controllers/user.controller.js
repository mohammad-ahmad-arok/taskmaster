const { workspaceChanged } = require('../utils/notificationHelper');
// Account management across the four separate role tables.
// Creation hierarchy (enforced below, on top of route-level RBAC):
//   - ceo          -> may create team_manager, qa, employee
//   - team_manager -> may create employee only (and only within their own team)
const db = require('../config/db');
const { createAccount } = require('../utils/createAccount');
const { changeActive } = require('../services/accounts');


const CREATION_PERMISSIONS = {
  ceo: ['ceo', 'team_manager', 'qa', 'employee'],
  team_manager: ['employee'],
};

// GET /api/user/getall — a lightweight directory (name/email/role only,
// no passwords, no financial data) assembled by unioning the four tables.
// Available to ceo/team_manager/qa for assigning tasks etc.
exports.getUsers = (req, res) => {
  if (req.user.role === 'team_manager') {
    db.query("SELECT id, name, email, 'employee' AS role FROM employees WHERE manager_id = ? ORDER BY name",
      [req.user.id], (err, rows) => err ? res.status(500).json({ error: 'Database Error' }) : res.json({ success: true, data: rows }));
    return;
  }
  const sql = `
    SELECT id, name, email, 'ceo' AS role FROM ceo
    UNION ALL
    SELECT id, name, email, 'team_manager' AS role FROM team_managers
    UNION ALL
    SELECT id, name, email, 'qa' AS role FROM qa_reviewers
    UNION ALL
    SELECT id, name, email, 'employee' AS role FROM employees
    ORDER BY role, name
  `;
  db.query(sql, (err, results) => {
    if (err) return res.status(500).json({ error: 'Database Error' });
    res.json({ success: true, data: results });
  });
};

// POST /api/user/addnew — create an account in the role table requested.
exports.createUser = async (req, res) => {
  const { name, email, password, role, ...extra } = req.body;
  const requester = req.user; // { id, role, roleTable }

  if (!name || !email || !password || !role) {
    return res.status(400).json({ error: 'name, email, password, and role are required' });
  }

  const allowedTargets = CREATION_PERMISSIONS[requester.role] || [];
  if (!allowedTargets.includes(role)) {
    return res.status(403).json({ error: `Forbidden: ${requester.role} may not create ${role} accounts` });
  }

  // team_manager-created employees are auto-attached to that manager's team.
  const fields = { name, email, password };
  if (role === 'employee') {
    fields.position = extra.position || null;
    fields.department = extra.department || null;
    fields.joined_date = extra.joined_date || null;
    fields.internal_cost_rate = requester.role === 'ceo' ? (extra.internalCostRate ?? 0) : 0; // CEO sets this later via financial module
    fields.manager_id = requester.role === 'team_manager' ? requester.id : (extra.managerId || null);
  }
  if (role === 'team_manager') {
    fields.department = extra.department || null;
  }
  if (role === 'qa') {
    fields.specialty = extra.specialty || null;
  }

  createAccount(role, fields, (err, created) => {
    if (err) {
      if (err.expose) return res.status(err.status).json({ error: err.message });
      console.error('createAccount error:', err);
      return res.status(500).json({ error: 'Error creating account' });
    }

    workspaceChanged(requester, 'team', 'تم إنشاء حساب جديد', role === 'employee' ? created.id : null);

    res.status(201).json({
      success: true,
      data: { id: created.id, name, email, role },
    });
  });
};

// DELETE /api/user/delete/:id — requires ?role= query param since ids are
// no longer unique across a single table.
exports.deleteUser = async (req, res) => {
  await changeActive(req.user, req.query.role, req.params.id, false);
  workspaceChanged(req.user, 'team', 'تم تعطيل حساب', req.query.role === 'employee' ? req.params.id : null);
  res.json({ message: 'Account deactivated' });
};

exports.setActive = async (req, res) => {
  await changeActive(req.user, req.query.role, req.params.id, req.body?.active);
  workspaceChanged(req.user, 'team', 'تغيّرت حالة حساب', req.query.role === 'employee' ? req.params.id : null);
  res.json({ success: true });
};
