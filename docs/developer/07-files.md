# 7. Files

[Handbook](README.md) · Previous: [Projects and permissions](06-projects-and-permissions.md) · Next: [Git and pull requests](08-git-and-pull-requests.md)

## What it does

Users browse a file tree, open and edit files, upload files and folders, rename, copy, delete, and download a file or the
whole project as an archive.

## Concept: untrusted paths

The browser sends a path such as `src/main.py`, and the server joins it to the project folder. If the server is careless,
`../../other-project/secret.txt` reads someone else's file. This attack is called **path traversal**.

Checking for `..` is not enough here, because users have a terminal. They can create a **symbolic link** inside the project that
points outside it: `ln -s /etc notes`. The path `notes/passwd` looks harmless.

## Diagram: `safeJoin(root, path)`

```
"notes/passwd"
      │
      ▼
 any ".." segment? ───────────yes──► 403
      │ no
      ▼
 full = resolve(root, path)
 inside root as text? ────────no───► 403
      │ yes
      ▼
 find the deepest part of the path that exists
 (the file itself may be new)
      │
      ▼
 follow symbolic links (realpath)
 broken link? ────────────────yes──► 403
      │ no
      ▼
 real location inside the real root? ──no──► 403
      │ yes
      ▼
   use full
```

## Where the code is

| File | Role |
|---|---|
| [projects/files.controller.ts](../../backend/src/projects/files.controller.ts) | All file endpoints |
| [common/util.ts](../../backend/src/common/util.ts) | `safeJoin`, `walkFiles`, `dirSizeBytes` |
| [components/project/FileTree.tsx](../../frontend/src/components/project/FileTree.tsx) | The tree |
| [components/project/CodeTab.tsx](../../frontend/src/components/project/CodeTab.tsx) | Tabs, editor, preview, run panel |

## How it works

**The tree loads one folder at a time.** `GET /files?path=src` returns only that folder. A project with 50,000 files in `.venv`
opens quickly, because nobody expanded `.venv`. "Quick open" uses a separate flat list of at most 5000 files, without `.git`,
`.venv` and caches.

**Opening a file** returns text up to 5 MB. A zero byte in the first 8000 bytes marks it as binary, and the UI offers a
download or an image preview.

**Two ways to save:**

| | Live document | Save button |
|---|---|---|
| Used for | Text and notebooks up to 4 MB | Larger text files, up to 5 MB |
| Mechanism | Yjs over `/collab` ([chapter 10](10-collaborative-editing.md)) | `PUT /files/content` |
| When two people edit | Changes merge | Conflict detection |

**Conflict detection** is **optimistic concurrency control**. The client sends the modification time it saw when loading
(`baseMtime`). If the file has changed since, the server refuses, and the user decides whether to reload or overwrite. Nobody
holds a lock while thinking.

**Showing files safely.** A user could upload an HTML page with a script. Shown from LabX's own address, that script could act as
the person viewing it. `raw` therefore serves HTML as plain text, adds `nosniff` so browsers do not guess the type, sets a
restrictive content security policy, and forces a download for unknown types.

**Quota.** Before writing, `checkQuota` compares the owner's total plus the new bytes with their grade's storage. The total is
cached for 30 seconds. After a successful check the new bytes are added to the cached value, so a burst of uploads
cannot all pass against the same old number.

**Archive.** The server starts `tar` and connects its output to the response. The archive is never complete in memory or on disk.

## Build it yourself

1. Write `safeJoin` and tests for it: `..`, absolute paths, backslashes, links to files and folders, a link that points
   nowhere, a file that does not exist yet.
2. `GET /files` for one folder, folders first.
3. `GET /files/content` with a size limit and binary detection.
4. `PUT /files/content` with `baseMtime`.
5. Create folder, rename, copy, delete. Refuse to delete the project root.
6. Upload with a size limit and a quota check *before* writing.
7. Raw download with safe headers.

[Lab 3](labs/README.md) lets you attack a naive join and the safe version side by side.

## Design decisions

- **Real files instead of database rows or object storage.** Python programs, git and the terminal need a normal file system.
- **`safeJoin` runs before the operation.** Between check and use, a program in the project could swap a folder for a link
  (*time-of-check to time-of-use*). This window is small, and the sandbox limits what user programs can reach, but the API itself
  runs outside the sandbox. Opening files relative to a directory handle without following links would close it.
- **Uploads are held in memory.** Multer keeps each file in RAM: up to 512 MB per file and 500 files per request. That is simple,
  but a few parallel large uploads can exhaust the server's memory. nginx additionally limits a request to 512 MB.

## Scaling up

| Growth | Limit | Change |
|---|---|---|
| Large uploads | API memory | Write uploads to a temporary file on the same disk, then rename. Add resumable uploads |
| Many files per user | Scanning for the storage total | Keep a running total, or use file system project quotas (XFS, ZFS) |
| Several servers | Local disk | A shared file system such as NFS or CephFS, mounted at the same path |
| Large result data | Project folder and backups | Object storage such as MinIO for datasets, mounted or downloaded on demand |
| Hard limits | The quota check does not see running programs | File system quotas, because a job writes without asking the API |

## Exercises

1. In a project terminal, create a link to `/etc` and try to open it in the UI. Which line stops you?
2. Open the same large file in two browsers and provoke the conflict message.
3. Change uploads to disk storage and measure the API's memory during a 400 MB upload before and after.
4. Implement a trash folder: deletion moves files to `.labx/trash`, and a daily task empties it. Which paths must the tree hide?

**Check yourself:** why must `safeJoin` look at the deepest *existing* part of the path? Why is an uploaded `.html` file served as
plain text?
