# 10. Collaborative editing

[Handbook](README.md) · Previous: [Real-time events and notifications](09-realtime-and-notifications.md) · Next: [Project chat](11-project-chat.md)

## What it does

Everyone who has the same file or notebook open types into one document. Names and cursors are visible. Undo reverts only your
own changes. If the connection drops, you keep typing, and your edits merge when it returns. Files are saved automatically.
Changes made by git or in the terminal appear in open editors.

## Concept: conflict-free replicated data types

Suppose the text is `cat`. Ana inserts `s` at position 3, and at the same moment Ben inserts `the ` at position 0. If Ben's change
arrives first, Ana's "position 3" is now in the middle of a word. Positions are not stable.

A **CRDT** solves this by giving every character a permanent identity:

```
Text "cat"      c = (srv,1)    a = (srv,2)    t = (srv,3)

Ana:  insert "s"      after (srv,3)            id (ana,1)
Ben:  insert "the "   before (srv,1)           ids (ben,1) … (ben,4)

Order of arrival does not matter:

  Ana's copy   c a t s   →  the cats
  Ben's copy   the cat   →  the cats
```

"After the character `(srv,3)`" stays true whatever others do. Deleted characters leave a small marker, so that references to
them still work. The result: **every copy that has received the same changes shows the same text, in whatever order they
arrived.** No server has to decide who wins.

LabX uses the library **Yjs**. It offers `Y.Text`, `Y.Array` and `Y.Map`, which behave like normal types and record changes as
compact binary updates.

## Diagram

```
┌─────────────────────────┐                      ┌─────────────────────────┐
│ Browser A               │                      │ Browser B               │
│  CodeMirror ↔ Y.Text    │                      │  Y.Text ↔ CodeMirror    │
│       CollabDoc         │                      │       CollabDoc         │
└───────────┬─────────────┘                      └─────────────┬───────────┘
            │ update (binary)                                  ▲
            ▼                                                  │ update
┌──────────────────────────────────────────────────────────────┴───────────┐
│ CollabGateway  (API memory)                                              │
│   one Y.Doc per open file, plus awareness (names, cursors)               │
└──────┬──────────────────────────┬─────────────────────────────▲──────────┘
       │ 0.8 s after the          │ with every save             │ every 1.5 s:
       │ last change              ▼                             │ changed outside?
       ▼                  ┌──────────────────┐                  │
┌──────────────────┐      │ data/collab/     │                  │
│ main.py on disk  │      │ history + epoch  │                  │
└──────▲───────────┘      └──────────────────┘                  │
       ├────────────────────────────────────────────────────────┘
       └── git pull, terminal, running programs
```

## The shared document

```
meta     Y.Map     { kind: 'text' | 'notebook', metadata, nbformat_minor }
source   Y.Text    text files
cells    Y.Array   notebooks: one Y.Map per cell
                     id, cell_type, metadata, execution_count, outputs
                     source: Y.Text
```

A cell's `source` is a `Y.Text`, so two people can type in the same cell. `outputs` is a plain value: the last writer wins,
which is right because only the person running the cell writes it.

## Where the code is

| File | Role |
|---|---|
| [collab/collab.gateway.ts](../../backend/src/collab/collab.gateway.ts) | Join, relay, save, watch, restore |
| [collab/ydoc.ts](../../backend/src/collab/ydoc.ts) | File content to shared document and back |
| [lib/collab.ts](../../frontend/src/lib/collab.ts) | `CollabDoc`: the browser's copy |
| [lib/cm-collab.ts](../../frontend/src/lib/cm-collab.ts) | Editor settings that shared text needs |
| [components/CodeEditor.tsx](../../frontend/src/components/CodeEditor.tsx) | CodeMirror connected to `Y.Text` |

## How it works

### Joining

1. The browser sends `join` with the path and its **state vector**: "I have Ana's changes up to 41 and Ben's up to 7".
2. The server checks the role, loads the document if nobody has it open, and answers with *only the missing changes* and its
   own state vector.
3. The browser applies them and sends back what the server is missing.

The first visit and a reconnect after an hour offline use exactly the same exchange. That is the elegance of state vectors.

### Editing

A keystroke changes `Y.Text`, Yjs emits an update of a few bytes, the browser sends it, and the server applies and relays it to
everyone else in the room. Updates from read-only members are dropped **on the server**; a read-only editor in the browser is
only a convenience.

### Presence

Cursors and names are not part of the document. They live in **awareness**: a small state per person, overwritten and forgotten.
The server replaces the `user` field with the real account, so nobody can appear under another name.

### Saving

A timer restarts on every change and writes the file 0.8 s after the last one (*debouncing*). The content goes to a temporary file
that is then renamed. Renaming is atomic, so a program reading `main.py` never sees half a file. Before running a script, the
browser sends `flush` and waits, so that Python runs what is on the screen.

### Changes from outside

Every 1.5 s the server compares the modification time of open files. If git or a program changed one, `applyExternal` finds
the common beginning and end of old and new text and replaces only the middle. Cursors elsewhere stay where they are.

### The hardest part: history must be continuous

Imagine this without protection:

```
1. Browser has the document "hello", built from characters (srv,1)…(srv,5)
2. The server restarts, reads the file and creates NEW characters (new,1)…(new,5)
3. The browser reconnects. Both sides merge what the other lacks.
4. Result: "hellohello"
```

To the CRDT these are ten different characters. Both sides are correct and the text is doubled. LabX has two defences:

- **Saved history.** Every save also stores the Yjs state in `data/collab/`. After a restart the server continues with the
  *same* characters.
- **Epoch.** Each history has a random id. If the saved state was lost, the epoch differs, and the browser discards its copy
  and takes the server's instead of merging.

[Lab 5](labs/README.md) reproduces the doubled text in a few lines.

### Windows line endings

CodeMirror counts `\r\n` as one character and `Y.Text` as two. In a file with Windows line endings, every edit after the first
line would land in the wrong place. `sharedTextExtensions` makes the editor split only on `\n`.

## Build it yourself

1. Two `Y.Doc` objects in one script. Exchange updates and see them converge.
2. A socket server that keeps one `Y.Doc` per name and relays updates.
3. A browser editor with `y-codemirror.next`.
4. Join with state vectors, so reconnecting works.
5. Load from and save to disk, debounced and atomic.
6. Roles: drop updates from viewers.
7. Awareness for cursors.
8. External changes.
9. Persistent history and epochs. Test this by restarting the server while two browsers are open.
10. Notebooks: an array of cells instead of one text.

The core of step 2 is short:

```ts
doc.on('update', (update, origin) => {
  room.except(origin).emit('update', { key, update });   // origin = the sender's socket id
  scheduleSave();
});
socket.on('update', ({ update }) => {
  if (canWrite) Y.applyUpdate(doc, update, socket.id);
});
```

## Design decisions

| Approach | Idea | Why not here |
|---|---|---|
| Locking | One person edits at a time | Not collaboration |
| Last write wins | Whole file, newest version | Loses work |
| Operational transformation (Google Docs) | The server rewrites positions | Needs a central order; offline work is hard |
| **CRDT** | Identities instead of positions | Chosen: offline work, simple relay server, mature library |

**The price of CRDTs:** memory for identities and deletion markers, and results that are *consistent* but not always *meaningful*.
If two people rewrite the same line, both versions appear side by side.

**Limits in the code:** files up to 4 MB, UTF-8 text only. A document is unloaded 30 s after the last person leaves. Saved
histories that were not used for 30 days are deleted when the API starts.

**Unloaded files with the wrong number of cells:** if an outside change adds or removes notebook cells, `applyExternal` replaces
all cells instead of merging them. This is simple, but cursors are lost.

## Scaling up

One process holds each open document. Two people on different processes would edit separate copies and overwrite each other's
file. There are two ways to grow.

**A. Send each project to one process** (*sharding*). nginx chooses the process by project id. This needs the project id in the
socket address, and a rule for what happens when a process fails.

**B. Share documents between processes.** Publish every update through Redis, and choose one process per document to write the file.
Because updates may arrive in any order, a CRDT makes this safe.

| Growth | Limit | Change |
|---|---|---|
| Large notebooks | Images inside `outputs` are resent on every change | Store outputs as files and share only references |
| Many open documents | Memory; synchronous writes in `persist` | Asynchronous writes, more processes |
| Many people in one document | Each cursor movement goes to everyone | Send awareness at most every 100 ms |
| Long-lived documents | History keeps growing | Start a new history at a quiet moment, with a new epoch |

## Exercises

1. Open one file in two browsers, go offline in one, edit both, and reconnect. Predict the result first.
2. Delete `data/collab/` while the API is stopped and an editor is open. Restart. What happens, and what does the console say?
3. Add a `Y.Map` called `todo` to text documents and show a shared task list beside the editor.
4. Improve `applyExternal` so that adding one notebook cell keeps the other cells. Cells have ids.
5. Measure the size of `encodeStateAsUpdate` after typing 1000 characters, then after deleting them again.

**Check yourself:** why does "insert at position 3" not work for simultaneous edits? What is an epoch for? Why are cursors not
stored in the document?
