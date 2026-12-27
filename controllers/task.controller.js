const db = require('../config/db');
const access = require('../services/access');
const { db: sql, id, fail, transaction } = require('../services/database');
const tasks = require('../services/tasks');
const { deadline: parseDeadline } = require('../services/businessTime');
const Task = require('../models/task.model');
const TaskNote = require('../models/taskNotes.model');
const { logActivity } = require('../utils/activityLogger');
const { taskChanged, notifyStatusChanged } = require('../utils/notificationHelper');

exports.getTasks = async (req, res) => {
    const scope = access.taskScope(req.user);
    const [rows] = await sql.execute('SELECT t.* FROM task t WHERE ' + scope.sql + ' ORDER BY t.id', scope.values);
    res.json({ success: true, data: rows });
};

// get one task with notes and extension requests
exports.getOneTask = async (req, res) => {
    const taskId = (await access.task(req.user, req.params.id)).id;
    const taskQuery = 'SELECT * FROM task WHERE id = ?';
    const notesQuery = 'SELECT * FROM task_notes WHERE task_id = ?';
    const extensionsQuery = 'SELECT * FROM extension_requests WHERE task_id = ?';

    db.query(taskQuery, [taskId], (err, taskResults) => {
        if (err) return res.status(500).json({ error: 'Database Error (task)' });

        if (taskResults.length === 0) {
            return res.status(404).json({ error: 'Task not found' });
        }

        const task = taskResults[0];

        db.query(notesQuery, [taskId], (err, notesResults) => {
            if (err) return res.status(500).json({ error: 'Database Error (notes)' });

            db.query(extensionsQuery, [taskId], (err, extensionResults) => {
                if (err) return res.status(500).json({ error: 'Database Error (extensions)' });

                task.notes = notesResults || [];
                task.extensionRequests = req.user.role === 'employee'
                    ? extensionResults.filter(row => row.user_id === req.user.id && row.user_role === 'employee')
                    : extensionResults;

                res.json({ data: [task] });
            });
        });
    });
};

exports.updateExtensionRequestStatus = async (req, res) => {
    const { status } = req.body;
    const { taskId, requestId } = req.params;

    await access.task(req.user, taskId);
    id(requestId);
    const allowedStatuses = ['pending', 'approved', 'rejected'];

    if (!taskId || !requestId) {
        return res.status(400).json({ error: "taskId and requestId are required in params." });
    }

    if (!status || typeof status !== 'string' || !allowedStatuses.includes(status)) {
        return res.status(400).json({ error: "A valid status ('pending', 'approved', 'rejected') is required." });
    }

    try {
        Task.editExtensionRequestStatus(taskId, requestId, status, async (err, result) => {
            if (err) {
                console.error('Database error:', err);
                return res.status(500).json({ error: 'Error updating ExtensionRequest status' });
            }

            if (!result || result.affectedRows === 0) {
                return res.status(404).json({ error: 'ExtensionRequest not found' });
            }

            if (status !== 'pending') {
                const approved = status === 'approved';
                taskChanged(req.user, taskId, approved ? 'extension_approved' : 'extension_rejected',
                    approved ? 'تمت الموافقة على التمديد' : 'رُفض طلب التمديد');
            }

            return res.status(200).json({ success: true, data: [] });
        });
    } catch (error) {
        console.error('Server error:', error);
        return res.status(500).json({ error: "Server error during ExtensionRequest status update" });
    }
};

// get my tasks
exports.getMyTasks = (req, res) => {
    const { id: user_id } = req.user;
    Task.getMyTasks(user_id, (err, results) => {
        if (err) return res.status(500).json({ error: 'Database Error' });
        res.json({ data: results });
    });
};

// create a new task (Dependency Engine aware: dependsOnTaskId -> isLocked)
exports.createTack = async (req, res) => {
    const { title, description, projectId, assignedTo, deadline, dependsOnTaskId } = req.body || {};
    const actor = req.user;
    if (typeof title !== 'string' || !title.trim() || title.length > 200 ||
        typeof description !== 'string' || !description.trim() || description.length > 16000) fail(400, 'Invalid title or description');
    const project = id(projectId);
    const assignee = id(assignedTo);
    const due = parseDeadline(deadline);
    const prerequisite = dependsOnTaskId == null ? null : id(dependsOnTaskId);
    const created = await transaction(async connection => {
        const employee = await access.employee(actor, assignee, connection, true);
        if (!employee.is_active) fail(409, 'Employee is inactive');
        const [[parent]] = await connection.execute('SELECT id, name, owner_manager_id FROM project WHERE id = ?', [project]);
        if (!parent) fail(404, 'Project not found');
        if (actor.role === 'team_manager' && parent.owner_manager_id !== actor.id) {
            const scope = access.taskScope(actor);
            const [[existing]] = await connection.execute('SELECT t.id FROM task t WHERE t.projectId = ? AND ' + scope.sql + ' LIMIT 1',
                [project, ...scope.values]);
            if (!existing) fail(404, 'Project not found');
        }
        const dependency = prerequisite ? await access.task(actor, prerequisite, connection, true) : null;
        if (dependency && dependency.projectId !== project) fail(400, 'Dependency must be in the same project');
        const row = { title: title.trim(), description, projectId: project, projectName: parent.name,
            assignedTo: assignee, assignedToName: employee.name, deadline: due,
            dependsOnTaskId: prerequisite, isLocked: dependency && dependency.status !== 'completed' ? 1 : 0 };
        const [result] = await connection.query('INSERT INTO task SET ?', row);
        return { id: result.insertId, ...row };
    });
    taskChanged(actor, created, 'task_assigned', 'تم إسناد مهمة جديدة', 'الموعد ' + due.toLocaleString('ar-SY', {timeZone:'Asia/Damascus'}));
    res.status(201).json({ data: { message: 'Task created successfully', task: created } });
};

// add extension request
exports.addExtensionRequest = async (req, res) => {
    const task_id = (await access.task(req.user, req.params.id)).id;
    const { id: user_id, role } = req.user;
    const { reason, requested_days } = req.body;

    if (typeof reason !== 'string' || !reason.trim() || reason.length > 5000 || !Number.isInteger(requested_days) || requested_days < 1 || requested_days > 365)
        return res.status(400).json({ error: "All fields are required" });

    try {
        const getUserNameQuery = 'SELECT name FROM employees WHERE id = ?';
        db.query(getUserNameQuery, [user_id], (userErr, userResults) => {
            if (userErr || userResults.length === 0) {
                return res.status(404).json({ error: "Requesting employee not found" });
            }

            const user_name = userResults[0].name;
            const newExtensionRequest = { task_id, user_role: role, user_id, user_name, reason, requested_days };

            Task.addExtensionRequests(newExtensionRequest, async (err, result) => {
                if (err) {
                    console.error("MySQL Error:", err);
                    return res.status(500).json({ error: 'Error creating new extension request' });
                }

                taskChanged(req.user, task_id, 'extension_request', 'طلب تمديد جديد', user_name);

                TaskNote.getByIdWithExtensions(task_id, (taskErr, taskWithExtensions) => {
                    if (taskErr) {
                        return res.status(500).json({ error: 'Error fetching updated task with extension requests' });
                    }

                    res.status(201).json({ success: true, data: taskWithExtensions });
                });
            });
        });
    } catch (error) {
        console.error("Catch Error:", error);
        res.status(500).json({ error: 'Server error during extension request creation' });
    }
};

exports.updateTaskStatus = async (req, res) => {
    const task = await tasks.changeStatus(req.user, req.params.id, req.body || {});
    logActivity({ roleTable: req.user.roleTable, roleId: req.user.id, actionType: 'task_status_change',
        metadata: { taskId: task.id, from: task.status, to: req.body.status } });
    notifyStatusChanged(task.id, req.body.status, req.user.id, req.user.roleTable).catch(() => {});
    res.json({ message: 'Status updated successfully' });
};

exports.reviewTask = async (req, res) => {
    const data = await tasks.review(req.user, req.params.id, req.body || {});
    logActivity({ roleTable: req.user.roleTable, roleId: req.user.id,
        actionType: req.body.decision === 'approve' ? 'task_approve' : 'task_reject', metadata: data });
    notifyStatusChanged(data.taskId, data.status, req.user.id, req.user.roleTable).catch(() => {});
    res.json({ success: true, data });
};

function timer(action, event) {
    return async (req, res) => {
        const data = await tasks.timer(req.user, req.params.id, action);
        taskChanged(req.user, req.params.id, event, { start:'تشغيل المؤقت', paused:'إيقاف مؤقت', stopped:'إنهاء المؤقت' }[action]);
        logActivity({ roleTable: req.user.roleTable, roleId: req.user.id, actionType: event,
            metadata: { taskId: Number(req.params.id) } });
        res.json({ success: true, data });
    };
}

exports.startTimer = timer('start', 'task_timer_start');
exports.pauseTimer = timer('paused', 'task_timer_pause');
exports.stopTimer = timer('stopped', 'task_timer_stop');

exports.settings = async (req, res) => {
    await tasks.settings(req.user, req.params.id, req.body || {});
    taskChanged(req.user, req.params.id, 'task_settings', 'تغيّرت إعدادات المهمة');
    res.json({ success: true });
};
exports.submitEstimate = async (req, res) => {
    await tasks.estimate(req.user, req.params.id, { minutes: req.body?.minutes, approve: false });
    taskChanged(req.user, req.params.id, 'estimate_submitted', 'تم إرسال تقدير الوقت');
    res.json({ success: true });
};
exports.approveEstimate = async (req, res) => {
    await tasks.estimate(req.user, req.params.id, { minutes: req.body?.minutes, approve: true });
    taskChanged(req.user, req.params.id, 'estimate_approved', 'تم اعتماد تقدير الوقت');
    res.json({ success: true });
};
exports.metrics = async (req, res) => {
    res.json({ success: true, data: await tasks.metrics(req.user, req.params.id) });
};

// delete task
exports.deleteTask = async (req, res) => {
    const task = await transaction(async connection => {
        const initial = await access.task(req.user, req.params.id, connection);
        if (initial.assignedTo) await connection.execute('SELECT id FROM employees WHERE id = ? FOR UPDATE', [initial.assignedTo]);
        const row = await access.task(req.user, req.params.id, connection, true);
        await tasks.stopTimer(connection, row, 'stopped', 'task-deleted');
        await connection.execute('UPDATE task SET isLocked = 0 WHERE dependsOnTaskId = ?', [row.id]);
        await connection.execute('UPDATE task_block_intervals SET ended_at = UTC_TIMESTAMP(3) WHERE task_id = ? AND ended_at IS NULL', [row.id]);
        await connection.execute('DELETE FROM task WHERE id = ?', [row.id]);
        return row;
    });
    taskChanged(req.user, task, 'task_deleted', 'تم حذف مهمة');
    res.json({ message: 'task deleted successfully' });
};
