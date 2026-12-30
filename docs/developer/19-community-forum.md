# 19. Community forum

[Handbook](README.md) · Previous: [Resource grades and GPUs](18-resource-grades-and-gpus.md) · Next: [Administration](20-administration.md)

## What it does

People ask questions, share public projects and help each other. Posts have categories, tags, Markdown with formulas and code, votes and one
accepted answer. Authors gain reputation. Members report bad content, and administrators pin, lock or delete it.

## Concept: a database application, and trust among strangers

Technically the forum is the most "normal" part of LabX: forms, lists, pages, search. That makes it the best place to learn everyday web
development. Two ideas deserve attention:

- **Derived data.** The score of a post is the sum of its votes. Adding it up for every row of every list is slow, so the result is *stored* in the
  post. Stored results are fast to read and can become wrong, so changes must be made with care.
- **Incentives.** Votes, reputation and moderation are rules that shape behaviour. They need limits against abuse: no voting for yourself, one vote per
  person, limits on how often someone may post.

## Diagram

```
┌──────────────┐ 1    n ┌──────────────┐ 1    n ┌──────────────┐
│ ForumCategory├────────┤  ForumPost   ├────────┤  ForumReply  │
└──────────────┘        │  score       │        │  score       │
┌──────────────┐ n    n │  replyCount  │        │  postId      │
│  ForumTag    ├────────┤  acceptedId  │        └──────┬───────┘
└──────────────┘        └──────┬───────┘               │
                               │                       │
                               ▼                       ▼
                        ┌─────────────────────────────────────┐
                        │ Vote    unique (user, target)       │
                        │ Report  open → handled by an admin  │
                        └─────────────────────────────────────┘

Casting a vote:
  POST /forum/vote ─► not your own? ─► row in Vote ─► score ± ─► author's reputation ±
```

## Where the code is

| File | Role |
|---|---|
| [forum/forum.controller.ts](../../backend/src/forum/forum.controller.ts) | All endpoints |
| [entities/](../../backend/src/entities/) | Tables: categories, posts, replies, tags, votes, reports |
| [app/forum/](../../frontend/src/app/forum/) | Pages |
| [components/PostForm.tsx](../../frontend/src/components/PostForm.tsx) | Create and edit |
| [components/Markdown.tsx](../../frontend/src/components/Markdown.tsx) | Safe display of Markdown |
| [components/MarkdownToolbar.tsx](../../frontend/src/components/MarkdownToolbar.tsx) | Formatting buttons |

## How it works

### Lists and search

One endpoint combines filters (category, tag, author, project), search, sorting and pages. A query builder adds a condition only if the filter
was given. Values are always parameters, never joined into the SQL text.

Search differs by database. PostgreSQL uses its **full-text search**, which compares whole words, in any order. It is set to `simple`, so it does
not know word forms: "kernels" does not find "kernel". MySQL uses `LIKE '%word%'`, which finds exact pieces of text. Neither has a search index
yet, so both read every row.

### Votes and reputation

| Event | Reputation of the author |
|---|---|
| Upvote on a post | +5 |
| Upvote on a reply | +10 |
| Downvote | −2 |
| Answer accepted | +15 |

Changing or taking back a vote reverses the earlier effect. Answers count more than questions, which rewards helping.

### Showing Markdown safely

User text is the classic entrance for **cross-site scripting**: someone writes `<script>` and it runs in every reader's browser. `react-markdown`
builds React elements instead of an HTML string, and raw HTML in the text is not interpreted. Formulas use KaTeX, code gets highlighting.

### Attachments

Files up to 20 MB are stored under a random name of 24 hexadecimal digits, with a list of allowed types. **The address is the only protection**:
whoever knows it can open the file without login. That suits a public forum and is wrong for confidential data.

### Linked projects

Only public projects can be linked. If a project becomes private later, the link is hidden when the post is shown. The check happens on *reading*,
because the state can change after writing.

### Limits and moderation

Each user may write 10 posts and 30 replies per 10 minutes. Authors edit and delete their own content; administrators do so for everything, and their
actions appear in the audit log. Deleting is "soft": the row stays with a flag.

## Build it yourself

1. Tables for posts and replies, and the pages list, detail, new.
2. Pages with `skip` and `take`, sorted by last activity.
3. Markdown. Try `<img src=x onerror=alert(1)>` as a post.
4. Categories (one-to-many) and tags (many-to-many).
5. Votes, with the unique constraint *in the database*, not only in the code.
6. Accepted answers and reputation.
7. Mentions and reply notifications ([chapter 9](09-realtime-and-notifications.md)).
8. Search, limits, reports, moderation.

Step 5 teaches the most. Two clicks at the same moment pass an `if (alreadyVoted)` check together. A unique constraint cannot be passed.

## Design decisions

- **Everything in one controller.** For a service of this size it is readable. If it grows, move votes and moderation to services.
- **Stored counters** make lists fast. A nightly job that recalculates them would correct drift. There is none today.
- **Polling-free, but not live.** A discussion does not update by itself. Replies arrive as notifications. For slow conversations this is enough.
- **Three categories of trust:** guest (reads, if allowed), user, administrator. There is no "moderator" role.

## Scaling up

| Growth | Limit | Change |
|---|---|---|
| 100,000 posts, PostgreSQL | Search without an index | A stored search column with a GIN index |
| 100,000 posts, MySQL | `LIKE '%…%'` reads all rows | A `FULLTEXT` index, or a search service such as Meilisearch |
| Deep pages | `skip 50000` still reads 50,000 rows | Cursor: "posts older than …", as the chat does |
| Many guests | Same list calculated again and again | Cache the first page for 10 to 30 seconds |
| Popular posts | Many votes update one row | Collect votes and update the counter every few seconds |
| Many reports | One extra query per report | Load targets with one `IN (…)` query |
| Attachments | Files on the API's disk | Object storage |

The forum keeps nothing in memory except its rate limits, so it already works with several API processes. The limits would then apply per process
until they move to Redis.

## Exercises

1. Write a query that recalculates all scores from the `Vote` table and shows differences.
2. Add a moderator role. Which `@Roles('admin')` need to change?
3. Update an open discussion live when someone replies. Which topic, and who may subscribe?
4. Add an index for search in PostgreSQL and compare `EXPLAIN ANALYZE` before and after with 50,000 generated posts.
5. Write down three ways to gain reputation unfairly, and a rule against each.

**Check yourself:** why is the score stored although it can be calculated? Why must the "one vote" rule be in the database?
