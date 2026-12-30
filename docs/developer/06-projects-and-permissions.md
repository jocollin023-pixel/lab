# 6. Projects and permissions

[Handbook](README.md) · Previous: [Accounts and login](05-accounts-and-login.md) · Next: [Files](07-files.md)

## What it does

A project is a folder with files, a git repository and members. Users create projects from a template, import one from a
git address, or fork an existing one. They invite others by name or by link, make a project public, star it, archive it and
transfer it to someone else.

## Concept: role-based access control

Each member has a **role**, and roles are ordered. A check then needs a single comparison: *is the user's rank at least the
required rank?*

```
owner (5)  >  admin (4)  >  editor (3)  >  viewer (2)  >  guest (1)
```

| Can… | guest | viewer | editor | admin | owner |
|---|:-:|:-:|:-:|:-:|:-:|
| Browse and read files | ✓ | ✓ | ✓ | ✓ | ✓ |
| See git history, pull requests, activity; comment; download the archive | | ✓ | ✓ | ✓ | ✓ |
| Edit files, commit, push | | | ✓ | ✓ | ✓ |
| Run code (also needs `canExecute`) | | | ✓ | ✓ | ✓ |
| Invite members, change settings, merge pull requests | | | | ✓ | ✓ |
| Change visibility, make others admin | | | | | ✓ |
| Transfer or delete the project | | | | | ✓ |

`canExecute` is separate from the role. A project can have people who edit text but must not use the server's CPU.

## Diagram: computing the effective role

```
access(user, projectId)
        │
        ▼
 project exists? ──no──► 404
        │ yes
        ▼
 member of the project? ──yes──► role from project_members
        │ no                               │
        ▼                                  ▼
 platform admin? ──yes──────────►  at least "admin"
        │ no                               │
        ▼                                  │
 project public, and                       │
 logged in or guests allowed?              │
   │ yes          │ no                     │
   ▼              ▼                        ▼
 viewer        no role ──► 404     { project, role, canExecute, member }
```

`require(user, projectId, 'editor')` calls `access` and throws when the rank is too low. `requireExecute` also checks
`canExecute`.

## Where the code is

| File | Role |
|---|---|
| [projects/projects.service.ts](../../backend/src/projects/projects.service.ts) | `access`, `require`, `create`, `fork`, storage totals |
| [projects/projects.controller.ts](../../backend/src/projects/projects.controller.ts) | Settings, members, invitations, links, stars, comments |
| [app/projects/[id]/page.tsx](../../frontend/src/app/projects/[id]/page.tsx) | Project page and its tabs |
| [components/project/MembersTab.tsx](../../frontend/src/components/project/MembersTab.tsx) | Sharing tab |

## How it works

**Creating** a project saves the row, adds the creator as `owner`, writes the template files, and makes the first commit. If git
fails, the project still exists and git can be initialised later.

**Private means invisible.** A stranger gets 404, not 403. A 403 would confirm that the id belongs to a real project.

**Invitations** are rows with a status: `pending`, `accepted`, `declined` or `revoked`. A new invitation for the same person
revokes the older one. A **share link** is an invitation without a person but with a random token; whoever is logged in and
opens it joins with its role. A link cannot grant `admin`, and joining never lowers a role the user already has.

**Forking** creates a private copy that belongs to the user:

1. The caller needs `viewer`, and the project must be public or shared with them.
2. A new project is saved with `forkedFromId`.
3. `git clone --no-hardlinks` copies the full history. The remote is renamed to `upstream`, so the user can pull later changes.

**Archiving** makes a project read-only: `require` refuses `editor` operations on archived projects, while admins can still
change its settings and restore it.

**Activity** is written with `record(projectId, user, type, message)`. It does not make the request wait and also sends a
live event. Problems while writing it are logged and never fail the user's action.

**Comments** on notebooks notify the project owner and everyone `@mentioned`.

## Build it yourself

1. Tables `projects` and `project_members` with a unique pair (project, user).
2. A constant `RANK` and the functions `access`, `require`, `requireExecute`. Write tests for these first: every later
   feature relies on them.
3. Create, list, update and delete. Every route starts with `require`.
4. Invitations: create, list mine, accept, decline.
5. Share links: the same table with a token and an expiry date.
6. Fork, stars and activity.
7. In the UI, use `myRole` and `canExecute` from the project response to decide which tabs to show.

```ts
const RANK = { guest: 1, viewer: 2, editor: 3, admin: 4, owner: 5 };

async function require(user, projectId, min) {
  const access = await this.access(user, projectId);

  if (!access.role) throw new NotFoundException('Project not found');
  if (RANK[access.role] < RANK[min]) throw new ForbiddenException(`Requires ${min} access`);

  return access;
}
```

## Design decisions

- **Ordered roles instead of single permissions.** Easy to explain and check. The exception that did not fit the order became a
  separate flag. If many exceptions appear, use a permission table instead.
- **The owner is stored twice**: as `projects.ownerId` and as a member with role `owner`. Lists and quotas use the first,
  permission checks the second. Transfer must change both, and does so in several statements without a transaction. A crash in
  between could leave them different.
- **Platform admins can enter every project.** This helps support but must be communicated to users.

## Scaling up

| Growth | Limit | Change |
|---|---|---|
| More requests | Two queries per permission check | Cache access for a few seconds and clear it when members change, as kernel servers do |
| Large organisations | Inviting people one by one | Teams: a `team_members` table, and projects shared with a team |
| Many public projects | `LIKE '%text%'` cannot use a normal index | Trigram or full-text index |
| Many projects per folder | Very large directories | Sub-folders by the first characters of the id |

## Exercises

1. Extend the role table with "close someone else's pull request" by reading the code. Which role is needed?
2. Write tests for `access`: member, stranger, platform admin, guest on a public project, guest access turned off.
3. Wrap the ownership transfer in `dataSource.transaction`.
4. Design teams: tables, changes in `access`, and what happens when a user has a role both directly and through a team.
5. Add a maximum number of uses to share links. How do you prevent two people from taking the last use?

**Check yourself:** why 404 instead of 403 for private projects? Why does the API check `canExecute` although the UI hides
the Run button?
