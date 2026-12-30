# Installing LabX on an Ubuntu cluster

This guide installs LabX on **several Ubuntu machines with no internet connection**, using the scripts in
[`deploy/ubuntu/`](../deploy/ubuntu/):

- one **control node** runs the web platform;
- **compute nodes** run users' notebook kernels and batch jobs through **Slurm**.

For one machine, see [DEPLOY-UBUNTU-SINGLE.md](DEPLOY-UBUNTU-SINGLE.md). For other Linux distributions, or to
do each step by hand, see [DEPLOY.md](DEPLOY.md), in particular §12.

Contents:

1. [Layout](#1-layout)
2. [Requirements](#2-requirements)
3. [Build the offline bundle](#3-build-the-offline-bundle)
4. [Describe the cluster (`cluster.conf`)](#4-describe-the-cluster)
5. [Install the control node](#5-install-the-control-node)
6. [Install the compute nodes](#6-install-the-compute-nodes)
7. [Check the cluster](#7-check-the-cluster)
8. [GPU nodes](#8-gpu-nodes)
9. [Using an existing Slurm cluster or NAS](#9-using-an-existing-slurm-cluster-or-nas)
10. [Adding nodes and upgrading](#10-adding-nodes-and-upgrading)
11. [Security notes](#11-security-notes)
12. [Troubleshooting](#12-troubleshooting)
13. [Files the installer changes](#13-files-the-installer-changes)

---

## 1. Layout

```
                     ┌──────────────────────── control node ────────────────────────┐
 browser ─► :80/443 ─┤ nginx ─► labx-web (UI)                                       │
                     │       └► labx-api ─► PostgreSQL                              │
                     │            │  sbatch / squeue                                │
                     │            ▼                                                 │
                     │         slurmctld   munge   NFS server: /srv/labx/data       │
                     └──────────────┬───────────────────────┬───────────────────────┘
                                    │ Slurm                 │ NFS
             ┌──────────────────────┼───────────────────────┼─────────┐
             ▼                      ▼                       ▼         ▼
       ┌─ node01 ─┐           ┌─ node02 ─┐            ┌─ gpu01 ────────┐
       │ slurmd   │           │ slurmd   │            │ slurmd, 4 GPUs │
       │ munge    │    ...    │ munge    │            │ munge          │
       │ bwrap    │           │ bwrap    │            │ bwrap          │
       └──────────┘           └──────────┘            └────────────────┘
```

| Runs on | What |
|---|---|
| Control node | nginx, UI, API, PostgreSQL, Slurm controller (`slurmctld`), munge, NFS export of `DATA_DIR`. The editor, code completion, interactive script runs and the terminal also run here, in the sandbox |
| Compute nodes | `slurmd`, munge, the NFS mount of `DATA_DIR`, the workspace Python `/opt/labx/python`, bubblewrap. **Batch jobs and notebook kernels** run here as Slurm jobs, inside the sandbox |

How LabX uses the cluster:

- The API submits every job and kernel with `sbatch`, as the `labx` account, asking for the user's grade CPU,
  RAM, time and GPUs.
- A notebook kernel server listens on a free port on its compute node. It writes `host:port` to the shared
  directory, and the API proxies the browser's connection to it. The control node therefore needs to resolve
  the compute nodes' host names and reach their high TCP ports.

Network ports inside the cluster network:

| Port | Direction | Use |
|---|---|---|
| 6817/tcp | nodes → control | slurmctld |
| 6818/tcp | control → nodes | slurmd |
| 2049/tcp | nodes → control | NFS v4 |
| 1024–65535/tcp | control → nodes | notebook kernel servers; `srun` replies |
| 80, 443/tcp | users → control | web interface |

If ufw is active, the installer allows all traffic from `CLUSTER_NETWORK` on every node. Without ufw, open these
ports in your own firewall.

## 2. Requirements

**Every node**

- Ubuntu **24.04 LTS** Server, x86_64. Use the **same release on all nodes** and on the preparation machine.
  Ubuntu 22.04 works, but its Slurm 21.08 cannot confine jobs with cgroup v2, so CPU, RAM and GPU limits are not
  enforced by the kernel there.
- A fixed address on the cluster network, and a unique short host name (`hostname -s`).
- **Synchronised clocks.** munge rejects credentials more than 5 minutes apart. Point `chrony` or
  `systemd-timesyncd` at an internal NTP server.
- Root access.

**Control node**

- At least 4 CPU cores and 8 GB RAM.
- The disk for `DATA_DIR` (default `/srv/labx/data`), unless you use a NAS (§9).

**Compute nodes**

- CPUs and RAM for the users' work.
- GPU nodes: the NVIDIA driver (§8).

**Preparation machine**

Same as for a single node: internet access, the same Ubuntu release as the cluster, and
`sudo apt install curl dpkg-dev python3.12-venv git`.

## 3. Build the offline bundle

On the preparation machine:

```bash
git clone <your LabX repository> labx && cd labx
# optional: add Python packages to offline/requirements-workspace.txt (e.g. CUDA builds of torch)
deploy/ubuntu/prepare-bundle.sh
```

Leave out `ROLE=single`, so that the bundle also contains Slurm (`slurmctld`, `slurmd`, `slurm-client`),
`munge` and the NFS server and client. Add the NVIDIA driver for GPU nodes with
`EXTRA_DEBS="nvidia-driver-550 nvidia-utils-550"`. The result is `../labx-offline-noble.tgz`. The same file is
used on every node. [DEPLOY-UBUNTU-SINGLE.md §3](DEPLOY-UBUNTU-SINGLE.md#3-build-the-offline-bundle) lists all
the options.

## 4. Describe the cluster

On the control node, unpack the bundle and copy the example:

```bash
tar xzf labx-offline-noble.tgz && cd labx
cp deploy/ubuntu/cluster.conf.example deploy/ubuntu/cluster.conf
nano deploy/ubuntu/cluster.conf
```

| Setting | Example | Meaning |
|---|---|---|
| `CONTROL_HOST`, `CONTROL_ADDR` | `labx-ctl`, `10.0.0.10` | Control node's short host name and address |
| `DOMAIN` | `labx.example.org` | Name users type in the browser |
| `TLS_CERT`, `TLS_KEY` | | Optional PEM files on the control node, for HTTPS |
| `ADMIN_USER`, `ADMIN_EMAIL` | `admin` | First administrator |
| `DB_TYPE` | `postgres` | Database on the control node: `postgres` or `mysql` |
| `CLUSTER_NETWORK` | `10.0.0.0/24` | Network allowed to mount `DATA_DIR` and to reach Slurm and the kernel ports |
| `WRITE_HOSTS` | `yes` | Add all nodes to `/etc/hosts` on every node. Use `no` if DNS already resolves them |
| `DATA_DIR` | `/srv/labx/data` | Shared data directory, at the same path on every node |
| `STORAGE`, `NFS_SOURCE` | `control` | `control`: the control node exports `DATA_DIR`. `external`: mount `NFS_SOURCE` everywhere (§9) |
| `PREFIX` | `/opt/labx` | Application directory |
| `LABX_UID`, `LABX_GID` | `980` | Ids of the `labx` account. **Identical on every node**, because files on NFS are owned by number. Pick ids that are free on all nodes |
| `CLUSTER_NAME` | `labx` | Slurm cluster name |
| `SLURM_MANAGED` | `yes` | `yes`: the installer configures Slurm. `no`: join an existing cluster (§9) |
| `PARTITION` | `batch` | Default partition, containing all nodes |
| `PARTITIONS` | `"gpu gpu01"` | Extra partitions, one per line: name and comma-separated nodes |
| `WORKSPACE_PARTITION` | | Partition for notebook kernels, if they should not use `PARTITION` |
| `NODES` | | One line per compute node: `name address cpus memory_mb gpus` |

For `NODES`, run `slurmd -C` on each compute node after installing the bundle, or use `nproc` and `free -m`.
Set `memory_mb` slightly below the node's RAM, to leave room for the operating system.

## 5. Install the control node

As root, in the unpacked bundle on the control node:

```bash
deploy/ubuntu/install-cluster.sh control
```

It does everything the single-node installer does
([DEPLOY-UBUNTU-SINGLE.md §4](DEPLOY-UBUNTU-SINGLE.md#4-install)): packages, application, `.env`,
PostgreSQL, sandbox, limits and nginx. It also:

1. writes the cluster's host names to `/etc/hosts`;
2. creates `labx` with `LABX_UID`/`LABX_GID`;
3. exports `DATA_DIR` over NFS to `CLUSTER_NETWORK` (`rw,sync,root_squash`);
4. creates the munge key and generates `/etc/slurm/slurm.conf`, `cgroup.conf` and `gres.conf` from
   `NODES`, then starts `slurmctld`. It uses `cons_tres` scheduling of cores and memory, cgroup confinement of
   cores, RAM and devices, and `GresTypes=gpu`;
5. sets `COMPUTE_PROVIDER=slurm`, `SLURM_PARTITION`, `SLURM_WORKSPACE_PARTITION` and `SLURM_GPU_GRES=gpu` in
   `.env`;
6. writes the **node kit** `/root/labx-node-kit.tgz`, which contains:
   - `cluster.conf`, the munge key and the three Slurm files;
   - `labx-runtime.tgz`: the workspace Python `/opt/labx/python` and the job runner `/opt/labx/backend/assets`,
     which must exist at the same paths on the nodes;
7. starts LabX.

The first administrator's password is in `/root/labx-credentials.txt`.

## 6. Install the compute nodes

Copy the bundle and the node kit to each compute node, for example:

```bash
scp labx-offline-noble.tgz /root/labx-node-kit.tgz root@node01:/root/
```

The node kit contains the munge key. With it, anyone can submit jobs as any user. Copy it only over a secure
channel, and delete it from the node after installing.

On each compute node, as root:

```bash
cd /root && tar xzf labx-offline-noble.tgz && cd labx
deploy/ubuntu/install-cluster.sh compute --kit /root/labx-node-kit.tgz
rm /root/labx-node-kit.tgz
```

The node finds its entry in `NODES` by `hostname -s`. If its host name differs, add `--node node01`. The
script:

1. writes `/etc/hosts` and installs `slurmd`, munge, the NFS client, bubblewrap and Python 3.12 from the bundle;
2. creates `labx` with the same uid and gid as on the control node;
3. installs the munge key;
4. mounts `DATA_DIR` (in `/etc/fstab`, `hard,_netdev`) and checks that `labx` can write to it;
5. unpacks the workspace Python and the job runner and checks that `ipykernel` imports;
6. allows bubblewrap user namespaces (AppArmor profile) and checks the sandbox as `labx`;
7. compares the GPU count with `nvidia-smi` on GPU nodes;
8. installs the Slurm files and starts `slurmd`.

## 7. Check the cluster

On the control node:

```bash
deploy/ubuntu/install-cluster.sh check
```

It checks munge and lists the Slurm nodes. Then it runs a short Slurm job as `labx` on **every** node, which
checks:

- that `DATA_DIR` is writable;
- that the workspace Python works;
- that bubblewrap works;
- on GPU nodes, that `nvidia-smi` sees a GPU.

Finally it checks the API. It ends with `Cluster check passed.` or a list of problems.

A node can be listed as `down` or `drain` because it was started before its configuration was right. Fix the
cause, then:

```bash
scontrol update NodeName=node01 State=RESUME
```

Then, in the browser:

1. open a notebook. The kernel starts as a Slurm job (`squeue` shows `labx-ws-…`);
2. submit a job from the **Jobs** page. Its page shows the node it ran on.

## 8. GPU nodes

1. Install the NVIDIA driver on the GPU node, from the bundle (`EXTRA_DEBS`, §3) or NVIDIA's offline installer.
   Reboot, then check `nvidia-smi`.
2. Give the node its GPU count in `NODES`, for example `gpu01 10.0.0.21 64 500000 4`. The installer writes
   `Gres=gpu:4` to `slurm.conf` and `File=/dev/nvidia[0-3]` to `gres.conf`.
3. Optional: put GPU nodes in their own partition with `PARTITIONS="gpu gpu01"`.
4. Give GPUs to grades in **Admin → Grades**.

A job or kernel with N GPUs is submitted with `--gres=gpu:N`. Slurm picks the devices and sets
`CUDA_VISIBLE_DEVICES`. `ConstrainDevices=yes` hides the other GPUs. See
[DEPLOY.md §11](DEPLOY.md#11-gpus).

## 9. Using an existing Slurm cluster or NAS

**Existing Slurm cluster.** Set `SLURM_MANAGED=no`. Before running `control`:

- copy the cluster's `slurm.conf` (and `cgroup.conf`, `gres.conf`) to `/etc/slurm/` on the control node;
- copy the cluster's `munge.key` to `/etc/munge/`.

The installer then installs only the Slurm client on the control node, checks that `sinfo` works, and puts
those files in the node kit. The cluster's nodes still need what `compute` installs:

- the `labx` account with the same uid;
- the `DATA_DIR` mount;
- `/opt/labx/python` and `/opt/labx/backend/assets`;
- bubblewrap with user namespaces allowed.

Run `install-cluster.sh compute` on them, or do these steps with your own tooling. Note that `compute` replaces
the Slurm files in `/etc/slurm/` with the kit's copies. On a managed cluster you may prefer to do the steps by
hand: see [DEPLOY.md §12](DEPLOY.md#12-slurm-cluster).

**Existing NAS.** Set `STORAGE=external` and `NFS_SOURCE=nas01:/export/labx`. Every node, the control node
included, mounts it at `DATA_DIR`. On the NAS:

- make the export owned by `LABX_UID:LABX_GID`;
- allow `CLUSTER_NETWORK` read-write.

## 10. Adding nodes and upgrading

**Adding a compute node or changing partitions**

1. Edit `cluster.conf` on the control node.
2. Run `install-cluster.sh control` again. It keeps `.env`, the database and the munge key, rewrites the Slurm
   files and writes a new node kit.
3. Run `install-cluster.sh compute --kit …` on the new node. Existing nodes also need the new
   `slurm.conf`: re-run `compute` on them as well, or copy `/etc/slurm/*.conf` and run
   `systemctl restart slurmd`.
4. Run `scontrol reconfigure`, then `install-cluster.sh check`.

**Upgrading LabX**

1. Back up the database and `DATA_DIR` ([DEPLOY.md §16](DEPLOY.md#16-backups-and-restore)).
2. Build a new bundle.
3. Run `install-cluster.sh control` on the control node.
4. Run `install-cluster.sh compute --kit …` on every compute node. The kit carries the new workspace Python and
   job runner.

Running jobs and kernels keep running while the API restarts.

## 11. Security notes

- **munge key.** Anyone with this key can run jobs as any user on the cluster. It is kept in
  `/etc/munge/munge.key` (mode 400), in `/root/labx-node-kit/` and in the kit `.tgz` (mode 600). Delete the kit
  from the compute nodes after installing.
- **NFS.** The export uses `root_squash` and is limited to `CLUSTER_NETWORK`. User code never sees
  `DATA_DIR` itself. The sandbox mounts only the user's own project and the job's directory.
- **Jobs** run as `labx` inside bubblewrap. `SANDBOX=bwrap` makes a job fail with exit code 98 on a node where
  the sandbox does not work, instead of running it unisolated. Job scripts use `--export=NONE`, so the API's
  secrets (database password, `JWT_SECRET`) do not reach the nodes.
- **Kernel ports.** Kernel servers on the compute nodes require a token, but keep the cluster network
  reachable only from the cluster and the control node.
- See also the checklist in [DEPLOY.md §18](DEPLOY.md#18-security-checklist).

## 12. Troubleshooting

| Symptom | Cause and fix |
|---|---|
| `munge: Invalid credential` / `Rewound credential` | Different munge keys, or clocks more than 5 minutes apart. Compare `md5sum /etc/munge/munge.key` and check `timedatectl` on both nodes |
| Node stays `down` / `drain` with reason `Low RealMemory` | `memory_mb` in `NODES` is larger than the node has. Lower it, re-run `control`, update the nodes, then `scontrol update NodeName=… State=RESUME` |
| Node `down`, `Not responding` | slurmd not running or port 6818 blocked: `systemctl status slurmd`, `journalctl -u slurmd`, firewall |
| `user labx cannot write DATA_DIR` | `labx` has a different uid on that node, or the export does not include the node's address. Check `id labx` everywhere and `exportfs -v` on the control node |
| Jobs end at once with exit code 98 | bubblewrap does not work on that node. Run `install-cluster.sh compute` there again and read the warnings, or see [DEPLOY.md §9](DEPLOY.md#9-user-code-isolation-bubblewrap) |
| Notebook stays at "starting" | The control node cannot reach the kernel port or resolve the node's name. Check `getent hosts node01` on the control node and the firewall on the node. `slurm.log` in the workspace directory shows the kernel server output |
| `workspace interpreter cannot import ipykernel` | Python 3.12 on the node differs from the control node's (different release or updates). Use the same bundle everywhere |
| Job pages show "Job not found in Slurm" long after the end | `MinJobAge` is shorter than the API's polling. The generated `slurm.conf` sets 600 s |
| GPU job pending with `Resources` | `Gres=gpu:N` in `slurm.conf` and `/dev/nvidia*` on the node disagree. Check `scontrol show node gpu01` and `nvidia-smi -L` |

Logs:

- control node: `journalctl -u labx-api`, `/var/log/slurm/slurmctld.log`;
- compute nodes: `/var/log/slurm/slurmd.log`;
- each job: `slurm.log` in its directory under `DATA_DIR`.

## 13. Files the installer changes

In addition to those listed in
[DEPLOY-UBUNTU-SINGLE.md §10](DEPLOY-UBUNTU-SINGLE.md#10-files-the-installer-changes):

| File | Node | Purpose |
|---|---|---|
| `/etc/hosts` (lines ending `# labx-cluster`) | all | Cluster host names |
| `/etc/exports.d/labx.exports` | control | NFS export of `DATA_DIR` |
| `/etc/fstab` (one `nfs` line for `DATA_DIR`) | compute; control with `STORAGE=external` | NFS mount |
| `/etc/munge/munge.key` | all | Slurm authentication |
| `/etc/slurm/slurm.conf`, `cgroup.conf`, `gres.conf` | all | Slurm configuration, generated from `cluster.conf` |
| `/var/spool/slurmctld`, `/var/spool/slurmd`, `/var/log/slurm` | control / compute | Slurm state and logs |
| `/root/labx-node-kit/`, `/root/labx-node-kit.tgz` | control | Node kit, which contains the munge key |
| `/opt/labx/python`, `/opt/labx/backend/assets` | compute | Workspace Python and job runner |
