const router = require('express').Router();
const auth = require('../middlewares/auth');
const { requireRole } = require('../middlewares/rbac');
const controller = require('../controllers/attendance.controller');

router.use(auth);
for (const action of ['clock-in', 'clock-out', 'break-start', 'break-end']) {
  router.post('/' + action, requireRole('employee'), controller.punch(action));
}
router.get('/report', requireRole('employee', 'team_manager', 'ceo'), controller.report);
router.get('/audit', requireRole('employee', 'team_manager', 'ceo'), controller.list('audit'));
router.get('/corrections', requireRole('employee', 'team_manager', 'ceo'), controller.list('corrections'));
router.post('/corrections', requireRole('employee'), controller.request);
router.put('/corrections/:id/decision', requireRole('team_manager', 'ceo'), controller.decide);
router.put('/schedule/:employeeId', requireRole('ceo'), controller.schedule);
router.put('/holidays/:date', requireRole('ceo'), controller.holiday);
router.put('/leave/:employeeId/:date', requireRole('team_manager', 'ceo'), controller.leave);

module.exports = router;
