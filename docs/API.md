# Taskmaster backend API

Send JSON unless a route specifies multipart. The API uses `Authorization: Bearer <token>`. Socket clients connect with `auth: { token }`. Roles are CEO (`ceo`), manager (`team_manager`), QA (`qa`) and employee (`employee`). “All” means any authenticated active account. Paths below are relative to the backend origin.

Most reads return `{ data: ... }`. Legacy routes can also include `success` or `message`. Input errors return HTTP 400, missing or revoked authentication 401, unauthorized roles 403, inaccessible records 404, conflicting state 409, unfinished prerequisites 423 and server errors 500. Errors usually carry `{ error: string }`; several existing routes use `message`. Creation usually returns 201. IDs are positive integers unless specified. Timestamps are ISO 8601 UTC in JSON. Date-only inputs use `YYYY-MM-DD`. Task datetime inputs must include an offset or `Z`.

## Authentication and accounts

| Method and path | Roles | Input and result |
|---|---|---|
| POST /api/auth/login | Public | `email, password`. Returns `data.token` and `data.user`. Generic 401 for invalid credentials and inactive accounts. 429 after 20 requests within 15 minutes from the same IP. |
| GET /api/auth/me | All | Own safe role profile. |
| POST /api/auth/logout | All | Records logout. Client clears its token and closes its socket. |
| PUT /api/auth/change-password | All | `currentPassword, newPassword`. Successful change revokes prior tokens and disconnects sessions. |
| GET /api/user/getall | CEO, manager, QA | Account directory. Manager receives their own employees. |
| POST /api/user/addnew | CEO, manager | `name, email, password, role`; optional `position, department, joined_date, managerId, internalCostRate, specialty` by role. Only CEO can set cost rate or choose the manager for an employee. Manager creates employees assigned to them. |
| DELETE /api/user/delete/:id | CEO, manager | Query `role` required. Deactivates the account. Manager can deactivate their employees. Self-deactivation returns 409. |
| PUT /api/user/:id/active | CEO, manager | Query `role`, body `{ active: boolean }`. Same scope as deletion. |
| GET /api/employee/getall | CEO, manager, QA | Directory and employee tasks, scoped to manager's team. |
| GET /api/employee/getone/:id | All | Employee self, manager's team or CEO/QA. Returns employee and tasks. |
| POST /api/employee/addnew | CEO, manager | `name, email, password, position, department, joined_date`. Manager-owned when created by manager. |
| DELETE /api/employee/delete/:id | CEO, manager | Deactivates an employee within scope. |

## Projects, templates and tasks

An employee can see projects with tasks assigned to them and only their own tasks within those projects. Managers can see projects they created or that contain a task assigned to their team. Manager task operations are limited to their team's assignments. CEO and QA can read all tasks. CEO and scoped managers manage tasks and projects. QA reviews tasks.

| Method and path | Roles | Input and result |
|---|---|---|
| GET /api/project/getall | All | Visible projects and task summaries. |
| GET /api/project/getone/:id | All | Visible project, tasks, notes and extensions. |
| POST /api/project/addnew | CEO, manager | `name, description, startDate, endDate`, optional CEO-only `contractValue`. |
| GET /api/template/getall | CEO, manager | Template summaries. |
| GET /api/template/getone/:id | CEO, manager | Template with ordered steps. |
| POST /api/template/addnew | CEO, manager | `name, description?, steps`. Step fields `title, description?, sequenceOrder?, dependsOnSequence?, relativeDueDays?, defaultRole?, requiresQaReview?, requiresClientApproval?`. A prerequisite must be an earlier step. |
| POST /api/template/apply | CEO, manager | `name, description?, startDate, endDate, templateId, contractValue?, assignments`. Assignments map each step sequence number to an active employee ID. |
| GET /api/task/getall | CEO, manager, QA | Visible tasks. |
| GET /api/task/getmytasks | Employee | Assigned tasks. |
| GET /api/task/getone/:id | All | Visible task with notes and extensions. |
| POST /api/task/addnew | CEO, manager | `title, description, projectId, assignedTo, deadline, dependsOnTaskId?`. Prerequisite must be in the same project. |
| DELETE /api/task/delete/:id | CEO, manager | Deletes task and stops its timer. Timed intervals remain in attendance records. |
| PUT /api/task/:id/status | Employee, manager, CEO | `status`; blocked additionally needs `reason, category`. Categories are `waiting-manager, client, material, technical`. |
| PUT /api/task/:id/review | Manager, QA, CEO | `decision` is `approve` or `reject`; rejection requires `revisionNotes`. |
| POST /api/task/:id/timer/start | Employee assignee | Empty body; requires an unlocked, in-progress task and an open shift before scheduled end with no active break. One running timer per employee. |
| POST /api/task/:id/timer/pause | Employee assignee | Empty body; settles running interval and returns timer state. |
| POST /api/task/:id/timer/stop | Employee assignee | Empty body; settles running interval and returns timer state. |
| POST /api/task/:id/extension-request | Employee assignee | `reason, requested_days` (integer 1–365). |
| PUT /api/task/:taskId/extension-request/:requestId | CEO, manager | `status` is `pending, approved, rejected`. Decision updates the request. |
| PUT /api/task/:id/settings | CEO, manager | `priority` is `low, normal, high, urgent`; optional `hardDeadline` (null clears). |
| PUT /api/task/:id/estimate | Employee assignee | `{ minutes }`, 1–525600. |
| PUT /api/task/:id/estimate/approval | CEO, manager | `{ minutes }`. Requires a submitted estimate. |
| GET /api/task/:id/metrics | All | Scoped. Returns proposed and approved estimate minutes, actual and blocked seconds. |
| GET /api/taskNote/getall | All | Scoped notes; accepts optional query `taskId`. |
| POST /api/taskNote/addnew | All | `task_id` plus `content`, an HTTP(S) `link`, or multipart field `attachment`. Drive failure returns 502. |

Task transitions through the status endpoint are `pending → in-progress or blocked`, `in-progress → pending-internal-review or blocked`, `blocked → pending or in-progress`, and `rejected → in-progress or blocked`. Approval moves `pending-internal-review → pending-client-approval → completed`. A review can reject either pending review state. Leaving in-progress settles the running timer.

## Attendance

Clock and break endpoints accept an empty body and use server time. Managers scope attendance to their team, employees to themselves, and CEO can see all. QA has no attendance access.

| Method and path | Roles | Input and result |
|---|---|---|
| POST /api/attendance/clock-in | Employee | Opens today's attendance. A second clock-in returns 409. |
| POST /api/attendance/clock-out | Employee | Ends today's attendance and stops running timers. End any active break first. |
| POST /api/attendance/break-start | Employee | Starts a break on today's open attendance and settles the running timer. |
| POST /api/attendance/break-end | Employee | Ends today's active break. |
| GET /api/attendance/report | Employee, manager, CEO | Query `date?, period=daily\|weekly, employeeId?`. Weekly means seven calendar days starting at date. Returns each employee's days and totals. |
| GET /api/attendance/audit | Employee, manager, CEO | Query `employeeId` (employee defaults to self, CEO can use 0 for holiday changes); last 100 changes. |
| GET /api/attendance/corrections | Employee, manager, CEO | Query `employeeId` (employee defaults to self); last 100 requests. |
| POST /api/attendance/corrections | Employee | `workDate, reason, clockIn, clockOut, breaks`. Breaks is a list of `{ start, end }` offset timestamps. Sends for review. |
| PUT /api/attendance/corrections/:id/decision | Manager, CEO | `decision: approved\|rejected, reason`. |
| PUT /api/attendance/schedule/:employeeId | CEO | `startsAt, endsAt` as HH:mm; `graceMinutes, breakMinutes, dayOff?` (Sunday 0, Friday 5). Applies to new records. |
| PUT /api/attendance/holidays/:date | CEO | `{ reason }`. |
| PUT /api/attendance/leave/:employeeId/:date | Manager, CEO | `{ reason }`. Records approved leave for the date. |

Days include `attendanceStatus` (`present`, `absent`, `excused`, or `unrecorded`), schedule, arrival, departure, late minutes after grace, early leave minutes, captured break and task seconds, and unaccounted seconds. Totals include `absentDays` and `breakOverrunSeconds`. After scheduled end, an active employee without a punch is marked absent unless the date is a holiday, approved leave or a scheduled day off. The job skips shifts that ended before deployment. An absent day has no arrival or departure and zero recorded attendance seconds. A missing clock-out flags the day and stops the timer at scheduled end without writing a departure.

Reports exclude breaks from overlapping task intervals. Total break time over the daily allowance is `breakOverrunSeconds` and remains in `unaccountedSeconds`. An incomplete present day returns null for unfinished durations.

## Chat, standups and warnings

All authenticated accounts belong to `general`. Project channels use `project-<id>`. Membership is derived from assignment or manager ownership/team assignment, with CEO access to all projects. QA uses general chat because there is no project-level QA assignment in the data model.

| Method and path | Roles | Input and result |
|---|---|---|
| GET /api/chat/channels | All | Visible channel identifiers and names. |
| GET /api/chat/:channel/messages | Channel member | `before?` (exclusive message ID), `limit?` (1–100). Newest first, with `nextBefore`. Message IDs are decimal strings. |
| POST /api/chat/:channel/messages | Channel member | `{ body }`, 1–4000 characters. Persists and delivers to authorized subscribers. |
| PUT /api/chat/:channel/read | Channel member | `{ messageId }`, decimal string. Read-through cursor moves forward only. |
| GET /api/chat/:channel/unread | Channel member | Returns `{ data: { count } }`, excluding own messages. |
| GET /api/standup | Employee, manager, CEO | `date?, employeeId?`. Scoped self/team/all. |
| POST /api/standup | Employee | `doneYesterday, planToday, blockers`. Empty blockers allowed. One per employee per Damascus day. |
| GET /api/warnings | Employee, manager, CEO | `employeeId?`. Scope self/team/all. Employees see approved warnings and their responses. Use Arabic `levelLabel`, `statusLabel`, and the response `kindLabel` for display. |
| GET /api/warnings/policy | CEO | Lists ladder levels, Arabic `levelLabel`, thresholds, lookback and enabled state. Absences and late arrivals both count. |
| PUT /api/warnings/policy/:level | CEO | `minimumEvents, lookbackDays, enabled`. Levels `notice, written-warning, formal-action`. |
| PUT /api/warnings/:id/decision | Manager, CEO | `decision: approved\|rejected, reason`. Approval creates the employee's notice. |
| POST /api/warnings/:id/responses | Employee | `kind: response\|appeal, body`; one per kind on their approved warning. |

## Notifications, presence, activity and finance

| Method and path | Roles | Input and result |
|---|---|---|
| GET /api/notifications | All | Own notifications with Arabic system-generated title and message. |
| GET /api/notifications/unread-count | All | Own unread notification count. |
| PUT /api/notifications/:notificationId/read | All | Marks own notification as read. |
| PUT /api/notifications/mark-all-read | All | Marks own notifications read. |
| GET /api/push/vapid-public-key | Public | `data.publicKey` when VAPID is configured. |
| POST /api/push/subscribe | All | Browser PushSubscription on an allowed HTTPS provider with `endpoint`, `keys.p256dh`, `keys.auth`. |
| DELETE /api/push/unsubscribe | All | Removes current account's registrations. |
| GET /api/activity | CEO, manager, QA | `limit?` (1–500). Manager's feed is team-scoped. |
| GET /api/activity/presence | All | Recorded socket presence snapshot. |
| GET /api/activity/:roleTable/:roleId | All | Self, scoped manager, CEO or QA. `roleTable` is a physical account table name. |
| GET /api/financial/dashboard | CEO | Project profitability summaries. |
| GET /api/financial/project/:projectId | CEO | Project profitability and employee cost breakdown. |
| GET /api/financial/employee-rates | CEO | Employee hourly cost rates. |
| PUT /api/financial/employee-rates/:employeeId | CEO | Body `costRate`. Updates hourly cost. |

## Socket.io

The server rejects invalid/inactive identities during handshake and revalidates inbound events. Chat mutations require an acknowledgement callback. Success is `{ data }` and errors are `{ status, error }`. Reconnect and subscribe again after a disconnect.

| Event | Direction | Payload and access |
|---|---|---|
| `presence:request-snapshot` | Client → server | No payload; all active accounts. |
| `presence:snapshot` | Server → requesting client | Array of `role_table, role_id, status, last_seen`. |
| `presence:update` | Server → clients | `roleTable, roleId, status, at`. Sent when the first socket joins or last one disconnects. |
| `activity:ping` | Client → server | No payload needed; records activity only. |
| `chat:subscribe` | Client → server | `{ channel }`; active channel member. |
| `chat:send` | Client → server | `{ channel, body }`; active channel member. Same validation and response data as REST. |
| `chat:read` | Client → server | `{ channel, messageId }`; active channel member. |
| `chat:message` | Server → subscribed clients | Persisted message with `id, channel, sender_table, sender_id, body, created_at`. Membership checked at dispatch. |

| `workspace:changed` | Server → authenticated account room | Invalidation only. The `topic` is one of `tasks`, `shift`, `notifications`, `projects`, `team`, `templates`, `activity` (scoped feed), `push-disabled` (own sessions only), `warnings` (authorized reviewers, affected employee for approved notices and replies), `standup` (author, team manager and CEO), `chat` (read cursor, own sessions only) or `finance`. Refetch authorized resources and resync on reconnect. No task or account data is sent. |
