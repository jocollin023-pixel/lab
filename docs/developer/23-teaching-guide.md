# 23. Teaching guide

[Handbook](README.md) · Previous: [Testing, deployment and operations](22-testing-and-operations.md) · Next: [API reference](24-api-reference.md)

LabX suits teaching because it is real. It has users, permissions, live features, dangerous code and limits, and it is small enough to be understood in
one semester. It also has known weaknesses. They are described openly, because finding and fixing them teaches more than flawless examples.

## Who is it for?

| Audience | Emphasis | Chapters |
|---|---|---|
| Web development, bachelor | Request to database and back | 1–7, 9, 19 |
| Distributed and real-time systems | State, order, races | 9–11, 14, 15, 18, 21 |
| Operating systems and security | Processes, isolation, trust | 5, 7, 12, 13, 14, 18 |
| Software engineering project | Changing existing code | 1–4, 22, and a project |

**Required:** basic programming, some SQL, the command line. For web beginners, plan two extra weeks with [LEARN-NEXT-NEST.md](../LEARN-NEXT-NEST.md).

## A course of 14 weeks

One lecture and one lab session per week.

| Week | Topic | Read | In the lab |
|---|---|---|---|
| 1 | The whole system | 1 | Install; follow one click through all layers |
| 2 | Backend | 2 | Lab 1; add an endpoint |
| 3 | Frontend | 3 | Add a small page with data |
| 4 | Database | 4 | Add a column and show it |
| 5 | Login and permissions | 5, 6 | Lab 2; test every role |
| 6 | Files and git | 7, 8 | Lab 3; build a merge conflict |
| 7 | Events | 9, 11 | Lab 4; choose the project |
| 8 | Collaborative editing | 10 | Lab 5; offline editing with two browsers |
| 9 | Processes and isolation | 12, 13 | Escape tests on Linux |
| 10 | Jobs and clusters | 14 | Lab 6; a job survives a restart |
| 11 | Notebooks | 15, 16, 17 | Labs 7 and 9; read WebSocket messages |
| 12 | Limits and races | 18 | Lab 8 |
| 13 | Scaling and operations | 20, 21, 22 | Load test, or a restored backup |
| 14 | Presentations | – | Demonstrate the projects |

**A short version of one day:** chapters 1, 9, 10 and 12 with labs 4, 5 and 8.

## How to teach one chapter

A session of 90 minutes:

| Minutes | Activity |
|---|---|
| 10 | **Show the feature** in the browser. "What must happen for this to work?" |
| 15 | **Collect ideas** before showing the solution. Draw boxes on the board |
| 15 | **Concept and diagram** from the chapter; compare with the ideas |
| 25 | **Lab or code reading** in pairs: follow one request through the files |
| 15 | **Break something**: remove a lock, a check, a buffer. What happens? |
| 10 | **"Check yourself"** questions |

"Break something" works especially well:

| Chapter | Change | Students see |
|---|---|---|
| 2 | Store the value instead of the promise in the cache | Many identical queries |
| 10 | Delete the saved history *and* disable the epoch check | Doubled text |
| 13 | Remove `-u` | Output only at the end |
| 17 | Remove the line buffer | Errors with long answers |
| 18 | Skip `serialize` | Limits exceeded |

Do this on development copies only, never on the server the course works with.

## Setting up the classroom

| Option | Suitable for | Note |
|---|---|---|
| Each student installs LabX | Development weeks | On Windows and macOS there is **no sandbox** |
| One Linux virtual machine per group | Weeks 9 and 10 | Needed for bubblewrap |
| One shared server | Using LabX as a tool | Only with `SANDBOX=bwrap` and `LOCAL_LIMITS=systemd` |

For HTML pages to hand out:

```bash
node scripts/md-to-html.mjs docs/developer --out build/handbook
```

## Rules for security exercises

- Attack only your own installation or one provided for the exercise.
- Use invented data and passwords.
- Report a weakness you discover to the person responsible before telling others.
- Agree on this in writing before week 5.

## Projects

For two to four students over five to six weeks.

**Basic**

1. Emoji reactions in the chat, stored and live.
2. Unread chat messages on the server instead of in the browser.
3. Moderator role in the forum.
4. Unit tests for ten pure functions, with automatic runs.

**Intermediate**

5. Dependencies between jobs, with a simple graphical view.
6. "Go to definition" in the editor.
7. Server-wide limits and a waiting queue for the local provider.
8. Metrics for Prometheus and a dashboard.
9. Live discussions in the forum.

**Advanced**

10. Chat over several API processes with Redis, including the online list.
11. A leader for polling and a reservation lock in the database, with a test that ends processes.
12. A third compute provider for containers.
13. Recording notebook outputs on the server.
14. Assignments: hand out a project, collect it at a deadline, test automatically.

Each project submits: a one-page design *before* coding, a pull request in small commits, tests, a new or changed chapter in the style of this handbook,
and a demonstration of ten minutes.

## Assessment

| Part | Share | Criteria |
|---|---|---|
| Labs and exercises | 30 % | Works, and the student can explain it |
| Code reading | 20 % | Describe orally the path of an unknown request |
| Project | 40 % | See below |
| Review of another group | 10 % | Specific and respectful, with at least one real finding |

**Project criteria**

| | Sufficient | Good | Excellent |
|---|---|---|---|
| Function | Main case works | Errors handled | Simultaneous use considered |
| Security | Login checked | Roles checked on the server | Threats described and tested |
| Design | Works | Fits the structure | Alternatives compared, limits named |
| Tests | By hand, described | Automatic for the core | Cover failures and races |
| Explanation | What | How | Why, and when it would no longer fit |

**AI tools** can write much of this code. So assess understanding: let students explain a line, predict a change, or find a deliberately built-in mistake in
conversation.

## Common misunderstandings

| Students think | Better |
|---|---|
| "The button is hidden, so it is safe" | The API can be called directly. Only the server's check counts |
| "`await` prevents races" | During `await`, other requests continue. See lab 8 |
| "WebSocket messages always arrive" | Not while disconnected. Store first, then announce |
| "The sandbox limits memory" | It limits what is *visible*. cgroups limit use |
| "A CRDT finds the correct result" | It finds the *same* result everywhere. The meaning may still be wrong |
| "More servers make it faster" | Only at the bottleneck, and only if the state allows it |
| "JWTs are encrypted" | They are signed. Everyone can read them. See lab 2 |

## Exam questions

1. A user opens a notebook and runs a cell. List all processes involved, and what each one does.
2. Two people edit the same line offline. What does each see after reconnecting? Why can the result look strange and still be correct?
3. The API restarts. What happens to a job, a script, a terminal, an open document and a chat message?
4. Why does LabX refuse a request for 2 CPUs when 3 of 4 are in use, even though the server is idle?
5. You are to serve ten times as many users. Name the first three things you would measure, and explain the order.
6. Find the mistake: `if (!full.startsWith(root)) throw …` for `root = "/data/projects/A"`.

**Answers in brief:** (1) browser, nginx, API, Jupyter server, kernel, plus database and possibly Slurm; (2) the same text with both versions, because
identities, not meaning, decide the order; (3) job continues, script is lost, terminal ends, document is restored from the saved history and the browsers,
message is in the database; (4) admission control works with reservations, not measured use; (5) memory of kernels, CPU by user code, delay of the event loop
and database; the most expensive resource comes first; (6) `/data/projects/A-secret` also begins that way; compare with a separator at the end and
follow links.
