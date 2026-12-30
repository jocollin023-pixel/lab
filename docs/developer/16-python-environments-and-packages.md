# 16. Python environments and packages

[Handbook](README.md) · Previous: [Notebooks](15-notebooks.md) · Next: [Code completion](17-code-completion.md)

## What it does

Each project can choose a Python version and install its own packages. The **Environment** tab shows what is installed and synchronises it with
`requirements.txt`. The **Packages** page browses the organisation's private registry and publishes packages to it. Everything works without
internet access.

## Concept: environments are folders

A **virtual environment** is a folder with a Python launcher and a `site-packages` folder. When Python starts, it searches a list of
folders (`sys.path`) for modules. The first match wins. Everything in this chapter is about which folders are on that list, and in which order.

```
import numpy
   │
   ├─ 1. the script's own folder
   ├─ 2. standard library
   ├─ 3. project/.venv/lib/python3.12/site-packages     the project's own packages
   └─ 4. platform packages, through a .pth file         numpy, pandas, ipykernel …
```

## Diagram

```
┌─────────────────────────────┐          ┌───────────────────────────────┐
│ Platform Python             │          │ Project                       │
│ PYTHON_BIN                  │   .pth   │  .venv/                       │
│ numpy, pandas, matplotlib,  │◄─────────┤   site-packages/              │
│ jupyter_server, jedi        │   file   │     requests (own version)    │
│ read-only, shared by all    │          │     _labx_platform.pth        │
└─────────────────────────────┘          │  requirements.txt             │
                                         └───────────────▲───────────────┘
                                                         │ pip install, as a job
┌─────────────────────────────┐   PIP_INDEX_URL          │
│ py-node-hub                 ├──────────────────────────┘
│ private registry            │
│ /python/<repo>/simple/      │◄──── Packages page: browse, suggest, upload
└─────────────────────────────┘
```

## Where the code is

| File | Role |
|---|---|
| [compute/pythons.ts](../../backend/src/compute/pythons.ts) | Finds Python versions |
| [compute/compute.service.ts](../../backend/src/compute/compute.service.ts) | `pythonFor`, `env`, `linkPlatform` |
| [execution/execution.controller.ts](../../backend/src/execution/execution.controller.ts) | Environment endpoints |
| [assets/pin_requirements.py](../../backend/assets/pin_requirements.py) | Updates `requirements.txt` |
| [registry/registry.service.ts](../../backend/src/registry/registry.service.ts) | Talks to the registry |
| [components/project/EnvTab.tsx](../../frontend/src/components/project/EnvTab.tsx), [components/PackageInput.tsx](../../frontend/src/components/PackageInput.tsx) | The UI |

## How it works

### Which Python runs the code?

`pythonFor(projectDir, project)` decides, and everything uses it: scripts, jobs, completion and the environment page.

1. The project's `.venv`, if it exists.
2. Otherwise the interpreter of the project's chosen version.
3. Otherwise the platform default.

`PYTHON_VERSIONS` lists additional interpreters. Each is started once to ask for its version. Users pick from the result and can never enter
a path, because a path would let them start any program on the server.

### Installing is a job

`pip install` can take minutes, print a lot and fail. So it is an ordinary batch job ([chapter 14](14-batch-jobs-and-slurm.md)), with a live log, a time
limit and the sandbox. "Synchronise" builds a chain of steps:

```
python -m venv --system-site-packages .venv
  && write _labx_platform.pth
  && .venv/bin/python -m pip install -r requirements.txt
  && register the environment as a notebook kernel
```

Package names are checked against a strict pattern, since they become part of a shell command.

### The `.pth` trick

The platform Python is itself a virtual environment. A `.venv` made from it with `--system-site-packages` sees the packages of the *base*
installation, not those of the platform environment. Users would have to install numpy again in each project.

Python reads files ending in `.pth` in `site-packages` and adds each listed folder to `sys.path`. LabX writes one that names the platform's
folders. The project's own packages come first and win. `linkPlatform` renews the file before each run, so it also repairs older environments and
follows a moved platform.

### Pinned versions

With "Update requirements.txt", `numpy` becomes `numpy==2.1.3`: the version that was really installed. Without a version, the same project
may behave differently next year. A version the user typed is kept.

### Notebook kernel of the project

`ipykernel install --prefix .venv` registers the environment as `labx-project`. `JUPYTER_PATH` tells the kernel server where to look. A notebook
that asks for the general `python3` gets this kernel if it exists.

### The registry

LabX stores no packages. It asks the hub through standard interfaces:

- **PEP 503 simple index**, an HTML page with links, for Python: the same one that pip uses.
- **npm registry format** for JavaScript packages.
- **The twine upload interface** for publishing.

A user can link a personal key. It is stored encrypted and passed to pip as part of `PIP_INDEX_URL`. Name suggestions come from the index, cached
for one minute per repository and key, because different keys may see different packages.

## Build it yourself

1. Create a venv by hand and print `sys.path` with and without `--system-site-packages`.
2. Write `pythonFor` and use it wherever code is started.
3. "Install" as a job that runs `pip install`.
4. List packages with `pip list --format=json`. `--local` shows only the project's own.
5. Set `PIP_INDEX_URL` to a private index. For practice, `python -m http.server` in a folder of wheels with the right structure is enough.
6. Read the simple index and add suggestions.
7. Several Python versions, and rebuilding the environment when the version changes.

See the `.pth` effect directly:

```bash
python -m venv demo
echo "$PWD/extra" > demo/lib/python3.12/site-packages/extra.pth
mkdir extra && echo 'hello = 42' > extra/mymod.py
demo/bin/python -c "import mymod; print(mymod.hello)"        # 42
```

## Design decisions

| Option | Benefit | Price |
|---|---|---|
| **venv plus shared platform packages** | Small and fast; common packages exist once | Projects depend on the platform's versions unless they install their own |
| A full environment per project | Fully reproducible | Several GB per project with scientific packages |
| Conda | Also non-Python libraries | Larger, slower, harder offline |
| Containers | Reproduces the whole system | Needs an image registry and a container runtime |

**Reproducibility has a limit here.** Packages that come from the platform are not in `requirements.txt` unless they are installed with pinning.
After a platform upgrade, a project may use a newer numpy.

**Security.** Installing a package runs its code. That is why installation happens in the sandbox. The user's registry key is visible to the
user's own code through the environment, so give keys only the rights they need.

## Scaling up

| Growth | Limit | Change |
|---|---|---|
| Many installations | Download and unpack each time | A shared pip cache on the same disk; `uv`, which links files instead of copying |
| Disk space | Large packages in many `.venv` folders | Put popular packages into the platform Python |
| Cluster | Thousands of small files on a network file system make imports slow | Platform Python on each node's local disk |
| Different needs | One platform environment for all | Several platform environments, for example "teaching" and "machine learning" |
| Registry load | One index request per keystroke | Already cached; keep the cache in Redis with several processes |

## Exercises

1. In a project with a `.venv`, print `sys.path` and find the entry that came from the `.pth` file.
2. Install a different numpy version in a project. Prove which one is imported, and explain why.
3. Add an "Export lock file" button that writes the exact versions of *all* packages the project uses, including those of the platform.
4. Replace pip with `uv` in the install job and measure the difference.
5. The endpoint `environment` starts `pip list` twice per request. Cache the result until something is installed.

**Check yourself:** why may users choose a version but not a path? Why does LabX keep the project's folder ahead of the platform's?
