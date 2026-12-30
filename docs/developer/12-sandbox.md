# 12. The sandbox

[Handbook](README.md) · Previous: [Project chat](11-project-chat.md) · Next: [Scripts and terminal](13-scripts-and-terminal.md)

## What it does

LabX runs programs written by its users. The sandbox makes sure that such a program can use its own project and Python, and cannot
see other projects, the platform's secrets or other people's processes. Users notice it only when they look around in the terminal:
`ls /home` is almost empty.

## Concept: remove instead of forbid

There are two ways to protect a system:

- **Forbid** access to known dangerous things. One forgotten file is enough to fail.
- **Remove** everything, then add what is needed. A forgotten file is simply not there.

LabX does the second, using **Linux namespaces**. A namespace gives a process its own view of a part of the system:

| Namespace | The process sees |
|---|---|
| Mount | Its own file tree, built from chosen folders |
| PID | Only its own processes |
| IPC | No shared memory of others |
| UTS | Its own host name, `labx` |
| User | Allows all this without administrator rights |

The program **bubblewrap** (`bwrap`) sets this up and then starts the command.

## Diagram

```
The server                              What a user program sees
/                                       /
├── usr  bin  lib                       ├── usr  bin  lib         read-only
├── etc                                 ├── etc                   a few chosen files
├── home/…                              ├── home/labx             empty, temporary
├── root                                │
├── opt/labx                            ├── opt/labx/python       read-only
│   ├── backend/.env     SECRETS        │
│   └── python                          │
├── data                                ├── data
│   ├── projects/A                      │   └── projects/A        read and write
│   ├── projects/B       other user     │
│   └── jobs, collab …                  ├── tmp                   empty, temporary
└── all processes                       └── its own processes
```

`projects/B` is not protected by a permission. In the sandbox **it does not exist**.

## Where the code is

| File | Role |
|---|---|
| [compute/sandbox.ts](../../backend/src/compute/sandbox.ts) | Builds the `bwrap` command, the Slurm version and the environment |
| [compute/local.provider.ts](../../backend/src/compute/local.provider.ts) | `limitArgv`: puts resource limits around the sandbox |
| [compute/processes.ts](../../backend/src/compute/processes.ts) | Stops programs, also inside the sandbox |
| [compute/provider.ts](../../backend/src/compute/provider.ts) | `EXEC_WRAPPER` |

Everything that executes user code goes through it: scripts, terminal, jobs, kernel servers, git and code completion.

## How it works

### Layers around a command

```
systemd-run --scope -p MemoryMax=2048M -p CPUQuota=100%      how much it may use
  └─ EXEC_WRAPPER (optional)                                 extra prefix set by the operator
      └─ bwrap … --bind <project> … --unshare-pid …          what it can see
          └─ python main.py                                  the user's program
```

### The most important options

```bash
bwrap --ro-bind /usr /usr                 # system programs, read-only
      --proc /proc --dev /dev             # fresh, minimal versions
      --tmpfs /tmp --tmpfs /home          # empty and temporary
      --bind /data/projects/A /data/projects/A
      --unshare-pid --unshare-ipc --unshare-uts --hostname labx
      --new-session                       # cannot type into someone else's terminal
      --die-with-parent                   # leaves nothing running in the background
      -- python main.py
```

### The environment is an allowlist too

A child process normally inherits all environment variables. The API's environment contains `DB_PASSWORD` and `JWT_SECRET`.
`userEnv()` therefore starts from nothing and copies only names such as `PATH`, `LANG` and `TZ`, then adds LabX's own variables.
**Never pass `process.env` to user code.**

### When there is no sandbox

`SANDBOX` decides:

| Value | bubblewrap works | It does not |
|---|---|---|
| `auto` (default) | Used | Code runs **without isolation**; the terminal is off unless an administrator allows it |
| `bwrap` | Used | The API refuses to run user code. **Use this in production** |
| `none` | Not used | Not used |

`sandboxMode()` really starts a test command, because an installed `bwrap` can still be blocked by the system's settings.
Windows and macOS never have a sandbox, so use them for development only.

On Slurm the API cannot test a compute node in advance. `sandboxScript()` therefore writes the check into the job script, and a
node without bubblewrap ends the job with exit code 98.

## Build it yourself

On a Linux machine with bubblewrap you can assemble a sandbox by hand and watch it grow:

```bash
bwrap ls /                                                  # fails: there is no ls
bwrap --ro-bind /usr /usr --symlink usr/bin /bin \
      --symlink usr/lib /lib --symlink usr/lib64 /lib64 ls /
bwrap --ro-bind /usr /usr --symlink usr/bin /bin \
      --symlink usr/lib /lib --symlink usr/lib64 /lib64 \
      --proc /proc --dev /dev --unshare-pid ps aux          # only its own processes
```

Then in the platform:

1. A function that turns `argv` and a project folder into a longer `argv`. Pure functions like this are easy to test.
2. The environment allowlist.
3. Detection at start, with a mode that refuses to continue.
4. Route every place that starts a process through it. Search the code for `spawn` and `execFile`.
5. Resource limits around it.
6. Tests that try to escape.

**Escape tests to run on a real Linux host:** read `/etc/shadow`, list `DATA_DIR/projects`, read `backend/.env`, print the
environment, list processes, follow a symbolic link out of the project, kill the API's process.

## Design decisions

| Option | Isolation | Start time | Needs |
|---|---|---|---|
| Separate Linux accounts | Weak: much is readable | Instant | Administrator rights |
| **bubblewrap** | Good | Very short | Unprivileged user namespaces |
| Docker or Podman | Similar kernel features, plus images | Longer | A service, image distribution offline |
| gVisor, Firecracker | Strong: own kernel or kernel layer | Longer | Special set-up |

bubblewrap fits because interactive runs should start at once, installation works offline, and no privileged service is needed.

**What the sandbox does not protect against:**

- **Bugs in the Linux kernel.** All sandboxes share it. For hostile, anonymous users, choose virtual machines.
- **Network access.** User code can reach the network and services on the host. Protect these with passwords and a firewall, or add
  `--unshare-net` where no network is needed. Notebook kernels are reached by network, so they need another solution.
- **Too much CPU or memory.** That is the job of limits ([chapter 18](18-resource-grades-and-gpus.md)). `prlimit` does not limit CPU
  use; `systemd` does.
- **Members of the same project.** They share one folder by design.

**Stopping a program in the sandbox** is harder than it looks:

```
process number      on the host      in the sandbox
supervisor (sh)         4099              –           the process LabX started
└─ bwrap                4100              –           waits for the program
   └─ bwrap             4101              1           a new session begins here
      └─ job runner     4102              2           writes "my number is 2"
         └─ train.py    4103              3
```

- The runner reports the number 2, which belongs to a different process on the host.
- A signal to the group LabX started reaches only 4099 and 4100, not the program.

An earlier version of LabX made both mistakes, so cancelled jobs could go on while their resources were already given to others. Every part
was correct alone; the combination was not. [processes.ts](../../backend/src/compute/processes.ts) now finds the real processes through
`/proc`, asks the program to end, and kills whatever is left after a few seconds.

**What a program leaves behind.** A program can start another one in the background and then end. 4100 ends with the program, but 4101 stays as
long as anything in the sandbox runs: without a time limit and without counting towards anyone's grade. The option `--die-with-parent` closes
this gap. If 4100 ends, 4101 is killed, and with it everything inside.

The option also ends 4100 when *its* parent ends. For scripts and terminals that is right: nobody could see or stop them after a restart of the
API. Jobs and kernel servers must survive a restart, so they get a **supervisor** as parent: a shell that only waits. It is not tied to the API.

## Scaling up

The sandbox adds little work per process, so it does not limit growth. What changes with size is **trust**:

| Situation | Suggested setup |
|---|---|
| A course or a research group | bubblewrap with `SANDBOX=bwrap` |
| Several departments | Compute nodes separate from the API host, through Slurm; firewall rules between them |
| The public internet | One virtual machine per user or session, no direct network, strict limits, monitoring |

## Exercises

1. Run the escape tests. Record what each attempt returns.
2. Write unit tests for `boxArgs`: another project's path must never appear in the result.
3. Add a project setting "no network" that adds `--unshare-net` for scripts and jobs. What happens to `pip install`?
4. Start `sleep 600` as a job on Linux and compare its process numbers with `ps` on the host and in the terminal. Then compare the way
   `stopTree` works with stopping the systemd scope by its name. When does each one fail?

**Check yourself:** why is an allowlist safer than a blocklist? Which layer stops a program that uses all memory, and which stops one
that reads other people's files?
