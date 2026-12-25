# How "notebook outputs are never committed" is implemented

Goal: when a Jupyter notebook (`.ipynb`) is committed, git stores it **without outputs and execution counts**,
while the file in the project keeps them, so users do not lose their results.

The whole feature is about 60 lines in five places:

| File | Role |
|---|---|
| [backend/assets/nbstrip.py](../backend/assets/nbstrip.py) | The filter: reads a notebook on stdin, writes it without outputs on stdout |
| [backend/assets/nbstrip.gitattributes](../backend/assets/nbstrip.gitattributes) | Tells git to use the filter for `*.ipynb` |
| [backend/src/git/nbstrip.ts](../backend/src/git/nbstrip.ts) | Builds the environment variables that register the filter with git |
| [backend/src/git/git.service.ts](../backend/src/git/git.service.ts) | Passes that environment to every git call; fixes `status()` for output-only changes |
| [backend/src/execution/terminal.gateway.ts](../backend/src/execution/terminal.gateway.ts) | Passes the same environment to the project terminal |
| [backend/src/compute/sandbox.ts](../backend/src/compute/sandbox.ts) | Makes the two asset files readable inside the Linux sandbox |

---

## 1. The idea: a git "clean" filter

Git has a built-in hook for transforming file content on its way into the repository: a **filter driver**.

```
working tree file ──(clean filter)──► index / commits
working tree file ◄──(smudge filter)── index / commits
```

Two pieces of configuration turn it on:

1. **An attribute** says which files use which filter:
   ```
   *.ipynb filter=pylab-nbstrip
   ```
2. **A config entry** says what program that filter runs:
   ```
   filter.pylab-nbstrip.clean = python nbstrip.py
   ```

From then on, whenever git reads a notebook from the working tree, it pipes the file through the program and
uses the program's output instead. That includes `git add`, `git commit -a`, `git status` and `git diff`.
The file on disk is never modified.

We define only `clean`, not `smudge`. Checkout, pull or restore therefore writes the stored version (no
outputs) back to disk. That is expected: re-running the notebook brings the outputs back.

### Why a filter, and not stripping in our own commit code

The alternative was: in `commitAll()`, read each staged notebook, strip it in Node, write a new blob with
`git hash-object -w` and put it in the index with `git update-index --cacheinfo`. It works for commits made
from the Git page, but:

- the working file (with outputs) would then always differ from the index, so **every notebook would show
  as modified forever** on the Git page and in `git status`;
- diffs would be full of output changes;
- commits made from the **terminal** would still include outputs.

With a filter, git itself compares "cleaned working file" with the index, so status, diff and commit agree,
and it works for every git command, not only ours.

---

## 2. The filter program: `nbstrip.py`

```python
RUN_METADATA = ('execution', 'ExecuteTime', 'collapsed', 'scrolled')

def strip(nb):
    for cell in nb.get('cells', []):
        if not isinstance(cell, dict):
            continue
        if cell.get('cell_type') == 'code':
            cell['outputs'] = []
            cell['execution_count'] = None
        meta = cell.get('metadata')
        if isinstance(meta, dict):
            for key in RUN_METADATA:
                meta.pop(key, None)
    return nb

def main():
    raw = sys.stdin.buffer.read()
    try:
        nb = json.loads(raw.decode('utf-8'))
        if not isinstance(nb, dict) or not isinstance(nb.get('cells'), list):
            raise ValueError('not a notebook')
    except Exception:
        sys.stdout.buffer.write(raw)          # not a notebook: pass through unchanged
        return
    out = json.dumps(strip(nb), indent=1, ensure_ascii=False) + '\n'
    sys.stdout.buffer.write(out.encode('utf-8'))
```

Points that matter:

- **What is removed:** `outputs` and `execution_count` of code cells, plus cell metadata that changes on every
  run (`execution` timings, `ExecuteTime`, `collapsed`, `scrolled`). Other metadata, such as `tags`, is kept.
- **Same layout as the platform's notebook writer.** The collaborative editor saves notebooks with
  `JSON.stringify(nb, null, 1) + '\n'` ([backend/src/collab/ydoc.ts](../backend/src/collab/ydoc.ts)). The filter
  writes exactly the same layout: `indent=1`, `ensure_ascii=False` (so `é` and `Тест` stay readable, not `\u00e9`),
  and a trailing newline. If the layouts differed, every commit would show reformatting noise in the diff.
- **Bytes in, bytes out** (`sys.stdin.buffer` and `sys.stdout.buffer`), so Windows text-mode newline
  conversion and the console encoding cannot change the content.
- **Never breaks a commit on bad input:** a file that is not valid notebook JSON is written back unchanged.
- **Python, not Node:** the filter runs inside the user-code sandbox, where the platform's Python
  (`PYTHON_BIN`) is already available. The Node runtime of the API is not visible there.

---

## 3. Registering the filter without touching the project: `nbstrip.ts`

Usually a filter is configured in the repository: `.gitattributes` (committed) plus `.git/config`. We do
**not** do that, because:

- the project is the user's repository. Adding files to it would show up as changes they did not make;
- `.git/config` is writable by users (terminal, notebooks), so they could change the command it runs.

Instead, the configuration is passed **per git process** through environment variables. Since version 2.31,
git reads `GIT_CONFIG_COUNT`, `GIT_CONFIG_KEY_<n>` and `GIT_CONFIG_VALUE_<n>` as if they were
`-c key=value` options:

```ts
export const NBSTRIP_SCRIPT = path.resolve(__dirname, '..', '..', 'assets', 'nbstrip.py');
export const NBSTRIP_ATTRIBUTES = path.resolve(__dirname, '..', '..', 'assets', 'nbstrip.gitattributes');
export const NBSTRIP_FILES = [NBSTRIP_SCRIPT, NBSTRIP_ATTRIBUTES];

const shq = (s: string) => `'${s.replace(/\\/g, '/').replace(/'/g, `'\\''`)}'`;

export function nbstripGitEnv(): Record<string, string> {
  const pairs: [string, string][] = [
    ['core.attributesFile', NBSTRIP_ATTRIBUTES.replace(/\\/g, '/')],
    ['filter.pylab-nbstrip.clean', `${shq(config.compute.python)} ${shq(NBSTRIP_SCRIPT)}`],
    ['filter.pylab-nbstrip.required', 'true'],
  ];
  const env: Record<string, string> = { GIT_CONFIG_COUNT: String(pairs.length) };
  pairs.forEach(([k, v], i) => { env[`GIT_CONFIG_KEY_${i}`] = k; env[`GIT_CONFIG_VALUE_${i}`] = v; });
  return env;
}
```

On this machine the result is:

```
GIT_CONFIG_COUNT   = 3
GIT_CONFIG_KEY_0   = core.attributesFile
GIT_CONFIG_VALUE_0 = C:/Users/root/Desktop/pylab/backend/assets/nbstrip.gitattributes
GIT_CONFIG_KEY_1   = filter.pylab-nbstrip.clean
GIT_CONFIG_VALUE_1 = 'C:/…/data/python/Scripts/python.exe' 'C:/…/backend/assets/nbstrip.py'
GIT_CONFIG_KEY_2   = filter.pylab-nbstrip.required
GIT_CONFIG_VALUE_2 = true
```

The three entries:

- **`core.attributesFile`** is git's "global attributes" file. It points to `nbstrip.gitattributes`, which
  holds the one line `*.ipynb filter=pylab-nbstrip`. It has the lowest priority, so a project can still opt
  out per file with `report.ipynb -filter` in its own `.gitattributes`.
- **`filter.pylab-nbstrip.clean`** is the command. Git runs it through a shell, so both paths are
  single-quoted (`shq`) in case they contain spaces. Backslashes become `/`, because Windows git's shell
  would treat `\` as an escape character, and Windows accepts `/`.
- **`filter.pylab-nbstrip.required = true`**: if the filter cannot run (Python missing), git **fails the
  command** instead of silently storing the file unfiltered. "Never commit outputs" is a hard rule, so a
  visible error is better than a leak.

`__dirname` is `backend/dist/git` at runtime, so `../../assets` resolves to `backend/assets`, next to
`job_runner.py`, which is found the same way.

---

## 4. Using it everywhere git runs

### Platform git operations: `GitService.run()`

Every git command of the Git page (status, diff, commit, merge, pull requests…) goes through one function,
so one line covers them all:

```ts
const child = execFile(argv[0], argv.slice(1), {
  cwd, maxBuffer: 64 * 1024 * 1024, timeout: 120_000,
  env: userEnv({ ...nbstripGitEnv(), GIT_TERMINAL_PROMPT: '0', LC_ALL: 'C' }),
}, …);
```

### The project terminal: `terminal.gateway.ts`

The terminal's shell gets the same variables. Every `git` the user types inherits them:

```ts
const env = userEnv({
  ...(await this.compute.env(user, a.project, projectDir)),
  ...gpuEnv([]),
  ...nbstripGitEnv(),
  TERM: 'xterm-256color', …
});
```

### The Linux sandbox: `sandbox.ts`

On Linux, git and the terminal run inside bubblewrap, which hides everything outside the project, including
`backend/assets`. The two files are bound read-only into every sandbox, so git can read the attributes file
and Python can run the script:

```ts
// the git filter that strips notebook outputs (see git/nbstrip.ts)
for (const p of [...NBSTRIP_FILES, ...(o.ro || [])]) box.push('--ro-bind-try', p, p);
```

They are bound at the same path inside, so the paths in the environment stay valid. `--ro-bind-try` skips a
missing file instead of failing (for example on a Slurm node where the backend is not installed). The Python
installation is already visible in the sandbox (`runtimeDirs()`).

---

## 5. The one git quirk: output-only changes in `status()`

After a cell is re-run, only its outputs change. You would expect git to run the filter, see the same result
as the index, and report "unchanged". It does not: **when the file size differs from the size git recorded,
git reports "modified" without running the filter.** Meanwhile `git diff` (which does run the filter) shows
nothing. Without a fix, the Git page would list notebooks with an empty diff.

The fix is in `GitService.status()`:

```ts
for (const f of [...files]) {
  if (f.worktree !== 'M' || !f.path.toLowerCase().endsWith('.ipynb')) continue;
  const same = await this.run(cwd, ['diff', '--quiet', '--', f.path], { allowFail: true });
  if (same.code !== 0) continue;                 // a real change: keep it
  await this.run(cwd, ['add', '--', f.path], { allowFail: true });
  if (f.index === ' ') files.splice(files.indexOf(f), 1);
  else f.worktree = ' ';
}
```

1. For each notebook that git calls modified in the working tree,
2. run `git diff --quiet -- <file>`. It compares the **filtered** file with the index and exits with `0` when
   they are equal;
3. if equal, run `git add -- <file>`. The filtered content equals what is already staged, so this stages
   nothing new: it only updates the size and timestamp git remembers, and the file stops showing as modified
   in later calls, including `git status` in the terminal;
4. drop the entry from the list (or keep only its staged part if it also had staged changes).

This is safe because `git add` only runs after git confirmed the content is identical.

---

## 6. What happens, step by step

**User runs cells, then commits from the Git page:**

1. The notebook editor saves `analysis.ipynb` with outputs.
2. The Git page calls `status()`. Git sees a size change and calls the file modified. `git diff --quiet` says
   the content is equal, so `status()` re-adds it and hides it. Nothing is listed.

**User edits a cell and commits:**

1. `status()` lists `analysis.ipynb`, because `git diff --quiet` exits with 1.
2. The diff view (`git diff HEAD`) shows only the source change: both sides are output-free.
3. `commitAll()` runs `git add` (the filter strips outputs into the index), then `git commit`.
4. The file on disk still has its outputs.

**User commits in the terminal:** the same, because the shell's environment contains the filter config.

---

## 7. Testing it

The test drives the real `GitService` from the built backend against a temporary repository:

```js
// node test-nbstrip.cjs <empty temp dir>   (run from backend/, after npm run build)
const fs = require('fs'), path = require('path');
const { GitService } = require('./dist/git/git.service');
const g = new GitService(), dir = process.argv[2];
const nb = (outputs, n, src = 'print(1)') => JSON.stringify({ cells: [
  { id: 'a', cell_type: 'code', source: src, outputs, execution_count: n, metadata: { tags: ['keep'] } }],
  metadata: {}, nbformat: 4, nbformat_minor: 5 }, null, 1) + '\n';
const out = (t) => [{ output_type: 'stream', name: 'stdout', text: t }];
const au = { name: 't', email: 't@x' };

(async () => {
  await g.init(dir);
  fs.writeFileSync(path.join(dir, 'a.ipynb'), nb(out('hi\n'), 1));
  await g.commitAll(dir, 'first', au);

  const stored = JSON.parse(await g.fileAt(dir, 'HEAD', 'a.ipynb'));
  console.assert(stored.cells[0].outputs.length === 0, 'commit has no outputs');
  console.assert(fs.readFileSync(path.join(dir, 'a.ipynb'), 'utf8').includes('hi'), 'disk keeps outputs');

  fs.writeFileSync(path.join(dir, 'a.ipynb'), nb(out('other output\n'), 7));       // output-only change
  console.assert((await g.status(dir)).files.length === 0, 'output-only change hidden');

  fs.writeFileSync(path.join(dir, 'a.ipynb'), nb(out('x\n'), 3, 'print(2)'));        // real change
  console.assert((await g.status(dir)).files.length === 1, 'source change listed');
  console.assert(!(await g.diffWorking(dir)).includes('output_type'), 'diff has no outputs');
})();
```

The full version used during development (12 checks, including unicode, metadata, layout and an invalid
notebook) passed, and so did the API smoke test (`node scripts/smoke-test.mjs`).

To try the filter by hand on one file:

```bash
python backend/assets/nbstrip.py < analysis.ipynb
```

---

## 8. Limits and possible extensions

- **Untracked notebooks** in the Git page preview: `diffWorking()` shows new files with
  `git diff --no-index`, which does not apply filters, so a never-committed notebook's preview still shows
  outputs. The commit itself is stripped.
- **Old commits** made before this feature keep their outputs. The next commit of such a notebook strips them.
- **Other tools:** a git that does not get our environment (for example, someone working directly on the
  server) does not strip outputs.
- **Making it optional per project:** have `nbstripGitEnv()` return `{}` when a project setting is off,
  and pass the project into it from `GitService.run()` and the terminal gateway.
- **Keeping small outputs:** change `strip()` in `nbstrip.py`, for example to keep `text/plain` results under a
  size limit. Everything else stays the same.
