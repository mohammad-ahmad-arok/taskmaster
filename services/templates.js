const { transaction, fail, id } = require('./database');
const access = require('./access');
const time = require('./businessTime');

function steps(input) {
  if (!Array.isArray(input) || !input.length || input.length > 100) fail(400, 'Provide 1 to 100 template steps');
  const entries = input.map((step, index) => {
    const sequence = step?.sequenceOrder ?? index + 1;
    const prerequisite = step?.dependsOnSequence ?? null;
    const days = step?.relativeDueDays ?? 0;
    if (!Number.isInteger(sequence) || sequence < 1 || sequence > 10000 ||
        (prerequisite !== null && (!Number.isInteger(prerequisite) || prerequisite >= sequence)) ||
        !Number.isInteger(days) || days < 0 || days > 3650 ||
        typeof step?.title !== 'string' || !step.title.trim() || step.title.length > 200 ||
        (step.description != null && (typeof step.description !== 'string' || step.description.length > 16000))) {
      fail(400, 'Invalid template step');
    }
    return { title: step.title.trim(), description: step.description || null, sequence_order: sequence,
      depends_on_sequence: prerequisite, relative_due_days: days, default_role: step.defaultRole || 'employee',
      requires_qa_review: step.requiresQaReview === true ? 1 : 0,
      requires_client_approval: step.requiresClientApproval === true ? 1 : 0 };
  });
  const used = new Set(entries.map(step => step.sequence_order));
  if (used.size !== entries.length || entries.some(step => step.depends_on_sequence !== null && !used.has(step.depends_on_sequence))) {
    fail(400, 'Duplicate sequence or missing prerequisite');
  }
  return entries;
}

function name(value) {
  if (typeof value !== 'string' || !value.trim() || value.length > 150) fail(400, 'Invalid name');
  return value.trim();
}

async function create(actor, input) {
  const title = name(input.name);
  const rows = steps(input.steps);
  return transaction(async connection => {
    const [template] = await connection.query('INSERT INTO project_templates SET ?',
      { name: title, description: input.description || null, created_by_role: actor.role, created_by_id: actor.id });
    for (const row of rows) await connection.query('INSERT INTO template_tasks SET ?', { ...row, template_id: template.insertId });
    return { id: template.insertId, name: title, stepCount: rows.length };
  });
}

async function apply(actor, input) {
  const title = name(input.name);
  const start = time.date(input.startDate);
  const end = time.date(input.endDate);
  const templateId = id(input.templateId);
  if (end < start || !input.assignments || typeof input.assignments !== 'object' || Array.isArray(input.assignments)) {
    fail(400, 'Invalid project dates or assignments');
  }
  return transaction(async connection => {
    const [[template]] = await connection.execute('SELECT * FROM project_templates WHERE id = ? FOR UPDATE', [templateId]);
    if (!template) fail(404, 'Template not found');
    const [rows] = await connection.execute('SELECT * FROM template_tasks WHERE template_id = ? ORDER BY sequence_order', [templateId]);
    if (!rows.length) fail(400, 'Template has no steps');
    const [project] = await connection.query('INSERT INTO project SET ?', { name: title,
      description: input.description || template.description, start_date: start, end_date: end,
      contract_value: actor.role === 'ceo' ? (input.contractValue ?? 0) : 0, template_id: templateId,
      owner_manager_id: actor.role === 'team_manager' ? actor.id : null });
    const created = new Map();
    for (const step of rows) {
      const assignee = input.assignments[step.sequence_order];
      if (!assignee) fail(400, 'Each step needs an employee assignment');
      const employee = await access.employee(actor, assignee, connection, true);
      if (!employee.is_active) fail(409, 'Employee is inactive');
      const dependency = created.get(step.depends_on_sequence);
      if (step.depends_on_sequence !== null && !dependency) fail(409, 'Invalid template prerequisite');
      const due = time.deadline(time.nextDay(start, step.relative_due_days));
      const [result] = await connection.query('INSERT INTO task SET ?', { title: step.title, description: step.description,
        projectId: project.insertId, projectName: title, assignedTo: employee.id, assignedToName: employee.name,
        deadline: due, dependsOnTaskId: dependency || null, isLocked: dependency ? 1 : 0 });
      created.set(step.sequence_order, result.insertId);
    }
    return { projectId: project.insertId, tasksCreated: rows.length };
  });
}

module.exports = { create, apply };
