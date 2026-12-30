# 9. Real-time events and notifications

[Handbook](README.md) · Previous: [Git and pull requests](08-git-and-pull-requests.md) · Next: [Collaborative editing](10-collaborative-editing.md)

## What it does

A job finishes and its page updates by itself. A script prints a line and it appears at once. Someone mentions you, and a
message pops up while the bell counts up. Nobody presses reload.

## Concept: publish and subscribe

With normal HTTP only the browser can start a conversation. A **WebSocket** stays open, so the server can speak first.
The question is then *who should receive what*. LabX answers with two ideas:

- A **topic** names a stream of events, such as `job:42`. Browsers subscribe to it.
- An **event bus** separates the sender from the receivers. The jobs service announces "job 42 finished" without knowing
  whether anyone is watching.

## Diagram

```
 JobsService      RunsService      NotificationsService
      │                │                    │
      │ topic job:42   │ topic run:ab       │ notification for user 7
      ▼                ▼                    ▼
┌──────────────────────────────────────────────────────┐
│ EventBus      in this process, or through Redis      │
└──────────────────────────┬───────────────────────────┘
                           ▼
┌──────────────────────────────────────────────────────┐
│ RealtimeGateway         room = topic                 │
│   room job:42   [socket a, socket b]                 │
│   room run:ab   [socket c]                           │
│   room user:7   [socket a, socket d]                 │
└───────┬──────────────────┬──────────────────┬────────┘
        ▼                  ▼                  ▼
    Browser A          Browser C          Browser D
```

There are three socket namespaces: `/` for this chapter, `/collab` for shared documents and chat, and `/terminal`.

## Where the code is

| File | Role |
|---|---|
| [common/events.ts](../../backend/src/common/events.ts) | `EventBus` |
| [core/realtime.gateway.ts](../../backend/src/core/realtime.gateway.ts) | Rooms and topic permissions |
| [core/core.services.ts](../../backend/src/core/core.services.ts) | `NotificationsService` |
| [lib/socket.ts](../../frontend/src/lib/socket.ts) | `subscribe()` in the browser |
| [lib/app-context.tsx](../../frontend/src/lib/app-context.tsx) | Bell counter and toasts |

## How it works

### Subscribing

```
Browser                         RealtimeGateway                 JobsService
  │ connect (cookie)                  │                              │
  ├──────────────────────────────────►│ who is this? join user:<id>  │
  │ subscribe "job:42"                │                              │
  ├──────────────────────────────────►│ authorizer for "job" ───────►│ may this user see job 42?
  │◄──────────── true ────────────────┤◄──────────── yes ────────────┤
  │                                   │ join room job:42             │
```

Each feature registers its own permission check, so the gateway knows nothing about jobs:

```ts
RealtimeGateway.registerTopic('job', async (userId, id) => { /* true if allowed */ });
```

| Topic | Sent by | Who may subscribe |
|---|---|---|
| `run:<id>` | Script output and exit | The person who started it |
| `job:<id>` | Status changes | The job's owner, and members of the project |
| `ws:<id>` | Kernel server started or stopped | People who may use that kernel server |

`ProjectsService.record` also emits `project:<id>` events, but no permission check is registered for that prefix, so
subscribing is refused. Registering one is the first exercise.

### A subtle bug that was avoided

Handlers are attached immediately in `handleConnection`, and each one waits for the login check *inside*. If the code waited for
the login first and attached handlers later, a browser that sends `subscribe` right after connecting would be ignored.
socket.io drops events that have no handler.

### Reconnecting

Rooms belong to one connection. After a network drop the server has forgotten them, so `subscribe()` repeats the request on
every `connect` event. Events sent while offline are lost. Components should therefore treat an event as a hint and **reload
the data**, as the job page does.

### Notifications: store first, then push

`notify()` saves a row and then sends the event. Someone who is offline finds the message later. `notifyMany` inserts up to
500 rows at a time, so an announcement to everyone needs only a few inserts.

`@name` mentions are found with a pattern that skips e-mail addresses. Chat mentions go only to project members, so private
project names do not leak.

## Build it yourself

1. An `EventBus` around Node's `EventEmitter`, with `emit` and `on`.
2. A gateway with `subscribe` and `unsubscribe`, and a map from prefix to permission check.
3. `subscribe()` in the browser, including the repeat after reconnecting.
4. A `notifications` table, `notify()`, a list endpoint and "mark as read".
5. Only then Redis, by changing nothing but the bus.

Using it in a component takes one line, because `subscribe` returns its own clean-up function:

```tsx
useEffect(() => subscribe('job:' + id, { job: () => reload() }), [id, reload]);
```

[Lab 4](labs/README.md) builds a topic bus with permission checks in one small file.

## Design decisions

| Option | When it fits |
|---|---|
| **WebSocket** (used here) | Both sides talk, low delay, many small messages |
| Server-Sent Events | Only the server talks. Simpler, plain HTTP |
| Polling | Rare changes, or as a fallback |

**Delivery is "at most once".** A lost event is not repeated. That is fine because the database holds the truth. For
something that must not get lost, store it first, as notifications do.

**Static authorizer map.** `registerTopic` is a static method, which avoids circular dependencies between the gateway and the
services, at the price of global state.

## Scaling up

```
              ┌────────► API 1 ────► its sockets
 Redis ───────┤
 pub/sub      └────────► API 2 ────► its sockets
```

- With `REDIS_URL` set, each event is published through Redis, and every process forwards it to its own sockets. This makes
  **notifications, job status and script output** work across processes.
- It does **not** cover shared documents, chat, or terminals. Those still need all users of a project on the same process.
- If browsers fall back to polling, nginx must keep sending them to the same process (`ip_hash` or a cookie).
- **Chatty topics.** A script printing 10,000 lines per second creates as many events. Collect output for 50 ms before
  sending.
- **Slow browsers.** socket.io buffers unsent messages in memory. Limit output, or drop old lines for slow receivers.
- **Many notifications.** Move broadcasts to a queue, and delete read notifications after some months.

## Exercises

1. Register a topic permission for `project` and show new activity live in the Activity tab.
2. Turn off the network in the browser's developer tools while a job finishes. What does the page show after reconnecting,
   and why?
3. Collect run output for 50 ms before emitting. Compare the number of messages for a loop with 10,000 prints.
4. Start two API processes with Redis on different ports, and check which features work between them.

**Check yourself:** why does the bus exist, when services could call the gateway directly? Why should the job page reload
instead of trusting the event's content?
