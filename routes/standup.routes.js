const router = require('express').Router();
const auth = require('../middlewares/auth');
const { requireRole } = require('../middlewares/rbac');
const controller = require('../controllers/standup.controller');
router.post('/', auth, requireRole('employee'), controller.submit);
router.get('/', auth, requireRole('employee', 'team_manager', 'ceo'), controller.list);
module.exports = router;
