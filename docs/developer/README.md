# LabX developer handbook

This handbook explains how LabX is built, one feature at a time. It serves two readers:

- **Developers** who need to understand a part of the code before changing it.
- **Teachers and students** who use LabX as a real example of a full-stack, real-time, multi-user system.

You should know basic TypeScript, Python and SQL. No experience with NestJS, Next.js, CRDTs, Slurm or Linux
namespaces is assumed: each chapter introduces what it needs.

## How each chapter is organised

Every feature chapter has the same sections, so you can jump to the part you need:

| Section | Question it answers |
|---|---|
| **What it does** | What does the user see? |
| **Concept** | Which idea from computer science or web engineering is behind it? |
| **Diagram** | Which parts exist, and who talks to whom? |
| **Where the code is** | Which files should I open? |
| **How it works** | What happens, step by step? |
| **Build it yourself** | In which order would I implement it from nothing? |
| **Design decisions** | Why this way, and what were the alternatives? |
| **Scaling up** | What breaks first when there are more users, and what do I change? |
| **Exercises** | What can I try in the real code? |

## Chapters

**Part 1. Foundations** (read these first)

1. [Architecture](01-architecture.md): processes, request paths, where data lives
2. [Backend foundation](02-backend-foundation.md): NestJS start-up, injection, errors, shared helpers
3. [Frontend foundation](03-frontend-foundation.md): Next.js, app state, data loading, themes, translations
4. [Database](04-database.md): entities, relations, PostgreSQL and MySQL

**Part 2. People and projects**

5. [Accounts and login](05-accounts-and-login.md): passwords, JWT cookies, the global guard
6. [Projects and permissions](06-projects-and-permissions.md): roles, invitations, forks, activity
7. [Files](07-files.md): safe paths, uploads, conflicts, quotas
8. [Git and pull requests](08-git-and-pull-requests.md): driving the git program, reviews, clean notebooks

**Part 3. Working together live**

9. [Real-time events and notifications](09-realtime-and-notifications.md): sockets, rooms, the event bus
10. [Collaborative editing](10-collaborative-editing.md): CRDTs with Yjs
11. [Project chat](11-project-chat.md): presence, typing, mentions

**Part 4. Running user code**

12. [The sandbox](12-sandbox.md): isolating untrusted code with bubblewrap
13. [Scripts and terminal](13-scripts-and-terminal.md): streamed processes and a browser shell
14. [Batch jobs and Slurm](14-batch-jobs-and-slurm.md): work that outlives the browser, and the cluster
15. [Notebooks](15-notebooks.md): kernels, the Jupyter protocol, a shared kernel
16. [Python environments and packages](16-python-environments-and-packages.md): venvs, the private registry
17. [Code completion](17-code-completion.md): a language service per project
18. [Resource grades and GPUs](18-resource-grades-and-gpus.md): fair limits and reservations

**Part 5. Community and administration**

19. [Community forum](19-community-forum.md): posts, votes, reputation, moderation
20. [Administration](20-administration.md): settings, monitoring, audit, dashboard

**Part 6. The whole system**

21. [Scaling LabX](21-scaling.md): from one server to many, in stages
22. [Testing, deployment and operations](22-testing-and-operations.md)
23. [Teaching guide](23-teaching-guide.md): course plan, labs, projects, assessment
24. [API reference](24-api-reference.md): every endpoint and who may call it

## Labs

[labs/](labs/README.md) contains small programs that each show one idea in isolation, such as two offline editors
merging, or two requests racing for the last CPU. They run without starting LabX.

## Reading paths

| You are… | Read |
|---|---|
| New to the project | 1 → 2 → 3 → 6, then the chapter for your task |
| Learning web development | [LEARN-NEXT-NEST.md](../LEARN-NEXT-NEST.md) first, then 1 to 9 |
| Interested in real-time systems | 1, 9, 10, 11, 15 |
| Interested in operating systems and security | 1, 5, 7, 12, 13, 14 |
| Running LabX for many users | 1, 14, 18, 21, 22, then [DEPLOY.md](../DEPLOY.md) |
| Teaching a course | 23 first |

## Related documents

- [DEVELOPER.md](../DEVELOPER.md): short reference with conventions, recipes and code style
- [LEARN-NEXT-NEST.md](../LEARN-NEXT-NEST.md): hands-on course for Next.js and NestJS
- [NOTEBOOK-GIT.md](../NOTEBOOK-GIT.md): line-by-line explanation of the notebook output filter
- [DEPLOY.md](../DEPLOY.md): installing and operating a server

To read the handbook as HTML, for example in class, run this from the repository root:

```bash
node scripts/md-to-html.mjs docs/developer --out build/handbook
```

## Glossary

| Term | Meaning here |
|---|---|
| **Access** | The result of a permission check: project, role, whether the user may execute code |
| **Awareness** | Short-lived shared state of an editor: names, cursors, the active cell |
| **bubblewrap** (`bwrap`) | Linux program that starts a process with a restricted view of the system |
| **cgroup** | Linux mechanism that limits the CPU and memory of a group of processes |
| **CRDT** | Data type whose copies can be edited separately and always merge to the same result |
| **Epoch** | Identity of a shared document's edit history |
| **Gateway** | NestJS class that handles socket connections (not the dev proxy `gateway.mjs`) |
| **Grade** | Basic, Standard or Advanced: how much CPU, memory, GPU and storage a user may use |
| **Hub** | py-node-hub, the private package registry LabX talks to |
| **Kernel** | The process that runs a notebook's code and keeps its variables |
| **Provider** | The implementation that starts processes: `local` or `slurm` |
| **Room** | A named group of sockets that receive the same messages |
| **Runner** | `job_runner.py`, the wrapper around every batch job |
| **Topic** | Name of an event stream, such as `job:<id>` |
| **venv** | A project's own Python environment in `.venv` |
| **Workspace** | A user's kernel server for one project (the UI says "kernel server") |
