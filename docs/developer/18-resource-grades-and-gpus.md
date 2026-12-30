# 18. Resource grades and GPUs

[Handbook](README.md) · Previous: [Code completion](17-code-completion.md) · Next: [Community forum](19-community-forum.md)

## What it does

Each user has a **grade**: Basic, Standard or Advanced. It says how much CPU, memory, GPU and storage they may use at the same time. The
Resources page shows the current use. Users can request a higher grade, and an administrator decides.

## Concept 1: admission control and enforcement

Two different questions are often mixed up:

- **Admission: may this start?** Before starting, compare what the user already holds plus the request with the limit.
- **Enforcement: does it stay within the limit?** While running, the operating system stops a process that uses more than it asked for.

You need both. Without admission everyone starts too much. Without enforcement a program asks for 1 GB and uses 50.

## Concept 2: check-then-act is a race

```
Limit: 4 CPUs, 2 in use.  Two requests for 2 CPUs arrive together.

Request A:  read "2 in use" ───────────── 2+2 ≤ 4, ok ──► save
Request B:     read "2 in use" ── 2+2 ≤ 4, ok ──────────────► save
                                                              6 CPUs in use
```

Both checks were correct when they were made. The solution is to let *check and save* happen as one step, one request at a time.

## Diagram

```
start job / start kernel server
          │
          ▼
┌─ serialize(): one at a time ────────────────────────────┐
│  quotaFor(user)       limits of the grade or personal   │
│  storage under the limit?                               │
│  used = Σ active kernel servers + Σ active jobs         │
│  used + request ≤ limit?   for CPU, memory, GPU         │──no──► 403 with a clear reason
│  pick free GPUs                                         │
│  save the row              = the reservation            │
└──────────┬──────────────────────────────────────────────┘
           ▼
  start the process with cgroup limits and only its GPUs
           │
           ▼
  process ends → status changes → reservation is gone
```

There is no separate "reservations" table. A job with status `queued` or `running` **is** the reservation. So a forgotten release cannot
happen, as long as the status is right.

## Where the code is

| File | Role |
|---|---|
| [core/core.services.ts](../../backend/src/core/core.services.ts) | Grades, `quotaFor` |
| [resources/resources.service.ts](../../backend/src/resources/resources.service.ts) | `serialize`, `reserve`, upgrade requests |
| [compute/gpus.ts](../../backend/src/compute/gpus.ts) | Finds and assigns GPUs |
| [compute/local.provider.ts](../../backend/src/compute/local.provider.ts) | Enforcement with systemd or prlimit |
| [app/resources/page.tsx](../../frontend/src/app/resources/page.tsx) | The page |

## How it works

### Limits

| Default | Basic | Standard | Advanced |
|---|---|---|---|
| CPU | 2 | 4 | 16 |
| Memory | 4 GB | 16 GB | 64 GB |
| GPUs | 0 | 1 | 2 |
| Storage | 5 GB | 20 GB | 100 GB |
| Active jobs | 2 | 4 | 8 |
| Kernel servers | 2 | 2 | 4 |

Administrators can change the numbers, but there are always three grades. An individual quota for one user replaces the grade's values.
`quotaFor` hides this from the rest of the code.

### The lock

```ts
private lock: Promise<unknown> = Promise.resolve();

serialize<T>(fn: () => Promise<T>): Promise<T> {
  const run = this.lock.catch(() => undefined).then(fn);   // wait for the previous one, even if it failed

  this.lock = run;

  return run;
}
```

Four lines give a queue: each call waits for the previous one. `catch` matters, because otherwise a single failure would block everyone
afterwards. [Lab 8](labs/README.md) shows the race with and without it.

### Enforcement

| `LOCAL_LIMITS` | Memory | CPU | Processes |
|---|---|---|---|
| `systemd` | Real use, by cgroup | Quota | 512 |
| `prlimit` | Address space only, coarse | **None** | 512 |
| `none` | None | None | None |

A **cgroup** counts a process together with all its children. When memory runs out, the kernel ends a process *in that group*, and the server stays
healthy. Use `systemd` in production. On Slurm, Slurm enforces the limits.

### GPUs

A GPU is given to one job or kernel at a time.

1. `nvidia-smi` lists the devices. The result is kept for 10 seconds.
2. `pickGpus` removes those that active jobs and kernel servers hold, and takes the first free ones.
3. The numbers are stored in `gpuIds`.
4. The process receives `CUDA_VISIBLE_DEVICES`, and in the sandbox only the matching `/dev/nvidiaN` files.

The variable alone would be a polite request, since a program can change it. Missing device files are a real barrier.

### Upgrade requests

A small workflow: the user gives a reason, administrators are notified, one approves or rejects, and the user hears about it. A user has at most one
open request. Decisions are written to the audit log.

## Build it yourself

1. A table or constant with limits, and `quotaFor(userId)`.
2. A function that adds up active jobs. Start without a lock.
3. Write a test that starts two requests with `Promise.all`, and see it fail.
4. Add `serialize`.
5. Enforce limits. Try it first in a shell:
   ```bash
   systemd-run --user --scope -p MemoryMax=200M python -c "x = bytearray(500_000_000)"
   ```
6. GPUs as a list of numbers with "held by".
7. The requests workflow and the page.

**Write messages people can act on.** "Not enough CPU left in your Basic grade: 2 of 2 CPUs in use by your kernel servers and jobs. Stop one, ask
for less, or request a higher grade." is far better than "Quota exceeded".

## Design decisions

- **One lock for all users.** Simple, and correct for GPUs, which everybody shares. The storage scan runs inside it, so a user with many files
  delays everyone who is starting something. A lock per user for CPU and memory, plus one for GPUs, would be faster.
- **Sharing out more than exists.** Grades limit each *user*, not the total. 100 Basic users could together reserve 200 CPUs on a server with 32. That is
  deliberate, since few use their share at the same time, but the server can become overloaded. Slurm does not have this problem: it queues.
- **Refuse instead of wait** on the local provider. Honest and simple. A queue would be more comfortable.
- **Storage is a soft limit**, checked before starting. A running job can exceed it.

## Scaling up

| Growth | Limit | Change |
|---|---|---|
| Several API processes | The lock is in one process's memory | A database transaction with a lock on the user's row, or an advisory lock |
| More demand than hardware | Requests are refused | Slurm: queue, priorities, fair share |
| Few GPUs, many users | Whole devices | NVIDIA MIG splits supported cards into fixed parts; or give out time slots |
| Groups with budgets | Limits per person only | Quotas per group, use added up over a month in CPU hours |
| Cost visibility | Only current use is known | Store start, end and size of every job, and report per project |

In PostgreSQL the distributed version of the lock is short:

```sql
BEGIN;
SELECT pg_advisory_xact_lock(hashtext('labx-reserve'));   -- waits for other processes
-- check and insert
COMMIT;                                                    -- releases it
```

## Exercises

1. Start two jobs at the same moment with a script, with and without `serialize`.
2. Change to one lock per user plus one for GPUs. Show with a test that nobody receives a GPU twice.
3. Write a job that uses more memory than allowed, and compare `prlimit` and `systemd`.
4. Add a limit for the whole server: refuse when the sum of all reservations exceeds, for example, 150 % of the real memory.
5. Compute CPU hours per user and month from the `jobs` table.

**Check yourself:** what is the difference between admission and enforcement? Why does `serialize` need the `catch`? Why is `CUDA_VISIBLE_DEVICES` alone
not enough?
