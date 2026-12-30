# 24. API reference

[Handbook](README.md) · Previous: [Teaching guide](23-teaching-guide.md)

All 154 HTTP endpoints, taken from the controllers. Every address starts with `/api`, so `GET /jobs` means `GET /api/jobs`.

## How to read "Who may call it"

| Text | Meaning |
|---|---|
| public | No login. Many of these still require that guest access is switched on |
| login | Any logged-in user |
| guest+, viewer+, editor+, project admin+, owner | At least this role in the project. A **public** project gives everyone the role viewer |
| … (public projects without login) | Visitors without login may call it for public projects, if guest access is on |
| platform admin | The `admin` role of the whole platform. Platform admins also count as admin in every project |

Requests and answers use JSON, except uploads (`multipart/form-data`) and downloads. The login is a cookie, so with curl:

```bash
curl -c cookies.txt -H 'Content-Type: application/json' \
     -d '{"username":"ana","password":"…"}' http://localhost:3000/api/auth/login
curl -b cookies.txt http://localhost:3000/api/projects
```

Errors have the form `{"statusCode": 403, "message": "Requires editor access"}`. Common codes: 400 wrong input, 401 login required, 403 not allowed,
404 not found *or not visible to you*, 409 conflict, 429 too many requests.

## Accounts and people

Chapter: [05](05-accounts-and-login.md)

| Method | Path | Who may call it | What it does | Code |
|---|---|---|---|---|
| POST | `/auth/register` | public | Register | [register](../../backend/src/users/users.controller.ts) |
| POST | `/auth/login` | public | Login | [login](../../backend/src/users/users.controller.ts) |
| POST | `/auth/logout` | public | Logout | [logout](../../backend/src/users/users.controller.ts) |
| GET | `/auth/me` | public | Current user, or nothing | [me](../../backend/src/users/users.controller.ts) |
| GET | `/settings/public` | public | Public settings | [publicSettings](../../backend/src/users/users.controller.ts) |
| PUT | `/me` | login | Update me | [updateMe](../../backend/src/users/users.controller.ts) |
| POST | `/me/avatar` | login | Upload a profile picture | [uploadAvatar](../../backend/src/users/users.controller.ts) |
| DELETE | `/me/avatar` | login | Delete avatar | [deleteAvatar](../../backend/src/users/users.controller.ts) |
| GET | `/users/:username/avatar` | public | A user's profile picture | [avatar](../../backend/src/users/users.controller.ts) |
| PUT | `/me/password` | login | Change password | [changePassword](../../backend/src/users/users.controller.ts) |
| PUT | `/me/hub-token` | login | Link the user's personal py-node-hub API key | [setHubToken](../../backend/src/users/users.controller.ts) |
| GET | `/me/settings` | login | My settings | [mySettings](../../backend/src/users/users.controller.ts) |
| PUT | `/me/settings` | login | Save my settings | [saveMySettings](../../backend/src/users/users.controller.ts) |
| GET | `/me/quota` | login | Quota | [quota](../../backend/src/users/users.controller.ts) |
| GET | `/users/search` | login | Search | [search](../../backend/src/users/users.controller.ts) |
| GET | `/users/:username` | public | Profile | [profile](../../backend/src/users/users.controller.ts) |

## Projects

Chapter: [06](06-projects-and-permissions.md)

| Method | Path | Who may call it | What it does | Code |
|---|---|---|---|---|
| POST | `/projects-import` | login | Create a project from a Git address | [importRepo](../../backend/src/git/git.controller.ts) |
| GET | `/projects` | login | Projects the user owns or is a member of | [mine](../../backend/src/projects/projects.controller.ts) |
| GET | `/projects/explore` | public | Public project discovery | [explore](../../backend/src/projects/projects.controller.ts) |
| POST | `/projects` | login | Create | [create](../../backend/src/projects/projects.controller.ts) |
| GET | `/projects/:id` | guest+ (public projects without login) | Project, with your role | [get](../../backend/src/projects/projects.controller.ts) |
| PUT | `/projects/:id` | project admin+ | Change | [update](../../backend/src/projects/projects.controller.ts) |
| DELETE | `/projects/:id` | owner | Delete | [remove](../../backend/src/projects/projects.controller.ts) |
| POST | `/projects/:id/fork` | viewer+ (public), member | Fork | [fork](../../backend/src/projects/projects.controller.ts) |
| POST | `/projects/:id/star` | guest+ | Star or unstar | [star](../../backend/src/projects/projects.controller.ts) |
| GET | `/projects/:id/activity` | viewer+ (public projects without login) | Activity | [activity](../../backend/src/projects/projects.controller.ts) |
| GET | `/projects/:id/members` | viewer+ | Members | [members](../../backend/src/projects/projects.controller.ts) |
| POST | `/projects/:id/invitations` | project admin+ | Invite | [invite](../../backend/src/projects/projects.controller.ts) |
| POST | `/projects/:id/links` | project admin+ | Shareable link | [createLink](../../backend/src/projects/projects.controller.ts) |
| DELETE | `/projects/:id/invitations/:inv` | project admin+ | Revoke | [revoke](../../backend/src/projects/projects.controller.ts) |
| PUT | `/projects/:id/members/:memberId` | project admin+ | Update member | [updateMember](../../backend/src/projects/projects.controller.ts) |
| DELETE | `/projects/:id/members/:memberId` | the member, project admin+ | Remove, or leave | [removeMember](../../backend/src/projects/projects.controller.ts) |
| POST | `/projects/:id/transfer` | owner | Transfer | [transfer](../../backend/src/projects/projects.controller.ts) |
| GET | `/projects/:id/comments` | viewer+ (public projects without login) | List comments | [listComments](../../backend/src/projects/projects.controller.ts) |
| POST | `/projects/:id/comments` | viewer+ | Add comment | [addComment](../../backend/src/projects/projects.controller.ts) |
| PUT | `/projects/:id/comments/:cid` | author, editor+ | Edit or resolve | [resolveComment](../../backend/src/projects/projects.controller.ts) |
| DELETE | `/projects/:id/comments/:cid` | author, project admin+ | Delete comment | [deleteComment](../../backend/src/projects/projects.controller.ts) |
| GET | `/invitations` | login | Your open invitations | [mine](../../backend/src/projects/projects.controller.ts) |
| POST | `/invitations/:id/accept` | invited person | Accept | [accept](../../backend/src/projects/projects.controller.ts) |
| POST | `/invitations/:id/decline` | invited person | Decline | [decline](../../backend/src/projects/projects.controller.ts) |
| POST | `/invitations/link/:token` | login | Join through a link | [redeem](../../backend/src/projects/projects.controller.ts) |

## Files

Chapter: [07](07-files.md)

| Method | Path | Who may call it | What it does | Code |
|---|---|---|---|---|
| GET | `/projects/:id/files` | guest+ (public projects without login) | List one directory | [list](../../backend/src/projects/files.controller.ts) |
| GET | `/projects/:id/files/all` | guest+ (public projects without login) | Flat list of all files | [all](../../backend/src/projects/files.controller.ts) |
| GET | `/projects/:id/files/content` | guest+ (public projects without login) | Read a text file | [read](../../backend/src/projects/files.controller.ts) |
| GET | `/projects/:id/files/raw` | guest+ (public projects without login) | Raw download | [raw](../../backend/src/projects/files.controller.ts) |
| GET | `/projects/:id/files/archive` | viewer+ (public projects without login) | Download the whole project | [archive](../../backend/src/projects/files.controller.ts) |
| PUT | `/projects/:id/files/content` | editor+ | Save a text file | [write](../../backend/src/projects/files.controller.ts) |
| POST | `/projects/:id/files/mkdir` | editor+ | Create a folder | [mkdir](../../backend/src/projects/files.controller.ts) |
| POST | `/projects/:id/files/rename` | editor+ | Rename | [rename](../../backend/src/projects/files.controller.ts) |
| POST | `/projects/:id/files/copy` | editor+ | Copy | [copy](../../backend/src/projects/files.controller.ts) |
| DELETE | `/projects/:id/files` | editor+ | Delete | [remove](../../backend/src/projects/files.controller.ts) |
| POST | `/projects/:id/files/upload` | editor+ | Multipart upload | [upload](../../backend/src/projects/files.controller.ts) |

## Git and pull requests

Chapter: [08](08-git-and-pull-requests.md)

| Method | Path | Who may call it | What it does | Code |
|---|---|---|---|---|
| GET | `/projects/:id/git/status` | viewer+ (public projects without login) | Status | [status](../../backend/src/git/git.controller.ts) |
| POST | `/projects/:id/git/init` | project admin+ | Init | [init](../../backend/src/git/git.controller.ts) |
| POST | `/projects/:id/git/commit` | editor+ | Commit | [commit](../../backend/src/git/git.controller.ts) |
| GET | `/projects/:id/git/log` | viewer+ (public projects without login) | Log | [log](../../backend/src/git/git.controller.ts) |
| GET | `/projects/:id/git/commits/:hash` | viewer+ (public projects without login) | One commit with its changes | [commitDetail](../../backend/src/git/git.controller.ts) |
| GET | `/projects/:id/git/diff` | viewer+ (public projects without login) | Diff | [diff](../../backend/src/git/git.controller.ts) |
| GET | `/projects/:id/git/file` | viewer+ (public projects without login) | File content at a revision | [fileAt](../../backend/src/git/git.controller.ts) |
| POST | `/projects/:id/git/restore` | editor+ | Restore | [restore](../../backend/src/git/git.controller.ts) |
| POST | `/projects/:id/git/discard` | editor+ | Discard | [discard](../../backend/src/git/git.controller.ts) |
| GET | `/projects/:id/git/branches` | viewer+ (public projects without login) | Branches | [branches](../../backend/src/git/git.controller.ts) |
| POST | `/projects/:id/git/branches` | editor+ | Create branch | [createBranch](../../backend/src/git/git.controller.ts) |
| POST | `/projects/:id/git/checkout` | editor+ | Checkout | [checkout](../../backend/src/git/git.controller.ts) |
| DELETE | `/projects/:id/git/branches/:name` | project admin+ | Delete branch | [deleteBranch](../../backend/src/git/git.controller.ts) |
| POST | `/projects/:id/git/merge` | editor+ | Merge | [merge](../../backend/src/git/git.controller.ts) |
| GET | `/projects/:id/git/remotes` | editor+ | Remotes | [remotes](../../backend/src/git/git.controller.ts) |
| POST | `/projects/:id/git/remotes` | project admin+ | Set remote | [setRemote](../../backend/src/git/git.controller.ts) |
| DELETE | `/projects/:id/git/remotes/:name` | project admin+ | Remove remote | [removeRemote](../../backend/src/git/git.controller.ts) |
| POST | `/projects/:id/git/push` | editor+ | Push | [push](../../backend/src/git/git.controller.ts) |
| POST | `/projects/:id/git/pull` | editor+ | Pull | [pull](../../backend/src/git/git.controller.ts) |
| GET | `/projects/:id/git/pulls` | viewer+ (public projects without login) | List pulls | [listPulls](../../backend/src/git/git.controller.ts) |
| POST | `/projects/:id/git/pulls` | editor+; from a fork: viewer+ here, editor+ in the fork | Open a pull request | [createPull](../../backend/src/git/git.controller.ts) |
| GET | `/projects/:id/git/pulls/:num` | viewer+ (public projects without login) | Get pull | [getPull](../../backend/src/git/git.controller.ts) |
| POST | `/projects/:id/git/pulls/:num/comments` | viewer+ | Comment pull | [commentPull](../../backend/src/git/git.controller.ts) |
| POST | `/projects/:id/git/pulls/:num/merge` | project admin+ | Merge pull | [mergePull](../../backend/src/git/git.controller.ts) |
| POST | `/projects/:id/git/pulls/:num/close` | author, project admin+ | Close pull | [closePull](../../backend/src/git/git.controller.ts) |

## Notifications and chat

Chapter: [09](09-realtime-and-notifications.md)

| Method | Path | Who may call it | What it does | Code |
|---|---|---|---|---|
| GET | `/projects/:id/chat` | member, platform admin | Older messages, 50 at a time | [list](../../backend/src/collab/chat.ts) |
| GET | `/notifications` | login | List | [list](../../backend/src/users/users.controller.ts) |
| POST | `/notifications/read` | login | Mark read | [markRead](../../backend/src/users/users.controller.ts) |

## Scripts, environment and completion

Chapter: [13](13-scripts-and-terminal.md)

| Method | Path | Who may call it | What it does | Code |
|---|---|---|---|---|
| POST | `/projects/:id/complete` | editor+ | Names that can follow the cursor in a Python file | [complete](../../backend/src/execution/execution.controller.ts) |
| POST | `/projects/:id/signature` | editor+ | The signature of the call the cursor is in | [signature](../../backend/src/execution/execution.controller.ts) |
| GET | `/projects/:id/runs` | login, own runs only | Your scripts in this project | [listRuns](../../backend/src/execution/execution.controller.ts) |
| POST | `/projects/:id/runs` | editor+ with execute right | Run a script | [startRun](../../backend/src/execution/execution.controller.ts) |
| GET | `/projects/:id/runs/:runId` | who started it | State and output so far | [getRun](../../backend/src/execution/execution.controller.ts) |
| POST | `/projects/:id/runs/:runId/stdin` | who started it | Send input | [stdin](../../backend/src/execution/execution.controller.ts) |
| DELETE | `/projects/:id/runs/:runId` | who started it | Stop | [stopRun](../../backend/src/execution/execution.controller.ts) |
| GET | `/projects/:id/environment` | viewer+ | Environment | [environment](../../backend/src/execution/execution.controller.ts) |
| POST | `/projects/:id/environment/sync` | editor+ with execute right | Create / synchronise the project's virtual environment from its dependency files | [sync](../../backend/src/execution/execution.controller.ts) |
| POST | `/projects/:id/environment/install` | editor+ with execute right | pip install packages into the project environment | [install](../../backend/src/execution/execution.controller.ts) |

## Jobs

Chapter: [14](14-batch-jobs-and-slurm.md)

| Method | Path | Who may call it | What it does | Code |
|---|---|---|---|---|
| GET | `/jobs` | login; with a project: viewer+ | Your jobs, or those of a project | [list](../../backend/src/jobs/jobs.controller.ts) |
| GET | `/jobs/config` | login | Partitions and limits for the form | [config](../../backend/src/jobs/jobs.controller.ts) |
| POST | `/jobs` | editor+ with execute right | Submit | [submit](../../backend/src/jobs/jobs.controller.ts) |
| GET | `/jobs/:id` | who started it, viewer+ | Details | [get](../../backend/src/jobs/jobs.controller.ts) |
| GET | `/jobs/:id/logs` | who started it, viewer+ | New log output from an offset | [logs](../../backend/src/jobs/jobs.controller.ts) |
| GET | `/jobs/:id/logs/download` | who started it, viewer+ | Whole log file | [downloadLog](../../backend/src/jobs/jobs.controller.ts) |
| POST | `/jobs/:id/cancel` | who started it, project admin+ | Cancel | [cancel](../../backend/src/jobs/jobs.controller.ts) |
| POST | `/jobs/:id/rerun` | editor+ with execute right | Submit again with the same values | [rerun](../../backend/src/jobs/jobs.controller.ts) |
| DELETE | `/jobs/:id` | finished: who started it, viewer+; active: as cancel | Delete with logs | [remove](../../backend/src/jobs/jobs.controller.ts) |

## Notebooks

Chapter: [15](15-notebooks.md)

| Method | Path | Who may call it | What it does | Code |
|---|---|---|---|---|
| GET | `/projects/:id/notebook-kernel` | editor+ with execute right | Kernel of a notebook | [get](../../backend/src/collab/notebook-kernels.ts) |
| POST | `/projects/:id/notebook-kernel` | editor+ with execute right | Start or join the kernel | [start](../../backend/src/collab/notebook-kernels.ts) |
| PUT | `/projects/:id/notebook-kernel` | editor+ with execute right | Change the kernel type | [change](../../backend/src/collab/notebook-kernels.ts) |
| DELETE | `/projects/:id/notebook-kernel` | editor+ with execute right | Stop the kernel | [stop](../../backend/src/collab/notebook-kernels.ts) |
| GET | `/workspaces` | login; with a project: viewer+ | Active kernel servers | [list](../../backend/src/workspaces/workspaces.controller.ts) |
| POST | `/workspaces` | editor+ with execute right | Start a kernel server | [start](../../backend/src/workspaces/workspaces.controller.ts) |
| POST | `/workspaces/:id/stop` | who started it, project admin+ | Stop | [stop](../../backend/src/workspaces/workspaces.controller.ts) |
| GET | `/workspaces/:id/logs` | who may use it, platform admin | Log output | [logs](../../backend/src/workspaces/workspaces.controller.ts) |

## Package registry

Chapter: [16](16-python-environments-and-packages.md)

| Method | Path | Who may call it | What it does | Code |
|---|---|---|---|---|
| GET | `/registry/status` | login | Status | [status](../../backend/src/registry/registry.controller.ts) |
| GET | `/registry/repositories` | login | Repositories | [repositories](../../backend/src/registry/registry.controller.ts) |
| GET | `/registry/packages` | login | Packages | [packages](../../backend/src/registry/registry.controller.ts) |
| GET | `/registry/suggest` | login | Candidates while typing a package name | [suggest](../../backend/src/registry/registry.controller.ts) |
| GET | `/registry/packages/:repo/:name` | login | Details of a package | [pkg](../../backend/src/registry/registry.controller.ts) |
| POST | `/registry/upload` | login | Upload | [upload](../../backend/src/registry/registry.controller.ts) |

## Resources

Chapter: [18](18-resource-grades-and-gpus.md)

| Method | Path | Who may call it | What it does | Code |
|---|---|---|---|---|
| GET | `/me/resources` | login | Limits and current use | [overview](../../backend/src/resources/resources.controller.ts) |
| POST | `/me/grade-requests` | login | Ask for a higher grade | [request](../../backend/src/resources/resources.controller.ts) |
| DELETE | `/me/grade-requests/:id` | who asked | Cancel | [cancel](../../backend/src/resources/resources.controller.ts) |
| GET | `/admin/grade-requests` | platform admin | Open requests | [list](../../backend/src/resources/resources.controller.ts) |
| POST | `/admin/grade-requests/:id/approve` | platform admin | Approve | [approve](../../backend/src/resources/resources.controller.ts) |
| POST | `/admin/grade-requests/:id/reject` | platform admin | Reject | [reject](../../backend/src/resources/resources.controller.ts) |
| PUT | `/admin/users/:id/grade` | platform admin | Set grade | [setGrade](../../backend/src/resources/resources.controller.ts) |

## Forum

Chapter: [19](19-community-forum.md)

| Method | Path | Who may call it | What it does | Code |
|---|---|---|---|---|
| GET | `/forum/categories` | public | List categories | [listCategories](../../backend/src/forum/forum.controller.ts) |
| GET | `/forum/tags` | public | Popular tags | [popularTags](../../backend/src/forum/forum.controller.ts) |
| GET | `/forum/posts` | public | List | [list](../../backend/src/forum/forum.controller.ts) |
| POST | `/forum/posts` | login | Create | [create](../../backend/src/forum/forum.controller.ts) |
| GET | `/forum/posts/:id` | public | Details | [get](../../backend/src/forum/forum.controller.ts) |
| PUT | `/forum/posts/:id` | author, platform admin | Change | [update](../../backend/src/forum/forum.controller.ts) |
| DELETE | `/forum/posts/:id` | author, platform admin | Delete | [remove](../../backend/src/forum/forum.controller.ts) |
| POST | `/forum/posts/:id/moderate` | platform admin | Pin, lock | [moderate](../../backend/src/forum/forum.controller.ts) |
| POST | `/forum/posts/:id/replies` | login | Reply | [reply](../../backend/src/forum/forum.controller.ts) |
| PUT | `/forum/replies/:id` | author, platform admin | Edit reply | [editReply](../../backend/src/forum/forum.controller.ts) |
| DELETE | `/forum/replies/:id` | author, platform admin | Delete reply | [deleteReply](../../backend/src/forum/forum.controller.ts) |
| POST | `/forum/vote` | login | Vote | [vote](../../backend/src/forum/forum.controller.ts) |
| POST | `/forum/posts/:id/accept` | author of the post, platform admin | Accept | [accept](../../backend/src/forum/forum.controller.ts) |
| POST | `/forum/report` | login | Report | [report](../../backend/src/forum/forum.controller.ts) |
| GET | `/forum/reports` | platform admin | List reports | [listReports](../../backend/src/forum/forum.controller.ts) |
| POST | `/forum/reports/:id` | platform admin | Resolve report | [resolveReport](../../backend/src/forum/forum.controller.ts) |
| POST | `/forum/attachments` | login | Upload | [upload](../../backend/src/forum/forum.controller.ts) |
| GET | `/forum/attachments/:name` | public | Attachment | [attachment](../../backend/src/forum/forum.controller.ts) |

## Administration and dashboard

Chapter: [20](20-administration.md)

| Method | Path | Who may call it | What it does | Code |
|---|---|---|---|---|
| GET | `/admin/users` | platform admin | Search users | [listUsers](../../backend/src/admin/admin.controller.ts) |
| POST | `/admin/users` | platform admin | Create user | [createUser](../../backend/src/admin/admin.controller.ts) |
| PUT | `/admin/users/:id` | platform admin | Update user | [updateUser](../../backend/src/admin/admin.controller.ts) |
| PUT | `/admin/users/:id/quota` | platform admin | Individual limits | [setQuota](../../backend/src/admin/admin.controller.ts) |
| GET | `/admin/users/:id/usage` | platform admin | Current use of one user | [usage](../../backend/src/admin/admin.controller.ts) |
| GET | `/admin/settings` | platform admin | Get settings | [getSettings](../../backend/src/admin/admin.controller.ts) |
| PUT | `/admin/settings` | platform admin | Save settings | [saveSettings](../../backend/src/admin/admin.controller.ts) |
| POST | `/admin/announce` | platform admin | Notify everyone | [announce](../../backend/src/admin/admin.controller.ts) |
| GET | `/admin/monitoring` | platform admin | Monitoring | [monitoring](../../backend/src/admin/admin.controller.ts) |
| GET | `/admin/workspaces` | platform admin | All active kernel servers | [allWorkspaces](../../backend/src/admin/admin.controller.ts) |
| GET | `/admin/storage` | platform admin | Storage | [storage](../../backend/src/admin/admin.controller.ts) |
| GET | `/admin/audit` | platform admin | Search the audit log | [auditLog](../../backend/src/admin/admin.controller.ts) |
| GET | `/admin/audit.csv` | platform admin | Export the audit log | [auditCsv](../../backend/src/admin/admin.controller.ts) |
| GET | `/dashboard` | login | Everything for the start page | [get](../../backend/src/admin/admin.controller.ts) |
| GET | `/dashboard/activity` | login | Activity in the user's projects, one page at a time, newest first | [activityPage](../../backend/src/admin/admin.controller.ts) |
| GET | `/health` | public | Health | [health](../../backend/src/app.module.ts) |

## Socket events

HTTP answers questions. Sockets deliver what happens in between. All three namespaces use the login cookie.

### `/` (events and notifications), [chapter 9](09-realtime-and-notifications.md)

| Direction | Event | Content |
|---|---|---|
| to server | `subscribe`, `unsubscribe` | Topic such as `job:<id>`. `subscribe` answers `true` or `false` |
| to browser | `notification` | A new notification for you |
| to browser | Depends on the topic | Events of the topics `run:<id>`, `job:<id>` and `ws:<id>` |

### `/collab` (documents and chat), chapters [10](10-collaborative-editing.md) and [11](11-project-chat.md)

| Direction | Event | Content |
|---|---|---|
| to server | `join` | `{projectId, path, sv}`; answers with the missing changes |
| to server | `leave`, `flush` | `{key}`; `flush` saves now and then answers |
| both | `update`, `awareness` | `{key, update}` in binary |
| to browser | `saved`, `reloaded`, `gone` | The file was saved, changed outside, or deleted |
| to browser | `collab:readonly`, `collab:error` | A change was refused, or something failed |
| to server | `chat:join`, `chat:leave`, `chat:send`, `chat:delete` | Project chat |
| both | `chat:typing` | Someone is typing |
| to browser | `chat:message`, `chat:deleted`, `chat:presence` | New message, deleted message, who is online |

### `/terminal`, [chapter 13](13-scripts-and-terminal.md)

| Direction | Event | Content |
|---|---|---|
| to server | `input`, `resize` | Keys; `{cols, rows}` |
| to browser | `ready`, `output`, `exit`, `blocked` | Started, text, exit code, no sandbox available |

## Jupyter proxy

`/jupyter/<workspace id>/…` passes HTTP and WebSocket requests to a kernel server, for people who may use it.
See [chapter 15](15-notebooks.md).

## Finding the code of a request

Search for the last fixed part of the path, for example `'pulls/:num/merge'`, in `backend/src`. For the caller, search for `/merge` in
`frontend/src`.
