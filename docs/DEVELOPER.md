# LabX developer guide

This guide is for people who change LabX's code. To install LabX on a server, see [DEPLOY.md](DEPLOY.md).

Contents:

1. [Architecture in one page](#1-architecture-in-one-page)
2. [Repository layout](#2-repository-layout)
3. [Local development setup](#3-local-development-setup)
4. [Backend](#4-backend)
5. [Frontend](#5-frontend)
6. [Real-time features](#6-real-time-features)
7. [Running user code](#7-running-user-code)
8. [Resources, grades and GPUs](#8-resources-grades-and-gpus)
9. [Translations (English/Russian)](#9-translations)
10. [Testing](#10-testing)
11. [Rules for dependencies (offline, Node 20, Python 3.12)](#11-dependencies)
12. [Recipes](#12-recipes)

---

## 1. Architecture in one page

```
Browser (Next.js app, React 18)
  ├─ fetch /api/...            → NestJS controllers  → TypeORM → PostgreSQL
  ├─ socket.io  /              → RealtimeGateway     (notifications, run/job output)
  ├─ socket.io  /collab        → CollabGateway       (Yjs documents, presence, chat, kernel sharing)
  ├─ socket.io  /terminal      → TerminalGateway     (xterm.js ⇄ node-pty in the sandbox)
  └─ WebSocket  /jupyter/...   → jupyter.proxy       → jupyter_server of a notebook "workspace"

NestJS API
  ├─ projects/, git/, forum/, users/, admin/, registry/    plain REST
  ├─ execution/  runs (interactive scripts), terminal
  ├─ jobs/       batch jobs           ┐
  ├─ workspaces/ notebook kernel servers ├─ compute/ (LocalProvider | SlurmProvider, sandbox, gpus)
  └─ resources/  grades, quotas, upgrade requests ┘
```

Rules that hold everywhere:

- **One origin.** In development `scripts/gateway.mjs` (port 3000) plays the role of nginx. Cookies and sockets only work through it.
- **The API is the only authority.** The UI hides buttons for convenience; every permission is checked again in the API.
- **User code never runs in the API process.** It runs as a child process (or Slurm job) inside the sandbox (§7).
- **Files on disk are the source of truth** for project content. The database holds metadata. Each project is a git repository in `DATA_DIR/projects/<id>`.

## 2. Repository layout

```
backend/
  src/
    main.ts               bootstrap: Nest app, cookie parser, global prefix /api, socket.io adapter
    app.module.ts         registers every controller/service/entity (one module, no feature modules)
    config.ts             all environment variables, read once (backend/.env is loaded here)
    bootstrap.ts          first-start seeding (admin user, forum categories)
    entities/index.ts     every TypeORM entity
    common/               auth (guard, decorators, JWT), events (EventBus), util (safeJoin, …)
    core/                 SettingsService (settings, grades, quotaFor), notifications, RealtimeGateway
    projects/ git/ forum/ users/ admin/ registry/
    execution/            runs.service (interactive runs), terminal.gateway
    jobs/ workspaces/     batch jobs, notebook kernel servers (+ jupyter.proxy)
    compute/              provider.ts (interface), local.provider, slurm.provider, sandbox.ts, gpus.ts
    resources/            ResourcesService (limits, storage, grade requests) + controllers
    collab/               collab.gateway (Yjs), ydoc.ts, notebook-kernels.ts, chat.ts, colors.ts
  assets/job_runner.py    wraps every job/run: status.json, logs, exit code
frontend/
  src/app/                Next.js app-router pages (one folder per route)
  src/components/         Shell (sidebar), ui.tsx (shared widgets), project/* (project tabs), notebook/*
  src/lib/                api.ts (fetch wrapper), app-context (user, settings, t(), theme),
                          socket.ts, collab.ts (Yjs client), kernel.ts, chat.ts, i18n*.ts
deploy/                   nginx site, systemd units
scripts/                  gateway.mjs, smoke-test.mjs, check-i18n.cjs, prepare-/install-offline.sh
offline/                  requirements-workspace.txt (+ downloaded bundle, git-ignored)
docs/                     this guide and the deployment guide
```

## 3. Local development setup

Prerequisites: Node **20**, Python **3.12**, PostgreSQL, git. Windows, macOS and Linux all work for
development. Only Linux has the sandbox, so the terminal is blocked elsewhere until you allow it in
*Admin → Settings*.

```bash
# database
createdb -E UTF8 -T template0 labx

# workspace interpreter (kernels + runs)
python3.12 -m venv data/python
data/python/bin/pip install -r offline/requirements-workspace.txt      # Windows: data\python\Scripts\pip

# backend
cd backend
cp .env.example .env      # DB_*, PYTHON_BIN=../data/python/bin/python, JUPYTER_BIN=../data/python/bin/jupyter
npm ci
npm run dev               # tsc --watch + node --watch dist/main.js → http://127.0.0.1:4000/api/health

# frontend (second terminal)
cd frontend
npm ci
npm run dev               # http://127.0.0.1:3001

# single origin (third terminal) — open THIS one in the browser
node scripts/gateway.mjs  # http://localhost:3000
```

Log in as `admin` / `admin12345`, the defaults from `.env.example`.

Notes:
- Build the backend with `npm run build` (plain `tsc -p tsconfig.build.json`). The Nest CLI is not used.
- `npm run typecheck` exists in both apps. Run it before committing.
- After `npm run build` in the frontend, restart `next start`. A running server keeps the old build.
- Registration is rate-limited to 10 per IP per hour, in memory. Restarting the API resets the limit, which helps when tests create many users.

## 4. Backend

### Modules and wiring

There is a single `AppModule`. A new controller, service or entity must be added to the lists in
[app.module.ts](../backend/src/app.module.ts). Entities live in [entities/index.ts](../backend/src/entities/index.ts).

### Database schema

TypeORM with `synchronize` controlled by `DB_SYNC`; there are no migrations. Consequences:

- Adding an entity, or a nullable column or one with a default, is safe. The column appears at the next start.
- **Renaming or dropping** a column loses data under synchronize. Add the new column, copy the data in `bootstrap.ts`, and remove the old column in a later release.
- Use `type: 'jsonb'` for structured settings. Use `timestamptz` (`CreateDateColumn`) for times.

### Authentication and permissions

[common/auth.ts](../backend/src/common/auth.ts) holds the auth pieces:

- A **global guard** authenticates every route from the `pylab_token` HTTP-only cookie (JWT). The platform was
  called PyLab before; a few internal names keep the old prefix so that renaming did not log users out or
  lose data: this cookie, the `pylab-secret:` salt of stored registry tokens, and the browser storage keys
  `pylab-theme`, `pylab.sidebarPinned` and `pylab.chatRead.*`. A platform name saved as "PyLab" in the
  admin settings is shown as "LabX".
- `@Public()` opens a route to logged-out users.
- `@Roles('admin')` restricts a route to platform admins, on a controller or on a method.
- `@CurrentUser()` injects `{ id, username, role }`.

Project-level permissions (roles `owner` / `admin` / `editor` / `viewer`, plus `guest` for public projects) are checked in
`ProjectsService`. Use its helpers rather than querying memberships yourself:
`require(user, projectId, minRole)` returns the access or throws, and `requireExecute(user, projectId)` is for
anything that runs code (see how files.controller does it).

Socket gateways authenticate from the same cookie when the socket connects. See `verifyToken` and
`parseCookies` in auth.ts.

### Settings

`SettingsService` (in [core/core.services.ts](../backend/src/core/core.services.ts)) holds the platform
settings that an admin edits in the UI:

- language, site name, registration, guest access, `grades` and `allowUnsandboxedTerminal`;
- they are stored in the `SystemSetting` table and cached;
- defaults are in `DEFAULT_SETTINGS`;
- the public part goes to the UI through `GET /api/settings/public`.

Put new admin-controlled options here, not in `.env`. Reserve `.env` for things the operator must decide
before the first start: secrets, paths and providers.

### Notifications and events

`NotificationsService.notify(userId, type, title, body, link)` stores a notification and pushes it
over the default socket namespace. `EventBus` ([common/events.ts](../backend/src/common/events.ts)) is a
pub/sub. It is in-process, or Redis when `REDIS_URL` is set. Run output and job status updates go through it.

### Profile pictures

`POST /api/me/avatar` stores `data/avatars/<userId>.<ext>` and sets `users.avatarAt`; `DELETE /api/me/avatar` removes
both. Only PNG, JPEG, WebP and GIF are accepted, recognised by their first bytes (never SVG, which can carry scripts),
up to 1 MB. The settings page crops the picture to its centre square and scales it to 256×256 PNG before uploading.
`publicUser()` returns `avatar`: the upload time as a number, or null. `<Avatar name avatar>` then loads
`GET /api/users/:username/avatar?v=<avatar>`, served with `nosniff`, a sandbox CSP and a one-year cache (the version
changes the URL). It falls back to the coloured initials when there is no picture or it fails to load.

### Files and paths

Never build a path from user input with `path.join`. Use `safeJoin(root, rel)` from
[common/util.ts](../backend/src/common/util.ts). It normalises the path, resolves symlinks with
`realpath`, and refuses anything outside `root`, including dangling symlinks.

### Notebook outputs and git

Notebook outputs are never committed. Every git the platform runs (the Git page and the project terminal)
gets a clean filter for `*.ipynb` through `GIT_CONFIG_*` environment variables
([git/nbstrip.ts](../backend/src/git/nbstrip.ts)). The filter is
[assets/nbstrip.py](../backend/assets/nbstrip.py): it clears outputs, execution counts and per-run cell
metadata as git stages a notebook. The file on disk keeps its outputs. Nothing is written into the project,
and it can be turned off per project (the `stripNotebookOutputs` column, in Settings → Git, on by default)
or per file with `-filter` in the project's `.gitattributes`. Details: [NOTEBOOK-GIT.md](NOTEBOOK-GIT.md).

Git marks a notebook as modified when only its size changed, without consulting the filter. So
`GitService.status()` re-adds notebooks whose filtered content equals the index. This stages nothing, so
output-only changes do not appear on the Git page. Checking out or pulling a notebook writes the stored
version, which has no outputs.

## 5. Frontend

**Markdown editing.** [components/MarkdownToolbar.tsx](../frontend/src/components/MarkdownToolbar.tsx) is the
formatting bar: heading, bold, italic, code, link, image, quote, numbered and bulleted lists, rule, math, emoji, the
preview switch and an optional Close. Its commands live in [lib/md-format.ts](../frontend/src/lib/md-format.ts). Each
takes the text and selection and returns one replacement plus a new selection, so the same commands drive a
`<textarea>` (`applyToTextarea`) and a CodeMirror view (`applyToView`). `MarkdownEditor` in `Markdown.tsx` is
the toolbar, the text and a live preview side by side, used by Community and pull requests; images and files are
uploaded by the image button, pasting or dropping. A notebook text cell being edited shows the same toolbar above its
CodeMirror editor, the preview beside it, and Close renders the cell. Ctrl+B, I, K and E work in both.
`Markdown` renders `$…# LabX developer guide

This guide is for people who change LabX's code. To install LabX on a server, see [DEPLOY.md](DEPLOY.md).

Contents:

1. [Architecture in one page](#1-architecture-in-one-page)
2. [Repository layout](#2-repository-layout)
3. [Local development setup](#3-local-development-setup)
4. [Backend](#4-backend)
5. [Frontend](#5-frontend)
6. [Real-time features](#6-real-time-features)
7. [Running user code](#7-running-user-code)
8. [Resources, grades and GPUs](#8-resources-grades-and-gpus)
9. [Translations (English/Russian)](#9-translations)
10. [Testing](#10-testing)
11. [Rules for dependencies (offline, Node 20, Python 3.12)](#11-dependencies)
12. [Recipes](#12-recipes)

---

## 1. Architecture in one page

```
Browser (Next.js app, React 18)
  ├─ fetch /api/...            → NestJS controllers  → TypeORM → PostgreSQL
  ├─ socket.io  /              → RealtimeGateway     (notifications, run/job output)
  ├─ socket.io  /collab        → CollabGateway       (Yjs documents, presence, chat, kernel sharing)
  ├─ socket.io  /terminal      → TerminalGateway     (xterm.js ⇄ node-pty in the sandbox)
  └─ WebSocket  /jupyter/...   → jupyter.proxy       → jupyter_server of a notebook "workspace"

NestJS API
  ├─ projects/, git/, forum/, users/, admin/, registry/    plain REST
  ├─ execution/  runs (interactive scripts), terminal
  ├─ jobs/       batch jobs           ┐
  ├─ workspaces/ notebook kernel servers ├─ compute/ (LocalProvider | SlurmProvider, sandbox, gpus)
  └─ resources/  grades, quotas, upgrade requests ┘
```

Rules that hold everywhere:

- **One origin.** In development `scripts/gateway.mjs` (port 3000) plays the role of nginx. Cookies and sockets only work through it.
- **The API is the only authority.** The UI hides buttons for convenience; every permission is checked again in the API.
- **User code never runs in the API process.** It runs as a child process (or Slurm job) inside the sandbox (§7).
- **Files on disk are the source of truth** for project content. The database holds metadata. Each project is a git repository in `DATA_DIR/projects/<id>`.

## 2. Repository layout

```
backend/
  src/
    main.ts               bootstrap: Nest app, cookie parser, global prefix /api, socket.io adapter
    app.module.ts         registers every controller/service/entity (one module, no feature modules)
    config.ts             all environment variables, read once (backend/.env is loaded here)
    bootstrap.ts          first-start seeding (admin user, forum categories)
    entities/index.ts     every TypeORM entity
    common/               auth (guard, decorators, JWT), events (EventBus), util (safeJoin, …)
    core/                 SettingsService (settings, grades, quotaFor), notifications, RealtimeGateway
    projects/ git/ forum/ users/ admin/ registry/
    execution/            runs.service (interactive runs), terminal.gateway
    jobs/ workspaces/     batch jobs, notebook kernel servers (+ jupyter.proxy)
    compute/              provider.ts (interface), local.provider, slurm.provider, sandbox.ts, gpus.ts
    resources/            ResourcesService (limits, storage, grade requests) + controllers
    collab/               collab.gateway (Yjs), ydoc.ts, notebook-kernels.ts, chat.ts, colors.ts
  assets/job_runner.py    wraps every job/run: status.json, logs, exit code
frontend/
  src/app/                Next.js app-router pages (one folder per route)
  src/components/         Shell (sidebar), ui.tsx (shared widgets), project/* (project tabs), notebook/*
  src/lib/                api.ts (fetch wrapper), app-context (user, settings, t(), theme),
                          socket.ts, collab.ts (Yjs client), kernel.ts, chat.ts, i18n*.ts
deploy/                   nginx site, systemd units
scripts/                  gateway.mjs, smoke-test.mjs, check-i18n.cjs, prepare-/install-offline.sh
offline/                  requirements-workspace.txt (+ downloaded bundle, git-ignored)
docs/                     this guide and the deployment guide
```

## 3. Local development setup

Prerequisites: Node **20**, Python **3.12**, PostgreSQL, git. Windows, macOS and Linux all work for
development. Only Linux has the sandbox, so the terminal is blocked elsewhere until you allow it in
*Admin → Settings*.

```bash
# database
createdb -E UTF8 -T template0 labx

# workspace interpreter (kernels + runs)
python3.12 -m venv data/python
data/python/bin/pip install -r offline/requirements-workspace.txt      # Windows: data\python\Scripts\pip

# backend
cd backend
cp .env.example .env      # DB_*, PYTHON_BIN=../data/python/bin/python, JUPYTER_BIN=../data/python/bin/jupyter
npm ci
npm run dev               # tsc --watch + node --watch dist/main.js → http://127.0.0.1:4000/api/health

# frontend (second terminal)
cd frontend
npm ci
npm run dev               # http://127.0.0.1:3001

# single origin (third terminal) — open THIS one in the browser
node scripts/gateway.mjs  # http://localhost:3000
```

Log in as `admin` / `admin12345`, the defaults from `.env.example`.

Notes:
- Build the backend with `npm run build` (plain `tsc -p tsconfig.build.json`). The Nest CLI is not used.
- `npm run typecheck` exists in both apps. Run it before committing.
- After `npm run build` in the frontend, restart `next start`. A running server keeps the old build.
- Registration is rate-limited to 10 per IP per hour, in memory. Restarting the API resets the limit, which helps when tests create many users.

## 4. Backend

### Modules and wiring

There is a single `AppModule`. A new controller, service or entity must be added to the lists in
[app.module.ts](../backend/src/app.module.ts). Entities live in [entities/index.ts](../backend/src/entities/index.ts).

### Database schema

TypeORM with `synchronize` controlled by `DB_SYNC`; there are no migrations. Consequences:

- Adding an entity, or a nullable column or one with a default, is safe. The column appears at the next start.
- **Renaming or dropping** a column loses data under synchronize. Add the new column, copy the data in `bootstrap.ts`, and remove the old column in a later release.
- Use `type: 'jsonb'` for structured settings. Use `timestamptz` (`CreateDateColumn`) for times.

### Authentication and permissions

[common/auth.ts](../backend/src/common/auth.ts) holds the auth pieces:

- A **global guard** authenticates every route from the `pylab_token` HTTP-only cookie (JWT). The platform was
  called PyLab before; a few internal names keep the old prefix so that renaming did not log users out or
  lose data: this cookie, the `pylab-secret:` salt of stored registry tokens, and the browser storage keys
  `pylab-theme`, `pylab.sidebarPinned` and `pylab.chatRead.*`. A platform name saved as "PyLab" in the
  admin settings is shown as "LabX".
- `@Public()` opens a route to logged-out users.
- `@Roles('admin')` restricts a route to platform admins, on a controller or on a method.
- `@CurrentUser()` injects `{ id, username, role }`.

Project-level permissions (roles `owner` / `admin` / `editor` / `viewer`, plus `guest` for public projects) are checked in
`ProjectsService`. Use its helpers rather than querying memberships yourself:
`require(user, projectId, minRole)` returns the access or throws, and `requireExecute(user, projectId)` is for
anything that runs code (see how files.controller does it).

Socket gateways authenticate from the same cookie when the socket connects. See `verifyToken` and
`parseCookies` in auth.ts.

### Settings

`SettingsService` (in [core/core.services.ts](../backend/src/core/core.services.ts)) holds the platform
settings that an admin edits in the UI:

- language, site name, registration, guest access, `grades` and `allowUnsandboxedTerminal`;
- they are stored in the `SystemSetting` table and cached;
- defaults are in `DEFAULT_SETTINGS`;
- the public part goes to the UI through `GET /api/settings/public`.

Put new admin-controlled options here, not in `.env`. Reserve `.env` for things the operator must decide
before the first start: secrets, paths and providers.

### Notifications and events

`NotificationsService.notify(userId, type, title, body, link)` stores a notification and pushes it
over the default socket namespace. `EventBus` ([common/events.ts](../backend/src/common/events.ts)) is a
pub/sub. It is in-process, or Redis when `REDIS_URL` is set. Run output and job status updates go through it.

### Profile pictures

`POST /api/me/avatar` stores `data/avatars/<userId>.<ext>` and sets `users.avatarAt`; `DELETE /api/me/avatar` removes
both. Only PNG, JPEG, WebP and GIF are accepted, recognised by their first bytes (never SVG, which can carry scripts),
up to 1 MB. The settings page crops the picture to its centre square and scales it to 256×256 PNG before uploading.
`publicUser()` returns `avatar`: the upload time as a number, or null. `<Avatar name avatar>` then loads
`GET /api/users/:username/avatar?v=<avatar>`, served with `nosniff`, a sandbox CSP and a one-year cache (the version
changes the URL). It falls back to the coloured initials when there is no picture or it fails to load.

### Files and paths

Never build a path from user input with `path.join`. Use `safeJoin(root, rel)` from
[common/util.ts](../backend/src/common/util.ts). It normalises the path, resolves symlinks with
`realpath`, and refuses anything outside `root`, including dangling symlinks.

### Notebook outputs and git

Notebook outputs are never committed. Every git the platform runs (the Git page and the project terminal)
gets a clean filter for `*.ipynb` through `GIT_CONFIG_*` environment variables
([git/nbstrip.ts](../backend/src/git/nbstrip.ts)). The filter is
[assets/nbstrip.py](../backend/assets/nbstrip.py): it clears outputs, execution counts and per-run cell
metadata as git stages a notebook. The file on disk keeps its outputs. Nothing is written into the project,
and it can be turned off per project (the `stripNotebookOutputs` column, in Settings → Git, on by default)
or per file with `-filter` in the project's `.gitattributes`. Details: [NOTEBOOK-GIT.md](NOTEBOOK-GIT.md).

Git marks a notebook as modified when only its size changed, without consulting the filter. So
`GitService.status()` re-adds notebooks whose filtered content equals the index. This stages nothing, so
output-only changes do not appear on the Git page. Checking out or pulling a notebook writes the stored
version, which has no outputs.

 and `$…$` with KaTeX (`remark-math`, `rehype-katex`; fonts and CSS come from the
`katex` package, so they work offline).

- Next.js 14 **app router**, client components (`'use client'`) almost everywhere. The API is the backend, so
  server components are not used for data.
- [lib/api.ts](../frontend/src/lib/api.ts): `api.get/post/put/del` wrap `fetch('/api' + path)` with
  credentials. They throw `Error(message)` with the API's error text.
- [lib/app-context.tsx](../frontend/src/lib/app-context.tsx): `useApp()` returns
  `{ user, settings, lang, t, theme, toggleTheme, toast, unread, … }`.
- Styling: one stylesheet, [app/globals.css](../frontend/src/app/globals.css), with CSS variables for both
  themes (`[data-theme=dark]`). Use the existing classes (`card`, `btn`, `btn primary`, `alert ok|warn|err`,
  `muted`, `row`, `stack`, `table`) and variables (`--fg`, `--muted`, `--border`, `--accent`, …). Do not
  hard-code colours.
- Icons: `lucide-react`. Do not add icon fonts or any asset loaded from the internet.
- The sidebar ([components/Shell.tsx](../frontend/src/components/Shell.tsx)) is a 56 px rail that expands on
  hover or focus. Users can pin it (`localStorage['pylab.sidebarPinned']`). Labels go in `.nav-label`, so they
  hide when the rail is collapsed.
- The top bar shows the page's name on the left (the `sections` list in Shell.tsx; add a new page there).
  Pages do not repeat that name as their own `<h1>`. A project page instead puts its own header (name,
  tabs, actions) in the top bar through `TopbarPortal` ([components/ui.tsx](../frontend/src/components/ui.tsx)).
- Slogans (`h1.slogan`): "Think Deep, Try New, Build More" heads the dashboard, "Keep thinking, Keep trying"
  the projects list (and sits in the project file panel), "Create amazing things together" the explore and
  community pages, "Compute Hard, Wait Less, Discover More" the jobs page and "Share Once, Reuse Everywhere"
  the packages page. "Create Amazing Things
  Together" and "Keep Thinking. Keep Trying" appear on the login and register pages.
- Theme: each user chooses theirs (stored in the profile and in localStorage). The language comes from the
  admin setting only.

## 6. Real-time features

### Collaborative editing (`/collab`)

- [collab/ydoc.ts](../backend/src/collab/ydoc.ts) defines the shared document. Server and browser use the same code.
  - `.py`, `.md` and other text files have `source: Y.Text`.
  - Notebooks have `cells: Y.Array<Y.Map>`, where each cell's `source` is a `Y.Text`.
- [collab.gateway.ts](../backend/src/collab/collab.gateway.ts) manages the shared documents:
  - It keeps one Y.Doc per open file in memory and relays updates.
  - It writes the file to disk 0.8 s after the last change, or at once on `flush`.
  - It merges changes made outside the editor (git pull, terminal, upload) back into the open document.
  - It stamps awareness states with the real user name, so nobody can pose as someone else.
- Viewers (read-only members) receive updates. Their own updates are dropped on the server.
- **History must stay continuous.** Browsers keep their Y.Doc across reconnects and send what the server lacks.
  If the server rebuilt the document from the file with a new history, that merge would add a second copy of
  the whole text. So:
  - the server saves each document's Yjs state in `DATA_DIR/collab/<sha1(key)>.json` on every save, and
    `restore()` reopens it with the same history after an unload or a restart, applying file changes made
    meanwhile on top;
  - every history has an `epoch`, which `join` returns. A browser whose epoch differs (the saved state was lost)
    deletes its local content and takes the server's copy instead of merging.
- Socket handlers are registered synchronously in `handleConnection` and wait for authentication. An event
  that arrives before its handler exists is dropped, so do not `await` before `client.on(...)`.
- Client: [lib/collab.ts](../frontend/src/lib/collab.ts), with CodeMirror bindings in CodeEditor and NotebookEditor.

### Shared notebook kernels

[collab/notebook-kernels.ts](../backend/src/collab/notebook-kernels.ts) handles sharing.

- REST endpoint: `/api/projects/:id/notebook-kernel`.
- It records which workspace kernel a notebook uses, so all collaborators attach to the **same** kernel and
  see each other's outputs.
- The kernel runs with the resources of the member who started it.
- Client: `attach()` in [lib/kernel.ts](../frontend/src/lib/kernel.ts).

### Project chat

[collab/chat.ts](../backend/src/collab/chat.ts) and the chat handlers in collab.gateway implement the chat.

| Direction | Events |
|---|---|
| client → server | `chat:join {projectId}`, `chat:leave`, `chat:send {projectId, body, file?}`, `chat:delete {id}`, `chat:typing` |
| server → client | `chat:message`, `chat:deleted`, `chat:presence` (online members), `chat:typing` |

- History: `GET /api/projects/:id/chat?before=<iso>`, in pages of 50.
- Who can chat: project members and platform admins (`ChatService.requireChat`).
- Limits: 4000 characters per message, 10 messages per 10 s per user.
- `@username` sends a `chat.mention` notification linking to `/projects/:id?chat=1`.
- The UI is [components/project/ChatPanel.tsx](../frontend/src/components/project/ChatPanel.tsx) with the
  `useProjectChat` hook in [lib/chat.ts](../frontend/src/lib/chat.ts). Unread counts are kept per browser in
  `localStorage['pylab.chatRead.<projectId>']`.

State that lives in memory (open Y.Docs, presence, typing, terminals) is **per API instance**. See DEPLOY.md §13.

## 7. Running user code

Every way of running code ends in a `ComputeProvider` ([compute/provider.ts](../backend/src/compute/provider.ts)):

| Feature | Service | Provider call |
|---|---|---|
| ▶ Run a script (interactive, streamed) | execution/runs.service | local child process |
| Terminal | execution/terminal.gateway | node-pty (local) |
| Batch job | jobs/jobs.service | `submit(JobSpec)` → local detached process or `sbatch` |
| Notebook kernel server ("workspace") | workspaces/workspaces.service | `startWorkspace(...)` → jupyter_server |

**Python versions** ([compute/pythons.ts](../backend/src/compute/pythons.ts)). `interpreters()` probes `PYTHON_BIN`
and every path in `PYTHON_VERSIONS` once and keeps one per minor version. A project stores its choice in
`project.pythonVersion` ("3.11"; null is the default). `interpreterFor(project)` returns the interpreter, or the
default when that version is not installed.

- `ComputeService.pythonFor(dir, project)`: the project's `.venv` Python if there is one, else that interpreter.
  Without a venv, `env()` also puts the interpreter's directory first on `PATH` (the terminal's `python`) and sets
  `LABX_PYTHON_VERSION`.
- Environment sync creates the venv with `interpreterFor(project)`. A venv whose `pyvenv.cfg` version differs from
  the project's is rebuilt (`versionMismatch` in `GET …/environment`). The sync also installs `ipykernel` into the venv
  and registers the `labx-project` kernel. A notebook asking for the generic `python3` kernel then gets that kernel
  (collab/notebook-kernels.ts).
- The sandbox binds every available interpreter's prefix read-only (`runtimeDirs()`).

**Package suggestions.** `GET /api/registry/suggest?q=` returns names from the registry's simple index (cached
for a minute per repository and token), each with its latest version (looked up in parallel, also cached a minute), or a package's versions once `q` has a version operator (`numpy==1.2`). With
`ecosystem=node` it searches the Node.js repository instead and returns names with their latest version.
[components/PackageInput.tsx](../frontend/src/components/PackageInput.tsx) asks for them as the user types: in the
Environment tab (`mode="install"`, the last word of the box, picking completes it) and in the packages page search
(`mode="search"`, the whole box, picking opens the package page; Enter without a highlighted candidate still searches).

**Code completion.** Typing `numpy.arr` in a Python file or notebook cell offers `array`, `array_equal`…
[lib/py-complete.ts](../frontend/src/lib/py-complete.ts) is a CodeMirror completion source that replaces CodeMirror's word
list (it is used again when the server cannot answer). It sends the editor's current text and cursor to
`POST /api/projects/:id/complete` (editor access; line from 1, column from 0). A notebook cell also sends the code
cells above it, with `%magic` and `!shell` lines blanked out, so their imports and variables are known.
[compute/completion.service.ts](../backend/src/compute/completion.service.ts) keeps one
[assets/complete_server.py](../backend/assets/complete_server.py) process per project, speaking JSON lines. It runs in
the platform Python, which has jedi, inside the sandbox and with `userEnv`. jedi resolves imports against the project's
`.venv` or its Python version (`pythonFor`). The process stays loaded, so only its first request is slow (numpy takes a
couple of seconds). It is replaced when that interpreter changes, stopped after 10 idle minutes, and at most 40 run at
once. jedi labels names behind lazy imports (`numpy.array`) as "module": the worker checks up to 20 such names per
request within 0.3 s and leaves the label off the ones it cannot confirm. jedi analyses code statically; it does not
run the user's script.

**Signature hint.** Inside a call's parentheses, a hint above the cursor shows the function's parameters, the one
being typed in bold, and the first paragraph of its docstring. The same extension in `py-complete.ts` scans back for
the open "(" (a "(" after a name, ")" or "]"; not in comments or strings), waits 150 ms, then calls
`POST /api/projects/:id/signature` (same body as `complete`). The worker's `signatures` operation answers with
jedi's first overload, plus a count of overloads with different parameter names (numpy has hundreds that differ only in
type annotations). Escape, leaving the call, or leaving the editor hides it.

**Platform packages in a project .venv.** The platform Python (`PYTHON_BIN`, `/opt/labx/python`) is itself a
virtual environment. A `.venv` made from it with `--system-site-packages` only sees the *base* installation's packages,
not the platform's numpy, pandas or ipykernel. So every project `.venv` gets `_labx_platform.pth` in its
site-packages, listing the interpreter's package folders (`ComputeService.platformSites`, cached). The project's own
packages come first. The environment jobs write it right after `-m venv` (`venvCreate`, through the job's
`LABX_PLATFORM_SITES`), so pip finds those requirements already satisfied. `ComputeService.linkPlatform` writes or
refreshes it before any run, job, terminal, kernel server, Environment tab or completion request. That fixes venvs
made earlier, and follows the platform if it moves. It is skipped for a `.venv` made without system packages, or
with another Python version than the project's.

**Pinned requirements.** With "Update requirements.txt" ticked, the install job runs
[assets/pin_requirements.py](../backend/assets/pin_requirements.py) in the project's .venv after pip succeeds. It
passes the script's text in the job's `LABX_PIN_REQUIREMENTS` variable, through `jobs.submit(…, { env })`, which
is set by the platform only. A bare name is written as `name==<installed version>`; a version the user typed is kept.
An existing line for the package is replaced in place. After an uninstall, the same script runs with `--remove` and
deletes the packages' lines (comments, blank lines and `-r`/`-e` lines stay).

**Plots in notebooks.** Scripts and jobs get `MPLBACKEND=Agg` (no display). The kernel server gets
`module://matplotlib_inline.backend_inline` (in `workspaces.service.ts`), so `plt.show()` draws the figure under the
cell. A kernel server started before this change keeps Agg until it is restarted.

[compute/sandbox.ts](../backend/src/compute/sandbox.ts) builds the bubblewrap command line:

- `sandboxArgv(argv, opts)` takes `projectDir` read/write, plus extra `rw` and `ro` paths and `devices` (GPUs).
- `userEnv()` returns the environment allowlist. Never pass `process.env` to user code, because it contains `JWT_SECRET` and DB credentials.
- `sandboxMode()` reports `bwrap` or `none`. It is detected once, and `SANDBOX=bwrap` makes a missing sandbox an error.

LocalProvider's `limitArgv(argv, ctx)` applies the order *limits → EXEC_WRAPPER → sandbox → command*.
Limits come from `systemd-run --scope` or `prlimit`.

The Slurm provider cannot inspect the compute node, so it uses `sandboxScript(command, opts, prefix)`. That
emits bash lines for the sbatch script, which:
- check bubblewrap on the node at run time;
- build the same bwrap options (`boxArgs(opts, remote = true)`, which binds system directories "if present");
- then `exec` the command, refuse with exit code 98 (`SANDBOX=bwrap`), or warn and run (`auto`).

Slurm sets CPU, memory and time limits. Scripts use `#SBATCH --export=NONE` and export only `baseUserEnv()`
plus the platform variables.

`assets/job_runner.py` runs inside the sandbox for jobs. It writes `status.json`, which records the state,
the exit code and the times. Because of that file, jobs survive API restarts.

**Rule:** a new feature that executes anything derived from user input must go through `sandboxArgv` and
`userEnv`. Add a test to the sandbox test suite (see §10) that shows it cannot read outside the project.

## 8. Resources, grades and GPUs

- Grades are defined in [core/core.services.ts](../backend/src/core/core.services.ts):
  - `GRADE_IDS = basic | standard | advanced`, with `DEFAULT_GRADES` and `sanitizeGrades()`;
  - `SettingsService.quotaFor(userId)` returns the limits of the user's grade, or the user's individual
    `ResourceQuota` row when an admin set one;
  - `User.grade` stores the grade.
- [resources/resources.service.ts](../backend/src/resources/resources.service.ts) enforces the limits:
  - `serialize(fn)` is a global async lock, so two simultaneous starts cannot both pass the check;
  - `reserve(userId, {cpu, memoryMb, gpus})` checks totals over starting or running workspaces and queued or running jobs, then counts and storage;
  - `assertStorage(userId)` checks storage. `storageBytes` is cached for 30 s;
  - `requestUpgrade`, `cancel`, `listRequests` and `decide` handle the `GradeRequest` workflow and notify admins and the user.
- REST endpoints: `GET /api/me/resources`, `POST/DELETE /api/me/grade-requests`,
  `GET /api/admin/grade-requests`, `POST /api/admin/grade-requests/:id/approve|reject`,
  `PUT /api/admin/users/:id/grade`.
- GPUs, in [compute/gpus.ts](../backend/src/compute/gpus.ts):
  - `localGpus()` reads nvidia-smi and caches the result for 10 s;
  - `pickGpus(all, held, count)` chooses free devices; the chosen ones are stored in `Workspace.gpuIds` / `Job.gpuIds`;
  - `gpuEnv(ids)` sets `CUDA_VISIBLE_DEVICES`, and an empty list hides every GPU;
  - `gpuDeviceFiles(ids)` gives the `/dev/nvidia*` files for the sandbox.

To start something that uses resources, follow the pattern in `WorkspacesService.start`:
`resources.serialize(async () => { await resources.reserve(...); …create the row with status 'starting'… })`.
The row itself is the reservation. Make sure failures set it to `failed`/`stopped`, so the reservation is released.

## 9. Translations

- **English text is the key.** In components, write `t('Save changes')`, or
  `t('{n} members online', { n })` for interpolation.
- Every key must have a Russian entry in [frontend/src/lib/i18n-ru.ts](../frontend/src/lib/i18n-ru.ts).
- Check:
  ```bash
  node scripts/check-i18n.cjs            # lists missing keys, exit code 1 if any
  node scripts/check-i18n.cjs "" unused  # also lists Russian entries no longer used
  ```
  The checker finds literal `t('…')` calls only. For dynamic keys, such as `t(statusLabel)`, add the possible values to the Russian file by hand.
- API error messages are shown as they come. Notifications created by the API are currently English only.
- The admin chooses the language (`settings.language`). Users cannot change it.

## 10. Testing

| What | How |
|---|---|
| Types | `npm run typecheck` in `backend/` and `frontend/` |
| API end-to-end (44 checks: auth, files, git, PRs, runs, jobs, sharing, forum, admin) | start the stack, then `node scripts/smoke-test.mjs http://localhost:3000` |
| Translations | `node scripts/check-i18n.cjs` |
| Production build | `npm run build` in `frontend/` (also catches type errors in pages) |

Run the smoke test against a fresh database or a dev instance. It creates users and projects. Before a
release, also check by hand, on a Linux host with bubblewrap:

1. In the terminal, `ls /`, `cat /etc/passwd` and `ls <DATA_DIR>` show only the sandbox view; other projects are invisible.
2. Two browsers edit the same file and notebook, and both see the changes.
3. Chat messages, mentions and the unread badge work.
4. A user over the grade limit is refused, and an upgrade request reaches the admin.
5. On a GPU host, a job with 1 GPU sees exactly one device (`nvidia-smi -L` inside the job).

## 11. Dependencies

LabX must install and run **without internet**:

- **Node 20.** Do not use APIs or packages that need a newer Node. Check each new package's `engines` field.
- **Pin exact versions** in `package.json` (no `^`/`~`) and commit the lockfile. `prepare-offline.sh` caches
  whatever the lockfile lists.
- **No runtime downloads.** That rules out CDN scripts, Google Fonts, remote images and telemetry. Bundle fonts
  and icons as npm packages or files in `frontend/public`.
- Native npm modules need prebuilt Linux x64 binaries in the npm cache. `node-pty` is optional; the terminal
  falls back without it. Check new native modules with `npm ci --offline` on a clean Linux box.
- **Python 3.12.** Add workspace packages to `offline/requirements-workspace.txt`. They must have cp312 manylinux wheels.

## 12. Recipes

**Add a REST endpoint**

1. Add a method to an existing controller, or create `foo.controller.ts` with `@Controller('foo')`.
2. Register a new controller and its services in `app.module.ts`.
3. Use `@CurrentUser() user` and check project access through `ProjectsService`. Add `@Roles('admin')` for admin-only routes.
4. Validate input by hand and throw `BadRequestException('Readable message')`. The UI shows the message.
5. Call it from the UI with `api.post('/foo', body)`.

**Add a column or entity**

Edit `entities/index.ts`. For a new entity, add it to the `entities` list in `app.module.ts`. Make new
columns nullable or give them a default. Restart the API with `DB_SYNC=true`.

**Add an admin setting**

1. Add the key with its default to `DEFAULT_SETTINGS`.
2. Validate it in the admin settings `PUT` handler.
3. Expose it in `publicSettings()` if the UI needs it.
4. Add the control in `app/admin/page.tsx`, with a Russian translation.

**Add a page**

1. Create `frontend/src/app/<route>/page.tsx` (`'use client'`), wrap it in `<Shell>`, and get `t` from `useApp()`.
2. Add a nav item in `Shell.tsx` with a lucide icon and the label inside `.nav-label`.
3. Translate the new strings and run `check-i18n`.

**Add a real-time event**

- For per-user or topic events, publish through `EventBus` or `NotificationsService`, and listen on the default socket ([lib/socket.ts](../frontend/src/lib/socket.ts)).
- For project collaboration, add a handler in `CollabGateway`. Always check membership through `ChatService.requireChat` or a similar helper before joining a room.
