# LabX

**Create Amazing Things Together.**
*Keep Thinking. Keep Trying*

LabX is a self-hosted Python development and scientific-computing platform that runs in the browser.
It provides projects with Git, a code editor, a built-in notebook editor, a terminal, interactive and batch execution on a
local machine or a Slurm cluster, sharing and forks, pull requests, a private package registry (via
**py-node-hub**), a forum, notifications, and an administration area.

It works with no internet connection. Every package and asset it uses is bundled or vendored. The UI has
dark and light themes, and English or Russian; only an administrator can change the language.

**Guides:** [docs/DEPLOY.md](docs/DEPLOY.md) (offline installation, nginx, sandbox, limits, GPUs, Slurm, backups,
upgrades, troubleshooting) · Ubuntu install scripts: [single server](docs/DEPLOY-UBUNTU-SINGLE.md),
[cluster with Slurm](docs/DEPLOY-UBUNTU-CLUSTER.md) · [docs/LEARN-NEXT-NEST.md](docs/LEARN-NEXT-NEST.md) (learn Next.js and NestJS with this project, step by step) · [docs/DEVELOPER.md](docs/DEVELOPER.md) (architecture, code layout, conventions,
testing, recipes) · [docs/developer/](docs/developer/README.md) (handbook: every feature explained, with labs and a teaching guide) · [docs/NOTEBOOK-GIT.md](docs/NOTEBOOK-GIT.md) (how notebook outputs are kept out of git).

```
browser ──► nginx :80 ─┬─ /api, /socket.io, /jupyter ─► backend  (NestJS, :4000) ─┬─ PostgreSQL
                        │                                                         ├─ Redis (optional)
                        └─ everything else ───────────► frontend (Next.js, :3001) ├─ git, python3.12
                                                                                   ├─ Local provider (cgroups) / Slurm
                                                                                   └─ py-node-hub (private PyPI/npm)
```

## Features

| Area | What is there |
|---|---|
| Dashboard | Recent projects, running jobs/workspaces, invitations, starred projects, forum activity, quota usage |
| Projects | Templates (basic / data-science / simulation / empty), public/private visibility, stars, activity feed, import from a Git URL, fork (with full history) |
| Roles | owner · admin · editor · viewer · guest, with a per-member "can execute" flag. Invitations by user or by link, ownership transfer |
| Editor | File tree (upload, rename, copy, archive download), CodeMirror editor, line comments, file history |
| Real-time collaboration | Python and other text files and notebooks are shared live documents (Yjs CRDT): everyone with the file open sees edits, cursors and names as they happen; notebook outputs appear for everyone while a cell runs, with name tags on the cell each person is in. The server saves automatically; changes from git, the terminal or uploads flow into open editors. Viewers watch read-only; undo only reverts your own changes; offline edits merge on reconnect. Each notebook has **one shared kernel**: it runs in the kernel server of whoever starts it first (under that person's resource limits), and everyone with execute permission runs cells in it, so variables, imports and execution counts are common. Starting, switching, restarting or stopping it affects everyone, and the toolbar shows whose server hosts it |
| Execution | Interactive runs with streamed output and stdin; a terminal (PTY when `node-pty` is installed); batch jobs with CPU/memory/time limits and partition choice, live logs, outputs, cancel, re-run |
| Notebooks | LabX's own notebook editor (no JupyterLab): code, Markdown and raw cells, run cell / run all / interrupt / restart, kernel selection (including project `.venv` kernels), streamed output, images, sandboxed HTML (pandas tables), ANSI tracebacks, `input()`, Jupyter-style keyboard shortcuts, autosaved `.ipynb` files. Kernels run in a bare Jupyter server (`jupyter_server` + `ipykernel`) per user and project, reached through an authenticated proxy at `/jupyter/<id>/`. The server starts on the first run and stops when idle |
| Environment | Per-project `.venv`, `requirements.txt` sync, installs from the private registry (pip points to py-node-hub automatically) |
| Git | Status, staged diff, commit, log, commit view, branches, checkout, merge, remotes, push/pull, restore. Pull requests between branches and from forks, with diff, comments and merge |
| Compute | `ComputeProvider` abstraction: **Local** (systemd-run cgroup scopes or prlimit) and **Slurm** (sbatch/squeue/sacct/scancel/sinfo) |
| Resource grades | Three grades (Basic / Standard / Advanced). The admin sets each grade's CPU, RAM, GPUs, storage, concurrent jobs and kernels, and time limits. Totals are enforced over all of a user's running kernels and jobs, and storage over all their projects. Users see their usage on the **Resources** page and request an upgrade; admins approve or reject it (*Admin → Grades*), change grades directly, or set an individual quota |
| GPUs | NVIDIA GPUs detected with nvidia-smi. Notebook kernels and jobs request N GPUs and get whole, unshared devices (`CUDA_VISIBLE_DEVICES`, device files inside the sandbox). On Slurm, `--gres=gpu:N`. *Admin → Monitoring* shows memory and utilisation |
| Project chat | Real-time chat for each project's members: online list, typing indicator, `@mentions` (with notifications), links to the file being discussed, history, unread badge, message deletion |
| Registry | Browse and search py-node-hub Python and npm repositories, package pages, install into a project, publish a built wheel with twine |
| Forum | Categories, tags, Markdown posts and replies with attachments, links to public projects, voting, accepted answers, reputation, search, reports and moderation |
| Notifications | Live over socket.io: invitations, mentions, job finished/failed, PRs, replies, announcements |
| Admin | Users (roles, grades, disable, reset password), grades and upgrade requests, individual quotas, usage, system settings (site name, **language**, registration, guest access, announcement), monitoring (compute nodes, running workspaces), storage, audit log with CSV export |
| Security | httpOnly JWT cookie, bcrypt, RBAC checks on every endpoint, path-traversal protection, rate limits, AES-GCM-encrypted secrets (hub tokens), audit trail. User code (terminal, scripts, jobs, notebook kernels, server-side git) runs in a bubblewrap sandbox that sees only its project; it gets no platform secrets in its environment |

## Repository layout

```
backend/    NestJS API (TypeORM with PostgreSQL or MySQL, socket.io, Jupyter proxy, compute providers)
  assets/job_runner.py   wrapper that runs every batch job and records status/logs
frontend/   Next.js 14 app router UI (TypeScript, CodeMirror, xterm.js)
deploy/     nginx and systemd units
scripts/    gateway.mjs (dev single-origin proxy), smoke-test.mjs, check-i18n.cjs, md-to-html.mjs (docs as HTML), prepare/install-offline.sh
docs/       DEPLOY.md (operators), DEPLOY-UBUNTU-SINGLE.md / DEPLOY-UBUNTU-CLUSTER.md (Ubuntu scripts), DEVELOPER.md (contributors), NOTEBOOK-GIT.md (notebook output stripping)
offline/    requirements-workspace.txt; npm packages, Node.js, Python and wheels for installing without internet (refreshed by prepare-offline.sh)
data/       runtime data in development (projects, jobs, workspaces; git-ignored)
```

## Requirements

- Node.js **20** (the code is not tested on newer versions). All npm versions are pinned in the lockfiles.
- Python **3.12**, with `jupyter_server` and `ipykernel` installed for notebook kernels.
- PostgreSQL 14 or newer (the database must use `UTF8` encoding), or MySQL 8. MariaDB is not supported.
- git.
- Linux: **bubblewrap** (`bwrap`, package `bubblewrap`) to isolate user code. Without it the terminal is turned off.
- Optional:
  - Redis, when running several API instances.
  - nginx.
  - Slurm.
  - py-node-hub, for the private registry.

## Development

```bash
# 1. Database
createdb -E UTF8 -T template0 labx        # or: CREATE DATABASE labx ENCODING 'UTF8' TEMPLATE template0;
#   or MySQL 8: CREATE DATABASE labx; and DB_TYPE=mysql in backend/.env

# 2. Workspace interpreter with the notebook kernel server (Python 3.12)
python3.12 -m venv data/python
data/python/bin/pip install -r offline/requirements-workspace.txt   # Windows: data\python\Scripts\pip
#   then in backend/.env: PYTHON_BIN=<repo>/data/python/bin/python  JUPYTER_BIN=<repo>/data/python/bin/jupyter

# 3. Backend
cd backend
cp .env.example .env                        # set DB_*, JWT_SECRET, PYTHON_BIN, JUPYTER_BIN, HUB_*
npm ci && npm run build && npm start        # http://127.0.0.1:4000/api/health

# 4. Frontend
cd ../frontend
npm ci && npm run dev                       # http://127.0.0.1:3001 (proxies /api to :4000)

# 5. Single origin (needed for WebSockets: terminal, live logs, notebook kernels)
node scripts/gateway.mjs                    # http://localhost:3000
```

The first start creates the administrator from `ADMIN_USERNAME` / `ADMIN_PASSWORD` (default
`admin` / `admin12345`; **change it**) and the default forum categories. With `DB_SYNC=true`, TypeORM creates
the schema automatically.

API end-to-end test (needs a running backend and the admin account):

```bash
node scripts/smoke-test.mjs http://localhost:3000     # 53 checks (55 with a sandbox): auth, files, git, PRs, runs, jobs, sharing, forum, admin
```

## Offline installation

**On Ubuntu 24.04**, one script installs everything, including the database (PostgreSQL, or MySQL with `--db mysql`) and nginx:

```bash
git clone <your LabX repository> labx && cd labx
sudo deploy/ubuntu/install-single-node.sh --domain labx.example.org
```

Only the Ubuntu packages come from outside the repository. For a server with no internet access or local mirror,
see [DEPLOY-UBUNTU-SINGLE.md](docs/DEPLOY-UBUNTU-SINGLE.md); for a cluster, [DEPLOY-UBUNTU-CLUSTER.md](docs/DEPLOY-UBUNTU-CLUSTER.md).

**On other Linux systems:**

1. The repository already contains `offline/`. To refresh it after changing dependencies, on a machine **with** internet access (Linux x86_64, Node 20, Python 3.12), run:
   ```bash
   ./scripts/prepare-offline.sh
   ```
   This updates `offline/`:
   - `npm/`: every npm package, including the Linux SWC compiler for Next.js.
   - `node/`: the Node 20 runtime.
   - `wheels/`: Python 3.12 manylinux wheels for the notebook kernel server and the scientific stack (`offline/requirements-workspace.txt`).
2. Copy the whole folder to the server.
3. On the server, which needs PostgreSQL, python3.12, git and nginx, run as root:
   ```bash
   PREFIX=/opt/labx ./scripts/install-offline.sh
   ```
   The script:
   - installs Node into `/opt/labx/node`;
   - runs `npm ci --offline` and builds both apps;
   - creates the workspace interpreter at `/opt/labx/python` from the wheels;
   - writes `backend/.env` with a random `JWT_SECRET`;
   - installs the systemd units and the nginx site.
4. Create the database, edit `/opt/labx/backend/.env`, then run:
   ```bash
   systemctl enable --now labx-api labx-web && systemctl reload nginx
   ```
5. To let users `pip install` these packages too, upload `offline/wheels` into a py-node-hub Python repository
   and set `HUB_PYTHON_REPO`.

The UI loads no remote fonts, scripts or images, and Next.js telemetry is off. The notebook UI is part of LabX,
so no Jupyter front-end assets are needed.

## Configuration (backend/.env)

See [backend/.env.example](backend/.env.example). The most important settings:

| Variable | Meaning |
|---|---|
| `PUBLIC_URL` | External origin, for example `https://labx.example.org` |
| `DB_TYPE` | Which database to use: `postgres` (default) or `mysql` |
| `DB_*` / `DATABASE_URL` | Database connection |
| `DB_SYNC` | Auto-create and update the schema. Keep it on for the first start, then optionally turn it off |
| `JWT_SECRET`, `COOKIE_SECURE` | Session signing; set `COOKIE_SECURE=true` behind HTTPS |
| `DATA_DIR` | Projects, job and workspace directories. Use a **shared filesystem** with Slurm |
| `COMPUTE_PROVIDER` | `local` or `slurm` |
| `PYTHON_BIN`, `JUPYTER_BIN` | Interpreter for runs, and the `jupyter` command that starts the notebook kernel server |
| `LOCAL_LIMITS` | `systemd` (cgroup scope per job: CPUQuota, MemoryMax), `prlimit`, or `none` |
| `SANDBOX` | `auto` (default: bubblewrap when available on Linux), `bwrap` (refuse to start user code without it) or `none` |
| `EXEC_WRAPPER` | Extra command prefix for every user process, outside the sandbox (e.g. `sudo -u`). Placeholders: `{user} {userId} {projectDir} {cpu} {memMb}` |
| `SLURM_PARTITION`, `SLURM_WORKSPACE_PARTITION` | Partitions for batch jobs and notebook kernel servers |
| `WORKSPACE_IDLE_MINUTES` | Idle kernel server shutdown |
| `HUB_URL`, `HUB_PUBLIC_URL`, `HUB_SERVICE_TOKEN`, `HUB_PYTHON_REPO` | py-node-hub integration |
| `GPU_SUPPORT`, `NVIDIA_SMI` | `auto` (detect NVIDIA GPUs) or `none`; path of nvidia-smi |
| `SLURM_GPU_GRES` | GRES name for GPUs on Slurm (default `gpu`) |
| `REDIS_URL` | Relays notifications and run output between API processes. Collaboration and chat state stays per instance, so run one API instance |

## Compute providers

**Local.** Jobs and workspaces run as detached processes on the API host. They survive API restarts and
are tracked through `status.json` from `assets/job_runner.py`.
- `LOCAL_LIMITS=systemd` starts each one in its own transient cgroup scope with `systemd-run --scope`,
  using `CPUQuota` and `MemoryMax`.
- `prlimit` sets only address-space and CPU-time limits.

**Slurm.** Batch jobs become `sbatch` scripts with `--cpus-per-task`, `--mem`, `--time` and
the partition.
- The notebook kernel server runs as a Slurm job. It writes `host:port` to a shared file, and the API proxies to that node.
- Requirements:
  - `DATA_DIR` must be mounted at the same path on every compute node.
  - The API host needs the Slurm client commands.
  - Compute nodes must be reachable from the API host on high ports.
- *Admin → Monitoring* shows nodes from `sinfo`.

## Security notes

- **User code is sandboxed.** On Linux the terminal, scripts, jobs, notebook kernel servers and server-side git
  run inside bubblewrap (`src/compute/sandbox.ts`):
  - the project directory is the only persistent writable place; the OS and the Python installation are read-only;
  - other projects, the data directory, the platform's code and `.env`, `/home`, `/root` and other directories are not there;
  - `/tmp` and the home directory are private; a separate PID namespace hides the API's and other users' processes;
  - user processes get a minimal environment, never the database password, `JWT_SECRET` or other API settings.

  The admin page shows whether isolation is on. Set `SANDBOX=bwrap` in production so the API refuses to run
  user code without it. bubblewrap needs unprivileged user namespaces; the distribution package provides them,
  including on Ubuntu 24.04 with AppArmor.
- **Without a sandbox** (Windows, macOS, Linux without bubblewrap), user code runs with the platform's OS
  permissions. The terminal is then **off** unless an administrator turns on "Allow the terminal without isolation".
  Scripts and notebooks still run, so use such a server only for trusted users.
- Paths are checked after resolving symbolic links, so a link made in the terminal cannot expose files outside
  the project through the file API, the editor or downloads.
- A git remote that is a directory on the server must be a project you can read (pull) or write (push).
  Importing from `file://` paths is refused.
- Network access is not isolated: user code can reach services on the host (PostgreSQL needs its password;
  protect Redis with a password; kernel servers need their token).
- On Slurm, jobs and kernel servers run in the same bubblewrap sandbox on the compute node; bubblewrap must be
  installed on every node. Job scripts use `--export=NONE`, so the API's environment never reaches a job.
  `EXEC_WRAPPER` can also map `{user}` to a cluster account.
- The Jupyter proxy authenticates the LabX session first. It then injects the workspace token and strips
  LabX cookies, so notebook code never sees the session cookie.
- Each kernel server listens only on `127.0.0.1` (local provider) and has a random token. The proxy also refuses
  cross-site requests and WebSocket handshakes, because its token login turns off Jupyter's own XSRF check.
- Notebook HTML output is shown in a sandboxed frame with no access to the platform's origin.
- Change the default admin password and `JWT_SECRET`, and serve LabX over HTTPS.

## Scope and limits

The following are tested:
- the API, with 53 end-to-end checks (55 with a sandbox);
- WebSocket run streaming;
- the terminal: refused without isolation unless allowed, no platform secrets in its environment;
- user-code isolation: the bubblewrap command line (simulated Linux), symbolic-link escapes, `file://` imports and
  git remotes pointing outside projects; forks and upstream pulls still work;
- notebook kernels through the authenticated proxy: output, images, HTML, errors, `input()`, interrupt, and cross-site refusal;
- the notebook file model (round trip, stream merging, progress bars);
- real-time collaboration: two-client server tests (merging, permissions, autosave, external changes, reconnect) and a
  two-browser test (live typing, cursors, presence, undo, notebook edits, shared outputs and one shared kernel);
- resource grades: limits per grade, totals across kernels and jobs, storage limit, upgrade requests and admin decisions;
- GPU allocation with simulated devices (local provider and Slurm `--gres`);
- Slurm job and kernel-server scripts run with bash against a fake bubblewrap: sandbox options, refusal without
  bubblewrap (`SANDBOX=bwrap`), the warning in `auto` mode, no API secrets in the job environment;
- project chat: socket tests (membership, flood limit, mentions, deletion, presence) and a two-browser test;
- the auto-hiding sidebar;
- frontend type-checking and the production build.

bubblewrap and GPUs were tested only with simulated command lines and devices. Verify them on your Linux host
(see the checklist in [docs/DEVELOPER.md](docs/DEVELOPER.md#10-testing)).

The py-node-hub integration must be checked against a running hub.

Known limits:
- There is no graphical debugger. Use `%debug` / `breakpoint()` in a notebook (input works) or `pdb` in the terminal.
- A shared notebook kernel lives in its host's kernel server: when that person's server stops (idle timeout, quota, manual stop), the kernel stops for everyone and the next run starts a new one.
- Files over 4 MB and binary files are not edited live; they fall back to the Save button with conflict detection.
- ipywidgets are not rendered (their text fallback is shown).
- Without `node-pty`, the terminal uses `script(1)` on Linux, which provides a PTY, or plain pipes on
  Windows. Install `node-pty` (it needs build tools) for full terminal behaviour.
- The schema is managed with TypeORM `synchronize`. For strictly controlled production changes, generate
  migrations with the TypeORM CLI.
