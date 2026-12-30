# 13. Scripts and terminal

[Handbook](README.md) · Previous: [The sandbox](12-sandbox.md) · Next: [Batch jobs and Slurm](14-batch-jobs-and-slurm.md)

## What it does

**Run** starts the open Python file, shows its output as it appears, and lets the user answer `input()`. The **terminal** tab is a
real shell in the project folder.

## Concept: processes, pipes and pseudo-terminals

Every process has three streams: standard input, output and error. When the API starts Python, these are **pipes**: simple byte
channels between two programs.

A shell needs more. Programs such as `vim`, `top` or the Python prompt ask "am I on a terminal, and how wide is it?". A pipe
answers no. A **pseudo-terminal** (PTY) is a pair of connected ends that behaves like a physical terminal: it has a size, turns
Ctrl+C into a signal, and lets programs move the cursor.

```
Script:      API  ═══ pipes ═══  python main.py              text in, text out

Terminal:    API  ─── PTY ─────  bash ── vim, top, python    size, Ctrl+C, colours, cursor
```

A second concept decides the design: **who owns the process?** Interactive runs and terminals belong to the conversation with the
browser and live in the API's memory. Work that must survive belongs in a batch job ([chapter 14](14-batch-jobs-and-slurm.md)).

## Diagram

```
SCRIPT
Browser                    API                              Sandbox
  │ flush (save now)        │                                  │
  │ POST /runs {path}       │                                  │
  ├────────────────────────►│ role? storage? fewer than 3?     │
  │◄── run id ──────────────┤── spawn ────────────────────────►│ python -u main.py
  │ subscribe run:<id>      │                                  │
  ├────────────────────────►│◄──────── stdout, stderr ─────────┤
  │◄── output, output … ────┤  (kept: the last 512 KB)         │
  │ POST /runs/<id>/stdin   │                                  │
  ├────────────────────────►│──────── stdin ──────────────────►│ input() returns
  │◄── exit {code} ─────────┤◄──────── exit ───────────────────┤

TERMINAL
Browser (xterm.js) ↔ socket.io /terminal ↔ node-pty ↔ bash in the sandbox
```

## Where the code is

| File | Role |
|---|---|
| [execution/runs.service.ts](../../backend/src/execution/runs.service.ts) | Script runs |
| [execution/terminal.gateway.ts](../../backend/src/execution/terminal.gateway.ts) | Terminal connections |
| [execution/execution.controller.ts](../../backend/src/execution/execution.controller.ts) | REST endpoints |
| [components/project/CodeTab.tsx](../../frontend/src/components/project/CodeTab.tsx) | Run panel |
| [components/Terminal.tsx](../../frontend/src/components/Terminal.tsx) | xterm.js |

## How it works

### Scripts

1. **Checks.** Execute permission, at most three running scripts per user, a `.py` file inside the project, storage not over the limit.
2. **Command.** The project's Python with `-u`, which turns off output buffering. Without it, a program that prints a line per second
   shows nothing for a long time, because Python collects output when it is not on a terminal.
3. **Start** through limits and sandbox, with the environment from `ComputeService.env()`.
4. **Output** goes to a memory buffer of 512 KB and, as events, to the topic `run:<id>`.
5. **A race is handled in the UI.** The script may print before the browser has subscribed. After subscribing, the UI also fetches
   a snapshot of the buffer, so no early lines are missing.
6. **End.** The exit code is sent, and the run is forgotten after 10 minutes. A timer stops runs that exceed the user's time limit.

**Stopping** ends the whole process *group*, not only Python, so that programs started by the script end too. For this the process
is started with `detached: true`, which makes it the leader of a new group. In the sandbox, a script also ends together with everything it left in the background.

### Terminal

1. On connection the server checks login, execute permission and whether a sandbox is available. Without one it sends `blocked`,
   unless the administrator allowed unprotected terminals.
2. It starts `bash` in a PTY. **node-pty** is an optional native module. Without it, Linux uses the standard program `script`, which
   also creates a PTY but cannot change its size later.
3. Keystrokes and output are copied in both directions. The browser does not interpret commands; `xterm.js` only draws.
4. Closing the tab ends the shell. `--die-with-parent` makes the sandbox end with it. Work in progress is lost, as with a
   disconnected SSH session.

Opening a terminal is written to the audit log.

## Build it yourself

1. An endpoint that starts `python -c "print(1)"` and returns all output at the end.
2. Stream it: send every chunk as an event.
3. Keep a limited buffer and add the snapshot endpoint.
4. Add stdin, stop, and a time limit.
5. Put sandbox and limits around it.
6. For the terminal: `node-pty` on the server and `xterm.js` in the browser. The core is two lines:

```ts
pty.onData((data) => socket.emit('output', data));
socket.on('input', (data) => pty.write(data));
```

## Design decisions

- **Interactive runs always execute on the API host**, even when the platform uses Slurm. Waiting in a queue would make them
  unusable. The consequence: they consume the API host's CPU and memory.
- **Runs are not counted by the reservation** described in [chapter 18](18-resource-grades-and-gpus.md). They are limited to three per user and
  each gets the user's per-process limits, but no GPU.
- **Not stored in the database.** A restart of the API loses the connection to running scripts. In the sandbox they end with it.
- **Output is decoded per chunk.** A character of several bytes that is split between two chunks appears broken. Node's
  `StringDecoder` would solve this.

## Scaling up

| Growth | Limit | Change |
|---|---|---|
| Many users running scripts | CPU and memory of the API host | Move runs to compute nodes, for example with `srun` in a partition for short jobs |
| Heavy output | One event per chunk | Combine output for 50 ms, and limit the rate |
| Several API processes | Runs and shells live in one process | Send a user to the same process each time, or run a small agent on each node that owns the processes |
| Lost terminals | Shell ends with the connection | `tmux` in the sandbox, attached again on reconnect |

A useful picture for large installations is **control plane and execution plane**: the API decides, and agents on compute nodes
execute. Slurm already plays this part for jobs and kernels.

## Exercises

1. Remove `-u` and run a script that prints once per second. Explain the result.
2. Print the letter `é` a million times. Look for broken characters, then fix them with `StringDecoder`.
3. Run a script that starts another process with `subprocess.Popen`, and press Stop. Are both gone? Check with `ps`.
4. In the terminal, compare `python -c "import sys; print(sys.stdout.isatty())"` with the same line run as a script.
5. Keep terminals alive for five minutes after a disconnect, and attach to them again.

**Check yourself:** what does a PTY offer that a pipe does not? Why does the UI fetch a snapshot after subscribing?
