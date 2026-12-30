# 3. Frontend foundation

[Handbook](README.md) · Previous: [Backend foundation](02-backend-foundation.md) · Next: [Database](04-database.md)

Lessons 9 to 15 of [LEARN-NEXT-NEST.md](../LEARN-NEXT-NEST.md) teach the basics used here.

## What it does

The frontend shows pages, keeps the logged-in user and settings at hand, loads data, and stays up to date while others
work. It includes its own code editor, notebook editor and terminal.

## Concept: UI as a function of state

React components describe what the screen should look like for a given state. When the state changes, React updates the
page. LabX has four kinds of state, and each has its own place:

```
┌──────────────────────────────────────────────────────────────┐
│ App state            user, settings, language, theme, toasts │  AppProvider (React context)
├──────────────────────────────────────────────────────────────┤
│ Server data          projects, jobs, posts                   │  useApi / usePaged per component
├──────────────────────────────────────────────────────────────┤
│ Shared documents     text, notebook cells, cursors           │  CollabDoc (Yjs), outside React
├──────────────────────────────────────────────────────────────┤
│ Local UI state       open menus, form fields, active tab     │  useState, sometimes the URL
└──────────────────────────────────────────────────────────────┘
```

Putting state in the wrong place causes most frontend bugs. For example, a shared document kept in `useState` would be
overwritten by the next remote edit.

## Where the code is

| File | Role |
|---|---|
| [app/layout.tsx](../../frontend/src/app/layout.tsx) | Wraps every page in `AppProvider` and `Shell` |
| [lib/app-context.tsx](../../frontend/src/lib/app-context.tsx) | `useApp()` and `useAction()` |
| [lib/api.ts](../../frontend/src/lib/api.ts) | `api.get/post/put/del/upload` |
| [lib/use-api.ts](../../frontend/src/lib/use-api.ts), [lib/paged.ts](../../frontend/src/lib/paged.ts) | Data loading hooks |
| [lib/socket.ts](../../frontend/src/lib/socket.ts) | `subscribe(topic, handlers)` |
| [components/Shell.tsx](../../frontend/src/components/Shell.tsx) | Sidebar, top bar, redirect to login |
| [components/ui.tsx](../../frontend/src/components/ui.tsx) | Shared widgets: `Card`, `Modal`, `Tabs`, `Alert`, … |
| [app/globals.css](../../frontend/src/app/globals.css) | The whole design system |
| [lib/i18n.ts](../../frontend/src/lib/i18n.ts), [lib/i18n-ru.ts](../../frontend/src/lib/i18n-ru.ts) | Translations |

## How it works

### From URL to page

Folders under `app/` are routes, and `[id]` is a parameter: `app/jobs/[id]/page.tsx` serves `/jobs/123`. Almost every
page starts with `'use client'`, because it needs the logged-in user, sockets and browser APIs.

When the app loads:

1. A tiny inline script sets the saved theme before the first paint, so the page does not flash in the wrong colours.
2. `AppProvider` loads `/auth/me` and `/settings/public`.
3. `Shell` waits for both. Without a user it redirects to `/login?next=…`, unless the page is open to guests.
4. The page renders and loads its own data.

### Loading data: `useApi`

```tsx
const { data: job, error, reload } = useApi(`/jobs/${id}`, { poll: 5000 });

if (error) return <ErrorPage message={error} />;
if (!job) return <LoadingPage />;
```

The hook handles three things that hand-written code tends to forget:

- **Out-of-order answers.** If you switch from job A to job B and A's answer arrives last, it is dropped. Each request
  has a number and only the newest one counts.
- **Hidden tabs.** Polling pauses while the tab is hidden and catches up when it is shown.
- **Failed reloads.** The old data stays visible and `error` is set.

### Changing data: `useAction`

```tsx
const act = useAction();
const saved = await act(() => api.put(`/projects/${id}`, form), 'Saved');

if (saved) reload();
```

On success it shows a toast; on failure it shows the server's message. No component needs its own `try/catch`.

### External stores

`CollabDoc`, `ProjectChat` and the notebook cells change outside React, for example when a socket message arrives. They
connect through `useSyncExternalStore`, which needs two functions: *subscribe me to changes* and *give me the current
snapshot*. A snapshot must stay identical while nothing changed, or React renders forever. That is why `CollabDoc`
exposes a version number and `useCells` reuses unchanged cell objects.

### Themes and translations

- **Theme.** `data-theme` on `<html>` switches CSS variables. Components use `var(--bg)` and never a fixed colour, so both
  themes work without extra code. Each user chooses.
- **Language.** The English sentence is the key: `t('Save changes')`. A missing translation shows English instead of a
  cryptic key. The administrator chooses the language for everyone. `node scripts/check-i18n.cjs` lists missing Russian
  entries.

## Build it yourself

Adding a page:

1. Create `app/reports/page.tsx` with `'use client'` and a default export.
2. Get `t` and `user` from `useApp()`.
3. Load data with `useApi`, and show loading, error and empty states.
4. Change data with `useAction`.
5. Add the page to `nav` and `sections` in `Shell.tsx`.
6. Add translations and run the checker.

```tsx
'use client';

import { Card, Empty, LoadingPage } from '@/components/ui';
import { useApp } from '@/lib/app-context';
import { useApi } from '@/lib/use-api';

export default function ReportsPage() {
  const { t } = useApp();
  const { data: jobs } = useApi<any[]>('/jobs', { fallback: [] });

  if (!jobs) return <LoadingPage />;

  return (
    <div className="page">
      <Card title={t('Jobs')} padded>
        {jobs.length ? jobs.map((job) => <div key={job.id}>{job.name}</div>) : <Empty title={t('No jobs yet')} />}
      </Card>
    </div>
  );
}
```

## Design decisions

| Decision | Reason | Alternative |
|---|---|---|
| Client components fetch from the API | Pages need sockets and the login anyway; one API serves everything | Server components, faster first paint for public pages |
| Small own hooks | Few dependencies, small enough to read in class | TanStack Query or SWR, with a shared cache |
| One stylesheet with variables | No build step, works offline, consistent | Tailwind or CSS modules |
| Heavy libraries loaded on demand | xterm.js loads only when a terminal opens | Everything in one bundle |

## Scaling up

- **More users** barely affect Next.js: it holds no user state. Run several copies behind nginx, or cache
  `/_next/static/` at nginx because those file names contain a content hash.
- **More data** needs pages and limits. `usePaged` expects `{ items, total, pageSize }`. Long lists that must stay on one
  page need virtual scrolling.
- **Polling** multiplies with users: 1000 open tabs polling every 5 s make 200 requests per second. Replace polling with
  topic subscriptions where possible.
- **A growing codebase** benefits from generated API types. Many responses are `any` today, so TypeScript cannot
  notice when the API changes.

## Exercises

1. Remove the request counter from `useApi`, add an artificial delay for one id in the API, and reproduce the
   out-of-order bug.
2. Convert one polling page to a topic subscription. How many requests does it save per minute?
3. Write a TypeScript type for the `/jobs` response and use it in the page. Which mistakes does the compiler find?
4. Add a high-contrast theme by only changing CSS variables.

**Check yourself:** why must the snapshot passed to `useSyncExternalStore` keep its identity? Which of the four kinds of
state is the active tab of a project page, and why is it also in the URL?
