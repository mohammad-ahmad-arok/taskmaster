# Attendance v3 plan

1. Close authorization gaps at task, note, project, employee and activity boundaries. Keep role tables and use auth_index with active-account checks for HTTP and sockets. Track presence from sockets.
2. Move account, template, task status and timer writes into transactions. Add a timer ledger and enforce one running timer per employee. Secure login, CORS, links and email. Audit dependencies and repair fresh database setup.
3. Add UTC attendance events with Damascus schedule snapshots, holiday and leave handling, correction approval, change history and daily and weekly reports.
4. Migrate task deadlines and add priority, hard deadlines, estimates and blocked intervals.
5. Add persisted chat and read cursors with the same membership checks for HTTP and sockets. Add daily standups.
6. Record lateness notices and proposed warnings in the database. Require human approval before delivering warnings and make scheduled processing restart-safe.
7. Test through Express against an isolated database, document HTTP and Socket.io interfaces and frontend changes, then publish the feature branch for review.
