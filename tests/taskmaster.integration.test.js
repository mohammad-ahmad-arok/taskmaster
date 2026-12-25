const mysql = require('mysql2/promise');
const supertest = require('supertest');
const http = require('node:http');
const { once } = require('node:events');
const { io } = require('socket.io-client');
const { migrate } = require('../scripts/migrate');

jest.setTimeout(30000);

const dbConfig = { host: process.env.TEST_DB_HOST || '127.0.0.1', port: Number(process.env.TEST_DB_PORT || 3306),
  user: process.env.TEST_DB_USER, password: process.env.TEST_DB_PASS, database: process.env.TEST_DB_NAME };
const password = 'integration-only-password';
let sql, server, socketServer, client, accounts, time;
const people = {};

async function account(role, key, manager) {
  const email = key + '@test.invalid';
  const row = await accounts.create(role, { name: key, email, password, manager_id: manager?.id });
  const response = await client.post('/api/auth/login').send({ email, password }).expect(200);
  return { ...row, token: response.body.data.token, email };
}

function request(method, path, person) {
  return client[method](path).set('Authorization', 'Bearer ' + person.token);
}

async function makeTask(person, worker, title, project) {
  const response = await request('post', '/api/task/addnew', person).send({
    title, description: 'Task time integration fixture', projectId: project, assignedTo: worker.id,
    deadline: time.nextDay(time.localDay(), 2),
  }).expect(201);
  return response.body.data.task.id;
}

let project, otherProject, task, otherTask, secondTask;
beforeAll(async () => {
  if (!dbConfig.user || !dbConfig.database?.match(/^[a-zA-Z0-9]+(?:_[a-zA-Z0-9]+)*_test$/)) {
    throw new Error('TEST_DB_USER and a dedicated empty TEST_DB_NAME ending in _test are required');
  }
  await migrate(dbConfig, { fresh: true });
  await migrate(dbConfig);
  process.env.DB_HOST = dbConfig.host;
  process.env.DB_PORT = String(dbConfig.port);
  process.env.DB_USER = dbConfig.user;
  process.env.DB_PASS = dbConfig.password || '';
  process.env.DB_NAME = dbConfig.database;
  process.env.JWT_SECRET = 'integration-only-signing-key';
  process.env.CORS_ORIGINS = 'https://frontend.test';
  for (const key of ['VAPID_EMAIL', 'VAPID_PUBLIC_KEY', 'VAPID_PRIVATE_KEY', 'MAIL_USER', 'MAIL_PASS']) process.env[key] = '';
  sql = require('../config/db').promise();
  accounts = require('../services/accounts');
  time = require('../services/businessTime');
  const { app } = require('../index');
  client = supertest(app);
  server = http.createServer(app);
  socketServer = require('../sockets')(server);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  people.ceo = await account('ceo', 'ceo');
  people.manager = await account('team_manager', 'manager');
  people.otherManager = await account('team_manager', 'other-manager');
  people.worker = await account('employee', 'worker', people.manager);
  people.other = await account('employee', 'other', people.otherManager);
  people.qa = await account('qa', 'qa');
  const period = { description: 'Project fixture', startDate: time.localDay(), endDate: time.nextDay(time.localDay(), 7) };
  project = (await request('post', '/api/project/addnew', people.manager).send({ ...period, name: 'First project' }).expect(201)).body.data.id;
  otherProject = (await request('post', '/api/project/addnew', people.otherManager).send({ ...period, name: 'Other project' }).expect(201)).body.data.id;
  task = await makeTask(people.manager, people.worker, 'First task', project);
  secondTask = await makeTask(people.manager, people.worker, 'Second task', project);
  otherTask = await makeTask(people.otherManager, people.other, 'Other task', otherProject);
});

afterAll(async () => {
  if (socketServer) await socketServer.close();
  if (sql) await sql.end();
});

test('login is generic and CORS allows only configured browser origins', async () => {
  const missing = await client.post('/api/auth/login').send({ email: 'absent@test.invalid', password }).expect(401);
  const wrong = await client.post('/api/auth/login').send({ email: people.worker.email, password: 'wrong' }).expect(401);
  expect(missing.body).toEqual(wrong.body);
  const allowed = await request('get', '/api/auth/me', people.worker).set('Origin', 'https://frontend.test').expect(200);
  expect(allowed.headers['access-control-allow-origin']).toBe('https://frontend.test');
  const denied = await request('get', '/api/auth/me', people.worker).set('Origin', 'https://different.test').expect(200);
  expect(denied.headers['access-control-allow-origin']).toBeUndefined();
});

test('tasks, approvals, projects, notes, extensions and employee lists are scoped', async () => {
  await request('get', '/api/task/getone/' + otherTask, people.worker).expect(404);
  await request('get', '/api/task/getone/' + otherTask, people.manager).expect(404);
  await request('get', '/api/project/getone/' + otherProject, people.worker).expect(404);
  await request('get', '/api/employee/getone/' + people.other.id, people.manager).expect(404);
  const employees = await request('get', '/api/employee/getall', people.manager).expect(200);
  expect(employees.body.data.map(row => row.user_id)).toEqual([people.worker.id]);
  await request('post', '/api/taskNote/addnew', people.worker).send({ task_id: otherTask, content: 'blocked' }).expect(404);
  await request('post', '/api/taskNote/addnew', people.worker).send({ task_id: task, link: 'javascript:bad' }).expect(400);
  await request('post', '/api/task/' + otherTask + '/extension-request', people.worker).send({ reason: 'schedule', requested_days: 1 }).expect(404);
  await request('put', '/api/task/' + task + '/status', people.worker).send({ status: 'completed' }).expect(403);
  await request('put', '/api/task/' + task + '/status', people.worker).send({ status: 'pending-client-approval' }).expect(403);
});

test('concurrent timers serialize and are stopped when leaving in-progress', async () => {
  for (const item of [task, secondTask]) {
    await request('put', '/api/task/' + item + '/status', people.worker).send({ status: 'in-progress' }).expect(200);
  }
  const starts = await Promise.all([task, secondTask].map(item => request('post', '/api/task/' + item + '/timer/start', people.worker)));
  expect(starts.map(response => response.status).sort()).toEqual([200, 409]);
  const running = starts[0].status === 200 ? task : secondTask;
  await request('put', '/api/task/' + running + '/status', people.worker).send({ status: 'pending-internal-review' }).expect(200);
  const [[timer]] = await sql.execute('SELECT ended_at FROM task_time_entries WHERE task_id = ?', [running]);
  expect(timer.ended_at).toBeInstanceOf(Date);
  await request('put', '/api/task/' + running + '/review', people.manager).send({ decision: 'approve' }).expect(200);
  const completed = await request('put', '/api/task/' + running + '/review', people.qa).send({ decision: 'approve' }).expect(200);
  expect(completed.body.data.status).toBe('completed');
});

test('task settings, approved estimates and block intervals are scoped', async () => {
  const work = await makeTask(people.manager, people.worker, 'Metrics task', project);
  await request('put', '/api/task/' + work + '/settings', people.otherManager).send({ priority: 'high' }).expect(404);
  await request('put', '/api/task/' + work + '/settings', people.manager).send({ priority: 'high',
    hardDeadline: time.localInstant(time.nextDay(time.localDay()), '17:00').toISOString() }).expect(200);
  await request('put', '/api/task/' + work + '/estimate', people.worker).send({ minutes: 90 }).expect(200);
  await request('put', '/api/task/' + work + '/estimate/approval', people.manager).send({ minutes: 75 }).expect(200);
  await request('put', '/api/task/' + work + '/status', people.worker).send({ status: 'blocked' }).expect(400);
  await request('put', '/api/task/' + work + '/status', people.worker).send({
    status: 'blocked', category: 'technical', reason: 'Waiting for restored connectivity',
  }).expect(200);
  await request('put', '/api/task/' + work + '/status', people.worker).send({ status: 'in-progress' }).expect(200);
  const metrics = await request('get', '/api/task/' + work + '/metrics', people.worker).expect(200);
  expect(metrics.body.data).toMatchObject({ proposedEstimateMinutes: 90, approvedEstimateMinutes: 75, actualSeconds: 0 });
  const [[interval]] = await sql.execute('SELECT * FROM task_block_intervals WHERE task_id = ?', [work]);
  expect(interval.ended_at).toBeInstanceOf(Date);
});

test('failed template application rolls back project and tasks', async () => {
  const response = await request('post', '/api/template/addnew', people.manager).send({ name: 'Rollback template',
    steps: [{ title: 'First' }, { title: 'Second', dependsOnSequence: 1 }] }).expect(201);
  await request('post', '/api/template/apply', people.manager).send({ name: 'Rollback project', startDate: time.localDay(),
    endDate: time.nextDay(time.localDay(), 3), templateId: response.body.data.id, assignments: { 1: people.worker.id, 2: people.other.id } }).expect(404);
  const [[projectCount]] = await sql.execute("SELECT COUNT(*) AS total FROM project WHERE name = 'Rollback project'");
  const [[taskCount]] = await sql.execute("SELECT COUNT(*) AS total FROM task WHERE projectName = 'Rollback project'");
  expect(Number(projectCount.total) + Number(taskCount.total)).toBe(0);
});

test('attendance punches, clock-out timer stop, and reports are separate from login', async () => {
  const empty = await request('get', '/api/attendance/report', people.worker).expect(200);
  expect(empty.body.data[0].days[0].arrival).toBeNull();
  await request('post', '/api/attendance/clock-in', people.worker).expect(200);
  await request('post', '/api/attendance/clock-in', people.worker).expect(409);
  await request('post', '/api/attendance/break-start', people.worker).expect(200);
  await request('post', '/api/attendance/clock-out', people.worker).expect(409);
  await request('post', '/api/attendance/break-end', people.worker).expect(200);
  const timerTask = await makeTask(people.manager, people.worker, 'Clock-out timer', project);
  await request('put', '/api/task/' + timerTask + '/status', people.worker).send({ status: 'in-progress' }).expect(200);
  await request('post', '/api/task/' + timerTask + '/timer/start', people.worker).expect(200);
  await request('post', '/api/attendance/clock-out', people.worker).expect(200);
  const [[timer]] = await sql.execute('SELECT stop_reason FROM task_time_entries WHERE task_id = ?', [timerTask]);
  expect(timer.stop_reason).toBe('clock-out');
  await request('get', '/api/attendance/report?employeeId=' + people.other.id, people.manager).expect(404);
  const report = await request('get', '/api/attendance/report?period=weekly', people.worker).expect(200);
  expect(report.body.data[0].days).toHaveLength(7);
  expect(report.body.data[0].days[0].departure).toBeTruthy();
  expect(report.body.data[0].days[0].unaccountedSeconds).toBeGreaterThanOrEqual(0);
  expect(report.body.data[0].days.every(day => day.scheduledWorkday === (new Date(day.date + 'T00:00:00Z').getUTCDay() !== 5))).toBe(true);
});

test('approved correction preserves audit and generates a single notice and proposed warning', async () => {
  let day = time.nextDay(time.localDay(), -1);
  if (new Date(day + 'T00:00:00Z').getUTCDay() === 5) day = time.nextDay(day, -1);
  const correction = await request('post', '/api/attendance/corrections', people.worker).send({ workDate: day,
    clockIn: time.localInstant(day, '10:00').toISOString(), clockOut: time.localInstant(day, '17:00').toISOString(),
    breaks: [], reason: 'Outage' }).expect(201);
  const path = '/api/attendance/corrections/' + correction.body.data.id + '/decision';
  await request('put', path, people.otherManager).send({ decision: 'approved', reason: 'Verified' }).expect(404);
  await request('put', path, people.manager).send({ decision: 'approved', reason: 'Verified' }).expect(200);
  const audit = await request('get', '/api/attendance/audit', people.worker).expect(200);
  expect(audit.body.data.map(row => row.action)).toContain('correction-approved');
  await request('put', '/api/warnings/policy/notice', people.ceo).send({ minimumEvents: 1, lookbackDays: 30, enabled: true }).expect(200);
  const warnings = require('../services/warnings');
  await Promise.all([warnings.evaluate(), warnings.evaluate()]);
  const [[notices]] = await sql.execute("SELECT COUNT(*) AS total FROM notifications WHERE type = 'attendance_late' AND role_id = ?", [people.worker.id]);
  expect(Number(notices.total)).toBeGreaterThanOrEqual(1);
  const [duplicate] = await sql.execute("SELECT event_key FROM notification_events WHERE event_key LIKE 'lateness:%' GROUP BY event_key HAVING COUNT(*) > 1");
  expect(duplicate).toEqual([]);
  const hidden = await request('get', '/api/warnings', people.worker).expect(200);
  expect(hidden.body.data).toEqual([]);
  const reviewed = await request('get', '/api/warnings', people.manager).expect(200);
  const proposal = reviewed.body.data.find(row => row.status === 'proposed');
  expect(proposal).toBeDefined();
  await request('put', '/api/warnings/' + proposal.id + '/decision', people.manager).send({ decision: 'approved', reason: 'Reviewed' }).expect(200);
  await request('post', '/api/warnings/' + proposal.id + '/responses', people.worker).send({ kind: 'appeal', body: 'Power outage' }).expect(201);
});

test('chat authorizes REST and socket subscriptions, counts unread and revokes active sockets', async () => {
  const channel = 'project-' + project;
  const socket = io('http://127.0.0.1:' + server.address().port, { auth: { token: people.worker.token }, reconnection: false });
  try {
    await once(socket, 'connect');
    const rejected = await socket.timeout(3000).emitWithAck('chat:subscribe', { channel: 'project-' + otherProject });
    expect(rejected.status).toBe(404);
    await socket.timeout(3000).emitWithAck('chat:subscribe', { channel });
    const delivery = once(socket, 'chat:message');
    await request('get', '/api/chat/' + channel + '/messages', people.other).expect(404);
    const sent = await request('post', '/api/chat/' + channel + '/messages', people.manager).send({ body: 'Hello team' }).expect(201);
    expect((await delivery)[0].id).toBe(sent.body.data.id);
    const unread = await request('get', '/api/chat/' + channel + '/unread', people.worker).expect(200);
    expect(unread.body.data.count).toBe(1);
    await request('put', '/api/chat/' + channel + '/read', people.worker).send({ messageId: sent.body.data.id }).expect(200);
    const disconnected = once(socket, 'disconnect');
    await request('delete', '/api/employee/delete/' + people.worker.id, people.manager).expect(200);
    await disconnected;
    await request('get', '/api/auth/me', people.worker).expect(401);
    await request('put', '/api/user/' + people.worker.id + '/active?role=employee', people.manager).send({ active: true }).expect(200);
    await request('get', '/api/auth/me', people.worker).expect(401);
  } finally {
    socket.disconnect();
  }
});

test('standup is limited to one per Damascus day with team-only listing', async () => {
  const fields = { doneYesterday: 'Reviewed work', planToday: 'Write tests', blockers: '' };
  await request('post', '/api/standup', people.other).send(fields).expect(201);
  await request('post', '/api/standup', people.other).send(fields).expect(409);
  const result = await request('get', '/api/standup', people.manager).expect(200);
  expect(result.body.data).toEqual([]);
});
