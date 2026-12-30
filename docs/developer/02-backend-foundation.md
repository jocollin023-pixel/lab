# 2. Backend foundation

[Handbook](README.md) · Previous: [Architecture](01-architecture.md) · Next: [Frontend foundation](03-frontend-foundation.md)

If NestJS is new to you, do lessons 1 to 8 of [LEARN-NEXT-NEST.md](../LEARN-NEXT-NEST.md) alongside this chapter.

## What it does

The backend turns HTTP requests and socket messages into permission checks, database changes, file operations
and processes. This chapter covers what every feature shares.

## Concept: layers and dependency injection

A request passes through layers, each with one responsibility. A class does not create the objects it needs; it
lists them in its constructor and NestJS supplies them. This is **dependency injection**.

```
HTTP request
     │
     ▼
┌─────────────────────┐
│ Express middleware  │  Jupyter proxy, cookies, JSON body
└──────────┬──────────┘
           ▼
┌─────────────────────┐
│ GlobalAuthGuard     │  who is this? may they use this route?   → 401 / 403
└──────────┬──────────┘
           ▼
┌─────────────────────┐
│ Controller method   │  read parameters, validate input         → 400
└──────────┬──────────┘
           ▼
┌─────────────────────┐
│ Service             │  project permission, business rules      → 403 / 404 / 409
└──────────┬──────────┘
           ▼
┌─────────────────────┐
│ Repository, disk,   │
│ process, event bus  │
└─────────────────────┘
```

## Where the code is

| File | Role |
|---|---|
| [main.ts](../../backend/src/main.ts) | Creates and starts the application |
| [app.module.ts](../../backend/src/app.module.ts) | Lists all controllers, services and entities |
| [config.ts](../../backend/src/config.ts) | Reads `backend/.env` once into a typed `config` object |
| [bootstrap.ts](../../backend/src/bootstrap.ts) | First start: creates the administrator and forum categories |
| [common/auth.ts](../../backend/src/common/auth.ts) | Guard, tokens and decorators |
| [common/util.ts](../../backend/src/common/util.ts) | Safe paths, encryption, rate limits, concurrency helpers |
| [common/ttl-cache.ts](../../backend/src/common/ttl-cache.ts) | Cache with expiry and a size limit |
| [common/events.ts](../../backend/src/common/events.ts) | Event bus |
| [core/core.services.ts](../../backend/src/core/core.services.ts) | Settings, audit log, notifications |

## How it works

### Start-up order

`main.ts` does things in a deliberate order:

1. `ensureDirs()` creates the data folders.
2. `NestFactory.create(AppModule)` builds every service and connects to the database. With `DB_SYNC=true` this also
   creates missing tables and columns.
3. The socket adapter is set up with two options that matter: `destroyUpgrade: false`, so socket.io leaves the Jupyter
   WebSockets on the same port alone, and a 16 MB message limit for large notebooks.
4. The **Jupyter proxy is mounted before the body parsers**. It must forward the raw request, and a parser would have
   consumed it.
5. Cookie and JSON parsers, the `/api` prefix and shutdown hooks are added.
6. `bootstrap()` creates the first administrator if there is none.
7. The server listens.

### Configuration

`config.ts` is the only file that reads environment variables. Everything else imports `config`. There are two kinds
of settings, and the difference matters:

| | `.env` | Admin settings |
|---|---|---|
| Decided by | The operator, before start | An administrator, in the UI |
| Examples | Database, secrets, paths, provider | Language, registration, grades |
| Takes effect | After a restart | At once |
| Stored in | A file | The `system_settings` table |

### Errors

Services **throw**; they do not return error codes. NestJS converts the exception into a status and a JSON body:

```ts
throw new BadRequestException('Title is required');   // → 400 { "message": "Title is required", … }
```

The frontend shows `message` to the user, so write messages for people. Use 404 rather than 403 when the user should
not even learn that something exists: a private project answers "Project not found" to strangers.

### Shared helpers worth knowing

Each of these solves a problem that appears in every server with many users.

**`TtlCache.getOrSet`: one computation for many callers.** Suppose ten requests need a user's storage total at the same
moment. The cache stores the *promise*, not the result, so the first caller starts the scan and the other nine wait for
it. A failed promise is removed, so an error is not cached. [Lab 1](labs/README.md) shows the effect.

**`mapLimit(items, n, fn)`: bounded parallelism.** Checking 200 jobs one by one is slow, and all at once would start 200
processes. Eight at a time is the compromise used for polling.

**`repeatEvery(ms, task, onError)`: polling that never overlaps.** If a round takes longer than the interval, the next one
is skipped instead of piling up.

**`rateLimit(key, limit, windowMs)`: fixed windows.** A counter per key that restarts after the window. It is simple and
cheap, but allows up to twice the limit across a window boundary.

**`safeJoin(root, path)`: no escaping the project folder.** Explained in [chapter 7](07-files.md).

### Keeping the event loop free

Node runs JavaScript on one thread. A handler that reads a large folder synchronously stops *every* user for that time.
New code should therefore use asynchronous file functions such as `walkFiles` and `dirSizeBytes`. Some older handlers still
use `readFileSync` or `readdirSync` on small, bounded inputs.

## Build it yourself

To add a feature, for example "project bookmarks":

1. **Entity.** Add a class to `entities/index.ts` and to `ALL_ENTITIES`.
2. **Service.** An `@Injectable()` class with the rules, receiving its repository through the constructor.
3. **Permission.** Start each operation with `projects.require(user, projectId, 'viewer')`, or a higher role.
4. **Controller.** Thin methods: read input, call the service, return the result.
5. **Register** both classes in `app.module.ts`.
6. **Events** if others should see changes live ([chapter 9](09-realtime-and-notifications.md)).
7. **Check** with `npm run typecheck`, `npm run lint` and `scripts/smoke-test.mjs`.

```ts
@Injectable()
export class BookmarksService {
  constructor(
    @InjectRepository(ProjectBookmark) private repo: Repository<ProjectBookmark>,
    private projects: ProjectsService,
  ) {}

  async list(user: AuthUser, projectId: string) {
    await this.projects.require(user, projectId, 'viewer');

    return this.repo.find({ where: { projectId }, order: { createdAt: 'DESC' }, take: 100 });
  }
}
```

Two habits are visible in those few lines: the permission check comes first, and the list has a maximum length.

## Design decisions

- **One module instead of one per feature.** Easy to follow for a small team. In a large team, feature modules would make
  the boundaries explicit.
- **Input checked by hand** (`String(body.name || '').trim()`) instead of DTO classes with a validation pipe. It needs no
  extra machinery, but nothing forces you to do it. In a larger team, DTOs are safer.
- **Rate limits and caches in memory.** Fast and simple with one process, but not shared between several.

## Scaling up

| When this grows | What limits it | What to change |
|---|---|---|
| Requests per second | One CPU core for JavaScript | Move live state out, then run several processes ([chapter 21](21-scaling.md)) |
| Slow synchronous file work | The event loop | Asynchronous functions, or worker threads for heavy work |
| Number of keys in caches | Memory | Already bounded by `maxEntries`; with several processes, use Redis |
| Background polling | Every process would poll | A single leader, or a job queue |

## Exercises

1. Add `GET /api/health/ready` that also runs `SELECT 1` on the database and returns 503 if it fails. Why should a load
   balancer use this instead of `/api/health`?
2. Write a handler that blocks for five seconds with a busy loop, and call another endpoint meanwhile. Then replace the
   loop with `await new Promise(r => setTimeout(r, 5000))` and compare.
3. Change `rateLimit` to a sliding window. What additional data must be stored per key?
4. Move one feature into its own Nest module. What must it export for others to use?

**Check yourself:** why is the Jupyter proxy mounted before the body parsers? Why does `getOrSet` store promises?
