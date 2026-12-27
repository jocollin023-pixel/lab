"""LabX code completion worker (one per project, started by backend/src/compute/completion.service.ts).

Usage: python complete_server.py <project_dir> [<target_python>]

Reads one JSON request per line on stdin:
    {"id": 1, "source": "...", "line": 3, "column": 10, "path": "/proj/main.py"}
(line counted from 1, column from 0) and writes one JSON answer per line on stdout:
    {"id": 1, "items": [{"name": "array", "type": "function"}, ...]}

It runs in the platform Python, which has jedi (it comes with ipykernel). <target_python> is the project's
.venv interpreter (or its chosen Python version): jedi then resolves imports against that interpreter's packages.
jedi analyses the code statically; it never runs the user's script.
"""
import json
import os
import sys
import time

LIMIT = 200
# jedi labels names it cannot resolve (lazy imports, as numpy.array) "module"; that many are checked, within that time
CHECK_MODULES = 20
CHECK_SECONDS = 0.3


def main():
    project_dir = sys.argv[1] if len(sys.argv) > 1 else os.getcwd()
    target = sys.argv[2] if len(sys.argv) > 2 else ''
    out = sys.stdout
    try:
        import jedi
    except Exception as e:  # no jedi: answer every request with nothing, so the editor falls back to its own words
        for line in sys.stdin:
            try:
                rid = json.loads(line).get('id')
            except Exception:
                continue
            out.write(json.dumps({'id': rid, 'items': [], 'error': 'jedi not available: %s' % e}) + '\n')
            out.flush()
        return

    environment = None
    if target and os.path.exists(target):
        try:
            environment = jedi.create_environment(target, safe=False)
            environment._get_subprocess()  # fail now (unsupported version…) rather than on every request
        except Exception:
            environment = None
    project = jedi.Project(project_dir, environment_path=None)

    for line in sys.stdin:
        try:
            req = json.loads(line)
        except Exception:
            continue
        rid = req.get('id')
        try:
            script = jedi.Script(code=str(req.get('source', '')), path=req.get('path') or None,
                                 project=project, environment=environment)
            comps = script.complete(int(req.get('line', 1)), int(req.get('column', 0)))
            # in an import statement every candidate is a module: nothing to check
            source_lines = str(req.get('source', '')).split('\n')
            row = int(req.get('line', 1)) - 1
            in_import = 0 <= row < len(source_lines) and source_lines[row].lstrip().startswith(('import ', 'from '))
            items = []
            checked, deadline = 0, time.monotonic() + CHECK_SECONDS
            for c in comps[:LIMIT]:
                kind = c.type
                if kind == 'module' and not in_import:
                    if checked < CHECK_MODULES and time.monotonic() < deadline:
                        checked += 1
                        try:
                            kinds = {d.type for d in c.infer()}
                        except Exception:
                            kinds = set()
                        kind = kinds.pop() if len(kinds) == 1 else ('module' if 'module' in kinds else '')
                    else:
                        kind = ''
                items.append({'name': c.name, 'type': kind})
            out.write(json.dumps({'id': rid, 'items': items}) + '\n')
        except Exception as e:  # a position jedi cannot handle: no suggestions, keep serving
            out.write(json.dumps({'id': rid, 'items': [], 'error': str(e)[:200]}) + '\n')
        out.flush()


if __name__ == '__main__':
    main()
