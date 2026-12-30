# 4. Database

[Handbook](README.md) · Previous: [Frontend foundation](03-frontend-foundation.md) · Next: [Accounts and login](05-accounts-and-login.md)

## What it does

The database remembers everything that must survive a restart and needs querying: people, permissions, jobs, posts,
messages and settings. File contents are not in it.

## Concept: object-relational mapping

A TypeScript class describes a table, an object is a row, and a **repository** reads and writes them. TypeORM generates the
SQL. The benefit is one definition for code and schema. The risk is forgetting what SQL runs, so watch for loops that issue
one query per row.

## Diagram: the main tables

```
                        ┌───────────────┐
        ┌───────────────┤     users     ├───────────────┬──────────────┐
        │               └───────┬───────┘               │              │
        │ owner                 │ member                │ author       │ receives
        ▼                       ▼                       ▼              ▼
┌───────────────┐      ┌─────────────────┐      ┌──────────────┐ ┌───────────────┐
│   projects    │◄─────┤ project_members │      │ forum_posts  │ │ notifications │
└───────┬───────┘      │ role, canExecute│      └──────┬───────┘ └───────────────┘
        │              └─────────────────┘             │
        ├──► project_invitations                       ├──► forum_replies
        ├──► project_activity                          ├──► post_tags ──► forum_tags
        ├──► project_stars                             └──► votes, reports
        ├──► workspaces ──► workspace_events
        ├──► jobs
        ├──► pull_requests ──► pull_request_comments
        ├──► notebook_comments
        └──► chat_messages

Standalone: system_settings, user_settings, resource_quotas, grade_requests, compute_nodes, audit_logs
```

`project_members` is the most important table. It connects a user to a project with a role, and nearly every
permission check reads it.

## Where the code is

| File | Role |
|---|---|
| [entities/index.ts](../../backend/src/entities/index.ts) | All tables, about 450 lines |
| [database.ts](../../backend/src/database.ts) | Connection options and the MySQL translation |
| [bootstrap.ts](../../backend/src/bootstrap.ts) | Rows created on the first start |

## How it works

### Reading an entity

```ts
@Entity('project_members')
@Unique(['projectId', 'userId'])                       // a user joins a project once
export class ProjectMember {
  @PrimaryGeneratedColumn('uuid') id: string;
  @Index() @Column('uuid') projectId: string;
  @Index() @Column('uuid') userId: string;
  @ManyToOne(() => User, { onDelete: 'CASCADE' })      // deleting the user removes the membership
  @JoinColumn({ name: 'userId' }) user: User;
  @Column({ length: 16 }) role: ProjectRole;
  @Column({ default: true }) canExecute: boolean;
}
```

Patterns used throughout:

- **UUID keys.** They can be created anywhere and do not reveal how many projects exist.
- **Both `userId` and `user`.** The id is always there; the related object only when requested with
  `relations: ['user']`.
- **`select: false`** on `passwordHash`, `hubTokenEnc` and the kernel token. A normal query cannot leak them; code must ask
  with `addSelect`.
- **Composite indexes that match queries.** `@Index(['userId', 'read', 'createdAt'])` fits "this user's unread notifications,
  newest first".
- **Counters stored on the row**, such as `starCount` and `replyCount`. Lists can show them without counting.
- **Soft deletion** for posts, replies and chat messages: a `deleted` flag keeps the discussion readable.

### Constraints are the last line of defence

Checking "has this user voted already?" and then inserting is not safe when two requests arrive together. The unique
constraint on `votes(userId, targetType, targetId)` is. Application checks produce good messages; constraints guarantee
the result.

### Schema changes

With `DB_SYNC=true` TypeORM compares classes and tables at start and alters the tables. Adding a nullable column or one with
a default is safe. **Renaming a column drops the old one with its data.** The safe way is expand and contract: add
the new column, copy the data, switch the code, and remove the old column in a later release.

### One definition, two databases

Entities use PostgreSQL types. For MySQL, `adaptEntitiesToMysql()` changes the metadata before TypeORM connects:

| PostgreSQL | MySQL | Reason |
|---|---|---|
| `timestamptz` | `datetime(6)`, session in UTC | MySQL's `TIMESTAMP` ends in 2038 |
| `jsonb`, `text[]` | `json` | MySQL has no array columns |
| `text` | `mediumtext` | MySQL's `TEXT` ends at 64 KB |
| Default on JSON or text | Filled in by a subscriber on insert | MySQL allows no plain default there |
| Case-sensitive comparison | `utf8mb4_0900_as_cs` collation | MySQL ignores case by default |

Queries must run on both. The few that cannot, such as forum search, branch on `isMysql`.

## Build it yourself

1. Write down the questions the feature asks ("newest 50 messages of a project").
2. Create the entity, with an index for each of those questions.
3. Add unique constraints for everything that must not happen twice.
4. Decide what happens when the parent is deleted: `CASCADE`, `SET NULL` or refuse.
5. Add the class to `ALL_ENTITIES` and start with `DB_SYNC=true`.
6. Look at the generated SQL by adding `'query'` to `logging` in `database.ts` temporarily.

**Avoid the N+1 problem.** Loading 50 posts and then each author separately makes 51 queries:

```ts
// 51 queries
for (const post of posts) post.author = await users.findOne({ where: { id: post.authorId } });

// 1 query with a join
const posts = await repo.find({ relations: ['author'], take: 50 });

// 2 queries, when a join does not fit
const authors = await users.find({ where: { id: In(posts.map((post) => post.authorId)) } });
```

`listReports` in the forum controller still has this pattern, which makes it a good refactoring exercise.

## Design decisions

- **`synchronize` instead of migrations.** Comfortable for small installations that upgrade rarely. For a service with strict
  change control, generate migrations and set `DB_SYNC=false`.
- **JSON columns for settings and metadata.** They are read as a whole and never filtered. Anything you filter on
  deserves a real column.
- **No foreign key from `forum_posts.projectId` to `projects`.** A deleted project simply disappears from the post.

## Scaling up

| Stage | Change |
|---|---|
| Slow page | `EXPLAIN ANALYZE` the query, then add an index |
| Many connections | A pool per API process; with several processes, PgBouncer in front of PostgreSQL |
| Many reads | Read replicas for lists and search. Permission checks should stay on the primary, because replicas lag |
| Large `audit_logs`, `notifications`, `project_activity` | Delete or archive old rows; partition by month |
| Slow offset pages (`skip: 100000`) | Continue from the last seen `createdAt`, as the chat history does |
| Search over many posts | A full-text index, then a search engine |

`skip`/`take` pages must read and discard all skipped rows. A cursor (`createdAt < :last`) goes straight to the position in the
index. The chat uses a cursor; the forum uses pages.

## Exercises

1. Draw the tables involved when a user forks a project and opens a pull request.
2. Enable query logging and open the dashboard. How many queries run? Which could be combined?
3. Rewrite `listReports` to use a constant number of queries.
4. The pull request number is computed as "last number + 1". Describe how two simultaneous requests get the same number, and
   fix it with a unique constraint and a retry.
5. Write the migration for renaming `users.bio` to `users.about` without losing data.

**Check yourself:** what does a unique constraint give you that an `if` in the service cannot? Why is `passwordHash` marked
`select: false`?
