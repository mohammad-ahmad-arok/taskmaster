const db = require('../config/db');
const Notification = require('../models/notification.model');
const { sendPushToRecipients } = require('./pushService');
const { taskUrlForRoleTable } = require('./taskUrl');

// ─── Save to DB + Send push (bulk) ───────────────────────────────────────────
// notifications: [{ role_table, role_id, type, title, message, task_id }]
const saveAndPushBulk = async (notifications) => {
    if (!notifications || notifications.length === 0) return;

    return new Promise((resolve, reject) => {
        Notification.createBulk(notifications, async (err) => {
            if (err) return reject(err);

            const byRecipient = new Map();
            for (const n of notifications) {
                const key = `${n.role_table}:${n.role_id}`;
                if (!byRecipient.has(key)) byRecipient.set(key, n);
            }

            for (const n of byRecipient.values()) {
                signal(n.role_table, n.role_id, 'notifications');
                const payload = {
                    title: n.title,
                    body: n.message,
                    icon: '/icon-192.png',
                    badge: '/icon-192.png',
                    data: {
                        taskId: n.task_id || null,
                        type: n.type,
                        url: taskUrlForRoleTable(n.role_table, n.task_id),
                    },
                };
                sendPushToRecipients([{ roleTable: n.role_table, roleId: n.role_id }], payload).catch(() => {});
            }
            resolve();
        });
    });
};

const saveAndPush = async (notification) => saveAndPushBulk([notification]);

const { signal } = require('../sockets/updates');
const { ROLE_TABLES } = require('../config/roles');
const sql = db.promise();

const statuses = {
  pending: 'قيد الانتظار', 'in-progress': 'قيد التنفيذ', blocked: 'متوقفة بسبب عائق',
  'pending-internal-review': 'بانتظار المراجعة الداخلية',
  'pending-client-approval': 'بانتظار موافقة العميل',
  rejected: 'أُعيدت للتعديل', completed: 'مكتملة'
};

// A role and an id together identify one account. Never broadcast task contents.
async function publish(actor, topic, audience, notice) {
  const recipients = new Map();
  function include(table, id) {
    if (id) recipients.set(table + ':' + id, {role_table:table, role_id:id});
  }
  if (actor) include(actor.roleTable, actor.id);
  for (const role of audience.roles || []) {
    const table = ROLE_TABLES[role];
    const [rows] = await sql.execute('SELECT id FROM ' + table + ' WHERE is_active = 1');
    rows.forEach(row => include(table, row.id));
  }
  if (audience.employee) {
    const [[worker]] = await sql.execute('SELECT manager_id, is_active FROM employees WHERE id = ?', [audience.employee]);
    if (worker?.is_active && !audience.managementOnly) include('employees', audience.employee);
    if (worker?.manager_id) include('team_managers', worker.manager_id);
  }
  for (const r of recipients.values()) signal(r.role_table, r.role_id, topic);
  if (actor) recipients.delete(actor.roleTable + ':' + actor.id);
  if (notice) await saveAndPushBulk([...recipients.values()].map(r => ({...r, ...notice})));
}

// Notification delivery is best effort and cannot change a committed mutation's result.
function dispatch(job) {
  return job.catch(error => console.error('Workspace notification failed', error.code || error.name));
}

function taskChanged(actor, taskOrId, type, title, detail = '') {
  return dispatch((async () => {
    const task = typeof taskOrId === 'object' ? taskOrId :
      (await sql.execute('SELECT id, title, assignedTo FROM task WHERE id = ?', [taskOrId]))[0][0];
    if (!task) return;
    const message = '«' + task.title + '»' + (detail ? ' · ' + detail : '');
    await publish(actor, 'tasks', {employee:task.assignedTo,roles:['ceo','qa']}, {
      type, title, message, task_id:type === 'task_deleted' ? null : task.id
    });
    if (type === 'status_changed' && detail === statuses.completed) {
      const [children] = await sql.execute('SELECT id,title,assignedTo FROM task WHERE dependsOnTaskId = ? AND isLocked = 0', [task.id]);
      for (const child of children) await publish(actor, 'tasks', {employee:child.assignedTo}, {
        type:'task_unlocked', title:'أصبحت المهمة متاحة', message:child.title, task_id:child.id
      });
    }
  })());
}

function notifyStatusChanged(taskId, status, id, roleTable) {
  return taskChanged({id,roleTable},taskId,'status_changed','تغيّرت حالة المهمة',statuses[status]);
}

function shiftChanged(actor, action) {
  const labels = {'clock-in':'تسجيل حضور','clock-out':'تسجيل انصراف','break-start':'بدء استراحة','break-end':'انتهاء استراحة'};
  return dispatch((async () => {
    const [[worker]] = await sql.execute('SELECT name FROM employees WHERE id = ?', [actor.id]);
    await publish(actor, 'shift', {employee:actor.id,roles:['ceo']}, {
      type:'shift_'+action, title:labels[action], message:worker.name + ' · ' + labels[action]
    });
  })());
}

function attendanceChanged(actor, employee, title, correctionId) {
  return dispatch((async () => {
    if (correctionId) {
      const [[request]] = await sql.execute('SELECT employee_id FROM attendance_corrections WHERE id = ?', [correctionId]);
      employee = request.employee_id;
    }
    const roles = employee ? ['ceo'] : ['ceo','employee','team_manager'];
    const [[worker]] = employee ? await sql.execute('SELECT name FROM employees WHERE id = ?', [employee]) : [[null]];
    await publish(actor, 'shift', {employee, roles}, {
      type:'shift_update', title, message:worker ? worker.name + ' · ' + title : title
    });
  })());
}

function standupSubmitted(actor, date, blocked) {
  return dispatch((async () => {
    const [[employee]] = await sql.execute('SELECT name FROM employees WHERE id = ?', [actor.id]);
    await publish(actor, 'standup', {employee:actor.id,roles:['ceo']}, {
      type:'standup_submitted', title:blocked ? 'تحديث يومي مع عوائق' : 'تحديث يومي جديد',
      message:employee.name + ' · ' + date
    });
  })());
}

function warningChanged(actor, action, warningId, employee) {
  const titles = {
    proposed:'مقترح إنذار للمراجعة', approved:'اعتماد إنذار', rejected:'رفض مقترح إنذار',
    appeal:'اعتراض جديد على إنذار', response:'رد جديد على إنذار', policy:'تعديل سلّم الإنذارات'
  };
  return dispatch((async () => {
    if (action === 'approved') {
      // The employee notice was already persisted by the decision transaction.
      signal('employees', employee, 'warnings');
      signal('employees', employee, 'notifications');
    }
    await publish(actor, 'warnings', {roles:['ceo'], employee, managementOnly:true}, {
      type:'warning_' + action, title:titles[action],
      message:warningId ? 'مراجعة الإنذار رقم ' + warningId : 'تم تحديث إعدادات الحضور'
    });
  })());
}

function activityChanged(roleTable, roleId) {
  const employee = roleTable === 'employees' ? roleId : null;
  return dispatch(publish({roleTable,id:roleId}, 'activity', {roles:['ceo','qa'], employee}));
}

function workspaceChanged(actor,topic,title,employee) {
  const roles = topic === 'templates' ? ['ceo','team_manager'] :
    ['projects','team'].includes(topic) ? ['ceo','qa'] : ['ceo'];
  return dispatch(publish(actor,topic,{roles,employee,managementOnly:true},{type:topic+'_changed',title,message:title}));
}

async function templateApplied(actor,projectId) {
  return dispatch((async () => {
    const [tasks] = await sql.execute('SELECT id,title,assignedTo FROM task WHERE projectId = ?', [projectId]);
    for (const task of tasks) await taskChanged(actor, task, 'task_assigned', 'مهمة جديدة من قالب');
  })());
}

module.exports = { activityChanged, warningChanged, standupSubmitted, attendanceChanged, saveAndPush, saveAndPushBulk, taskChanged, notifyStatusChanged, shiftChanged, workspaceChanged, templateApplied };
