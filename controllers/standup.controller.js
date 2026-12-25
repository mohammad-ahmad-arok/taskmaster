const standups = require('../services/standups');
exports.submit = async (req, res) => res.status(201).json({ data: await standups.submit(req.user, req.body || {}) });
exports.list = async (req, res) => res.json({ data: await standups.list(req.user, req.query) });
