const warnings = require('../services/warnings');
const { db } = require('../services/database');
const { levels } = require('../services/notificationText');
exports.list = async (req, res) => res.json({ data: await warnings.list(req.user, req.query.employeeId) });
exports.getPolicy = async (req, res) => {
  const [rows] = await db.execute('SELECT * FROM warning_policy ORDER BY minimum_events');
  res.json({ data: rows.map(row => ({ ...row, levelLabel: levels[row.level] })) });
};
exports.policy = async (req, res) => {
  await warnings.policy(req.params.level, req.body || {});
  res.json({ success: true });
};
exports.decide = async (req, res) => {
  await warnings.decide(req.user, req.params.id, req.body || {});
  res.json({ success: true });
};
exports.respond = async (req, res) => {
  await warnings.respond(req.user, req.params.id, req.body || {});
  res.status(201).json({ success: true });
};
