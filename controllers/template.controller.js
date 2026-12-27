const { workspaceChanged, templateApplied } = require('../utils/notificationHelper');
const Template = require('../models/template.model');
const templates = require('../services/templates');

exports.createTemplate = async (req, res) => {
  const data = await templates.create(req.user, req.body || {});
  workspaceChanged(req.user, 'templates', 'تم إنشاء قالب جديد');
  res.status(201).json({ success: true, data });
};

exports.listTemplates = (req, res) => {
  Template.getAll((err, rows) => {
    if (err) return res.status(500).json({ error: 'Database error' });
    res.json({ success: true, data: rows });
  });
};

exports.getTemplate = (req, res) => {
  Template.getOneWithSteps(req.params.id, (err, template) => {
    if (err) return res.status(404).json({ error: 'Template not found' });
    res.json({ success: true, data: template });
  });
};

exports.createProjectFromTemplate = async (req, res) => {
  const data = await templates.apply(req.user, req.body || {});
  templateApplied(req.user, data.projectId);
  res.status(201).json({ success: true, data });
};
