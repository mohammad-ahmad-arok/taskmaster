# Frontend changes for attendance v3

## Authentication and access

- Clear existing sessions at deployment. Users need new tokens after the account-session migration. A revoked or expired session returns 401. Clear the token and disconnect Socket.io when logging out. Password changes require a new login.
- Login failure uses one message and can return 429. Only configured browser origins receive CORS access.
- Managers receive only their team’s employees, tasks and activity. Employee projects only expose assigned tasks and their notes. Treat an inaccessible resource as a 404.
- Account DELETE now deactivates and preserves historical records. The active-state endpoint supports reactivation. Old sessions do not become valid again.
- The HTTP server no longer serves temporary uploaded files through `/uploads`. Use authorized note responses and the returned Drive URL.
- Push subscriptions must use an allowed HTTPS provider. Ask the deployer to configure any additional provider hostname the frontend supports. Configure the frontend origin and the application URL separately.

## Attendance

- Add explicit clock-in, clock-out, break start and break end controls. Use an empty request body. Presence and login remain informational.
- Refresh attendance after 409. End any active break before clocking out. Clock-out and break-start both stop task timers. Refresh timer controls afterward.
- Render time in Asia/Damascus for work decisions. Display `attendanceStatus: absent` as an absence and distinguish it from `unrecorded` and `excused`. Display missing departure as “Needs review” when the report flags it. Display unavailable values distinctly from zero.
- Add date and daily/weekly report controls, employee selection for managers and CEO, audit and correction views, and manager correction review. Call the weekly endpoint with the first date of the desired period.
- Add schedule, holiday and approved-leave controls for authorized roles. Correction timestamps must include UTC offset information.
- Label the report field “Unaccounted time”. Show `breakOverrunSeconds` and weekly `absentDays` separately. Overrun is already included in unaccounted time. Older task aggregates may exist without per-day intervals.

## Tasks

- Replace free status selection with allowed transitions. Use the review action for movement through internal and client approval.
- When blocking a task, collect its category and reason.
- Start timers only for the assignee on an unlocked in-progress task, during open attendance and outside an active break. Refresh timer state after a status change and after accepting a socket disconnect or account change.
- Parse task deadlines as date-times and send an explicit offset. Older date-only payloads are interpreted at 17:00 Damascus time. The optional hard deadline and priority have their own settings endpoint.
- Add estimate submission and approval controls, and display approved estimate versus actual duration and blocked duration.
- A template application with any invalid assignment rejects the entire request.

## Messaging and warnings

- List visible chat channels and subscribe individually. Use REST pagination for initial load and reconnect, merge by decimal-string message ID, advance read cursor and fetch unread counts. The live event can arrive before the POST response.
- Treat chat and note text as text when rendering. Render only validated HTTP(S) URLs as links.
- Add one standup submission per Damascus day. Keep team or CEO lists separate from the employee form.
- Show Arabic in-app lateness, absence, and warning notices. Use the returned Arabic warning labels for display while retaining enum values for API requests. Add manager review of proposed warnings, employee warning and appeal views, and CEO ladder settings. Approved notices and warnings use the existing notifications surface. The API does not perform salary adjustments.

See [API.md](API.md) for routes, event payloads and error responses.
