# Installing LabX on one Ubuntu server

This guide installs LabX on **one Ubuntu server with no internet connection**, using the scripts in
[`deploy/ubuntu/`](../deploy/ubuntu/). Everything runs on that one server: the web interface, the database,
notebook kernels and batch jobs.

For several machines with Slurm, see [DEPLOY-UBUNTU-CLUSTER.md](DEPLOY-UBUNTU-CLUSTER.md). For other Linux
distributions, or to do each step by hand, see [DEPLOY.md](DEPLOY.md).

Contents:

1. [What gets installed](#1-what-gets-installed)
2. [Requirements](#2-requirements)
3. [Build the offline bundle](#3-build-the-offline-bundle)
4. [Install](#4-install)
5. [First login](#5-first-login)
6. [Check the installation](#6-check-the-installation)
7. [GPUs](#7-gpus)
8. [Upgrades](#8-upgrades)
9. [Troubleshooting](#9-troubleshooting)
10. [Files the installer changes](#10-files-the-installer-changes)

---

## 1. What gets installed

```
 browser ──► nginx :80/:443 ──► labx-web (UI, 127.0.0.1:3001)
                           └──► labx-api (API, 127.0.0.1:4000) ──► PostgreSQL
                                     │
                                     └──► notebook kernels, jobs, terminals
                                          (bubblewrap sandbox, one systemd scope each with CPU/RAM limits)
```

| Part | Where |
|---|---|
| Application, Node.js 20 runtime | `/opt/labx` |
| Workspace Python 3.12 (Jupyter kernel server, numpy, pandas, …) | `/opt/labx/python` |
| Projects, jobs, notebook data | `/srv/labx/data` |
| Configuration | `/opt/labx/backend/.env` |
| Services | `labx-api`, `labx-web`, `nginx`, `postgresql` |
| Service account | `labx`, home directory `/var/lib/labx` |

## 2. Requirements

**The server**

- Ubuntu **24.04 LTS** Server, x86_64, with systemd. Ubuntu 22.04 also works if the bundle includes
  Python 3.12 (see §3), but 24.04 is recommended.
- At least 4 CPU cores, 8 GB RAM and 50 GB of disk. Add what your users' grades allow (Admin → Grades). The
  defaults allow up to 16 cores and 64 GB per user.
- Put `/srv/labx/data` on a large disk, or choose another path with `--data-dir`.
- A host name users can reach, such as `labx.example.org`, in your internal DNS.
- Optional: a TLS certificate and key in PEM format, for example from an internal CA.
- Optional: an NVIDIA GPU with its driver installed (§7).

**A preparation machine**

You need it once per LabX release. It needs:

- internet access;
- the **same Ubuntu release** as the server, with the latest updates (a virtual machine or a container is fine);
- these packages: `sudo apt install curl dpkg-dev python3.12-venv git`.

## 3. Build the offline bundle

**Skip this section if the server can reach the Ubuntu archive or a local mirror.** The repository already contains
the npm packages, Node.js and the Python wheels, so a clone is enough:

```bash
git clone <your LabX repository> labx && cd labx
sudo deploy/ubuntu/install-single-node.sh --domain labx.example.org
```

For a server with no network, build a bundle that also contains the Ubuntu packages.

On the preparation machine:

```bash
git clone <your LabX repository> labx && cd labx
# optional: add Python packages your users need to offline/requirements-workspace.txt
ROLE=single deploy/ubuntu/prepare-bundle.sh
```

The script downloads everything the server needs and writes **`../labx-offline-noble.tgz`**. The last word is
the Ubuntu codename; 22.04 gives `jammy`. The bundle contains:

| Folder | Content |
|---|---|
| `offline/node/` | Node.js 20 for Linux |
| `offline/npm/` | every npm package of the API and the UI |
| `offline/wheels/` | Python 3.12 wheels for the workspace interpreter |
| `offline/debs/<codename>/` | PostgreSQL, MySQL, nginx, bubblewrap, Python 3.12, git, polkit and Redis, with all their dependencies, as a local apt repository |

Options, given as environment variables:

| Variable | Meaning |
|---|---|
| `ROLE=single` | Leave out the Slurm and NFS packages. Without it, the bundle can also install a cluster |
| `EXTRA_DEBS="nvidia-driver-550 nvidia-utils-550"` | Add more Ubuntu packages, such as the NVIDIA driver |
| `EXTRA_PYTHON_VERSIONS="3.11 3.13"` | Also download wheels for these Python versions (see DEPLOY.md §6) |
| `NODE_VERSION=20.18.1` | Node.js version to bundle (20.x) |

**Ubuntu 22.04:** Python 3.12 is not in the 22.04 archive. On the preparation machine, add the deadsnakes PPA
(`sudo add-apt-repository ppa:deadsnakes/ppa`) before running the script. Its packages then go into the bundle.

Copy the `.tgz` to the server, for example on a USB drive or over an internal file share.

## 4. Install

On the server, as root:

```bash
tar xzf labx-offline-noble.tgz && cd labx
deploy/ubuntu/install-single-node.sh --domain labx.example.org
```

With HTTPS:

```bash
deploy/ubuntu/install-single-node.sh --domain labx.example.org \
  --tls-cert /root/labx.crt --tls-key /root/labx.key
```

| Option | Default | Meaning |
|---|---|---|
| `--domain NAME` | the host's FQDN | Name users type in the browser. Used for nginx `server_name` and `PUBLIC_URL` |
| `--tls-cert FILE`, `--tls-key FILE` | | Serve HTTPS on 443 and redirect port 80 to it. Also sets `COOKIE_SECURE=true` |
| `--admin-user NAME` | `admin` | First administrator's user name |
| `--admin-email ADDR` | `admin@<domain>` | First administrator's e-mail |
| `--data-dir DIR` | `/srv/labx/data` | Projects, jobs and notebook data |
| `--prefix DIR` | `/opt/labx` | Application directory |
| `--db postgres\|mysql` | `postgres` | Database to set up on a new server. Later runs keep the one in `.env` (`DB_TYPE`) |
| `--with-redis` | off | Also set up Redis. You need it only for an active/standby pair of API servers (DEPLOY.md §13) |
| `--apt system` | offline | Install Ubuntu packages from the server's own apt sources, such as a local mirror, instead of the bundle |

The installer takes 5 to 15 minutes, most of it building the UI. It:

1. installs the Ubuntu packages from the bundle's local apt repository. apt uses only that repository, so it
   needs no network;
2. creates the `labx` service account;
3. runs [`scripts/install-offline.sh`](../scripts/install-offline.sh): copies the application to `/opt/labx`,
   unpacks Node.js, installs the npm packages offline, builds the API and the UI, and creates the workspace
   Python from the wheels;
4. writes `/opt/labx/backend/.env`: a random database password, a random first-administrator password,
   `PUBLIC_URL`, `DATA_DIR` and `COMPUTE_PROVIDER=local`;
5. creates the user and database `labx` in PostgreSQL (or MySQL);
6. sets up the **sandbox**:
   - Ubuntu 24.04 blocks the user namespaces that bubblewrap needs. The installer adds an AppArmor profile,
     `/etc/apparmor.d/labx-bwrap`, that allows them for `/usr/bin/bwrap` only;
   - it then checks the sandbox as `labx` and sets `SANDBOX=bwrap`, so user code never runs unisolated;
7. sets up **resource limits**: a polkit rule lets `labx` start each job and kernel in its own systemd scope,
   which applies the grade's CPU and RAM limits (`LOCAL_LIMITS=systemd`);
8. writes the nginx site `/etc/nginx/conf.d/labx.conf`. It disables the stock "Welcome to nginx" site and, if
   ufw is active, opens ports 80 and 443;
9. starts `labx-api` and `labx-web` and waits until the API answers.

Any problem found along the way is listed under **Warnings** at the end.

## 5. First login

1. Read the administrator password: `sudo cat /root/labx-credentials.txt`.
2. Open `https://labx.example.org` (or `http://…`) and log in as `admin`.
3. Change the password in **Settings**, then delete the file: `sudo rm /root/labx-credentials.txt`.
4. In **Admin → Settings**, choose the interface language (English or Russian), the theme (dark or light),
   and whether people can register on their own.
5. In **Admin → Grades**, check the CPU, RAM, GPU and storage limits for each grade.

The first administrator is created only on the API's first start. Changing `ADMIN_PASSWORD` in `.env` later has
no effect.

## 6. Check the installation

```bash
systemctl status labx-api labx-web nginx postgresql
curl -s http://127.0.0.1:4000/api/health
sudo -u labx bwrap --ro-bind / / --unshare-all true && echo sandbox OK
sudo -u labx systemd-run --scope -p MemoryMax=100M true && echo limits OK
```

Then, in the browser:

1. create a project and run a small script;
2. open a notebook and run `import numpy; numpy.__version__`;
3. open the terminal and run `ls /`. You should see a minimal file system, without `/home` or `/srv`.

**Admin → Settings** shows the sandbox mode, and **Admin → Monitoring** shows the CPU, RAM, disk and GPUs.

Logs:

```bash
journalctl -u labx-api -f
journalctl -u labx-web -f
```

## 7. GPUs

1. Install the NVIDIA driver. Either add it to the bundle with
   `EXTRA_DEBS="nvidia-driver-550 nvidia-utils-550"` and install it with
   `apt-get -o Dir::Etc::sourcelist=sources.list.d/labx-offline.list -o Dir::Etc::sourceparts=- install nvidia-driver-550`,
   or use NVIDIA's offline `.run` installer. Then reboot.
2. Check `nvidia-smi` as the service account: `sudo -u labx nvidia-smi`.
3. Restart the API: `systemctl restart labx-api`. The installer has already set `GPU_SUPPORT=auto`.
4. Give GPUs to grades in **Admin → Grades**. Basic has 0 by default.
5. For CUDA in Python, add CUDA builds of packages, such as `torch`, to
   `offline/requirements-workspace.txt` before building the bundle.

Each notebook kernel or job gets its own GPUs: `CUDA_VISIBLE_DEVICES` is set, and the sandbox shows only those
devices. Details: [DEPLOY.md §11](DEPLOY.md#11-gpus).

## 8. Upgrades

1. Build a new bundle (§3) and copy it to the server.
2. Back up first ([DEPLOY.md §16](DEPLOY.md#16-backups-and-restore)): `pg_dump labx` and `/srv/labx/data`.
3. Unpack the new bundle and run the installer again with **the same options**:
   ```bash
   tar xzf labx-offline-noble.tgz && cd labx
   deploy/ubuntu/install-single-node.sh --domain labx.example.org
   ```

The installer keeps `.env` (including the passwords), the database and the data. It rebuilds the application
and restarts the services. Running notebook kernels and jobs keep running during the restart.

## 9. Troubleshooting

| Symptom | Cause and fix |
|---|---|
| `no offline packages in offline/debs/noble` | The bundle was built on a different Ubuntu release. Rebuild it on the same release, or use `--apt system` with a local mirror |
| apt reports `held broken packages` or unmet dependencies | The server has newer packages than the preparation machine. Update the preparation machine and rebuild the bundle |
| `python3.12 is not installed` (22.04) | Build the bundle with the deadsnakes PPA enabled (§3) |
| Warning: bubblewrap does not work | Another AppArmor profile already claims `/usr/bin/bwrap`, or user namespaces are off (`sysctl user.max_user_namespaces` must be > 0). See [DEPLOY.md §9](DEPLOY.md#9-user-code-isolation-bubblewrap). Until it is fixed, the terminal is disabled |
| Warning: falling back to `LOCAL_LIMITS=prlimit` | polkit did not grant `labx` the right to start systemd scopes. Check `/etc/polkit-1/rules.d/50-labx.rules` and `journalctl -u polkit` |
| The API did not answer within 3 minutes | `journalctl -u labx-api -n 100`. Usually the database: check `DB_*` in `.env` and `systemctl status postgresql` |
| Browser shows "Welcome to nginx" | Another site in `/etc/nginx/sites-enabled/` is the `default_server`. Remove it and run `systemctl reload nginx` |
| Logged out after every request over HTTPS | `COOKIE_SECURE` and `PUBLIC_URL` must match the scheme users actually use |

More: [DEPLOY.md §19](DEPLOY.md#19-troubleshooting).

## 10. Files the installer changes

| File or directory | Purpose |
|---|---|
| `/etc/apt/sources.list.d/labx-offline.list` | The bundle's apt repository. apt reads it only when the installer passes it explicitly |
| `/opt/labx/` | Application, Node.js, workspace Python, `backend/.env` |
| `/srv/labx/data/` | User data |
| `/etc/systemd/system/labx-api.service`, `labx-web.service` | Services |
| `/etc/nginx/conf.d/labx.conf`, `/etc/labx/tls/` | Web server site and certificate |
| `/etc/nginx/sites-enabled/default` | Removed if it was the stock site |
| `/etc/apparmor.d/labx-bwrap` | Allows user namespaces for bubblewrap (24.04) |
| `/etc/polkit-1/rules.d/50-labx.rules` (22.04: `/etc/polkit-1/localauthority/50-local.d/50-labx.pkla`) | Lets `labx` create systemd scopes |
| `/root/labx-credentials.txt` | First administrator password. Delete it after the first login |
| PostgreSQL role and database `labx` | Application database |
