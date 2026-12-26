const attendance = require('../services/attendance');
const { report } = require('../services/attendanceReports');

exports.punch = action => async (req, res) => {
  const data = await attendance.punches(req.user, action);
  require('../utils/notificationHelper').shiftChanged(req.user, action);
  res.json({ data });
};
exports.report = async (req, res) => res.json({ data: await report(req.user, req.query) });
exports.schedule = async (req, res) => {
  await attendance.setSchedule(req.user, req.params.employeeId, req.body || {});
  res.json({ success: true });
};
exports.holiday = async (req, res) => {
  await attendance.setException(req.user, null, req.params.date, req.body || {});
  res.json({ success: true });
};
exports.leave = async (req, res) => {
  await attendance.setException(req.user, req.params.employeeId, req.params.date, req.body || {});
  res.json({ success: true });
};
exports.request = async (req, res) => {
  res.status(201).json({ data: { id: await attendance.requestCorrection(req.user, req.body || {}) } });
};
exports.decide = async (req, res) => {
  await attendance.decideCorrection(req.user, req.params.id, req.body || {});
  res.json({ success: true });
};
exports.list = kind => async (req, res) =>
  res.json({ data: await attendance.list(req.user, req.query.employeeId, kind) });
