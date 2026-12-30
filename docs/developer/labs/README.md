# Labs

[Handbook](../README.md)

Small programs that show one idea each. They do not need a running LabX and change nothing in it. Start them from the repository root.

| Lab | Shows | Chapter | Needs |
|---|---|---|---|
| [1. Shared cache](lab1-shared-cache.mjs) | 100 callers, one computation | [2](../02-backend-foundation.md) | Node.js |
| [2. Tokens](lab2-jwt.mjs) | Signing, checking and forging a login | [5](../05-accounts-and-login.md) | Node.js |
| [3. Safe paths](lab3-safe-paths.mjs) | Three path functions under attack | [7](../07-files.md) | Node.js |
| [4. Topics](lab4-topics.mjs) | Subscribing with permission; lost events | [9](../09-realtime-and-notifications.md) | Node.js |
| [5. CRDT](lab5-crdt.mjs) | Offline merging, undo, the doubled text | [10](../10-collaborative-editing.md) | `npm install` in `backend/` |
| [6. Job runner](lab6-job-runner.mjs) | A job outlives its creator | [14](../14-batch-jobs-and-slurm.md) | Python |
| [7. Kernel](lab7_kernel.py) | Messages of a Jupyter kernel | [15](../15-notebooks.md) | Python with ipykernel |
| [8. Reservation race](lab8-reservation-race.mjs) | Limits exceeded with, without and with two locks | [18](../18-resource-grades-and-gpus.md) | Node.js |
| [9. Completion worker](lab9-completion-worker.mjs) | Many questions to one process | [17](../17-code-completion.md) | Python with jedi |

```bash
node docs/developer/labs/lab1-shared-cache.mjs
```

Labs 6 and 9 look for LabX's Python in `data/python`, then for `python3` or `python`. Choose another with the variable `PYTHON`. Lab 7 is started with
such a Python directly:

```bash
data/python/bin/python docs/developer/labs/lab7_kernel.py               # Linux
data\python\Scripts\python.exe docs\developer\labs\lab7_kernel.py       # Windows
```

## Tasks

Predict the output before you run a lab. Then change it:

1. **Shared cache.** Store the value instead of the promise in `SharedCache`. How many computations are there now?
2. **Tokens.** Remove the `alg` check. Does the "alg none" attack succeed? Why not here, and in which libraries did it?
3. **Safe paths.** Remove `path.sep` from `inside`. Which attack works again? Then remove the link check.
4. **Topics.** Let the gateway keep the last event of each topic and send it to new subscribers. Which problem does this solve, and which remains?
5. **CRDT.** Remove `'remote'` from `sync`. Whose text does Ana's undo remove now? Then let both people insert at the same position.
6. **Job runner.** End the runner by hand while job 1 runs. What does the status file say afterwards? How could a reader notice?
7. **Kernel.** Run `import time; time.sleep(2); print("a")` and add times to the messages. Which one comes late?
8. **Reservation race.** Replace the lock with "insert first, then check, and delete if too many". Is it correct? Who may be refused without need?
9. **Completion worker.** Replace `read()` with `JSON.parse(chunk)`. When does it fail?
