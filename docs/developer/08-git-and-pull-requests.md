# 8. Git and pull requests

[Handbook](README.md) · Previous: [Files](07-files.md) · Next: [Real-time events and notifications](09-realtime-and-notifications.md)

## What it does

Every project is a git repository. In the Git tab users see changes, commit, browse history, create and merge branches,
connect remotes, and push or pull. They propose changes with pull requests, from a branch or from a fork, and others
comment, approve and merge. Notebook outputs are left out of commits.

## Concept: drive the real program

LabX does not implement git. It starts the `git` program and reads its output. The platform adds what git does not have:
permissions, pull requests, comments and notifications.

Git stores a **graph of commits**. A branch is only a name for one commit. A pull request is a question about two names:
*what does `head` have that `base` does not?*

```
main      A───B───C───────M         M = merge commit
               \         /
feature         D───E───F           diff:  main...feature  (three dots: from B, the common ancestor)
                                    log:   main..feature   (two dots: D, E, F)
```

## Diagram: a pull request from a fork

```
┌──────────────────────┐        fork = git clone         ┌──────────────────────┐
│ Original project     ├────────────────────────────────►│ Fork                 │
│ projects/<id A>      │                                 │ projects/<id B>      │
│                      │                                 │ user edits, commits  │
│ refs/heads/main      │     git fetch (read-only)       │ refs/heads/fix       │
│ refs/labx/pr/7  ◄────┼─────────────────────────────────┤                      │
└──────────┬───────────┘                                 └──────────────────────┘
           │
           ├── view:   git diff main...refs/labx/pr/7
           └── merge:  git merge --no-ff refs/labx/pr/7   (needs the admin role)
```

The fork's branch is copied into a private reference, `refs/labx/pr/<number>`. It does not appear in the branch list. It is
refreshed whenever someone opens the pull request, so new commits in the fork show up.

## Where the code is

| File | Role |
|---|---|
| [git/git.service.ts](../../backend/src/git/git.service.ts) | One method per git operation; `run()` starts the program |
| [git/git.controller.ts](../../backend/src/git/git.controller.ts) | Permissions, pull requests, import |
| [git/nbstrip.ts](../../backend/src/git/nbstrip.ts), [assets/nbstrip.py](../../backend/assets/nbstrip.py) | Removes notebook outputs from commits |
| [components/project/GitTab.tsx](../../frontend/src/components/project/GitTab.tsx), [PullsTab.tsx](../../frontend/src/components/project/PullsTab.tsx) | The UI |
| [components/DiffView.tsx](../../frontend/src/components/DiffView.tsx) | Renders a diff |

## How it works

### Starting git safely

`GitService.run()` protects against several problems at once:

- **Arguments as a list, never as a shell string.** A branch named `; rm -rf /` is then just a strange name.
- **Names are checked.** `assertBranch` and `assertRef` refuse names that start with `-`, because git would read them as options.
- **Git runs in the sandbox.** `.git/config` and hooks belong to the user and can make git start other programs. Inside the
  sandbox these see only the project.
- **No questions.** `GIT_TERMINAL_PROMPT=0` makes git fail instead of waiting for a password.
- **Limits.** Two minutes and 64 MB of output.

### Machine-readable output

Text for people changes between versions and languages. The service asks for stable formats: `status --porcelain=v1 -z`
separates entries with a zero byte, so file names may contain spaces. `log` uses the control characters `\x1f` and `\x1e` as
separators, because they do not occur in commit messages.

### Pull requests

1. **Open.** Check roles, branch names and, for a fork, that the source really is a fork of this project. The number is the
   last one plus one. Owner and admins are notified.
2. **View.** The diff and commit list are calculated each time. Nothing about the content is stored in the database.
3. **Review.** Comments have a kind: `comment`, `approve` or `request_changes`. Only editors and above can give a verdict.
   Verdicts are information; they do not block merging.
4. **Merge.** Requires `admin` and no uncommitted changes. The server checks out the target branch, merges with
   `--no-ff`, and switches back to the previous branch. On a conflict it runs `merge --abort`, so the project is unchanged.

### Remotes on the same server

A remote may be a folder on the server, which is how `upstream` works for forks. `localRemote` allows only project folders
and checks the user's role in that project: viewer to pull, editor to push. The sandbox then exposes exactly that folder.

### Notebooks without outputs

Outputs make commits large and diffs unreadable. A git **clean filter** removes them as git reads the file. The file on disk
keeps its outputs. [NOTEBOOK-GIT.md](../NOTEBOOK-GIT.md) explains this feature line by line.

## Build it yourself

1. `run(cwd, args)` with an argument list, timeout and error handling.
2. `init`, `status`, `add` + `commit`, `log`. Pass the author with `-c user.name=…`, per command.
3. `diff` as text, and a component that colours lines by their first character.
4. Branches, checkout and merge with abort on conflict.
5. A `pull_requests` table with two branch names, a status and a number.
6. View with `diff base...head`, then merge.
7. Forks: `clone`, `fetch` into a private reference, and the same view and merge code.

Try the central commands in an empty folder before writing any code:

```bash
git init -b main demo && cd demo
git commit --allow-empty -m A && git switch -c feature
echo hi > a.txt && git add . && git commit -m B
git log main..feature --oneline      # what the pull request contains
git diff main...feature              # its diff
git switch main && git merge --no-ff feature -m "Merge pull request #1"
git log --graph --oneline
```

## Design decisions

| Choice | Benefit | Price |
|---|---|---|
| git program | Complete, well tested behaviour | A process per command, slower than a library |
| One working folder shared by all members | Simple; editor, terminal and git show the same thing | Switching branches changes files for everyone |
| Diff calculated on demand | Never out of date | Large pull requests are recalculated for each view |
| Merge in the working folder | No extra copy | Needs a clean folder, and briefly switches branches |

The shared working folder is the largest difference from GitHub. LabX behaves more like colleagues at one computer than like
separate clones. People who need independence use a fork.

**Known gap:** two simultaneous git operations in one project are not queued. Git's own lock file makes the second one fail with
"index.lock exists". A lock per project in `GitService` would make it wait instead.

## Scaling up

| Growth | Limit | Change |
|---|---|---|
| Many viewers | Processes for status and diff | Cache by commit ids: the diff of two fixed commits never changes |
| Large repositories | Status scans all files | `core.fsmonitor`, `git maintenance` |
| Merging while people work | Shared working folder | Merge in a temporary `git worktree` or with `git merge-tree` |
| Several servers | Git on a network file system is slow | Keep repositories on local disks of a git service and route projects to it |
| External clones | Only the UI has access | Offer git over HTTPS with `git http-backend` and access tokens |

## Exercises

1. Create a conflict between two branches and merge the pull request. Check that the project is unchanged afterwards.
2. Implement a "squash and merge" button. Which git command replaces `merge --no-ff`?
3. Add a per-project lock around git commands with the promise-chain pattern from `ResourcesService.serialize`.
4. Require one approval before merging. Should an approval still count after new commits?
5. Rebuild the merge with a temporary worktree, so that uncommitted changes no longer matter.

**Check yourself:** what is the difference between `main..feature` and `main...feature`? Why does git itself run in the sandbox?
