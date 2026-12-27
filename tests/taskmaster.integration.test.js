const mysql = require('mysql2/promise');
const supertest = require('supertest');
const http = require('node:http');
const { once } = require('node:events');
const { io } = require('socket.io-client');
const { migrate } = require('../scripts/migrate');

jest.setTimeout(30000);

jest.mock('../utils/pushService', () => ({
  ...jest.requireActual('../utils/pushService'),
  sendEmail: jest.fn(async () => true),
  sendPushToRecipient: jest.fn(async () => true),
}));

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

async function openShift(person) {
  await request('post', '/api/attendance/clock-in', person).expect(200);
  await sql.execute('UPDATE attendance_days SET scheduled_end = ? WHERE employee_id = ? AND work_date = ?',
    [new Date(Date.now() + 3600000), person.id, time.localDay()]);
}

async function recordedShift(person, day, clockIn, clockOut = null, needsReview = false) {
  const [result] = await sql.execute(
    'INSERT INTO attendance_days (employee_id, work_date, clock_in, clock_out, scheduled_start, scheduled_end, ' +
    'grace_minutes, break_allowance_minutes, scheduled_workday, needs_review) VALUES (?, ?, ?, ?, ?, ?, 15, 30, TRUE, ?)',
    [person.id, day, time.localInstant(day, clockIn), clockOut ? time.localInstant(day, clockOut) : null,
      time.localInstant(day, '09:00'), time.localInstant(day, '17:00'), needsReview ? 1 : 0]
  );
  return result.insertId;
}

let project, otherProject, task, otherTask;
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
  otherTask = await makeTask(people.otherManager, people.other, 'Other task', otherProject);
});

afterAll(async () => {
  if (socketServer) await socketServer.close();
  if (sql) await sql.end();
});

test.each(['ceo', 'manager', 'qa'])('directory returns the correct scope for %s', async key => {
  const { body } = await request('get', '/api/user/getall', people[key]).expect(200);
  const expected = key === 'manager' ? [people.worker] : Object.values(people);
  expect(body.data.map(row => row.email).sort()).toEqual(expected.map(person => person.email).sort());
  for (const row of body.data) {
    expect(Object.keys(row).sort()).toEqual(['email', 'id', 'name', 'role']);
  }
});

test('push opt-out removes every registration for one account only', async () => {
  const registrations = [
    ['employees',people.worker.id,'https://example.invalid/a'],
    ['employees',people.worker.id,'https://example.invalid/b'],
    ['team_managers',people.manager.id,'https://example.invalid/c']
  ];
  for (const row of registrations) {
    await sql.execute('INSERT INTO push_subscriptions (role_table,role_id,endpoint,p256dh,auth) VALUES (?,?,?,?,?)',[...row,'test','test']);
  }
  await request('delete','/api/push/unsubscribe',people.worker).expect(200);
  const [rows] = await sql.execute('SELECT endpoint FROM push_subscriptions ORDER BY endpoint');
  expect(rows.map(row=>row.endpoint)).toEqual([registrations[2][2]]);
  await request('delete','/api/push/unsubscribe',people.manager).expect(200);
});

test('task updates reach the assignee and authorized roles only, with no message body on the socket', async () => {
  const keys = ['worker','manager','ceo','qa','otherManager','other'];
  const events = Object.fromEntries(keys.map(key => [key, []]));
  const clients = keys.map(key => {
    const socket = io('http://127.0.0.1:' + server.address().port, {
      auth: {token: people[key].token}, reconnection:false, forceNew:true
    });
    socket.on('workspace:changed', change => events[key].push(change));
    return socket;
  });
  try {
    await Promise.all(clients.map(client => once(client, 'connect')));
    clients[0].emit('activity:ping');
    for (let n=0; n<100 && !events.manager.some(e=>e.topic==='activity'); n++) {
      await new Promise(resolve=>setTimeout(resolve,20));
    }
    for (const key of keys.slice(0,4)) expect(events[key]).toContainEqual({topic:'activity'});
    const mine = await request('get','/api/activity/employees/'+people.worker.id,people.worker).expect(200);
    expect(mine.body.data.some(row=>row.action_type==='task_view')).toBe(true);
    await request('get','/api/activity',people.worker).expect(403);
    await request('get','/api/activity/employees/'+people.worker.id,people.otherManager).expect(404);
    await request('get','/api/activity/presence',people.worker).expect(200);
    await request('delete','/api/push/unsubscribe',people.worker).expect(200);
    const id = await makeTask(people.manager, people.worker, 'Realtime fixture', project);
    await request('put', '/api/task/' + id + '/estimate', people.worker).send({minutes:23}).expect(200);
    for (let n = 0; n < 100; n++) {
      const [rows] = await sql.execute("SELECT role_table,role_id FROM notifications WHERE task_id=? AND type='estimate_submitted'", [id]);
      if (rows.length === 3 && events.qa.some(e => e.topic === 'notifications')) break;
      await new Promise(resolve => setTimeout(resolve, 20));
    }
    const [rows] = await sql.execute("SELECT role_table,role_id FROM notifications WHERE task_id=? AND type='estimate_submitted'", [id]);
    expect(rows.map(r => r.role_table + ':' + r.role_id).sort()).toEqual([
      'ceo:' + people.ceo.id,'qa_reviewers:' + people.qa.id,'team_managers:' + people.manager.id
    ].sort());
    for (const key of keys.slice(0,4)) expect(events[key]).toContainEqual({topic:'tasks'});
    expect(events.worker).toContainEqual({topic:'push-disabled'});
    expect(events.manager).not.toContainEqual({topic:'push-disabled'});
    expect(events.otherManager).toEqual([]);
    expect(events.other).toEqual([]);
    const projectCosts = '/api/financial/project/' + project;
    await request('get',projectCosts,people.ceo).expect(200);
    for(const who of [people.worker,people.manager,people.qa]){
      await request('get',projectCosts,who).expect(403);
    }
    await request('post','/api/taskNote/addnew',people.worker).send({task_id:id,content:'Scope check'}).expect(201);
    for(const key of keys){
      const result=await request('get','/api/taskNote/getall?taskId='+id,people[key]).expect(200);
      expect(result.body.data).toHaveLength(key.startsWith('other')?0:1);
    }
    for(const who of [people.qa,people.worker]){
      await request('delete','/api/task/delete/'+id,who).expect(403);
    }
    await request('delete','/api/task/delete/'+id,people.otherManager).expect(404);
    await request('delete', '/api/task/delete/' + id, people.manager).expect(200);
  } finally {
    clients.forEach(socket => socket.disconnect());
  }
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
  const worker = await account('employee', 'concurrent-timers', people.manager);
  const first = await makeTask(people.manager, worker, 'First concurrent timer', project);
  const second = await makeTask(people.manager, worker, 'Second concurrent timer', project);
  await openShift(worker);
  for (const item of [first, second]) {
    await request('put', '/api/task/' + item + '/status', worker).send({ status: 'in-progress' }).expect(200);
  }
  const starts = await Promise.all([first, second].map(item => request('post', '/api/task/' + item + '/timer/start', worker)));
  expect(starts.map(response => response.status).sort()).toEqual([200, 409]);
  const running = starts[0].status === 200 ? first : second;
  await request('put', '/api/task/' + running + '/status', worker).send({ status: 'pending-internal-review' }).expect(200);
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
  await openShift(people.worker);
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
  const reviewed = await request('get', '/api/warnings?employeeId=' + people.worker.id, people.manager).expect(200);
  const proposal = reviewed.body.data.find(row => row.status === 'proposed');
  expect(proposal).toBeDefined();
  await request('get', '/api/warnings', people.qa).expect(403);
  await request('get', '/api/warnings/policy', people.manager).expect(403);
  await request('put', '/api/warnings/' + proposal.id + '/decision', people.otherManager).send({ decision:'approved', reason:'Test' }).expect(404);
  await request('put', '/api/warnings/' + proposal.id + '/decision', people.manager).send({ decision: 'approved', reason: 'Reviewed' }).expect(200);
  await request('post', '/api/warnings/' + proposal.id + '/responses', people.worker).send({ kind: 'appeal', body: 'Power outage' }).expect(201);
  await request('post', '/api/warnings/' + proposal.id + '/responses', people.worker).send({ kind:'appeal', body:'Again' }).expect(409);
  await request('post', '/api/warnings/' + proposal.id + '/responses', people.worker).send({ kind:'response', body:'Received' }).expect(201);
  for (const type of ['warning_proposed','warning_appeal','warning_response']) {
    const [rows] = await sql.execute('SELECT role_table,role_id FROM notifications WHERE type = ? AND message = ? ORDER BY role_table',
      [type, 'مراجعة الإنذار رقم ' + proposal.id]);
    expect(rows).toEqual([{role_table:'ceo',role_id:people.ceo.id},{role_table:'team_managers',role_id:people.manager.id}]);
  }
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
    const cursorChange = once(socket, 'workspace:changed');
    await request('put', '/api/chat/' + channel + '/read', people.worker).send({ messageId: sent.body.data.id }).expect(200);
    expect((await cursorChange)[0]).toEqual({ topic: 'chat' });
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
  const [recipients] = await sql.execute("SELECT role_table, role_id FROM notifications WHERE type = 'standup_submitted' ORDER BY role_table");
  expect(recipients).toEqual([
    { role_table: 'ceo', role_id: people.ceo.id },
    { role_table: 'team_managers', role_id: people.otherManager.id }
  ]);
  await request('get', '/api/standup', people.qa).expect(403);
  await request('post', '/api/standup', people.manager).send(fields).expect(403);
  const ownTeam = await request('get', '/api/standup', people.otherManager).expect(200);
  expect(ownTeam.body.data[0].done_yesterday).toBe(fields.doneYesterday);
  const result = await request('get', '/api/standup', people.manager).expect(200);
  expect(result.body.data).toEqual([]);
});


test('absence is recorded once after a qualifying shift, skips exclusions and counts toward warnings', async () => {
  const missing = await account('employee', 'missing-shift', people.manager);
  const leave = await account('employee', 'approved-leave', people.manager);
  const inactive = await account('employee', 'inactive-shift', people.manager);
  const present = await account('employee', 'present-shift', people.manager);
  const newWorker = await account('employee', 'new-shift', people.manager);
  let saturday = time.nextDay(time.localDay(), -2);
  while (new Date(saturday + 'T00:00:00Z').getUTCDay() !== 6) saturday = time.nextDay(saturday, -1);
  const friday = time.nextDay(saturday, -1);
  const thursday = time.nextDay(saturday, -2);
  const sunday = time.nextDay(saturday);
  const deployed = time.localInstant(thursday, '18:00');
  await sql.query('UPDATE employees SET created_at = ? WHERE id IN (?)',
    [time.localInstant(time.nextDay(thursday, -1), '09:00'), [missing.id, leave.id, inactive.id, present.id]]);
  await sql.execute('UPDATE employees SET created_at = ? WHERE id = ?', [time.localInstant(saturday, '11:00'), newWorker.id]);
  await request('put', '/api/attendance/leave/' + leave.id + '/' + saturday, people.manager).send({ reason: 'Approved' }).expect(200);
  await request('put', '/api/attendance/holidays/' + sunday, people.ceo).send({ reason: 'Public holiday' }).expect(200);
  await request('delete', '/api/employee/delete/' + inactive.id, people.manager).expect(200);
  const lateId = await recordedShift(missing, time.nextDay(thursday, -1), '10:00', '17:00');
  await recordedShift(present, saturday, '09:00', '17:00');
  await request('put', '/api/warnings/policy/notice', people.ceo).send({ minimumEvents: 2, lookbackDays: 30, enabled: true }).expect(200);

  const { detectAbsences } = require('../services/attendanceJobs');
  const { evaluate } = require('../services/warnings');
  await detectAbsences(deployed);
  const [[job]] = await sql.execute('SELECT deployed_at FROM attendance_job_state WHERE id = 1');
  expect(job.deployed_at.toISOString()).toBe(deployed.toISOString());
  await detectAbsences(time.localInstant(saturday, '16:59'));
  const [before] = await sql.execute("SELECT id FROM attendance_days WHERE employee_id = ? AND attendance_status = 'absent'", [missing.id]);
  expect(before).toEqual([]);

  await Promise.all([detectAbsences(time.localInstant(saturday, '17:00')), detectAbsences(time.localInstant(saturday, '17:10'))]);
  await detectAbsences(time.localInstant(sunday, '18:00'));
  const [[initialNotices]] = await sql.execute("SELECT COUNT(*) AS total FROM notifications WHERE type = 'attendance_absent' AND role_id = ?", [missing.id]);
  expect(Number(initialNotices.total)).toBe(1);
  await Promise.all([evaluate(), evaluate()]);
  const [absences] = await sql.query("SELECT id, employee_id, DATE_FORMAT(work_date, '%Y-%m-%d') AS day FROM attendance_days " +
    "WHERE attendance_status = 'absent' AND employee_id IN (?) ORDER BY id", [[missing.id, leave.id, inactive.id, present.id, newWorker.id]]);
  expect(absences).toEqual([{ id: expect.any(Number), employee_id: missing.id, day: saturday }]);

  const report = await request('get', '/api/attendance/report?period=weekly&date=' + thursday, missing).expect(200);
  const data = report.body.data[0];
  expect(data.days.find(day => day.date === friday).scheduledWorkday).toBe(false);
  expect(data.days.find(day => day.date === thursday).attendanceStatus).toBe('unrecorded');
  expect(data.days.find(day => day.date === saturday)).toMatchObject({ attendanceStatus: 'absent', attendanceSeconds: 0, arrival: null, departure: null });
  expect(data.totals.absentDays).toBe(1);
  const [[notices]] = await sql.execute("SELECT COUNT(*) AS total FROM notifications WHERE type = 'attendance_absent' AND role_id = ?", [missing.id]);
  expect(Number(notices.total)).toBe(1);
  const warnings = await request('get', '/api/warnings?employeeId=' + missing.id, people.manager).expect(200);
  expect(warnings.body.data).toHaveLength(1);
  const proposal = warnings.body.data[0];
  const evidence = typeof proposal.evidence === 'string' ? JSON.parse(proposal.evidence) : proposal.evidence;
  expect(evidence.attendanceEvents).toEqual([{ id: lateId, kind: 'lateness' }, { id: absences[0].id, kind: 'absence' }]);
  await request('put', '/api/warnings/' + proposal.id + '/decision', people.manager).send({ decision: 'approved', reason: 'Reviewed' }).expect(200);
  const shown = await request('get', '/api/warnings', missing).expect(200);
  expect(shown.body.data[0]).toMatchObject({ levelLabel: 'تنبيه', statusLabel: 'معتمد' });
});

test('daily break allowance is cumulative and the overrun stays in unaccounted time', async () => {
  const worker = await account('employee', 'break-overrun', people.manager);
  const day = time.nextDay(time.localDay(), -1);
  const record = await recordedShift(worker, day, '09:00', '17:00');
  await sql.query('INSERT INTO attendance_breaks (attendance_id, started_at, ended_at) VALUES ?', [[
    [record, time.localInstant(day, '11:00'), time.localInstant(day, '11:20')],
    [record, time.localInstant(day, '13:00'), time.localInstant(day, '13:25')],
  ]]);
  await sql.execute('INSERT INTO task_time_entries (task_id, employee_id, started_at, ended_at) VALUES (?, ?, ?, ?)',
    [task, worker.id, time.localInstant(day, '10:00'), time.localInstant(day, '11:30')]);
  const response = await request('get', '/api/attendance/report?period=weekly&date=' + day, worker).expect(200);
  const row = response.body.data[0].days[0];
  expect(row).toMatchObject({ breakAllowanceMinutes: 30, breakSeconds: 2700, breakOverrunSeconds: 900,
    attendanceSeconds: 28800, taskSeconds: 4200, unaccountedSeconds: 22800 });
  expect(response.body.data[0].totals.breakOverrunSeconds).toBe(900);
});

test('timer starts need open attendance and no break, and break-start settles an active timer', async () => {
  const worker = await account('employee', 'timer-gate', people.manager);
  const work = await makeTask(people.manager, worker, 'Attendance gated timer', project);
  const timer = '/api/task/' + work + '/timer/start';
  await request('put', '/api/task/' + work + '/status', worker).send({ status: 'in-progress' }).expect(200);
  await request('post', timer, worker).expect(409);
  await openShift(worker);
  await request('post', timer, worker).expect(200);
  const response = await request('post', '/api/attendance/break-start', worker).expect(200);
  await request('post', timer, worker).expect(409);
  const [[entry]] = await sql.execute('SELECT * FROM task_time_entries WHERE task_id = ?', [work]);
  expect(entry.stop_reason).toBe('break-start');
  expect(entry.ended_at.toISOString()).toBe(response.body.data.at);
  await request('post', '/api/attendance/break-end', worker).expect(200);
  await request('post', timer, worker).expect(200);
  await request('post', '/api/attendance/clock-out', worker).expect(200);
  await request('post', timer, worker).expect(409);
});

test('missed clock-out caps running timers at shift end and flags attendance without inventing a departure', async () => {
  const worker = await account('employee', 'missed-clockout', people.manager);
  const day = time.nextDay(time.localDay(), -2);
  const record = await recordedShift(worker, day, '09:00');
  const work = await makeTask(people.manager, worker, 'Missed clock-out timer', project);
  const start = time.localInstant(day, '16:00');
  const end = time.localInstant(day, '17:00');
  await sql.execute("UPDATE task SET status = 'in-progress', timerState = 'running', timerStartedAt = ? WHERE id = ?", [start, work]);
  await sql.execute('INSERT INTO task_time_entries (task_id, employee_id, started_at) VALUES (?, ?, ?)', [work, worker.id, start]);
  const { flagMissingClockOuts, reconcileRunningTimers } = require('../services/attendanceJobs');
  const metrics = await request('get', '/api/task/' + work + '/metrics', worker).expect(200);
  expect(metrics.body.data.actualSeconds).toBe(3600);
  await flagMissingClockOuts(time.localInstant(day, '16:59'));
  const [[before]] = await sql.execute('SELECT needs_review FROM attendance_days WHERE id = ?', [record]);
  expect(before.needs_review).toBe(0);
  await Promise.all([flagMissingClockOuts(end), flagMissingClockOuts(time.localInstant(day, '17:30'))]);
  await reconcileRunningTimers(time.localInstant(day, '18:00'));
  const [[entry]] = await sql.execute('SELECT * FROM task_time_entries WHERE task_id = ?', [work]);
  const [[timer]] = await sql.execute('SELECT timerState, actualTimeSpentSeconds FROM task WHERE id = ?', [work]);
  expect(entry.stop_reason).toBe('shift-end');
  expect(entry.ended_at.toISOString()).toBe(end.toISOString());
  expect(timer).toMatchObject({ timerState: 'stopped', actualTimeSpentSeconds: 3600 });
  const response = await request('get', '/api/attendance/report?date=' + day, worker).expect(200);
  expect(response.body.data[0].days[0]).toMatchObject({ needsReview: true, departure: null });
  const [[audit]] = await sql.execute("SELECT COUNT(*) AS total FROM attendance_audit WHERE employee_id = ? AND action = 'missing-clock-out'", [worker.id]);
  expect(Number(audit.total)).toBe(1);

  // A timer on an already-flagged shift can predate the deployment of the cap.
  const legacy = await makeTask(people.manager, worker, 'Timer from before the cap', project);
  await sql.execute("UPDATE task SET status = 'in-progress', timerState = 'running', timerStartedAt = ? WHERE id = ?", [start, legacy]);
  await reconcileRunningTimers(time.localInstant(day, '18:00'));
  const [[legacyEntry]] = await sql.execute('SELECT ended_at, stop_reason FROM task_time_entries WHERE task_id = ?', [legacy]);
  expect(legacyEntry.ended_at.toISOString()).toBe(end.toISOString());
  expect(legacyEntry.stop_reason).toBe('shift-end');

  const oldBreak = await makeTask(people.manager, worker, 'Timer running through a legacy break', project);
  const breakTime = time.localInstant(day, '16:30');
  await sql.execute('INSERT INTO attendance_breaks (attendance_id, started_at) VALUES (?, ?)', [record, breakTime]);
  await sql.execute("UPDATE task SET status = 'in-progress', timerState = 'running', timerStartedAt = ? WHERE id = ?", [start, oldBreak]);
  await reconcileRunningTimers(time.localInstant(day, '18:00'));
  const [[breakEntry]] = await sql.execute('SELECT ended_at, stop_reason FROM task_time_entries WHERE task_id = ?', [oldBreak]);
  expect(breakEntry.ended_at.toISOString()).toBe(breakTime.toISOString());
  expect(breakEntry.stop_reason).toBe('break-start');
});

test('scheduled notices and warning deliveries have Arabic subjects, push text and RTL email HTML', async () => {
  const overdue = await makeTask(people.manager, people.worker, 'Customer <draft>', project);
  await sql.execute('UPDATE task SET deadline = DATE_SUB(UTC_TIMESTAMP(), INTERVAL 1 HOUR) WHERE id = ?', [overdue]);
  const { deadlineReminders } = require('../utils/notificationScheduler');
  const { drain } = require('../services/noticeQueue');
  const transport = require('../utils/pushService');
  const originalAppUrl = process.env.APP_URL;
  process.env.APP_URL = 'https://frontend.test';
  try {
    await deadlineReminders();
    await drain();
  } finally {
    if (originalAppUrl === undefined) delete process.env.APP_URL;
    else process.env.APP_URL = originalAppUrl;
  }
  const [notices] = await sql.execute("SELECT type, title, message FROM notifications WHERE type IN ('attendance_late','attendance_absent','attendance_warning','task_overdue')");
  expect(new Set(notices.map(row => row.type))).toEqual(new Set(['attendance_late', 'attendance_absent', 'attendance_warning', 'task_overdue']));
  for (const notice of notices) {
    expect(notice.title).toMatch(/\p{Script=Arabic}/u);
    expect(notice.message).toMatch(/\p{Script=Arabic}/u);
  }
  const email = transport.sendEmail.mock.calls.find(([, , html]) => html.includes('Customer &lt;draft&gt;'));
  expect(email?.[1]).toBe('تجاوزت المهمة موعدها النهائي');
  expect(email[2]).toContain('lang="ar" dir="rtl"');
  expect(email[2]).toContain('عرض المهمة');
  expect(email[2]).not.toContain('Agency ERP Mini');
  expect(transport.sendPushToRecipient).toHaveBeenCalledWith('employees', people.worker.id,
    expect.objectContaining({ title: 'تجاوزت المهمة موعدها النهائي', body: 'انتهى الموعد المحدد للمهمة «Customer <draft>».' }));
});

test('manager directory, project template, extension and CEO hourly rate work together', async () => {
  const record={name:'Fixture employee',email:'workflow@test.invalid',password,position:'Designer',department:'Design',joined_date:time.localDay()};
  const added=await request('post','/api/employee/addnew',people.manager).send(record).expect(201);
  const id=added.body.data.id;
  const login=await client.post('/api/auth/login').send({email:record.email,password}).expect(200);
  const member={id,token:login.body.data.token};
  await request('get','/api/employee/getone/'+id,people.manager).expect(200);
  const template=await request('post','/api/template/addnew',people.manager).send({
    name:'Workflow fixture',steps:[{title:'Design'},{title:'Review',dependsOnSequence:1}]
  }).expect(201);
  const templateId=template.body.data.id;
  await request('get','/api/template/getall',people.manager).expect(200);
  await request('get','/api/template/getone/'+templateId,people.manager).expect(200);
  const applied=await request('post','/api/template/apply',people.manager).send({
    name:'Workflow project',startDate:time.localDay(),endDate:time.nextDay(time.localDay(),7),
    templateId,assignments:{1:id,2:id}
  }).expect(201);
  const pid=applied.body.data.projectId;
  await request('get','/api/project/getall',people.manager).expect(200);
  await request('get','/api/project/getone/'+pid,people.manager).expect(200);
  const [tasks]=await sql.execute('SELECT id FROM task WHERE projectId=? ORDER BY id',[pid]);
  expect(tasks).toHaveLength(2);
  const path='/api/task/'+tasks[0].id+'/extension-request';
  const ext=await request('post',path,member).send({reason:'Design feedback',requested_days:2}).expect(201);
  await request('put',path+'/'+ext.body.data.extensionRequests[0].id,people.manager).send({status:'approved'}).expect(200);
  await request('put','/api/financial/employee-rates/'+id,people.ceo).send({costRate:23}).expect(200);
  await request('get','/api/financial/employee-rates',people.ceo).expect(200);
  const cost=await request('get','/api/financial/project/'+pid,people.ceo).expect(200);
  expect(cost.body.data.taskBreakdown.map(t=>t.costRate)).toEqual([23,23]);
  await request('delete','/api/employee/delete/'+id,people.manager).expect(200);
});

test('local push registration and opt-out without contacting a push provider',async()=>{
  await client.get('/api/push/vapid-public-key').expect(200);
  const keys={p256dh:Buffer.alloc(65,1).toString('base64url'),auth:Buffer.alloc(16,2).toString('base64url')};
  const endpoint='https://fcm.googleapis.com/fcm/send/local-fixture';
  await request('post','/api/push/subscribe',people.qa).send({endpoint,keys}).expect(201);
  await request('delete','/api/push/unsubscribe',people.qa).expect(200);
  const [remaining]=await sql.execute('SELECT id FROM push_subscriptions WHERE endpoint=?',[endpoint]);
  expect(remaining).toHaveLength(0);
});
