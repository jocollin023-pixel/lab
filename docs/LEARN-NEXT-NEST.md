# Learning Next.js and NestJS with LabX

A step-by-step course that uses this repository as the textbook. Each lesson explains one idea, shows where
LabX uses it, and ends with an exercise you do in the real code. Across the lessons you build one small feature
end to end: **project bookmarks** (a user saves links on a project; other members see them appear live).

You should know some TypeScript and React basics (components, props, `useState`). Everything else is
introduced here.

Contents:

- [Lesson 0. Run LabX and find your way around](#lesson-0-run-labx-and-find-your-way-around)
- **Part 1: NestJS (the API in `backend/`)**
  - [Lesson 1. How a Nest app starts](#lesson-1-how-a-nest-app-starts)
  - [Lesson 2. Controllers and routes](#lesson-2-controllers-and-routes)
  - [Lesson 3. Providers and dependency injection](#lesson-3-providers-and-dependency-injection)
  - [Lesson 4. The database with TypeORM](#lesson-4-the-database-with-typeorm)
  - [Lesson 5. Authentication: guards, decorators, metadata](#lesson-5-authentication-guards-decorators-metadata)
  - [Lesson 6. Permissions and errors](#lesson-6-permissions-and-errors)
  - [Lesson 7. Real time: WebSocket gateways and the event bus](#lesson-7-real-time-websocket-gateways-and-the-event-bus)
  - [Lesson 8. Background work and lifecycle hooks](#lesson-8-background-work-and-lifecycle-hooks)
- **Part 2: Next.js (the UI in `frontend/`)**
  - [Lesson 9. The app router: files are routes](#lesson-9-the-app-router-files-are-routes)
  - [Lesson 10. Layouts, client components and context](#lesson-10-layouts-client-components-and-context)
  - [Lesson 11. Talking to the API](#lesson-11-talking-to-the-api)
  - [Lesson 12. Pages with parameters and navigation](#lesson-12-pages-with-parameters-and-navigation)
  - [Lesson 13. Reusable components and styling](#lesson-13-reusable-components-and-styling)
  - [Lesson 14. Live updates in the browser](#lesson-14-live-updates-in-the-browser)
  - [Lesson 15. Translations, building and running in production](#lesson-15-translations-building-and-running-in-production)
- [Where LabX differs from the textbooks](#where-labx-differs-from-the-textbooks)
- [What to learn next](#what-to-learn-next)

---

## Lesson 0. Run LabX and find your way around

**Goal:** have the app running locally and know which folder does what.

1. Follow [DEVELOPER.md §3](DEVELOPER.md#3-local-development-setup): database, Python environment, then in
   three terminals `npm run dev` in `backend/`, `npm run dev` in `frontend/`, and `node scripts/gateway.mjs`.
2. Open http://localhost:3000 and log in as `admin` / `admin12345`.
3. Open http://127.0.0.1:4000/api/health in the browser. That JSON comes straight from the NestJS API.

How a request travels:

```
browser ──► gateway :3000 ──► /api/*        ──► NestJS API :4000 (backend/)  ──► PostgreSQL
                         └──► everything else ──► Next.js     :3001 (frontend/)
```

| Folder | What it is |
|---|---|
| `backend/src/` | The NestJS API. One folder per area: `projects/`, `jobs/`, `forum/`, `users/` … |
| `backend/src/entities/index.ts` | Every database table, as TypeScript classes |
| `frontend/src/app/` | Next.js pages. The folder path is the URL |
| `frontend/src/components/` | Reusable React components |
| `frontend/src/lib/` | Client helpers: API calls, app state, translations, sockets |

**Exercise.** In the browser's developer tools (Network tab), open the Projects page and find the request to
`/api/projects`. Then find the method that answered it: search the backend for `@Controller('projects')` and
look for the `@Get()` method in that class. You have just followed one request from the UI to the code.

---

# Part 1: NestJS

NestJS organises a Node.js server into **controllers** (receive HTTP requests), **providers/services**
(business logic, injected where needed) and **modules** (which wire them together). It leans on TypeScript
**decorators**, the `@Something()` annotations.

## Lesson 1. How a Nest app starts

**Read:** [backend/src/main.ts](../backend/src/main.ts), then the top of
[backend/src/app.module.ts](../backend/src/app.module.ts).

- `NestFactory.create(AppModule)` builds the application from the root module.
- `app.setGlobalPrefix('api')` is why every route starts with `/api`.
- `app.use(cookieParser())` and `useBodyParser(...)` are ordinary Express middleware: Nest runs on Express.
- `app.listen(config.port, config.host)` starts the HTTP server. Settings come from
  [config.ts](../backend/src/config.ts), which reads `backend/.env`.

In `app.module.ts`, `@Module({ imports, controllers, providers })` lists:

- `imports`: other modules, here `TypeOrmModule.forRoot(...)` (the database connection) and
  `TypeOrmModule.forFeature(ALL_ENTITIES)` (makes a repository available for each table);
- `controllers`: classes that handle routes;
- `providers`: services Nest creates once and injects wherever they are asked for.

`HealthController`, at the top of the file, is the smallest complete controller in the project.

**Exercise.** Add a route `GET /api/health/version` to `HealthController` that returns
`{ version: '0.1.0' }`. Rebuild (`npm run dev` rebuilds on save) and open it in the browser.

<details><summary>Solution</summary>

```ts
@Public()
@Get('version')
version() {
  return { version: '0.1.0' };
}
```

Nest turns the returned object into JSON. `@Public()` is explained in Lesson 5. Without it you would get
`401 Login required`.
</details>

## Lesson 2. Controllers and routes

**Read:** [backend/src/resources/resources.controller.ts](../backend/src/resources/resources.controller.ts), a
short controller with every common decorator.

| Decorator | Meaning |
|---|---|
| `@Controller('me')` | Prefix for every route in the class: `/api/me/...` |
| `@Get('resources')`, `@Post(...)`, `@Put(...)`, `@Delete(...)` | HTTP method and path |
| `@Param('id')` | A path part: `grade-requests/:id` → `id` |
| `@Query('status')` | `?status=pending` |
| `@Body()` | The parsed JSON body |
| `@HttpCode(200)` | Nest answers `POST` with 201 by default; this changes it |
| `@CurrentUser()` | LabX's own decorator: the logged-in user (Lesson 5) |

A method's return value, or the value of the Promise it returns, is sent as JSON.

**Exercise.** Create `backend/src/bookmarks/bookmarks.controller.ts`:

```ts
import { Controller, Get, Param } from '@nestjs/common';

@Controller('projects/:projectId/bookmarks')
export class BookmarksController {
  @Get()
  list(@Param('projectId') projectId: string) {
    return [{ id: 'demo', projectId, title: 'LabX docs', url: 'https://example.org' }];
  }
}
```

Add `BookmarksController` to `controllers: [...]` in `app.module.ts`. Log in, then open
`/api/projects/<any project id>/bookmarks`.

## Lesson 3. Providers and dependency injection

Controllers should stay thin: read the request, call a service, return the result. The logic lives in
services marked `@Injectable()`. A class asks for what it needs in its **constructor**, and Nest passes it in:

```ts
@Controller('me')
export class MyResourcesController {
  constructor(private svc: ResourcesService) {}   // Nest creates ResourcesService once and passes it here
```

**Read:** [backend/src/resources/resources.service.ts](../backend/src/resources/resources.service.ts). Look at
its constructor. It receives database repositories (`@InjectRepository(...)`) and other services
(`SettingsService`, `ProjectsService`, `NotificationsService`). None of them is created with `new`.

Why it matters:

- one shared instance (a *singleton*) per service, so caches and state live in one place;
- services can be replaced in tests by fakes with the same shape;
- dependencies are visible in one place: the constructor.

**Exercise.** Create `backend/src/bookmarks/bookmarks.service.ts` with an `@Injectable()` class
`BookmarksService` holding an in-memory array, with `list(projectId)` and `add(projectId, title, url)` methods.
Register it in `providers: [...]`. Inject it into `BookmarksController` through the constructor, and add a
`@Post()` route that calls `add` with `@Body()`. Test it with the browser console:

```js
await fetch('/api/projects/<id>/bookmarks', { method: 'POST', headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ title: 'Docs', url: 'https://example.org' }) }).then((r) => r.json())
```

Restart the API: the bookmarks are gone. That is why the next lesson adds a database.

## Lesson 4. The database with TypeORM

**Read:** the top of [backend/src/entities/index.ts](../backend/src/entities/index.ts), then `ProjectStar`, a
three-column table, and `ChatMessage`, which has relations and an index.

```ts
@Entity('project_stars')               // table name
@Unique(['projectId', 'userId'])       // one star per user and project
export class ProjectStar {
  @PrimaryGeneratedColumn('uuid') id: string;
  @Column('uuid') projectId: string;
  @Column('uuid') userId: string;
}
```

- `@Column({ length: 200 })`, `@Column({ type: 'text', default: '' })`, `@CreateDateColumn()` describe columns.
- `@ManyToOne(() => User) @JoinColumn({ name: 'userId' }) user: User` lets you load the related row with
  `relations: ['user']`.
- `@Index(['projectId', 'createdAt'])` speeds up queries that filter and sort on those columns.
- With `DB_SYNC=true` (development), TypeORM creates and changes the tables from these classes when the API starts.

A **repository** reads and writes one table:

```ts
constructor(@InjectRepository(ProjectStar) private stars: Repository<ProjectStar>) {}

await this.stars.find({ where: { projectId }, order: { id: 'ASC' }, take: 50 });
await this.stars.findOne({ where: { projectId, userId } });
await this.stars.save(this.stars.create({ projectId, userId }));
await this.stars.delete({ projectId, userId });
await this.stars.count({ where: { projectId } });
```

For anything more complex, `createQueryBuilder` builds SQL step by step. The `explore` method in
[projects.controller.ts](../backend/src/projects/projects.controller.ts) uses it for search and sorting.

**Exercise.** Add a `ProjectBookmark` entity with `id`, `projectId` (indexed), `userId`, `title`
(`length: 200`), `url` (`length: 2000`) and `createdAt`. Add it to `ALL_ENTITIES`, at the bottom of the file. Change
`BookmarksService` to inject `Repository<ProjectBookmark>` and use `find` and `save`. Restart the API, add a
bookmark, restart again: it is still there. Look at the new table with
`psql labx -c 'select * from project_bookmarks'`.

## Lesson 5. Authentication: guards, decorators, metadata

**Read:** [backend/src/common/auth.ts](../backend/src/common/auth.ts) from top to bottom. It is short and is
the heart of LabX's security.

1. **Login** (`@Post('login')` in [users.controller.ts](../backend/src/users/users.controller.ts)) checks the
   password with bcrypt, then puts a signed JWT in an HTTP-only cookie (`setAuthCookie`).
2. **A guard** runs before every route. `GlobalAuthGuard.canActivate`:
   - reads the cookie and resolves the user (`AuthService.resolve`, cached for 15 s);
   - stores the user in `req.user`;
   - throws `401` if there is no user and the route is not public;
   - throws `403` if the route needs a role the user lacks.
   It is registered for the whole app in `app.module.ts` with `{ provide: APP_GUARD, useClass: GlobalAuthGuard }`.
3. **Metadata decorators** mark routes:
   `export const Public = () => SetMetadata(IS_PUBLIC, true);`. The guard reads these marks with `Reflector`.
   `@Roles('admin')` works the same way. See it on `AdminGradesController`.
4. **A parameter decorator**, `createParamDecorator`, makes `@CurrentUser()` return `req.user`.

**Exercise.**

- Remove `@Public()` from your `/health/version` route, log out, and open it: `401`. Put it back.
- Make `BookmarksController.add` save `userId: currentUser.id` using `@CurrentUser() currentUser: AuthUser`.
- Add `@Roles('admin')` to a test route and call it as a normal user: `403`.

## Lesson 6. Permissions and errors

Logging in is not enough. A user may only see projects they are allowed to see.
[projects.service.ts](../backend/src/projects/projects.service.ts) has the rule in one place:

```ts
const access = await this.projects.require(currentUser, projectId, 'viewer'); // or 'editor', 'admin', 'owner'
```

`require` loads the project and the user's role, and throws `NotFoundException` (404) or
`ForbiddenException` (403) when the role is too low. Look at how `FilesController` calls it at the start of
every route. **Errors are thrown, not returned.** Nest turns `BadRequestException('…')`,
`NotFoundException`, `ForbiddenException` and others into the matching status code and a JSON
`{ message }`. The frontend shows that message (Lesson 11).

**Exercise.** In `BookmarksController`, inject `ProjectsService` and call
`require(currentUser, projectId, 'viewer')` before listing, and `'editor'` before adding. Validate the input:
throw `BadRequestException('Title is required')` when the title is empty, and reject URLs that do not start
with `http://` or `https://`. Test as a project viewer and as a stranger.

## Lesson 7. Real time: WebSocket gateways and the event bus

HTTP is request and answer. For live updates (notifications, job output, collaborative editing), Nest has
**gateways**: classes that handle socket.io connections.

**Read:** [backend/src/core/realtime.gateway.ts](../backend/src/core/realtime.gateway.ts) and
[backend/src/common/events.ts](../backend/src/common/events.ts).

- `@WebSocketGateway()` creates a socket.io endpoint. `handleConnection` runs for each new browser connection.
- Clients send `subscribe` with a **topic** such as `job:<id>`. The gateway checks access with an *authorizer*
  registered for that prefix (`RealtimeGateway.registerTopic('job', …)` in `jobs.service.ts`) and puts the
  socket in a *room* named after the topic.
- Services never talk to sockets directly. They `emit` on the **EventBus**:
  `this.bus.emit('topic', { topic: 'job:' + id, event: 'job', data })`. The gateway forwards the event to
  the room. With Redis configured, the bus also delivers it to other API processes.

**Exercise.** In `BookmarksService`, inject `EventBus`. After saving a bookmark, emit
`{ topic: 'bookmarks:' + projectId, event: 'bookmark', data: saved }`. In the service's constructor or
`onModuleInit`, register an authorizer for `bookmarks` that allows project viewers:

```ts
RealtimeGateway.registerTopic('bookmarks', async (userId, projectId) =>
  !!userId && !!(await this.projects.access({ id: userId, username: '', role: 'user' }, projectId).catch(() => null))?.role);
```

You will connect the browser to it in Lesson 14.

## Lesson 8. Background work and lifecycle hooks

Some work is not triggered by a request: checking whether jobs finished, stopping idle notebook servers.

**Read:** `onModuleInit` in [jobs.service.ts](../backend/src/jobs/jobs.service.ts) and
`repeatEvery` in [common/util.ts](../backend/src/common/util.ts).

- `implements OnModuleInit` makes Nest call `onModuleInit()` once, after everything is injected. It is the place
  to start timers.
- `repeatEvery(ms, task, onError)` runs a task periodically. It never overlaps itself, and it does not keep
  the process alive when Nest shuts down.
- `OnModuleDestroy` (see `EventBus`) is the opposite hook, for closing connections.

**Exercise.** Add `onModuleInit` to `BookmarksService` that deletes bookmarks older than one year every hour,
using `repeatEvery` and `this.repo.delete({ createdAt: LessThan(cutoff) })` (`LessThan` comes from
`typeorm`).

**Checkpoint.** You have now built a complete API feature:

- an entity;
- a service with dependency injection;
- a controller with routes, authentication, permissions and validation;
- real-time events;
- a background task.

Compare your files with `forum/forum.controller.ts` and `collab/chat.ts`, which do the same things at a larger
scale.

---

# Part 2: Next.js

Next.js is a React framework. LabX uses its **app router** (`src/app/`): folders define URLs, special files
(`page.tsx`, `layout.tsx`) define what is shown, and `next build` produces an optimised production app.

## Lesson 9. The app router: files are routes

**Look at:** the `frontend/src/app/` folder.

| File | URL |
|---|---|
| `app/page.tsx` | `/` (the dashboard) |
| `app/jobs/page.tsx` | `/jobs` |
| `app/jobs/[id]/page.tsx` | `/jobs/123`. `[id]` is a **dynamic segment** |
| `app/packages/[repo]/[name]/page.tsx` | `/packages/pypi/numpy` |
| `app/layout.tsx` | wraps **every** page |

A `page.tsx` file `export default`s a React component. That is the whole contract.

**Exercise.** Create `frontend/src/app/hello/page.tsx`:

```tsx
export default function HelloPage() {
  return <div className="page"><h1>Hello from Next.js</h1></div>;
}
```

Open http://localhost:3000/hello. Then create `app/hello/[name]/page.tsx`, which receives
`{ params }: { params: { name: string } }` as props, and show `Hello, {params.name}` at `/hello/ana`.

## Lesson 10. Layouts, client components and context

**Read:** [app/layout.tsx](../frontend/src/app/layout.tsx), then the start of
[lib/app-context.tsx](../frontend/src/lib/app-context.tsx).

- `RootLayout` renders `<html>`, `<body>`, and wraps every page in `<AppProvider>` and `<Shell>`. The Shell is
  the sidebar and top bar, in [components/Shell.tsx](../frontend/src/components/Shell.tsx).
- `export const metadata` sets the page `<title>` and icon. It is a **server component** feature.
- **Server vs client components.** Files are server components by default: rendered on the server, with no
  `useState` or browser APIs. A file that starts with `'use client'` becomes a client component, rendered in
  the browser with hooks and events. Almost every LabX page is `'use client'`, because it needs the logged-in
  user, sockets and interactivity.
- **Context** shares state with every component without passing props. `AppProvider` loads the current user
  and the platform settings once. Any component calls `const { user, t, theme } = useApp();`.

**Exercise.** Make your hello page greet the logged-in user. Add `'use client'` at the top, call
`useApp()`, and show `user?.username`. What happens without `'use client'`? Read the error message; it
explains the rule.

## Lesson 11. Talking to the API

**Read:** [lib/api.ts](../frontend/src/lib/api.ts), [lib/use-api.ts](../frontend/src/lib/use-api.ts) and
`useAction` at the bottom of [lib/app-context.tsx](../frontend/src/lib/app-context.tsx).
[app/invitations/page.tsx](../frontend/src/app/invitations/page.tsx) uses all three in 50 lines.

- `api.get('/invitations')` calls `fetch('/api/invitations')` with the login cookie. It throws an `ApiError`
  carrying the server's `message` when the status is not 2xx (remember Lesson 6).
- **Reading data:** `const { data, reload, error } = useApi('/invitations', { fallback: [] })`.
  - `data` is `null` while loading;
  - it reloads when the URL changes;
  - `{ poll: 5000 }` refreshes it, but only while the tab is visible.
- **Changing data:** `const act = useAction();`, then `await act(() => api.post(...), t('Saved'))`. On
  success it shows a toast and returns the answer. On error it shows the error and returns `undefined`.
- How does `/api` reach the backend in development? Look at `rewrites()` in
  [next.config.mjs](../frontend/next.config.mjs).

**Exercise.** Create `frontend/src/app/projects/[id]/bookmarks/page.tsx`, a client component:

1. `const { id } = useParams<{ id: string }>();` (from `next/navigation`);
2. `const { data: bookmarks, reload } = useApi<any[]>(\`/projects/${id}/bookmarks\`, { fallback: [] });`
3. show `<LoadingPage />` while `bookmarks` is `null`, then a list of links;
4. a small form (title and URL inputs) whose button runs
   `act(() => api.post(\`/projects/${id}/bookmarks\`, form), 'Bookmark added')`, then `reload()`.

Try adding a bookmark with an empty title: the toast shows the message your controller threw.

## Lesson 12. Pages with parameters and navigation

**Read:** [app/jobs/[id]/page.tsx](../frontend/src/app/jobs/[id]/page.tsx) and the tab handling at the top of
[app/projects/[id]/page.tsx](../frontend/src/app/projects/[id]/page.tsx).

- `useParams()` gives the dynamic segments; `useSearchParams()` the `?query` part (`?tab=git`).
- `useRouter()` navigates from code: `router.push('/projects/' + id)`. The invitations page does this after
  accepting.
- `<Link href="/jobs">` from `next/link` makes in-app links. They change the page without a full reload.
- The project page keeps the current tab in the URL, so a link or a refresh opens the same tab.

**Exercise.** On your bookmarks page, add `<Link href={\`/projects/${id}\`}>← Back to project</Link>`. Read
`?sort=title` with `useSearchParams()` and sort the list when it is set. Add two links that switch between
`?sort=title` and no sort.

## Lesson 13. Reusable components and styling

**Read:** [components/ui.tsx](../frontend/src/components/ui.tsx), the project's small component kit, and skim
[app/globals.css](../frontend/src/app/globals.css).

- `Card`, `Alert`, `Modal`, `Empty`, `Pager`, `Tabs`, `Avatar`, `StatusBadge`, `LoadingPage` and others are
  plain function components that take props. Compose them instead of repeating markup.
- Styling is one global stylesheet with CSS variables (`var(--border)`, `var(--accent)`). Dark and light themes
  switch by changing `data-theme` on `<html>`, so any component that uses the variables gets both themes for free.
- Icons come from `lucide-react`: `<Bookmark size={14} />`.

**Exercise.** Rebuild your page with the kit:

- wrap the list in `<Card title="Bookmarks" icon={<Bookmark size={14} />}>`;
- show `<Empty title="No bookmarks yet" />` when the list is empty;
- put the form in a `<Modal>` opened by a button in the card's `actions`.

Then add a "Bookmarks" tab to the project page. Follow how the `Tabs` list and the
`tab === 'activity' && …` rendering work in `app/projects/[id]/page.tsx`, and move your page's content into
`components/project/BookmarksTab.tsx`.

## Lesson 14. Live updates in the browser

**Read:** [lib/socket.ts](../frontend/src/lib/socket.ts) and the `subscribe('job:' + id, …)` line in
[app/jobs/[id]/page.tsx](../frontend/src/app/jobs/[id]/page.tsx).

`subscribe(topic, handlers)` joins the topic room you protected in Lesson 7 and returns an unsubscribe function.
Put it in a `useEffect` and return that function, so React unsubscribes when the component goes away:

```tsx
useEffect(() => subscribe('bookmarks:' + id, { bookmark: () => reload() }), [id, reload]);
```

**Exercise.** Add that line to `BookmarksTab`. Open the same project in two browsers (or a normal and a
private window, logged in as two members). Add a bookmark in one; it appears in the other without a refresh.
You have finished the feature: a database table, an API with permissions, a page, and live updates.

## Lesson 15. Translations, building and running in production

**Translations.** LabX shows English or Russian, chosen by an administrator. Every visible string goes through
`t('…')` from `useApp()`. Russian texts live in [lib/i18n-ru.ts](../frontend/src/lib/i18n-ru.ts). After
adding strings, run `node scripts/check-i18n.cjs` from the repository root: it lists the strings that have no
translation yet. See [DEVELOPER.md §9](DEVELOPER.md#9-translations).

**Checks before you commit**, in both `backend/` and `frontend/`:

```bash
npm run style       # format and fix the layout rules (DEVELOPER.md §13)
npm run lint
npm run typecheck
```

**Production build.**

- `npm run build` in `frontend/` runs `next build`. It type-checks, then pre-renders what it can (pages marked
  `○ (Static)` in the output) and bundles the client code.
- `npm start` serves that build. A running server keeps serving the old build, so restart it after building.
- The backend builds with `npm run build` (plain `tsc`) and runs as `node dist/main.js`.
- How it all runs on a server, behind nginx and systemd: [DEPLOY-UBUNTU-SINGLE.md](DEPLOY-UBUNTU-SINGLE.md).

**Exercise.** Wrap every string of your bookmarks feature in `t()`, add the Russian translations, and check
with `check-i18n`. Run the three checks, then `npm run build` in both apps.

---

## Where LabX differs from the textbooks

Knowing the differences helps when you read the official docs or other projects:

| Topic | Typical NestJS / Next.js project | LabX | Why |
|---|---|---|---|
| Nest modules | One module per feature (`BookmarksModule`) imported by `AppModule` | One global `AppModule` lists everything | Simple for one team. **Practice:** move your bookmarks into a `BookmarksModule` with `@Module({ controllers, providers, imports: [TypeOrmModule.forFeature([ProjectBookmark])] })` |
| Input validation | DTO classes with `class-validator` and a global `ValidationPipe` | `@Body() body: any`, checked by hand in services | Fewer dependencies offline. **Practice:** write a `CreateBookmarkDto` with `class-validator` in a test project |
| Nest CLI | `nest new`, `nest g controller` | Plain `tsc` build | Fewer tools to bundle offline |
| Tests | `*.spec.ts` with Jest | Browser end-to-end scripts | See [DEVELOPER.md §10](DEVELOPER.md#10-testing) |
| Next.js data | Server components fetch data on the server; server actions | Client components call the API | The API is a separate service with its own authentication and sockets |
| Next.js images | `next/image` | `<img>` | Images are API responses or notebook data URLs |

## What to learn next

- **NestJS docs**, in the *Overview* and *Fundamentals* sections: modules, pipes (validation), interceptors,
  exception filters, custom providers, testing. Each maps onto something you have now seen in LabX.
- **Next.js docs**, the *App Router* section: server components and data fetching, `loading.tsx` and
  `error.tsx`, route handlers, server actions, caching. LabX uses few of them, so build a small separate app
  to try them.
- **TypeORM**: relations, migrations instead of `DB_SYNC`, transactions (`dataSource.transaction`).
- **socket.io**: rooms and namespaces. LabX has three namespaces: `/` (realtime), `/collab` and `/terminal`.
- In this repository, read next:
  - [collab/collab.gateway.ts](../backend/src/collab/collab.gateway.ts), a larger gateway (collaborative editing with Yjs);
  - [jobs/jobs.service.ts](../backend/src/jobs/jobs.service.ts), a full feature with background polling;
  - [components/notebook/NotebookEditor.tsx](../frontend/src/components/notebook/NotebookEditor.tsx), a complex client component.
