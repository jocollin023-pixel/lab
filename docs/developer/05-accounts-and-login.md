# 5. Accounts and login

[Handbook](README.md) · Previous: [Database](04-database.md) · Next: [Projects and permissions](06-projects-and-permissions.md)

## What it does

People register, log in, edit their profile and picture, change their password and link a package registry key.
Administrators create, suspend and promote accounts. Visitors without an account can browse public content if the
administrator allows it.

## Concept: authentication and authorization

- **Authentication** answers *who are you?* It happens once per request, in one place.
- **Authorization** answers *may you do this?* It depends on the action and the object ([chapter 6](06-projects-and-permissions.md)).

HTTP has no memory, so each request must prove who sent it. LabX uses a **signed token** (JWT) in a cookie:

```
header . payload . signature
         { sub: user id, u: username, r: role, exp }
                   HMAC-SHA256(header.payload, JWT_SECRET)
```

Anyone can read the payload. Nobody can change it without the secret, because the signature would no longer match.

## Diagram

```
LOGIN
Browser                              API                             Database
   │ POST /api/auth/login              │                                  │
   ├──────────────────────────────────►│ rate limit per address           │
   │                                   ├── user with passwordHash ───────►│
   │                                   │◄─────────────────────────────────┤
   │                                   │ bcrypt.compare                   │
   │◄── Set-Cookie (httpOnly) ─────────┤ sign token                       │

EVERY LATER REQUEST
   │ cookie                            │                                  │
   ├──────────────────────────────────►│ GlobalAuthGuard:                 │
   │                                   │  1. verify the signature         │
   │                                   │  2. status, cached for 15 s ────►│
   │                                   │  3. public route? role needed?   │
   │◄── 401, 403 or the answer ────────┤                                  │
```

## Where the code is

| File | Role |
|---|---|
| [users/users.controller.ts](../../backend/src/users/users.controller.ts) | Register, login, profile, avatar, password |
| [common/auth.ts](../../backend/src/common/auth.ts) | Tokens, `AuthService`, `GlobalAuthGuard`, decorators |
| [common/util.ts](../../backend/src/common/util.ts) | `encryptSecret`, `rateLimit` |
| [app/login/page.tsx](../../frontend/src/app/login/page.tsx), [app/settings/page.tsx](../../frontend/src/app/settings/page.tsx) | The pages |

## How it works

**Passwords.** Only a bcrypt hash is stored. bcrypt is deliberately slow and adds a random salt, so stolen hashes are expensive
to crack and equal passwords have different hashes.

**One message for two mistakes.** A wrong username and a wrong password both answer "Invalid username or password". The
answer must not reveal which accounts exist.

**The cookie** is `httpOnly` (scripts cannot read it), `sameSite: lax` (other sites cannot send it with their POST requests) and
`secure` when `COOKIE_SECURE=true` (HTTPS only).

**The guard** is registered for the whole application, so every route requires a login *unless it is marked* `@Public()`.
Forgetting a decorator therefore closes a route instead of opening it. This is **secure by default**.

```ts
@Public()          // no login needed, but currentUser is still set when there is one
@Roles('admin')    // platform administrators only, on a method or a whole controller
```

**Why the database is still asked.** A signed token stays valid until it expires (7 days). If an account is suspended, its
token still verifies. The guard therefore loads the user's status and role, and caches them for 15 seconds. The role in the
token is not trusted. `invalidateUserCache` clears the entry when an administrator changes the account.

**Sockets** authenticate from the same cookie in the connection handshake, using the same `AuthService.resolve`.

**Secrets that must be readable again**, such as registry keys, cannot be hashed. They are encrypted with AES-256-GCM using a key
derived from `JWT_SECRET`. Changing `JWT_SECRET` therefore logs everyone out *and* makes stored registry keys unreadable.

**Profile pictures** are recognised by their first bytes, not by file name or the browser's claim. SVG is refused because
it can contain scripts. The URL contains a version (`?v=…`), so browsers may cache the picture for a year.

## Build it yourself

1. A `users` table with a unique username and a hash that is not selected by default.
2. `POST /register`: validate, hash, save. `POST /login`: compare, sign, set the cookie.
3. A function `resolve(headers)` that returns the user or `null`. Sockets and the proxy will reuse it.
4. A global guard that calls it, plus a `@Public()` marker.
5. A role marker for administrators.
6. Rate limits on login and registration, and an audit entry for failed logins.
7. A short cache for the status lookup.

[Lab 2](labs/README.md) implements signing, verification and the guard in about 60 lines without any library, and shows
what happens to a modified token.

## Design decisions

| Choice | For | Against |
|---|---|---|
| JWT plus status check | Works for HTTP, sockets and proxy; no session table | Single tokens cannot be revoked |
| Server-side sessions | "Log out everywhere" is easy | A lookup for every request |
| Cookie | Sent automatically, unreadable for scripts | Needs protection against cross-site requests (`sameSite`) |
| Token in `localStorage` | Simple for separate origins | Any script injection can steal it |

**Known gaps**, useful for discussion:

- Changing a password does not end other sessions, because old tokens stay valid.
- Login attempts are limited per address, not per account. An attacker with many addresses gets the limit many times. Programs
  that run on the server itself can also reach the API directly and invent an address.
- The API falls back to a fixed default secret if `JWT_SECRET` is missing. Production must always set it; the install scripts do.

**Whose address is it?** nginx *appends* the visitor's address to the `X-Forwarded-For` header, after whatever the visitor sent:

```
X-Forwarded-For: 203.0.113.9, 198.51.100.7
                 invented     added by nginx: the real one
```

Only entries added by your own proxies can be believed, so the list must be read from the right. `clientIp()` uses Express's `req.ip`,
which does this and skips the proxies in `TRUST_PROXY`. An earlier version took the first entry, so a new invented address with every
request avoided the login limit.

## Scaling up

- **More logins.** bcrypt uses CPU by design, and `bcryptjs` is pure JavaScript on the main thread. With many
  simultaneous logins, move hashing to a native module or a worker.
- **Several API processes.** Tokens work everywhere, as long as all processes share `JWT_SECRET`. The rate limit and
  status cache are per process, so limits multiply and a suspension takes up to 15 seconds to reach the others. Move both to
  Redis.
- **Organisations.** Add single sign-on (OIDC or LDAP): the login step changes, and `setAuthCookie` and everything after it stay
  the same.
- **Revocation.** Add a `tokenVersion` number to the user and the token. Increasing it invalidates all old tokens.

## Exercises

1. Copy your cookie into a JWT decoder that works offline, or decode the middle part with
   `Buffer.from(part, 'base64url')`. What is in it, and what should never be?
2. Implement `tokenVersion` and a "log out all devices" button.
3. Go back to the first entry of `X-Forwarded-For` in a development copy. Write a script that then guesses passwords without being stopped.
4. Rate-limit by username as well as by address. Which attack does that stop, and which new problem can it create?

**Check yourself:** why is the role read from the database although it is in the token? Why is the guard global?
