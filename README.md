# Taskmaster backend

Express 5, mysql2, Socket.io and CommonJS. Taskmaster records attendance, task time, project conversations, standups and reviewed attendance warnings.

## Setup

Use Node.js 22+, npm 10.9.4 or newer, and MySQL 8 with an empty database for fresh installs. Copy `.env.example` to `.env` and fill in deployment values. Rotate the historical credentials outside the application.

```sh
npm ci
npm run migrate -- --fresh
npm run seed:ceo
npm start
```

The seed needs `CEO_EMAIL` and `CEO_PASSWORD` (12 or more characters, up to 72 bytes). `CEO_NAME` is optional. To repair the legacy CEO account, provide its existing email and use `npm run seed:ceo -- --reset-existing`. The reset revokes that account’s existing sessions. Remove the seed password from the running service environment after use.

## Existing database

Back up the database and run `npm run migrate` during a maintenance window before starting the new server. The runner applies numbered SQL files in order and records them in `schema_migrations`. A failed SQL migration remains marked incomplete. Review that migration and the current schema before retrying or restoring the backup. MySQL DDL can commit independently.

Migration 003 converts date-only deadlines to 17:00 Damascus time. Load MySQL timezone tables for historical timezone offsets. If they are unavailable, conversion uses UTC+03:00. Older task totals remain intact. An invalid or duplicate running timer is recorded with `legacy-review` and stopped without adding guessed seconds. Other open intervals retain their stored start. Confirm the former database’s timer timezone before using historic intervals in reports. The baseline schema describes a fresh install and is not applied to an existing database. The old standalone notifications SQL is obsolete.

All existing sessions need to sign in again after the session-version migration. Migration 008 adds durable job state. The first absence job run records the UTC deployment cutoff. Run a single application instance if you need process-local presence and immediate socket disconnection through account management. Scheduled database work and delivery claims are safe to run across restarts.

## Environment

| Variables | Purpose |
|---|---|
| `DB_HOST, DB_PORT, DB_USER, DB_PASS, DB_NAME` | App and migration database connection; default port 3306. |
| `JWT_SECRET` | Required server secret for signing access tokens. |
| `PORT` | HTTP listener; default 3000. |
| `CORS_ORIGINS` | Comma-separated exact frontend origins. Empty allows clients with no Origin header and blocks cross-origin browser reads and socket handshakes. |
| `APP_URL` | Public frontend HTTP(S) origin for email links. |
| `CEO_EMAIL, CEO_NAME, CEO_PASSWORD` | Seed script only. |
| `PUSH_ENDPOINT_HOSTS` | Optional comma-separated push provider hostnames. Defaults to `fcm.googleapis.com,updates.push.services.mozilla.com,web.push.apple.com`. |
| `VAPID_EMAIL, VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY` | Optional browser push configuration. `VAPID_EMAIL` is a mailto or HTTPS contact URI. |
| `MAIL_USER, MAIL_PASS, MAIL_FROM` | Optional Gmail SMTP credentials and sender. |
| `GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET, GOOGLE_REFRESH_TOKEN, GOOGLE_DRIVE_FOLDER_ID` | Optional Drive attachments. |
| `TEST_DB_HOST, TEST_DB_PORT, TEST_DB_USER, TEST_DB_PASS, TEST_DB_NAME` | Dedicated empty integration database. |

Lateness uses actual clock-in against the captured Damascus start and grace. Friday is the default weekly day off. Saturday is a workday. After a scheduled shift ends, the job records an absence for an active employee with no clock-in, approved leave, or holiday. It considers only shifts ending after the first absence job run and full shifts since account creation or reactivation. Absences and late arrivals count together toward the warning ladder. Scheduled jobs persist one in-app notice per event. System-generated notifications, warning labels, and email copy use Arabic. SMTP and Web Push do not offer a shared idempotency guarantee across a crash, so external attempts are claimed before sending. Inspect `notification_dispatch` for failed or abandoned attempts. An automatic retry could duplicate an external notification. Approved warnings are delivered separately. The default progression proposes a notice at 3 attendance incidents, a written warning at 5 and formal action at 8 within 30 days. The CEO can configure these levels. Every proposal needs human approval before employee delivery.

A running task timer requires an open shift and no active break. Starting a break stops it. The scheduler stops overdue timers at the captured end of the shift and marks the attendance record for review without assuming a departure. Break overrun is included in unaccounted time and reported separately.

## Tests

Create an empty disposable MySQL database such as `taskmaster_test`, set the five `TEST_DB_*` settings in the invoking environment and run `npm test`. The test user needs schema creation and modify privileges in that database. The suite checks both fresh and repeated migration execution and leaves its fixture data for inspection. Use a new empty database for the next run.

To reproduce a clean install with npm 10.9.4, run `npx --yes --package npm@10.9.4 npm ci`. Run `npm audit` to check production and development dependencies. The Jest-only dependency overrides select patched versions of glob and minimatch. Nodemailer and Google APIs were upgraded across major versions to resolve audit findings. Verify SMTP and Drive using your own staging configuration.

[API reference](docs/API.md) · [Frontend changes](docs/FRONTEND_CHANGES.md) · [Implementation plan](PLAN.md)
