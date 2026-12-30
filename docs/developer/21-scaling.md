# 21. Scaling LabX

[Handbook](README.md) · Previous: [Administration](20-administration.md) · Next: [Testing, deployment and operations](22-testing-and-operations.md)

Each chapter ended with its own limits. This one puts them together: what to do first, what later, and what never.

> **No load test has been done.** The chapters name limits found by reading the code. They do not promise numbers of users. Measure on your own
> hardware before you decide.

## Concept: find the bottleneck, then the state

**First: scaling helps only at the narrowest point.** If kernels fill the memory, a second API server changes nothing.

**Second: state decides how easily something can be multiplied.** A process that remembers nothing can run ten times behind a load balancer. A process
that holds the only copy of an open document cannot.

```
Vertical:    a bigger server            simple, no code change, has an end
Horizontal:  more servers               needs shared or divided state
```

## Where does LabX keep state?

| State | Place | Several API processes? |
|---|---|---|
| Users, projects, jobs, posts | Database | Yes |
| Files, git, logs | `DATA_DIR` | Yes, with a shared file system |
| Notifications, job and run events | Event bus | Yes, with Redis |
| Next.js pages | None | Yes |
| **Open documents** (`Y.Doc`) | API memory | **No** |
| **Chat: online list and message delivery** | API memory | **No** |
| **Terminals and running scripts** | API memory | **No** |
| **Notebook kernel list and its locks** | API memory | **No** (the list can be rebuilt, the locks not) |
| **Reservation lock** | API memory | **No**: limits could be exceeded |
| Rate limits | API memory | Works, but limits count per process |
| Caches, settings | API memory | Works, but may be outdated |
| **Polling of jobs and kernels** | Every process | **No**: notifications would be sent twice |

The rows marked "No" are the reason for the rule in [DEPLOY.md, section 13](../DEPLOY.md#13-redis-and-several-api-instances): **run one API instance**.

## Stages

### Stage 1: one server

```
┌──────────────────────────────────────────┐
│ nginx → Next.js, API                     │
│ database                                 │
│ kernels, jobs, scripts  ◄── needs most   │
└──────────────────────────────────────────┘
```

Suitable for a course or a group. Improve it by:

- setting `LOCAL_LIMITS=systemd`, so no user can stop the server;
- shortening `WORKSPACE_IDLE_MINUTES`;
- adding memory, which is usually what kernels use up first;
- using a fast SSD for `DATA_DIR`.

### Stage 2: computing on other machines

```
┌────────────────────┐        ┌─────────────────────────────┐
│ nginx, Next.js,    │ sbatch │ Slurm                       │
│ API, database      ├───────►│  node 1   node 2   gpu 1  … │
└─────────┬──────────┘        └──────────────┬──────────────┘
          │       shared DATA_DIR (NFS)      │
          └──────────────────────────────────┘
```

**This is the most valuable step**, because user code needs far more than the platform itself. It needs no code change: set the provider to `slurm`.
Scripts, terminals and completion still run on the API host.

The new bottleneck is often the shared file system. Many small files, such as in `.venv` and `.git`, are slow over a network.

### Stage 3: separate database, standby

Move the database to its own server with backups and a replica. Add a second API server that takes over when the first fails:

```
nginx ─┬─► API 1   active
       └─► API 2   backup, receives traffic only if API 1 is down
```

This provides **availability**, not more capacity. Note that a standby process also polls for finished jobs. Start it only when it is needed, or
implement a leader first (see below).

### Stage 4: several active API processes

This needs code. Work in this order, since each step is useful alone:

1. **A leader for periodic work.** Only one process polls.
   ```sql
   SELECT pg_try_advisory_lock(4711);   -- true for exactly one connection
   ```
   The lock disappears when the connection ends, and another process takes over. Use one dedicated connection, not the pool.
2. **Reservation lock in the database** ([chapter 18](18-resource-grades-and-gpus.md)).
3. **Rate limits and settings** through Redis.
4. **Divide the live features by project.** All users of a project reach the same process:

```
                      hash(project id)
            ┌───────────────┼───────────────┐
            ▼               ▼               ▼
         API 1           API 2           API 3
       projects       projects        projects
       a, d, g        b, e, h         c, f, i
       documents, chat, terminals, runs, kernel list
```

This is **sharding**. Documents need no synchronisation between processes, because each has exactly one home. What you need:

- The project id must be visible to the load balancer, for example as `/collab/<project id>`. Today it is inside the socket messages.
- The browser needs one connection per project.
- When a process ends, its projects move. The saved Yjs history in `DATA_DIR/collab` and the browsers' copies make this possible without losing text.
- Between two homes, the old one must have stopped writing before the new one starts. A lock per project ensures this.

**Alternative for step 4:** divide by function instead. A separate *collaboration service* holds documents and chat, while the rest becomes stateless.
This is cleaner to operate, but a larger change.

### Stage 5: very large

Several independent installations, for example one per faculty, are often better than a single giant one. A failure affects fewer people, and nobody
needs to solve the hardest problems of distributed systems.

## Which problem do I have?

| Symptom | Measure | Likely cause | First step |
|---|---|---|---|
| Kernels die, "out of memory" | `free -h`, `dmesg` | Too many reservations | Shorter idle time, more memory, Slurm |
| Everything slow while jobs run | `top`, `LOCAL_LIMITS` | User code takes the CPU | `systemd` limits, Slurm |
| Typing appears late | Event loop delay | Something blocks the API | Find synchronous file operations |
| Lists slow | Slow query log, `EXPLAIN` | Missing index | Add the index |
| Git and file tree slow | `iostat`, `nfsstat` | Disk or network file system | Local SSD, fewer small files |
| Uploads end the API | Memory of the process | Uploads kept in memory | Write uploads to disk as a stream |

### The event loop

Node.js runs JavaScript in one thread. A calculation of 200 ms stops *every* user for 200 ms. Look for `…Sync` functions in request paths, large
`JSON.parse` calls and long loops. Measure:

```ts
import { monitorEventLoopDelay } from 'node:perf_hooks';

const delay = monitorEventLoopDelay();
delay.enable();
setInterval(() => console.log('p99 ms', delay.percentile(99) / 1e6), 10_000);
```

## Planning a load test

1. **Define the goal.** "60 students open the same assignment within 5 minutes and run the first cell."
2. **Prepare a copy** of the system, never the one in use.
3. **Simulate** with k6 or a Node script: log in, open sockets, type, start kernels.
4. **Increase slowly** and note where response times bend upwards.
5. **Name the bottleneck**, remove only that one, and repeat.

Kernels dominate. Use the formula from [chapter 15](15-notebooks.md): *users at the same time × memory per kernel server*.

## What not to do

- Do not start two API processes behind a normal load balancer. It *seems* to work until two people edit the same file.
- Do not introduce microservices to solve a missing index.
- Do not add caches before measuring. Each cache adds a way to show outdated data.
- Do not move to Kubernetes for its own sake. It distributes processes but does not solve the state in the table above.

## Exercises

1. Draw the state table for another application you know.
2. Implement the leader with an advisory lock. Prove that one of two processes polls, and that the second takes over when you stop the first.
3. Simulate 100 users who each open a socket and join a document. Record memory and event loop delay.
4. Write a design of one page for sharding by project. What happens to an open terminal when a process is restarted?
5. Find all `Sync` calls in `backend/src`. Which are in request paths, and which matter?

**Check yourself:** why is Slurm a better first step than a second API server? Why does an active/standby pair not increase capacity?
