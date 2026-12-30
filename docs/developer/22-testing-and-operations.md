# 22. Testing, deployment and operations

[Handbook](README.md) · Previous: [Scaling LabX](21-scaling.md) · Next: [Teaching guide](23-teaching-guide.md)

This chapter explains the ideas. The commands for a real installation are in [DEPLOY.md](../DEPLOY.md).

## Part 1: Testing

### Concept: which test finds which mistake?

```
             few, slow, realistic
                  ┌───────┐
                  │ hand  │   two browsers, a real Linux sandbox
                ┌─┴───────┴─┐
                │ smoke     │   the running API through HTTP
              ┌─┴───────────┴─┐
              │ integration   │   a service with a real database
            ┌─┴───────────────┴─┐
            │ unit              │   pure functions
          ┌─┴───────────────────┴─┐
          │ types and linting     │   every file, in seconds
          └───────────────────────┘
             many, fast, narrow
```

### What exists

| Check | Command | Finds |
|---|---|---|
| Types | `npm run typecheck` in `backend/` and `frontend/` | Wrong fields, missing cases |
| Rules and format | `npm run lint`, `npm run format:check` | Suspicious code, inconsistent style |
| Translations | `node scripts/check-i18n.cjs` | Missing texts |
| Smoke test | `node scripts/smoke-test.mjs http://localhost:3000` | Broken main functions |
| Production build | `npm run build` | Problems that appear only in the build |

The smoke test uses the API like a browser: it registers users, creates projects, commits, runs code. It creates data and changes settings, so use it
on a test system only.

**What is missing:** LabX has no unit tests and no automatic browser tests. The smoke test once
checked only that a cancelled job was *marked* as cancelled, so it could not notice jobs that kept running ([chapter 12](12-sandbox.md)). Now the
job writes a new number to a file five times a second, and the test looks whether the number still changes. Remember: *a test proves only what it
looks at.* On Windows there is no sandbox, so run it on Linux too.

### Good first unit tests

Pure functions, without a database or a browser, are the easiest start:

| Function | Cases |
|---|---|
| `safeJoin` | `..`, absolute paths, links, similar names |
| `boxArgs` | The path of another project never appears |
| `applyOutput` | `\r`, `clear_output`, joined streams |
| `applyExternal` | Change at the beginning, middle, end; empty file |
| `pickGpus` | None free, some held, more requested than exist |
| Translation of `PKG_RE` | `numpy==2.1`, `x; rm -rf /`, `-r file` |

Node includes a test runner, so no new dependency is needed: `node --test`.

## Part 2: Deployment

### Diagram

```
Computer with internet            Server without internet
┌──────────────────────┐          ┌─────────────────────────────────────┐
│ prepare-bundle       │  copy    │ installer                           │
│  Node, Python        ├─────────►│  /opt/labx      program             │
│  npm packages        │          │  /etc/systemd   labx-api, labx-web  │
│  Python wheels       │          │  /etc/nginx     labx.conf           │
└──────────────────────┘          │  DATA_DIR       user data           │
                                  └─────────────────────────────────────┘
```

**Concept: separate program and data.** The program can be deleted and installed again. `DATA_DIR`, the database and `.env` cannot. If you know this
boundary, upgrades and backups become simple.

**systemd** starts the processes, restarts them after a crash and collects their output. `KillMode=process` matters here: a restart ends only the API, and
running jobs continue. Without it, each update would destroy hours of computing.

**nginx** ends HTTPS, serves everything under one address and passes WebSockets on. One address means no CORS and simple cookies.

### Changing the database without an accident

1. Add new columns as optional or with a default, so the old program still works.
2. Install the program that uses them.
3. Remove old columns in a later version.

Make a backup *before* each upgrade. A program can be rolled back, a removed column cannot.

## Part 3: Operations

### Backups

Three things belong together: **database, `DATA_DIR` and `backend/.env`**. Without `.env`, encrypted registry keys are lost. The database and files should
be from nearly the same moment, or a project may exist without its folder.

A backup counts only once you have **restored** it. Practise on another machine and note the time.

### Finding a problem

```
Browser shows an error
   │
   ├─ Network tab: status code?
   │     401/403  login, role          → chapters 5, 6
   │     4xx      message explains it
   │     500      API log
   │     502      API not running      → systemctl status labx-api
   │     none     nginx, network, HTTPS
   │
   ├─ journalctl -u labx-api -n 200
   │
   ├─ the feature's own files
   │     jobs/<id>/status.json, stderr.log, slurm.log
   │
   └─ reproduce it on a development system with the same version
```

More cases are in [DEPLOY.md, section 19](../DEPLOY.md#19-troubleshooting).

### Before opening it to users

- [ ] `SANDBOX=bwrap`, and the escape tests of [chapter 12](12-sandbox.md) done by hand
- [ ] `LOCAL_LIMITS=systemd` or Slurm
- [ ] Own `JWT_SECRET`, no default passwords
- [ ] HTTPS
- [ ] A restored backup
- [ ] Registration open only if you want it
- [ ] Database, Redis and registry not reachable from outside
- [ ] Cancelling a job really ends its process: check with `ps`

## Scaling up

| Growth | Change |
|---|---|
| More developers | Run all checks automatically for each pull request |
| Frequent releases | A test installation that receives every version first |
| Several servers | Describe them as code, for example with Ansible |
| Higher demands | Metrics and alarms ([chapter 20](20-administration.md)), a replica of the database |

## Exercises

1. Write five unit tests for one function in the table. Did one fail?
2. Extend the smoke test: stopping a kernel server must also end a program that a notebook started. Run it on Linux with the sandbox on.
3. Make a backup, restore it on another machine, log in there and open a project.
4. Write a CI configuration that runs types, linting and translations. Which test needs a database?
5. End the API with `kill -9` while a job, a script and a terminal are running. What survives, and why?

**Check yourself:** what must be backed up together? Why does `KillMode=process` matter?
