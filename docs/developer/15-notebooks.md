# 15. Notebooks

[Handbook](README.md) · Previous: [Batch jobs and Slurm](14-batch-jobs-and-slurm.md) · Next: [Python environments and packages](16-python-environments-and-packages.md)

## What it does

A notebook mixes text, code and results. Users run cells one at a time, and variables stay available between them. Plots, tables and
errors appear under the cell. Everyone in the project sees the same results and shares the same variables.

LabX has its own notebook editor. It does not embed JupyterLab. Only the part that executes code comes from Jupyter.

## Concept: a program that waits for questions

A script starts, runs and ends. A **kernel** is a process that starts and then *waits*. You send it code, it executes the code, sends back
results, and keeps its variables for the next request.

The Jupyter **messaging protocol** describes the conversation. For one executed cell:

```
Editor                                             Kernel
   │  execute_request {code: "print(1); 1/0"}         │
   ├─────────────────────────────────────────────────►│
   │                                 status: busy     │
   │◄─────────────────────────────────────────────────┤
   │              stream {name: stdout, text: "1\n"}  │
   │◄─────────────────────────────────────────────────┤
   │     error {ename: ZeroDivisionError, traceback}  │
   │◄─────────────────────────────────────────────────┤
   │        execute_reply {status: error, count: 1}   │
   │◄─────────────────────────────────────────────────┤
   │                                 status: idle     │
   │◄─────────────────────────────────────────────────┤
```

Each answer names the request it belongs to in `parent_header.msg_id`. Messages use separate channels: `shell` for requests, `iopub`
for results that everybody may see, `stdin` for `input()`.

## Diagram

```
┌──────────────────────────────────────────────┐
│ Browser                                      │
│  NotebookEditor ──► KernelClient             │
│   cells and outputs   protocol over WebSocket│
└──────┬──────────────────────┬────────────────┘
       │ /collab              │ /jupyter/<workspace id>/api/kernels/…/channels
┌──────▼──────────────────────▼────────────────┐
│ API                                          │
│  CollabGateway        Jupyter proxy          │
│  shared document      checks login and role, │
│                       adds the secret token  │
└──────────────────────────────┬───────────────┘
                               │ HTTP and WebSocket
┌──────────────────────────────▼───────────────┐
│ Kernel server (sandbox, here or Slurm node)  │
│  jupyter_server ──► kernel 1  analysis.ipynb │   one Python process each
│                 └─► kernel 2  report.ipynb   │
└──────────────────────────────────────────────┘
```

Two terms that are easily confused:

- A **workspace** (kernel server) is one `jupyter_server` process per user and project.
- A **kernel** is one Python process inside it, per notebook.

## Where the code is

| File | Role |
|---|---|
| [workspaces/workspaces.service.ts](../../backend/src/workspaces/workspaces.service.ts) | Starts, watches and stops kernel servers |
| [workspaces/jupyter.proxy.ts](../../backend/src/workspaces/jupyter.proxy.ts) | The authenticated proxy |
| [collab/notebook-kernels.ts](../../backend/src/collab/notebook-kernels.ts) | One shared kernel per notebook |
| [lib/kernel.ts](../../frontend/src/lib/kernel.ts) | Protocol client, about 330 lines |
| [lib/notebook.ts](../../frontend/src/lib/notebook.ts) | File format and combining outputs |
| [components/notebook/NotebookEditor.tsx](../../frontend/src/components/notebook/NotebookEditor.tsx) | The editor |
| [components/notebook/Outputs.tsx](../../frontend/src/components/notebook/Outputs.tsx) | Displays results |

## How it works

### Starting on the first run

1. The user presses Shift+Enter. `ensureKernel()` asks whether the notebook already has a kernel. If so, the editor joins it.
2. Otherwise `POST /workspaces` reserves resources and starts `jupyter_server` in the sandbox, with a random token and a free port.
3. The status is `starting` until the port answers. The API checks every 3 seconds.
4. `POST /notebook-kernel` creates the kernel. Requests for the same notebook are queued, so two people pressing Run together
   still get **one** kernel.
5. The browser opens a WebSocket through the proxy and sends the code.

### The proxy: why the browser never talks to Jupyter directly

- The kernel server listens only on `127.0.0.1` or on a compute node, not on the internet.
- The proxy checks the LabX login and whether the user may execute code, then adds the server's token itself. The token never reaches the
  browser.
- It removes the login cookie, because the kernel server runs user code that could read it.
- It refuses requests coming from other websites, since token access switches off Jupyter's own check for that.

### One kernel for everybody

The kernel belongs to the workspace of whoever started it, and uses *that person's* limits. Others connect to the same kernel. So `x = 5`
from Ana is visible to Ben, just like two people at one computer. Restarting affects everyone, and the UI says so.

### Who writes the outputs?

Everyone connected could receive the results. If all wrote them into the document, they would appear several times. The rule: **only the
browser that ran the cell writes its outputs** into the shared document. Others see them through `/collab`. Writing happens at most every
120 ms, so a fast loop does not flood the network. If that browser closes during a long cell, later output is not recorded.

### Combining output

`applyOutput()` is a pure function: old outputs plus one message gives new outputs. It joins consecutive `stream` messages, handles
`\r` so that progress bars stay on one line, replaces displays that have an id, and respects `clear_output`. Pure functions are easy to
test, and this one is a good place to start writing unit tests.

### Showing results safely

A kernel can send HTML, for example a pandas table. That HTML may contain scripts. LabX shows it in an `<iframe sandbox="allow-scripts">`
without `allow-same-origin`. Scripts can run there but cannot reach the page, the cookie or the API. SVG images are shown as `<img>`, where
scripts do not run.

### Clean-up

| Situation | What happens |
|---|---|
| A kernel is idle for an hour | `cull_idle_timeout` ends it |
| The server is idle for `WORKSPACE_IDLE_MINUTES` | It shuts itself down |
| The time limit of the grade is reached | The API stops it and notifies the user |
| The process dies | The next check notices it, and open notebooks are informed |

## Build it yourself

1. In Python, start a kernel with `jupyter_client`, send code and print all messages. [Lab 7](labs/README.md) does this.
2. Start `jupyter_server` by hand, and create a session with `curl`.
3. Write the browser client: connect, `execute`, dispatch by `parent_header.msg_id`. About 100 lines are enough for text output.
4. A plain editor: a list of cells, each with a text field and an output area.
5. Read and write the `.ipynb` format.
6. The proxy with login check and token.
7. Move cells into the shared document ([chapter 10](10-collaborative-editing.md)).
8. The shared kernel with a lock per notebook.
9. Comfort: keyboard shortcuts, moving cells, Markdown, completion.

## Design decisions

| Choice | Benefit | Price |
|---|---|---|
| Own editor instead of JupyterLab | Matches the platform, true co-editing, much smaller | Extensions and ipywidgets do not work |
| `jupyter_server` for execution | The kernel protocol is proven; other languages are possible | An extra process per user and project |
| One shared kernel | Common variables, one set of resources | People can disturb each other |
| Outputs in the shared document | Everybody sees them live; they are saved in the file | Large images make the document heavy |

## Scaling up

Kernels are the most expensive part of LabX, because an idle one still holds its memory. Estimate it before planning a server:

```
memory for kernels ≈ users working at the same time × memory reserved per kernel server
example: 60 students × 2 GB = 120 GB
```

| Growth | Change |
|---|---|
| Not enough memory | Shorter idle times, smaller default reservation, Slurm for more nodes |
| Slow start | Keep a few started servers ready, without a project |
| Many connections | The proxy is mainly input and output; run several API processes, all reading targets from the database |
| Large outputs | Limit the size per cell; store images as files |
| Jupyter at large scale | JupyterHub or Enterprise Gateway behind the same proxy interface |

## Exercises

1. Run `for i in range(5): print(i); time.sleep(1)` and watch the WebSocket messages in the browser's Network tab. Assign each to a
   message type.
2. Write unit tests for `applyOutput` with `\r`, `clear_output(wait=True)` and two streams.
3. Show how long each cell took. Which messages mark the beginning and end?
4. Limit the output of a cell to 1 MB, and show a notice.
5. Let the server record outputs, so that they are complete even when the browser closes. What does the server have to do in addition?

**Check yourself:** what is the difference between a workspace and a kernel? Why does the proxy remove the cookie? Why does only one browser
write the outputs?
