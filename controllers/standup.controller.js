const standups = require('../services/standups');
const { standupSubmitted } = require('../utils/notificationHelper');
exports.submit = async (req, res) => {
  const data = await standups.submit(req.user, req.body || {});
  await standupSubmitted(req.user, data.workDate, Boolean(req.body.blockers.trim()));
  res.status(201).json({ data });
};
exports.list = async (req, res) => res.json({ data: await standups.list(req.user, req.query) });
