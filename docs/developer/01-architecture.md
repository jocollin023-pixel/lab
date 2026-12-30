# 1. Architecture

[Handbook](README.md) · Next: [Backend foundation](02-backend-foundation.md)

## What LabX is

LabX is a website where people write and run Python together. Behind that sentence are four quite different
kinds of software:

1. a **web application** with accounts, projects, a forum and admin pages;
2. a **real-time system** where several people edit the same file at once;
3. a **code execution service** that runs programs written by its users;
4. a **git host** with branches, forks and pull requests.

The architecture keeps these apart, because they fail, scale and need protecting in different ways.

## Concept: a few processes with clear jobs

```
                              ┌───────────┐
                              │  Browser  │
                              └─────┬─────┘
                                    │  one address (origin)
                              ┌─────▼─────┐
                              │   nginx   │  development: scripts/gateway.mjs
                              └──┬─────┬──┘
            /api  /socket.io     │     │    everything else
            /jupyter             │     │
                        ┌────────▼──┐ ┌▼──────────┐
                        │  API      │ │  Web UI   │
                        │  NestJS   │ │  Next.js  │
                        │  :4000    │ │  :3001    │
                        └─┬───┬───┬─┘ └───────────┘
              ┌───────────┘   │   └────────────┐
     ┌────────▼─────┐  ┌──────▼──────┐  ┌──────▼─────────────┐
     │ PostgreSQL   │  │ DATA_DIR    │  │ User processes     │
     │ or MySQL     │  │ (disk)      │  │ in a sandbox       │
     │              │  │ project     │  │ scripts, terminal, │
     │ users, roles,│  │ files, git, │  │ jobs, kernels      │
     │ jobs, posts  │  │ job logs    │  │ here or on Slurm   │
     └──────────────┘  └─────────────┘  └────────────────────┘
```

| Process | Written in | State it keeps |
|---|---|---|
| Web UI | Next.js 14, React 18 | None. It serves pages and scripts |
| API | NestJS 10 on Node 20 | Open documents, presence, terminals and interactive runs, in memory |
| Database | PostgreSQL 14+ or MySQL 8 | Everything that must survive: users, permissions, job records, posts |
| User processes | Mostly Python | Their own memory, plus files in the project |
| Optional: Redis | | Nothing permanent; it relays events between API processes |
| Optional: py-node-hub | Django | Private Python and npm packages |

## Five rules that explain most of the code

**1. One origin.** The browser sees one address. nginx (or `gateway.mjs` in development) decides which process
answers. So the login cookie works everywhere, sockets need no special configuration, and there is no
cross-origin setup.

**2. The API is the only authority.** The UI hides buttons a user may not press, but only for convenience.
Every permission is checked again in the API, because anyone can send requests without the UI.

**3. User code never runs inside the API process.** It always runs as a separate process, in the sandbox where one is
available ([chapter 12](12-sandbox.md)).

**4. Files on disk are the truth for project content.** The database stores who owns a project, not what is in
`main.py`. The editor, the terminal, git and running programs therefore all work with the same ordinary files.

**5. Long work must not depend on the browser or the API.** A batch job is a detached process that records its own state in
`status.json`. Closing the laptop or restarting the API does not end it.

## How requests travel

There are four paths. Knowing which one a feature uses tells you where to look.

```
A. Page data       fetch /api/...      → controller → service → database or disk → JSON
B. Live events     socket.io  /        ← room ← event bus ← service
C. Live editing    socket.io  /collab  ↔ shared document in the API's memory → file on disk
D. Notebook code   WebSocket /jupyter  ↔ proxy ↔ kernel server (separate process)
```

The terminal uses a fifth channel, socket.io `/terminal`, which connects keystrokes to a shell.

### Example: pressing Run on a notebook cell

```
Browser                  API                          Kernel server
   │  POST /workspaces     │                                │
   ├──────────────────────►│ check role, grade, free CPU    │
   │                       ├── start process in sandbox ───►│
   │  GET /workspaces …    │                                │
   ├──────────────────────►│ is the port open?              │
   │◄──── running ─────────┤                                │
   │  POST /notebook-kernel│                                │
   ├──────────────────────►│── create kernel session ──────►│
   │  WebSocket /jupyter/… │                                │
   ├──────────────────────►│ check login, add secret token  │
   │                       ├───────── proxied ─────────────►│
   │  execute_request      ┆                                │
   ├───────────────────────┼───────────────────────────────►│
   │◄──────────────────────┼──── stream, image, error ──────┤
   │  outputs into the shared document (/collab)            │
   ├──────────────────────►│ relayed to the other editors   │
```

One click touches permissions, resource limits, the sandbox, a proxy, the Jupyter protocol and the shared
document. Chapters 6, 10, 12, 15 and 18 each explain one of them.

## Where data lives

| Data | Place | Why there |
|---|---|---|
| Users, roles, jobs, posts, chat messages | Database | Needs queries, relations and transactions |
| Project files and git history | `DATA_DIR/projects/<project id>/` | Programs and git need real files |
| Job state and logs | `DATA_DIR/jobs/<job id>/` | Written by the runner, even while the API is down |
| Kernel server logs and runtime files | `DATA_DIR/workspaces/<id>/` | Belongs to one process |
| Editing history of shared documents | `DATA_DIR/collab/<hash>.json` | Lets browsers reconnect after a restart |
| Forum attachments, profile pictures | `DATA_DIR/attachments/`, `DATA_DIR/avatars/` | Plain binary files |
| Open documents, presence, rate limits | API memory | Short-lived, fast, can be rebuilt |

Project folders are named by id, not by name. Renaming a project then changes one database field and no paths.

## Repository tour

```
backend/src/
  main.ts  app.module.ts  config.ts  bootstrap.ts  database.ts     start-up
  entities/                                                         tables
  common/  core/                                                    auth, helpers, settings, events
  users/  projects/  git/  forum/  admin/  registry/  resources/    features over REST
  collab/                                                           live editing, chat, shared kernels
  compute/                                                          sandbox, providers, GPUs, Python versions
  execution/  jobs/  workspaces/                                    scripts and terminal, jobs, kernel servers
backend/assets/        Python helpers that run outside the API (job runner, completion, git filter)
frontend/src/app/      one folder per page
frontend/src/components/   Shell, ui.tsx, project/*, notebook/*
frontend/src/lib/      API client, app state, sockets, collaboration, kernel protocol
deploy/  scripts/  offline/                                         installation without internet
```

## Design decisions

| Decision | Benefit | Price |
|---|---|---|
| One API process for REST, sockets and proxying | Simple to run; one place for permission checks | Live state is tied to one process ([chapter 21](21-scaling.md)) |
| Separate Next.js process | UI and API are built and restarted separately | Two services to operate |
| Files on disk instead of in the database | Git, Python and the terminal just work | Scaling needs a shared file system |
| git program instead of a library | Real git behaviour, including filters and merges | One process per git command |
| Everything vendored in `offline/` | Installs without internet | Large repository, strict version pinning |

## Scaling up

The short version, with details in [chapter 21](21-scaling.md):

1. **A bigger server.** Usually user code is the main consumer, not the API.
2. **Slurm.** Jobs and kernels move to compute nodes. The API host stays small.
3. **Separate database host.**
4. **Several API processes.** This is the hard step, because open documents and terminals live in memory.

## Exercises

1. Open the browser's Network tab, load a project and list the requests. Assign each to path A, B, C or D.
2. Stop only the API and reload a page. What still works, and why?
3. Submit a batch job that sleeps for a minute, restart the API, then look at the job. Which file made it possible to
   recover the state?
4. For each row in "Where data lives", decide what is lost if that place is deleted.

**Check yourself:** why would it be a mistake to rely on hidden buttons in the UI for security? Why is project
content not stored in the database?
