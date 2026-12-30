# 17. Code completion

[Handbook](README.md) · Previous: [Python environments and packages](16-python-environments-and-packages.md) · Next: [Resource grades and GPUs](18-resource-grades-and-gpus.md)

## What it does

Typing `numpy.arr` offers `array`, `array_equal` and so on, from the packages the project really uses. Inside `np.linspace(` a hint shows the
parameters, with the current one in bold.

## Concept: a language service

The browser cannot know what `numpy` contains. A **language service** is a process that understands a language and answers questions about code.
Editors such as VS Code use the same principle through the Language Server Protocol.

LabX uses **jedi**, a Python library that analyses code without running it. This is **static analysis**. It reads source files and follows
imports and assignments to work out what a name can be.

The second idea is a **long-lived worker**. Loading numpy's definitions takes seconds. Starting a new process for each keystroke would be
hopeless, so one process per project stays alive and remembers what it has loaded.

## Diagram

```
Browser                          API                                Worker (one per project)
CodeMirror                 CompletionService                        complete_server.py, sandbox
   │                              │                                          │
   │ "numpy.arr" + cursor         │                                          │
   │ POST /complete               │                                          │
   ├─────────────────────────────►│ role editor? worker running?             │
   │                              │── start, if necessary ──────────────────►│
   │                              │                                          │
   │                              │ {"id":7,"op":"complete","source":…}\n    │
   │                              ├─────────────────────────────────────────►│ jedi
   │                              │                                          │
   │                              │ {"id":7,"items":[{"name":"array"…}]}\n   │
   │                              │◄─────────────────────────────────────────┤
   │◄── items ────────────────────┤ find the waiting request by its id       │
```

## Where the code is

| File | Role |
|---|---|
| [lib/py-complete.ts](../../frontend/src/lib/py-complete.ts) | CodeMirror extension: suggestions and signature hint |
| [execution/execution.controller.ts](../../backend/src/execution/execution.controller.ts) | `complete`, `signature` |
| [compute/completion.service.ts](../../backend/src/compute/completion.service.ts) | Manages the workers |
| [assets/complete_server.py](../../backend/assets/complete_server.py) | The worker |

## How it works

### In the browser

The extension decides *whether* to ask: not in comments, not in strings unless requested with Ctrl+Space, not after `1.`. It sends the whole text
and the cursor position, since the file may not be saved yet.

A notebook cell depends on earlier cells. The extension therefore sends the code of the cells above as well, and moves the cursor position down by
that number of lines. Lines like `%matplotlib inline` or `!pip` are not Python, so they are replaced by empty lines, which keeps the line numbers right.

The result stays valid while the user types further letters of the same word (`validFor`). Only a new word causes a new request. If the server cannot
answer, the editor falls back to words from the current file.

### Between API and worker

Both sides exchange **one JSON object per line** over standard input and output. The `id` connects answer and question, so several requests can
be on their way at once. Reading a pipe can deliver half a line or three lines, so the API collects text in a buffer and splits at line breaks.
This detail is forgotten in almost every first attempt.

### Life of a worker

| Event | Reaction |
|---|---|
| First request in a project | Start |
| The project gets a `.venv` or another Python version | Replace, because other packages apply |
| 10 minutes without a request | Stop |
| Already 40 workers | Stop the one unused for longest |
| No answer in 20 s | Answer with nothing; the worker continues |
| Worker crashes | All waiting requests end with nothing; the next one starts a new worker |

### Two Pythons

The worker runs in the platform Python, which has jedi installed. It *analyses* the project's Python (`jedi.create_environment(target)`). So projects
do not need to install jedi.

### Signature hint

The editor searches backwards from the cursor for the open bracket, skipping closed pairs. After a pause of 150 ms it asks for the signature. A
sequence number discards answers that arrive after the cursor has moved on.

## Build it yourself

1. In a Python shell: `jedi.Script("import json\njson.").complete(2, 5)`.
2. A loop that reads a JSON line from standard input and prints a JSON line.
3. A Node class that starts it, assigns ids and keeps a map of waiting requests.
4. Timeouts, restart after a crash, stop when idle.
5. The endpoint with a permission check.
6. A CodeMirror completion source.
7. The code of earlier notebook cells.

You can talk to the worker directly:

```bash
echo '{"id":1,"source":"import json\njson.","line":2,"column":5}' | python backend/assets/complete_server.py .
```

## Design decisions

| Option | Benefit | Price |
|---|---|---|
| **jedi with a small protocol** | About 100 lines of Python; already present through ipykernel | Only completion and signatures |
| A full language server (Pyright, pylsp) | Errors, "go to definition", renaming | More memory; bridging a stateful protocol |
| Ask the running kernel | Knows the real objects | Needs a running kernel, busy while a cell runs |
| Everything in the browser | No server load | Does not know the installed packages |

**Safety.** jedi does not run the user's script. It may still import compiled modules to inspect them, so the worker runs in the sandbox like
user code.

## Scaling up

Each worker keeps loaded modules in memory, so the number of *active projects* counts, not the number of users.

| Growth | Change |
|---|---|
| More than 40 active projects | Raise `MAX_WORKERS` if memory allows; otherwise workers are replaced constantly and each first request is slow |
| Several API processes | Each would start its own worker for the same project. Send a project to the same process, or run a separate completion service |
| Very large files | The full text is sent every time (limit 1 MB). Read the text from the shared document in the API instead |
| Slow first request | Start the worker when a Python file is opened |

Measure before changing anything: log the time per request and the number of workers started per hour.

## Exercises

1. Remove the buffer that joins partial lines, and send a file of 200 KB. What happens?
2. Add an operation `goto` that returns the file and line of a definition. Offer it with Ctrl+click.
3. Start the worker as soon as a `.py` file is opened. How do you avoid starting 30 workers for someone who only clicks through files?
4. Connect Pyflakes in the same worker and underline unused imports.

**Check yourself:** why does each message carry an id? Why are magic lines replaced by empty lines instead of being removed?
