# 14. Batch jobs and Slurm

[Handbook](README.md) · Previous: [Scripts and terminal](13-scripts-and-terminal.md) · Next: [Notebooks](15-notebooks.md)

## What it does

A user submits a script or a shell command with CPU, memory, GPU and time limits. The job runs in the background. The user can
close the browser, watch the log, cancel or repeat the job, and gets a notification when it ends. The same form works on one server and on
a cluster.

## Concept 1: work that outlives its creator

If a job were a normal child process, a restart of the API would lose it. Two ideas make jobs independent:

- **Detached processes.** The job does not end with its parent.
- **A status file as the source of truth.** A small wrapper, the **runner**, starts the user's program and records what happened in
  `status.json`. The API only *reads* it. Whoever starts later can still find out the result.

## Concept 2: one interface, several implementations

The rest of LabX knows only this interface:

```ts
interface ComputeProvider {
  submitJob(spec): Promise<{ externalId }>;
  jobState(externalId, jobDir): Promise<JobState>;
  cancelJob(externalId, jobDir): Promise<void>;
  startWorkspace(spec) …  workspaceState(…) …  stopWorkspace(…)
  nodes() …  partitions() …
}
```

`LocalProvider` starts a process on this machine. `SlurmProvider` writes a script and hands it to **Slurm**, the program that
distributes work on many scientific clusters. A Kubernetes version would be a third class, and no other file would change much.

## Diagram

```
           POST /jobs
               │
        ┌──────▼───────┐    reserve CPU, memory, GPU, one request at a time
        │ JobsService  ├──► row in "jobs", status = queued
        └──────┬───────┘
               │ submitJob(spec)
      ┌────────┴──────────────────────┐
      ▼                               ▼
┌───────────────┐            ┌─────────────────┐
│ LocalProvider │            │  SlurmProvider  │
│ detached      │            │  job.sbatch     │
│ process       │            │  → sbatch       │
└──────┬────────┘            └────────┬────────┘
       │                              │ Slurm waits for a free node
       ▼                              ▼
┌──────────────────────────────────────────────┐
│ sandbox → job_runner.py → user's program     │
│ writes: status.json  stdout.log  stderr.log  │     DATA_DIR/jobs/<id>/
└──────────────────────┬───────────────────────┘
                       │ read every 4 s
               ┌───────▼────────┐
               │ JobsService    ├──► row updated ──► event job:<id> ──► browser
               │ poll()         └──► notification when finished
               └────────────────┘
```

## The life of a job

```
          ┌────────┐      ┌─────────┐   exit 0    ┌───────────┐
submit ──►│ queued ├─────►│ running ├────────────►│ completed │
          └───┬────┘      └─┬──┬──┬─┘             └───────────┘
              │             │  │  │   exit ≠ 0    ┌───────────┐
              │             │  │  └──────────────►│ failed    │
              │             │  │      time over   ├───────────┤
              │             │  └─────────────────►│ timeout   │
              │   cancel    │ cancel              ├───────────┤
              └─────────────┴────────────────────►│ cancelled │
                                                  └───────────┘
```

A job never leaves one of the four states on the right. Such an explicit **state machine** makes questions like "can I cancel this?" easy.

## Where the code is

| File | Role |
|---|---|
| [jobs/jobs.service.ts](../../backend/src/jobs/jobs.service.ts) | Submit, poll, cancel, logs, outputs |
| [assets/job_runner.py](../../backend/assets/job_runner.py) | The wrapper; standard library only |
| [compute/provider.ts](../../backend/src/compute/provider.ts) | The interface |
| [compute/local.provider.ts](../../backend/src/compute/local.provider.ts), [compute/slurm.provider.ts](../../backend/src/compute/slurm.provider.ts) | The implementations |
| [components/project/JobsTab.tsx](../../frontend/src/components/project/JobsTab.tsx), [app/jobs/[id]/page.tsx](../../frontend/src/app/jobs/[id]/page.tsx) | The UI |

## How it works

### Submitting

1. Check execute permission, then the number of active jobs.
2. Inside a lock, check that CPU, memory and GPUs are free in the user's grade, and save the row. The row *is* the
   reservation ([chapter 18](18-resource-grades-and-gpus.md)).
3. Build the command: `python script.py args` as a list, or `bash -lc "<command>"`.
4. Call the provider. If that fails, mark the job as failed, which also frees the reservation.

### The runner

`job_runner.py` writes `status.json` with state `running`, starts the program with output going to log files, waits for it with a time
limit, and writes the final state. On a cancel signal it first asks the program to end (SIGTERM), waits three seconds, then forces it
(SIGKILL).

The status is written to a temporary file and renamed, so a reader never sees half a file.

### Polling

Every 4 seconds the API asks about all active jobs, eight at a time. When a status changes, it updates the row, sends an event and, at
the end, a notification. If the process is gone but no final status was written, the job is marked as failed.

### Live logs

The browser asks for `GET /jobs/:id/logs?offset=12345` and receives only what is new. A 2 GB log therefore costs nothing extra. Without
an offset it receives the last 256 KB.

### Outputs

"Files created by this job" are project files whose modification time lies within the job's run time. This is a guess: a file edited by a
colleague at the same time also appears.

### On Slurm

The provider writes a script like this (shortened):

```bash
#!/bin/bash
#SBATCH --job-name=labx-1a2b3c4d
#SBATCH --cpus-per-task=2
#SBATCH --mem=4096M
#SBATCH --time=1:00:00
#SBATCH --gres=gpu:1
#SBATCH --export=NONE              # never copy the API's secrets into the job
export LABX_PROJECT_ID='…'
if command -v bwrap … ; then       # check the sandbox on this node
  exec bwrap … -- python job_runner.py --dir … -- python train.py
else
  echo "bubblewrap is not installed …" >&2; exit 98
fi
```

`squeue` reports waiting and running jobs, `sacct` finished ones. The runner's file is more precise about exit codes, so it is
preferred once the job has ended. `DATA_DIR` must be mounted **at the same path** on all nodes, because script and logs are files.

## Build it yourself

1. Write the runner in Python and test it alone from a shell: normal end, error, time limit, cancel, missing program.
2. A `jobs` table with the state machine.
3. `submitJob` for the local machine with `detached: true` and `child.unref()`.
4. A polling loop that reads `status.json`.
5. Logs with an offset.
6. Cancel and repeat.
7. Extract the interface, *then* write the second provider. Interfaces designed around a single implementation usually need changes.

[Lab 6](labs/README.md) runs the real runner without the platform and shows that a job survives its parent.

You can test the Slurm version without a cluster: put small fake `sbatch` and `squeue` scripts at the front of `PATH`.

## Design decisions

| Choice | Benefit | Price |
|---|---|---|
| Polling instead of callbacks | Works after restarts and with any scheduler; no network path from node to API | Up to 4 s delay |
| Files for state | No connection needed; easy to inspect by hand | Needs a shared file system on a cluster |
| No own queue on the local provider | Simple | A job is refused when resources are used up, instead of waiting |
| Commands as lists for Python | No shell injection | Users who want pipes choose "shell" |

`forceLocal` is used for environment jobs such as `pip install`. They run on the API host even with Slurm, because that host
manages the project's `.venv`.

**Seeing is not managing.** In a public project everybody may see the jobs, but only the submitter and the project's admins may cancel or delete
them. Both go through one check, `canManage` in [jobs.service.ts](../../backend/src/jobs/jobs.service.ts). An earlier version only checked on
deletion whether the user could *see* the job, so any logged-in user could delete finished jobs of public projects. This is a typical mistake: a
check existed, but it answered the wrong question.

**Cancelled means stopped.** `cancel` waits until the process has ended before it marks the job as cancelled, because that also gives its CPU,
memory and GPUs to others. If the process cannot be stopped, the user gets an error and the job stays active. Why this is not trivial in the
sandbox is explained in [chapter 12](12-sandbox.md).

## Scaling up

```
Stage 1   one server                LocalProvider
Stage 2   a real queue              Slurm on the same machine, or a small cluster
Stage 3   more compute nodes        add nodes; the API host stays the same
Stage 4   different kinds of work   partitions: short, long, gpu
```

| Growth | Limit | Change |
|---|---|---|
| Hundreds of active jobs | Two Slurm commands per job and round | One `squeue` call for all jobs, then compare |
| Several API processes | Each would poll and notify | One leader with a database lock, or a separate worker process |
| Fair sharing | All jobs belong to the account `labx` | Slurm accounts and quality of service per group |
| Heavy file access | Shared file system | Copy data to the node's local disk and back |
| Many old jobs | Logs fill the disk | Delete job folders after a set time |
| Workflows | Jobs are independent | Dependencies: Slurm supports `--dependency=afterok:<id>` |

## Exercises

1. Restart the API while a job runs. Follow how the state is recovered.
2. Write a `FakeProvider` that finishes every job after three seconds, and use it for tests.
3. Change `SlurmProvider` to ask for all jobs with a single `squeue` call. How must the interface change?
4. Add "start after job X". What happens if X fails or is deleted?
5. Make `canManage` return `true` in a development copy. Which smoke test checks fail?
6. Improve the outputs list: record the project's files before the job starts, and compare at the end.

**Check yourself:** why does the runner write to a temporary file first? What would happen on Slurm if `DATA_DIR` had different paths on
the nodes?
