# 20. Administration

[Handbook](README.md) · Previous: [Community forum](19-community-forum.md) · Next: [Scaling LabX](21-scaling.md)

## What it does

Administrators manage users, grades and settings, see how busy the server is, stop kernel servers, find out who uses the disk, send
announcements and read the audit log. Each user has a dashboard with recent projects, jobs and activity.

## Concept: operating a system is a feature

Whoever runs a platform asks the same questions again and again: *Is it healthy? Who uses what? Who changed this?* Three kinds of data answer
them:

| | Question | In LabX |
|---|---|---|
| **State** | What is true now? | Monitoring page: CPU, memory, disk, active work |
| **Audit log** | Who did what, and when? | `audit_logs`, written once, never changed |
| **Application log** | What happened inside? | Output of the process, read with `journalctl` |

An audit log is evidence for people. An application log helps with troubleshooting. Do not mix them.

## Diagram

```
             ┌───────────────── /admin page ─────────────────┐
             │ users  resources  settings  monitoring  audit │
             └───────────────────────┬───────────────────────┘
                                     │  every route: @Roles('admin')
┌────────────────────────────────────▼───────────────────────────────────┐
│ AdminController                                                        │
└──┬──────────────┬─────────────────┬────────────────┬───────────────┬───┘
   ▼              ▼                 ▼                ▼               ▼
 users,        SettingsService    provider          Notifications   AuditService
 quotas        table + memory     nodes, GPUs       to everyone     record()
                  │                                                    ▲
                  ▼                                                    │
        read all over the code                       called all over the code
```

## Where the code is

| File | Role |
|---|---|
| [admin/admin.controller.ts](../../backend/src/admin/admin.controller.ts) | Administration and dashboard |
| [core/core.services.ts](../../backend/src/core/core.services.ts) | `SettingsService`, `AuditService` |
| [resources/resources.controller.ts](../../backend/src/resources/resources.controller.ts) | Grade requests |
| [app/admin/page.tsx](../../frontend/src/app/admin/page.tsx) | The page |
| [app/page.tsx](../../frontend/src/app/page.tsx) | Dashboard |

## How it works

### One line protects everything

`@Roles('admin')` stands on the *class*. A new method is protected automatically. If the decorator were on each method, a forgotten one would be
a security hole. Hiding the menu in the browser is only for convenience.

### Two kinds of configuration

| | `.env` | Settings table |
|---|---|---|
| Changed by | Whoever has access to the server | An administrator in the browser |
| Takes effect | After a restart | At once |
| Examples | Database, secrets, paths, sandbox | Language, registration, grades, announcement |

Secrets do not belong in the settings table, since the administration page shows it in the browser. `SettingsService` keeps the values in memory, because they are
needed in many requests.

### Audit log

```ts
this.audit.record(currentUser, 'admin.user_create', username);
```

The call does not wait for the database. If saving fails, the user's action still succeeds. A bank would decide the other way: no log entry, no
action. The page filters and exports up to 50,000 rows as CSV.

### Suspending a user

This is more than a flag. The entry is removed from the login cache so that it applies immediately, and the user's kernel servers are stopped.
When you build "block a user", ask what is still running on that person's behalf.

### Dashboard

One request fetches everything the start page needs, with eight queries in parallel. Eight separate requests would each repeat login and network
delay. This is the *backend for frontend* idea: an endpoint made for one page.

One detail to notice: `activeJobs` is counted from the eight most recent jobs, so it can be too low for someone with many jobs. The Resources
page counts correctly.

## Build it yourself

1. A role on the user, a guard and a protected class.
2. A list of users with search, role and suspension. Think of "the last administrator removes their own rights".
3. Settings as key and value, with defaults in the code.
4. `AuditService.record`, called at each sensitive place.
5. Monitoring with `os.loadavg()`, `os.freemem()` and `fs.statfs`.
6. Announcements to all users.
7. The dashboard endpoint.

## Design decisions

- **The first administrator is created at the first start**, with the name and password from `.env`. Later starts do nothing if any administrator
  exists. Change the password after the first login, since `.env` is a file that several people may read.
- **Monitoring shows the moment, not the past.** Trends need a time series database.
- **Storage is measured by walking the folders**, four users at a time, with a cache. Simple and exact, but slow with millions of files.

## Scaling up

| Growth | Limit | Change |
|---|---|---|
| Several API processes | A changed setting is unknown to the others | Announce the change over the event bus and reload |
| Many users | The list shows 500 at most | Pages, as in the audit log |
| Large audit log | Table grows forever | Partition by month; archive after the required time |
| Real monitoring | No history, no alarms | Export metrics for Prometheus, draw them in Grafana, define alarms |
| Large storage | Walking all folders | File system quotas (XFS project quotas), which count continuously |
| Large organisation | Accounts created by hand | Login through LDAP or OpenID Connect; groups decide the grade |

**Metrics worth exporting first:** request time and errors per route, active kernels and jobs, waiting time of `serialize()`, size of the event loop
delay, free disk space.

## Exercises

1. Add a `/metrics` endpoint in Prometheus format with three numbers. Who may call it?
2. Send a `settings` event through the bus, so that two processes notice changes.
3. Protect against removing the last administrator. Consider two requests at the same moment.
4. Correct `activeJobs` in the dashboard with a separate `count`.
5. Which actions are missing in the audit log? Search for `audit.record` and compare with the [API reference](24-api-reference.md).

**Check yourself:** when does a value belong in `.env`, and when in the settings table? Why is `@Roles` on the class safer?
