# 11. Project chat

[Handbook](README.md) · Previous: [Collaborative editing](10-collaborative-editing.md) · Next: [The sandbox](12-sandbox.md)

## What it does

Members of a project talk next to their code. The panel shows who is online and who is typing. Messages mention people with `@name`,
carry the file the author had open, and can be deleted. A badge counts unread messages.

Chat is a good first real-time feature to study. It is small, and it still contains durable data, short-lived data and
permissions.

## Concept: durable and ephemeral state

| | Stored in | Lost on restart? | Examples |
|---|---|---|---|
| **Durable** | Database | No | Messages |
| **Ephemeral** | API memory | Yes, and it rebuilds itself | Online list, "Ana is typing…" |

Storing "typing" in a database would be wasteful. Keeping messages only in memory would lose them. Decide this for every piece
of state before writing code.

## Diagram

```
Ana's browser                    API (/collab)                       Ben's browser
    │ chat:join {projectId}           │                                    │
    ├────────────────────────────────►│ member? join room chat:<id>        │
    │◄── last 50 messages, online ────┤──── chat:presence ────────────────►│
    │                                 │                                    │
    │ chat:typing   (every 2 s max)   │                                    │
    ├────────────────────────────────►│──── chat:typing ──────────────────►│  shown for 4 s
    │                                 │                                    │
    │ chat:send {body, file}          │                                    │
    ├────────────────────────────────►│ length, flood limit, member?       │
    │                                 ├──► database                        │
    │◄──────── {message} ─────────────┤──── chat:message ─────────────────►│
    │                                 ├──► @mentions → notifications       │
    │                                 │                                    │
    │ GET /projects/:id/chat?before=  │                                    │
    ├────────────────────────────────►│ older messages, 50 at a time       │
```

## Where the code is

| File | Role |
|---|---|
| [collab/chat.ts](../../backend/src/collab/chat.ts) | Rules, storage, mentions, history |
| [collab/collab.gateway.ts](../../backend/src/collab/collab.gateway.ts) | Events, rooms, online list |
| [lib/chat.ts](../../frontend/src/lib/chat.ts) | `ProjectChat` class and `useProjectChat` hook |
| [components/project/ChatPanel.tsx](../../frontend/src/components/project/ChatPanel.tsx) | The panel |

## How it works

**Permission.** Only members and platform admins may read or write. A visitor of a *public* project sees the code but not the chat,
because conversations are more private than files.

**Sending.** The server trims the text, refuses more than 4000 characters or more than 10 messages in 10 seconds, saves the row,
and sends it to the room. The sender gets the saved message as an acknowledgement. The browser ignores a message id it already has,
since the message may arrive both ways.

**Online list.** The server counts open connections per user. Two tabs count as one person, and closing one tab does not make them
disappear. The list is sent again when it changes.

**Typing.** The browser sends at most one signal every 2 seconds. Receivers hide it after 4 seconds. There is no "stopped typing"
message, so a lost message or a crashed browser cannot leave someone typing forever. Expiry is more robust than explicit
clean-up.

**History** uses a cursor: "50 messages before this time". New messages arriving meanwhile do not shift the pages.

**Deleting** empties the text and sets a flag. The place in the conversation stays visible. Authors delete their own messages;
project admins can delete any.

**Unread count** is kept per browser in `localStorage`. This costs the server nothing, but your phone and laptop count
separately.

## Build it yourself

1. A `chat_messages` table with an index on `(projectId, createdAt)`.
2. `requireChat`, `send`, `history`, `remove` in a service. Test them without sockets.
3. Socket events that call the service and send to a room.
4. A client class that holds the messages, with a `subscribe` method for React.
5. Presence with a counter per user.
6. Typing with expiry.
7. Mentions through `NotificationsService`.

A service that knows nothing about sockets can be tested and reused, for example by a future chat bot.

## Design decisions

- **Shares the `/collab` connection** with the editors. One socket per browser instead of two.
- **Client as a class, not a hook full of state.** The logic can be tested without React.
- **The order comes from the database time.** Two messages in the same moment have no defined order. The cursor uses `createdAt`
  alone, so messages with exactly the same time as a page border could be skipped. A cursor of `(createdAt, id)` would be exact.

## Scaling up

| Growth | Limit | Change |
|---|---|---|
| Several API processes | Rooms and online list are per process | Send chat events over the event bus; keep presence in Redis with an expiry time |
| Many messages | One table | The index keeps recent pages fast. Archive or partition by month |
| Search in chat | None today | A full-text index on `body`, limited to projects the user belongs to |
| Unread on all devices | `localStorage` | A table `(userId, projectId, lastReadAt)` |
| Large groups | Each typing signal goes to everyone | Send it less often, or not at all in large rooms |

The chat is the easiest of the live features to spread over several processes, because messages do not depend on each other.
It makes a good project before attempting the same with shared documents.

## Exercises

1. Add emoji reactions. What is durable, and which unique constraint do you need?
2. Store the last read time on the server and show the same unread count on two devices.
3. Implement editing. The `editedAt` column already exists. Who may edit, and for how long?
4. Send messages through `EventBus`, so that two API processes connected by Redis share one chat.
5. Fix the cursor so that messages with an equal time are not skipped.

**Check yourself:** why is there no "stopped typing" event? Why can a visitor read a public project's code but not its chat?
