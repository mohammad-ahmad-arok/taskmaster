const { workspaceChanged } = require('../utils/notificationHelper');
const { fail, id } = require('../services/database');
const { date } = require('../services/businessTime');
const Project = require('../models/project.model');


// get all projects
exports.getProjects = (req, res) => {
    Project.getAll(req.user, (err, rows) => {
        if (err) return res.status(500).json({ error: 'Database Error' });

        const projectsMap = {};

        rows.forEach(row => {
            if (!projectsMap[row.id]) {
                projectsMap[row.id] = {
                    id: row.id,
                    name: row.name,
                    description: row.description,
                    startDate: row.startDate,
                    endDate: row.endDate,
                    status: row.status,
                    tasks: []
                };
            }

            if (row.task_id) {
                projectsMap[row.id].tasks.push({
                    id: row.task_id,
                    title: row.task_title,
                    description: row.task_description,
                    status: row.task_status,
                    deadline: row.task_deadline,
                    isLocked: !!row.task_isLocked,
                    dependsOnTaskId: row.task_dependsOnTaskId,
                });
            }
        });

        const projects = Object.values(projectsMap);

        res.json({ data: projects });
    });
};

// get project by id
exports.getOneProject = (req, res) => {
    const projectId = id(req.params.id);

    Project.getOne(projectId, req.user, (err, rows) => {
        if (err) return res.status(500).json({ error: 'Database Error' });

        if (!rows.length) return res.status(404).json({ error: 'Project not found' });

        const projectData = {
            id: rows[0].id,
            name: rows[0].name,
            description: rows[0].description,
            startDate: rows[0].startDate,
            endDate: rows[0].endDate,
            status: rows[0].status,
            tasks: []
        };

        const taskMap = {};

        rows.forEach(row => {
            if (row.task_id) {
                if (!taskMap[row.task_id]) {
                    taskMap[row.task_id] = {
                        id: row.task_id,
                        title: row.task_title,
                        description: row.task_description,
                        assignedTo: row.task_assignedTo,
                        assignedToName: row.task_assignedToName,
                        status: row.task_status,
                        deadline: row.task_deadline,
                        isLocked: !!row.task_isLocked,
                        dependsOnTaskId: row.task_dependsOnTaskId,
                        actualTimeSpentSeconds: row.task_actualTimeSpentSeconds,
                        extensionRequests: [],
                        notes: []
                    };
                    projectData.tasks.push(taskMap[row.task_id]);
                }

                if (row.request_id && !taskMap[row.task_id].extensionRequests.find(r => r.id === row.request_id)) {
                    taskMap[row.task_id].extensionRequests.push({
                        id: row.request_id,
                        reason: row.request_reason,
                        requested_days: row.request_new_deadline,
                        status: row.request_status,
                        created_at: row.request_created_at
                    });
                }

                if (row.note_id && !taskMap[row.task_id].notes.find(n => n.id === row.note_id)) {
                    taskMap[row.task_id].notes.push({
                        id: row.note_id,
                        content: row.note_content,
                        attachmentUrl: row.note_attachment_url,
                        attachmentName: row.note_attachment_name,
                        attachmentType: row.note_attachment_type,
                        created_at: row.note_created_at
                    });
                }
            }
        });

        res.json({ data: projectData });
    });
};


// create a new project (manual, no template). contractValue is accepted
// here but only ever surfaced back out through the CEO financial endpoints.
exports.createProjects = async (req, res) => {
    const { name, description, startDate, endDate, contractValue } = req.body || {};
    if (typeof name !== 'string' || !name.trim() || name.length > 150 ||
        typeof description !== 'string' || !description.trim() || description.length > 16000 ||
        date(startDate) > date(endDate)) fail(400, 'Invalid project fields');
    if (contractValue != null && (!Number.isFinite(contractValue) || contractValue < 0 || contractValue > 9999999999.99)) {
        fail(400, 'Invalid contract value');
    }

    try {
        const newProject = {
            name, description, start_date: startDate, end_date: endDate,
            contract_value: req.user.role === 'ceo' ? (contractValue ?? 0) : 0,
            owner_manager_id: req.user.role === 'team_manager' ? req.user.id : null,
        };
        Project.create(newProject, (err, result) => {
            if (err) return res.status(500).json({ error: 'Error creating new Project' });

            workspaceChanged(req.user, 'projects', 'تم إنشاء مشروع جديد');
            res.status(201).json({
                message: "Project created successfully",
                data: {
                    id: result.insertId,
                    name, description, startDate, endDate, status: 'not-started', tasks: []
                }
            });
        });
    } catch (error) {
        res.status(500).json({ error: 'Server error' });
    }
};
