const { attendanceChanged } = require('../utils/notificationHelper');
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
  attendanceChanged(req.user, req.params.employeeId, 'تعديل جدول الدوام');
  res.json({ success: true });
};
exports.holiday = async (req, res) => {
  await attendance.setException(req.user, null, req.params.date, req.body || {});
  attendanceChanged(req.user, null, 'تحديث العطل الرسمية');
  res.json({ success: true });
};
exports.leave = async (req, res) => {
  await attendance.setException(req.user, req.params.employeeId, req.params.date, req.body || {});
  attendanceChanged(req.user, req.params.employeeId, 'تسجيل إجازة معتمدة');
  res.json({ success: true });
};
exports.request = async (req, res) => {
  const id = await attendance.requestCorrection(req.user, req.body || {});
  attendanceChanged(req.user, req.user.id, 'طلب تصحيح دوام');
  res.status(201).json({ data: { id } });
};
exports.decide = async (req, res) => {
  await attendance.decideCorrection(req.user, req.params.id, req.body || {});
  attendanceChanged(req.user, null, req.body.decision === 'approved' ? 'قبول تصحيح الدوام' : 'رفض تصحيح الدوام', req.params.id);
  res.json({ success: true });
};
exports.list = kind => async (req, res) =>
  res.json({ data: await attendance.list(req.user, req.query.employeeId, kind) });
