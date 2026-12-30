# LabX deployment guide

This guide installs LabX on a Linux server that has **no internet connection**. It also covers user-code
isolation, resource limits, GPUs, Slurm, backups, upgrades and troubleshooting.

**On Ubuntu, the scripts in [`deploy/ubuntu/`](../deploy/ubuntu/) do all of the install steps for you:**
[DEPLOY-UBUNTU-SINGLE.md](DEPLOY-UBUNTU-SINGLE.md) for one server, and
[DEPLOY-UBUNTU-CLUSTER.md](DEPLOY-UBUNTU-CLUSTER.md) for a control node with Slurm compute nodes. This guide
explains each step, for other distributions and for reference.

Contents:

1. [Architecture](#1-architecture)
2. [Server requirements](#2-server-requirements)
3. [Prepare the offline bundle (on a machine with internet)](#3-prepare-the-offline-bundle)
4. [Install on the server](#4-install-on-the-server)
5. [PostgreSQL](#5-postgresql)
6. [Configuration (`backend/.env`)](#6-configuration)
7. [nginx and HTTPS](#7-nginx-and-https)
8. [Start, stop and logs](#8-start-stop-and-logs)
9. [User-code isolation (bubblewrap)](#9-user-code-isolation-bubblewrap)
10. [Resource limits and grades](#10-resource-limits-and-grades)
11. [GPUs](#11-gpus)
12. [Slurm cluster](#12-slurm-cluster)
13. [Redis and several API instances](#13-redis-and-several-api-instances)
14. [Private package registry (py-node-hub)](#14-private-package-registry)
15. [First login and administration](#15-first-login-and-administration)
16. [Backups and restore](#16-backups-and-restore)
17. [Upgrades](#17-upgrades)
18. [Security checklist](#18-security-checklist)
19. [Troubleshooting](#19-troubleshooting)

---

## 1. Architecture

```
            browser
               │  HTTP(S) + WebSocket, one origin
               ▼
        ┌─────────────┐
        │    nginx    │  :80 / :443
        └─────┬───────┘
   /api, /socket.io, /jupyter      everything else
              │                           │
              ▼                           ▼
     ┌─────────────────┐         ┌─────────────────┐
     │ labx-api       │         │ labx-web       │
     │ NestJS  :4000   │         │ Next.js  :3001  │
     └──┬────┬────┬────┘         └─────────────────┘
        │    │    │
        │    │    └── user processes: runs, terminal, batch jobs, notebook kernel servers
        │    │        (bubblewrap sandbox; systemd scope or Slurm job for limits)
        │    └─────── DATA_DIR  (projects, jobs, workspaces)
        └──────────── PostgreSQL  (+ optional Redis)
```

- **labx-web** only serves the UI. Every piece of data comes from the API.
- **labx-api** handles:
  - authentication, projects, files, git, forum and administration;
  - starting user code;
  - real-time features over socket.io: notifications, live output, the terminal, collaborative editing and project chat.
- The browser must reach both through **one origin**. Session cookies and WebSockets rely on it.

## 2. Server requirements

| Component | Version / notes |
|---|---|
| OS | Linux x86_64 with systemd. Tested targets: Ubuntu 22.04/24.04, Debian 12, RHEL/Rocky 9 |
| Node.js | **20.x**. The bundle ships it, so it does not need to be installed |
| Python | **3.12**, with the `venv` module (`python3.12-venv` on Debian/Ubuntu) |
| PostgreSQL | 14 or newer; the database must use `UTF8` encoding. MySQL 8 works too (see [§5](#5-postgresql)); MariaDB does not |
| git | any recent version |
| bubblewrap | package `bubblewrap`. **Required** for safe multi-user use (see §9) |
| nginx | recommended. For small installs, `scripts/gateway.mjs` can stand in for it |
| Optional | Redis 6+ (several API instances), NVIDIA driver (GPUs), Slurm client (cluster) |

Install the operating-system packages from your local mirror or installation media. A Debian/Ubuntu example:

```bash
apt install postgresql python3.12 python3.12-venv git nginx bubblewrap util-linux
```

On RHEL/Rocky:

```bash
dnf install postgresql-server python3.12 git nginx bubblewrap util-linux
```

Sizing:
- the API and UI need about 1 GB of RAM together;
- add the CPU, RAM and disk your users' grades allow (see §10);
- put `DATA_DIR` on a large disk.

## 3. Prepare the offline bundle

Do this **once per release**, on a Linux x86_64 machine **with** internet access and Node 20 and Python 3.12
installed:

```bash
git clone <your LabX repository> labx && cd labx
# optional: add packages your users need to offline/requirements-workspace.txt
#           (e.g. torch, tensorflow; pick CUDA builds if you have GPUs)
./scripts/prepare-offline.sh
tar czf labx-offline.tgz -C .. labx
```

`prepare-offline.sh` fills `offline/`:

| Folder | Content |
|---|---|
| `offline/npm/` | every npm package for both apps, including the Linux SWC compiler used by Next.js |
| `offline/node/` | the Node.js 20 Linux runtime tarball (`NODE_VERSION`, default 20.18.1) |
| `offline/wheels/` | Python 3.12 manylinux wheels: the notebook kernel server (`jupyter_server`, `ipykernel`) and the scientific stack. Add `EXTRA_PYTHON_VERSIONS="3.11 3.13"` to also fetch them for other versions (§6) |

The UI loads no remote fonts, scripts or images, and Next.js telemetry is turned off. Nothing else is needed
at run time.

Copy `labx-offline.tgz` to the server, for example with a USB drive or an internal file share.

## 4. Install on the server

As root:

```bash
tar xzf labx-offline.tgz && cd labx
PREFIX=/opt/labx ./scripts/install-offline.sh
```

The script:

1. creates the system user `labx`, with home directory `/var/lib/labx`;
2. copies the apps to `/opt/labx` and unpacks Node into `/opt/labx/node`;
3. runs `npm ci --offline` and `npm run build` for the backend and the frontend;
4. creates the workspace interpreter `/opt/labx/python` from the wheels;
5. writes `/opt/labx/backend/.env` with a random `JWT_SECRET`, `DATA_DIR=/srv/labx/data` and `LOCAL_LIMITS=systemd`;
6. installs `labx-api.service`, `labx-web.service` and `/etc/nginx/conf.d/labx.conf`.

Then continue with §5 to §8.

## 5. PostgreSQL

```bash
sudo -u postgres psql <<'SQL'
CREATE USER labx PASSWORD 'a-long-random-password';
CREATE DATABASE labx OWNER labx ENCODING 'UTF8' TEMPLATE template0;
SQL
```

Put the same values in `DB_USER` / `DB_PASSWORD` / `DB_NAME`, or set `DATABASE_URL=postgres://labx:pass@host:5432/labx`.

`DB_SYNC=true` (the default) creates the tables on the first start and adds new columns after upgrades.
After an upgrade you can turn it off; turn it back on for the next upgrade.

### MySQL instead of PostgreSQL

LabX also runs on MySQL 8. Create the database and user:

```sql
CREATE DATABASE labx;
CREATE USER 'labx'@'localhost' IDENTIFIED BY 'a-long-random-password';
GRANT ALL ON labx.* TO 'labx'@'localhost';
```

Then set `DB_TYPE=mysql` with the other `DB_*` values (`DB_PORT` defaults to 3306), or remove `DB_TYPE` and set
`DATABASE_URL=mysql://labx:pass@localhost:3306/labx`. Good to know:

- If MySQL runs on another host, set `DB_SSL_CA` to its CA certificate (`ca.pem` in MySQL's data directory). The
  connection then uses TLS. Without it, MySQL's default login method is refused for remote hosts.
- Forum search matches parts of words on MySQL and whole words on PostgreSQL.
- Changing `DB_TYPE` does not move existing data: LabX starts with an empty database.
- The Ubuntu installers do all of this themselves: `install-single-node.sh --db mysql`, or `DB_TYPE=mysql` in
  `cluster.conf`. On an installed server, change `DB_TYPE` in `.env` and run the installer again. If `.env` points to
  your own database (`DATABASE_URL`, or another host, user or name), they leave it alone.

## 6. Configuration

Edit `/opt/labx/backend/.env`. Real environment variables override the file.

**Required**

| Variable | Example | Meaning |
|---|---|---|
| `PUBLIC_URL` | `https://labx.example.org` | External origin, used in links and in pip configuration |
| `DB_TYPE` | `postgres` | `postgres` (default) or `mysql` |
| `DB_*` or `DATABASE_URL` | | Database connection (§5) |
| `JWT_SECRET` | random, 40+ characters | Signs session cookies. Changing it logs everybody out |
| `ADMIN_USERNAME`, `ADMIN_PASSWORD`, `ADMIN_EMAIL` | | The first administrator, created on the first start only |
| `COOKIE_SECURE` | `true` | Set this when the site is served over HTTPS |

**Storage and compute**

| Variable | Default | Meaning |
|---|---|---|
| `DATA_DIR` | `/srv/labx/data` | Projects, job and workspace directories. With Slurm it must be a **shared filesystem** |
| `COMPUTE_PROVIDER` | `local` | `local`: processes on the API host. `slurm`: batch jobs and kernel servers in Slurm |
| `PYTHON_BIN` / `JUPYTER_BIN` | `/opt/labx/python/bin/...` | Default interpreter for runs, and the `jupyter` command that starts kernel servers |
| `PYTHON_VERSIONS` | `/opt/python3.11/bin/python3.11,...` | More Python versions projects can choose (see below). Empty: only `PYTHON_BIN` |
| `LOCAL_LIMITS` | `systemd` | How the CPU and RAM limits are applied: `systemd`, `prlimit` or `none` (§10) |
| `SANDBOX` | `auto` | `auto` uses bubblewrap when it works. `bwrap` refuses to start user code without it. `none` turns isolation off (§9) |
| `EXEC_WRAPPER` | | Extra prefix for every user process, outside the sandbox. Placeholders: `{user} {userId} {projectDir} {cpu} {memMb}` |
| `JUPYTER_PORT_MIN`, `JUPYTER_PORT_MAX` | `9100`, `9600` | Ports for kernel servers. They listen on 127.0.0.1 with the local provider |
| `WORKSPACE_IDLE_MINUTES` | `120` | Shuts down idle notebook kernel servers |
| `GPU_SUPPORT` | `auto` | `auto` detects NVIDIA GPUs with nvidia-smi; `none` turns GPUs off (§11) |
| `NVIDIA_SMI` | `nvidia-smi` | Path of nvidia-smi |
| `SLURM_PARTITION`, `SLURM_WORKSPACE_PARTITION` | | Partitions for batch jobs and for kernel servers |
| `SLURM_GPU_GRES` | `gpu` | GRES name used in `#SBATCH --gres=<name>:<count>` |

**Other**

| Variable | Meaning |
|---|---|
| `PORT`, `HOST` | API listen address (default `127.0.0.1:4000`). Keep it on localhost behind nginx |
| `TRUST_PROXY` | Proxies that may report the visitor's address, separated by commas (default `loopback`: nginx on the same host). Add every other proxy, e.g. `loopback,10.0.0.5`. Otherwise all visitors share one login limit and one address in the audit log. Never list networks your users are in |
| `JWT_TTL` | Session lifetime (default `7d`) |
| `REDIS_URL` | `redis://:password@127.0.0.1:6379`. Optional event relay between API processes (§13) |
| `HUB_URL`, `HUB_PUBLIC_URL`, `HUB_SERVICE_TOKEN`, `HUB_PYTHON_REPO` | py-node-hub integration (§14) |

The language (English/Russian), registration, guest access, grades and the
unsandboxed-terminal switch are **not** in `.env`. They are set in the UI under **Admin → Settings / Grades**
and stored in the database.

### Several Python versions

Projects use `PYTHON_BIN` (Python 3.12) unless they choose another version in **Environment → Python
version**. To offer more versions:

1. Install the interpreters on the server, with their `venv` module, for example from your distribution's
   packages (`python3.11 python3.11-venv`) or a standalone build unpacked under `/opt`. Nothing is downloaded at
   run time.
2. List them in `backend/.env`, comma-separated:
   ```
   PYTHON_VERSIONS=/usr/bin/python3.11,/opt/python3.13/bin/python3.13
   ```
3. Make the packages available for those versions in the private registry. Prepare the bundle with
   `EXTRA_PYTHON_VERSIONS="3.11 3.13" ./scripts/prepare-offline.sh` and upload `offline/wheels/` to py-node-hub
   (§14). A project's environment installs `ipykernel` from there so its notebooks run on its version.
4. Restart the API. **Admin → Monitoring → Control node** lists the versions found, and any path that could not
   be run.

Each interpreter is asked for its version at start; one per minor version is offered (the first listed wins).
Switching a project's version rebuilds its `.venv` with that interpreter and reinstalls its dependency files.
The sandbox (§9) makes every listed interpreter readable automatically. With Slurm (§12), the same paths must
exist on the compute nodes.

## 7. nginx and HTTPS

The installed site [`deploy/nginx/labx.conf`](../deploy/nginx/labx.conf) routes:

| Path | Target | Notes |
|---|---|---|
| `/api/` | API :4000 | `proxy_buffering off` for streamed logs and archives |
| `/socket.io/` | API :4000 | WebSocket upgrade, 1-day read timeout. Carries notifications, run output, the terminal, collaboration and chat |
| `/jupyter/` | API :4000 | WebSocket upgrade. Notebook kernel channels |
| `/` | Web :3001 | UI |

Set `server_name`. For HTTPS, uncomment the `listen 443 ssl` lines and point them at your certificate, which
can come from an internal CA. Then set `COOKIE_SECURE=true` and `PUBLIC_URL=https://...` in `.env`.
`client_max_body_size` (512m) limits uploads.

```bash
nginx -t && systemctl reload nginx
```

Without nginx, for a small or test install, run the bundled single-origin proxy:

```bash
sudo -u labx /opt/labx/node/bin/node /opt/labx/scripts/gateway.mjs 80
```

Binding port 80 needs `CAP_NET_BIND_SERVICE`, or use a high port.

## 8. Start, stop and logs

```bash
systemctl enable --now labx-api labx-web
systemctl status labx-api
journalctl -u labx-api -f          # API log
journalctl -u labx-web -f          # UI log
curl -s http://127.0.0.1:4000/api/health
```

`labx-api.service` uses `KillMode=process`. Restarting the API does **not** kill running jobs or notebook
kernel servers. They are detached and tracked through their `status.json`, and the API picks them up again
when it starts.

## 9. User-code isolation (bubblewrap)

Users run arbitrary Python and get a shell in the terminal. On Linux every such process runs inside
**bubblewrap**:

- The only writable places that persist are the user's project directory and the process's own job or kernel-server directory.
- `/usr`, `/bin`, `/lib` and the Python installation are visible read-only.
- These are invisible:
  - other projects and `DATA_DIR`;
  - the platform's code and `.env`;
  - `/home`, `/root`, `/srv` and `/opt`, apart from the interpreter.
- `/tmp` and the home directory are private, and the process gets its own PID namespace.
- The environment is reduced to an allowlist, so the API's secrets are not passed to user code.

Check that it works **as the `labx` user**:

```bash
sudo -u labx bwrap --ro-bind / / --unshare-all true && echo OK
```

If it prints an error such as `setting up uid map: Permission denied` or `No permissions to creating new namespace`,
unprivileged user namespaces are disabled:

| Distribution | Fix |
|---|---|
| Ubuntu 23.10+ / 24.04 | AppArmor restricts user namespaces. Prefer an AppArmor profile that grants `userns` to `/usr/bin/bwrap` only (recent `apparmor` packages ship `bwrap-userns-restrict` among the extra profiles). The blunt alternative is `kernel.apparmor_restrict_unprivileged_userns=0` |
| Debian ≤ 10 | `sysctl -w kernel.unprivileged_userns_clone=1` |
| RHEL/Rocky | `sysctl -w user.max_user_namespaces=15000` |

Persist sysctl changes in `/etc/sysctl.d/90-labx.conf`.

Then set **`SANDBOX=bwrap`** in `.env`. With this setting the API refuses to start user code if the sandbox
breaks later, instead of silently running it unisolated. *Admin → Settings* shows the detected sandbox mode.

Without bubblewrap (Windows, macOS, or Linux with `SANDBOX=none`), user code runs with the `labx`
account's permissions. The **terminal is then disabled** unless an administrator turns on *Allow terminal
without isolation*. Do that only when every user is trusted.

For stronger separation, use `EXEC_WRAPPER`, for example to run each user under their own Unix account with
`sudo -u`. The sandbox still applies inside it.

## 10. Resource limits and grades

Every user has a **grade**: *Basic*, *Standard* or *Advanced*. An administrator sets in **Admin → Grades**
what each grade allows:

| Limit | Meaning |
|---|---|
| CPU cores, RAM (MB), GPUs | **Totals** a user can have at once over running notebook kernels and queued or running jobs. Also the maximum per kernel or job |
| Storage (MB) | Total size of the user's projects. Over the limit, new runs, jobs and kernels are refused until files are deleted |
| Concurrent jobs, notebook kernels | Count limits |
| Kernel / job time limit | Wall-clock limit in minutes |

Defaults: Basic 2 CPU / 4 GB / 0 GPU / 5 GB, Standard 4 / 16 GB / 1 / 20 GB, Advanced 16 / 64 GB / 2 / 100 GB.

Users see their usage on the **Resources** page and can ask for a higher grade there. Administrators get a
notification and approve or reject the request in *Admin → Grades*. Administrators can also change a
user's grade directly, or give one user an individual quota that overrides the grade, in *Admin → Users*.

How the limits are enforced:

- The API checks the **totals** and **counts** before starting anything (`local` and `slurm` providers).
- The local provider enforces **CPU and RAM** per process through `LOCAL_LIMITS`:
  - `systemd` (recommended) runs each job or kernel server in its own transient cgroup scope
    (`systemd-run --scope -p MemoryMax=… -p CPUQuota=… -p TasksMax=512`). Because the API runs as `labx`,
    systemd must allow that account to create scopes. Add a polkit rule:
    ```js
    // /etc/polkit-1/rules.d/50-labx.rules
    polkit.addRule(function (action, subject) {
      if (action.id == "org.freedesktop.systemd1.manage-units" && subject.user == "labx") {
        return polkit.Result.YES;
      }
    });
    ```
    This rule lets `labx` manage any systemd unit. User code cannot use it, because it runs in the sandbox
    without access to the system bus.

    Verify with `sudo -u labx systemd-run --scope -p MemoryMax=100M true`. If `systemd-run` is missing, the
    API falls back to no limits and logs it.
  - `prlimit` limits only address space and process count. It sets **no CPU limit**.
  - `none` applies no limits.
- Slurm enforces CPU, RAM and time itself (`--cpus-per-task`, `--mem`, `--time`).
- Storage is measured by scanning project directories, cached for 30 s. This is a soft limit: a running
  process can exceed it until the next check. For a hard limit, use filesystem quotas on `DATA_DIR`, such as XFS
  project quotas.
- Interactive script runs and the terminal use the user's grade CPU and RAM and get **no GPU**. GPUs go to
  batch jobs and notebook kernels.

## 11. GPUs

**Local provider (NVIDIA)**

1. Install the NVIDIA driver from offline packages (your distribution's driver packages or the `.run` installer).
   Check that `nvidia-smi` works as the `labx` user.
2. In `.env`, set `GPU_SUPPORT=auto`, plus `NVIDIA_SMI=/usr/bin/nvidia-smi` if nvidia-smi is not on the service `PATH`.
3. Give GPUs to grades in *Admin → Grades*. Basic has 0 by default.
4. Ship CUDA-enabled Python packages in the wheel bundle, for example the `torch` CUDA wheels, which bundle the CUDA runtime.
   The driver library (`libcuda.so`) comes from the host's read-only `/usr`.

When a user starts a notebook kernel or a job with N GPUs, the API picks N free devices. It records them so
that two processes never share a GPU. The process gets:
- `CUDA_VISIBLE_DEVICES` / `NVIDIA_VISIBLE_DEVICES` set to those devices;
- inside the sandbox, only those `/dev/nvidiaN` files, plus `/dev/nvidiactl`, `/dev/nvidia-uvm` and the other control devices.

*Admin → Monitoring* lists the GPUs with memory and utilisation.

**Slurm.** Jobs request `#SBATCH --gres=gpu:N`; change the name with `SLURM_GPU_GRES`. Configure
`GresTypes=gpu` and `gres.conf` on the cluster as usual. Slurm then sets `CUDA_VISIBLE_DEVICES`.

## 12. Slurm cluster

1. Mount `DATA_DIR` at the **same path** on the API host and on every compute node, for example over NFS.
2. Install the Slurm client (`sbatch`, `squeue`, `scancel`, `sinfo`) and `munge` on the API host.
3. Install Python 3.12 and the workspace interpreter at the same path on the nodes. Copy `/opt/labx/python`,
   or point `PYTHON_BIN` / `JUPYTER_BIN` at a shared path.
4. Install **bubblewrap on every compute node** and enable user namespaces there (§9). Batch jobs and kernel
   servers run inside the same sandbox as on a single server. Each job script checks bubblewrap on the node
   it lands on:
   - with `SANDBOX=bwrap`, a node without a working bubblewrap ends the job with exit code 98 and a message, which
     the user sees on the job page;
   - with `SANDBOX=auto`, the job runs unisolated and writes a warning to its log.

   Check a node with `srun -w <node> bwrap --ro-bind / / --unshare-pid true && echo OK`. GPU jobs see the node's
   `/dev/nvidia*` files, and Slurm's cgroup device limits (`ConstrainDevices=yes` in `cgroup.conf`) decide
   which GPUs are usable. Job scripts use `--export=NONE`, so the API's environment (database password,
   `JWT_SECRET`) is not copied into jobs.
5. Set `COMPUTE_PROVIDER=slurm` and, optionally, `SLURM_PARTITION` and `SLURM_WORKSPACE_PARTITION`.
6. Compute nodes must accept connections from the API host on high TCP ports. The kernel server binds a free
   port, writes `host:port` to a shared file, and the API proxies to it.

The API user (`labx`) submits all jobs. Use Slurm accounts or QOS if you need per-user accounting.

## 13. Redis and several API instances

**Run one API instance.** It is the supported setup. Collaborative editing (the shared Yjs documents),
project chat presence, shared notebook kernels and the terminal keep their state in the memory of the
instance that serves them. Two users of the same project connected to different instances would not see each
other's edits.

`REDIS_URL` relays the event bus (notifications and live run/job output) between processes, for example for an
active/standby pair:

- `REDIS_URL=redis://:password@redis-host:6379` on every instance;
- give Redis a password (`requirepass`) and bind it to an internal interface;
- `DATA_DIR` and PostgreSQL must be shared;
- send all traffic to one instance at a time. Use an nginx `upstream` with the second server marked `backup`;
- when nginx runs on another host than an instance, add its address to `TRUST_PROXY` there (§6).

## 14. Private package registry

If you run **py-node-hub**:
- set `HUB_URL` (internal) and `HUB_PUBLIC_URL` (the URL users' pip should use);
- set `HUB_PYTHON_REPO` and, optionally, `HUB_SERVICE_TOKEN` for read access.

Upload the offline wheels so users can `pip install` them in their projects:

```bash
twine upload --repository-url $HUB_URL/python/pypi/legacy/ -u __token__ -p <key> offline/wheels/*
```

## 15. First login and administration

1. Open `PUBLIC_URL` and log in with `ADMIN_USERNAME` / `ADMIN_PASSWORD`. **Change the password at once**
   in *Settings*.
2. In *Admin → Settings*:
   - choose the language (English/Russian) for the whole platform;
   - set the site name and the announcement;
   - choose whether registration is open and whether guests can browse.
3. *Admin → Grades*: set the grade limits for your hardware.
4. *Admin → Monitoring*: check the sandbox mode, the compute provider, GPUs and Slurm nodes.

Users choose the dark or light theme for themselves. The language can only be changed by an administrator.

## 16. Backups and restore

Back up **both** of these:

```bash
# database
sudo -u postgres pg_dump -Fc labx > /backup/labx-$(date +%F).dump
#   MySQL: mysqldump --single-transaction labx > /backup/labx-$(date +%F).sql
# files (projects with their git history, job outputs)
tar czf /backup/labx-data-$(date +%F).tgz -C /srv/labx data
# configuration
cp /opt/labx/backend/.env /backup/labx-env-$(date +%F)
```

`DATA_DIR/workspaces` holds only runtime state of notebook kernel servers and can be left out.

To restore:

1. `systemctl stop labx-api`
2. `pg_restore -c -d labx file.dump` (MySQL: `mysql labx < file.sql`)
3. Unpack the data archive to `DATA_DIR`.
4. `systemctl start labx-api`

## 17. Upgrades

1. Prepare a new offline bundle (§3) from the new release.
2. On the server:
   ```bash
   systemctl stop labx-web labx-api
   cp /opt/labx/backend/.env /root/labx.env.bak
   tar xzf labx-offline.tgz && cd labx
   PREFIX=/opt/labx ./scripts/install-offline.sh     # keeps the existing .env
   ```
3. Check that `DB_SYNC=true` so new columns and tables are created, then run
   `systemctl start labx-api labx-web`.

Running jobs and kernel servers survive the API restart; interactive scripts and terminals end. Notebook users may need to reconnect their kernel.

## 18. Security checklist

- [ ] `ADMIN_PASSWORD` changed after the first login, and `JWT_SECRET` random.
- [ ] HTTPS with `COOKIE_SECURE=true`.
- [ ] `SANDBOX=bwrap`, with the `bwrap` check from §9 passing as `labx` (with Slurm: on every compute node, §12).
- [ ] *Allow terminal without isolation* left **off**.
- [ ] API (:4000), UI (:3001), kernel ports (9100–9600), PostgreSQL and Redis reachable only from localhost
      or the internal network. Open only 80/443 in the firewall.
- [ ] `/opt/labx/backend/.env` readable only by `labx` (`chmod 600`).
- [ ] `LOCAL_LIMITS=systemd` working, so a user cannot exhaust the host's RAM.
- [ ] Regular backups (§16), tested by a restore.

## 19. Troubleshooting

| Symptom | Cause / fix |
|---|---|
| API fails: `database "labx" has encoding SQL_ASCII` | Recreate the database with `ENCODING 'UTF8' TEMPLATE template0` |
| API fails: `SANDBOX=bwrap but bubblewrap is not installed or cannot create namespaces` | Install `bubblewrap`, or enable user namespaces (§9) |
| Terminal says *disabled: user code cannot be isolated* | No working sandbox. Fix §9; only if all users are trusted, allow the unsandboxed terminal |
| Terminal, live logs, collaboration or chat do not connect | nginx is missing the `Upgrade`/`Connection` headers on `/socket.io/`, or the site is not served from one origin |
| Notebook says *kernel disconnected* | Same as above for `/jupyter/`. Also check `JUPYTER_BIN` and `journalctl -u labx-api` |
| Slurm job fails at once with exit code 98 | bubblewrap is missing or cannot create namespaces on that node (§12, step 4) |
| Notebook kernel server never starts | `JUPYTER_BIN` is wrong or `jupyter_server`/`ipykernel` is missing in `/opt/labx/python`. With Slurm, the job is pending (`squeue`) or nodes cannot reach `DATA_DIR` |
| No code suggestions in the editor, only words from the file | `jedi` is missing in `/opt/labx/python` (it is in `offline/requirements-workspace.txt` and comes with `ipykernel`). `journalctl -u labx-api` shows "completion worker exited" with the reason |
| "Resource limit reached" right away | The user's grade totals are used by other kernels or jobs. They can stop them on the Resources page, or an admin raises the grade |
| "Storage limit exceeded" | Delete files or raise the grade's storage. The value is re-measured every 30 s |
| No GPUs listed | `nvidia-smi` fails as `labx`, `GPU_SUPPORT=none`, or the GPU is not on the API host (local provider) |
| CPU limit not applied | `LOCAL_LIMITS=prlimit` (memory only), or the polkit rule for `systemd-run` is missing (§10) |
| Login works on HTTP but not HTTPS (or the reverse) | `COOKIE_SECURE` does not match the scheme |
| `package(s) have no tarball in offline/npm` | A dependency changed after the bundle was made. Run `prepare-offline.sh` again |
| Too many registration attempts (HTTP 429) | Limit of 10 registrations per IP per hour. Wait, or restart the API |
