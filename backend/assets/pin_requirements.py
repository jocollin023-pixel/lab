"""Record installed packages in requirements.txt with their versions (run by the "pip install" job, see
ExecutionController.install). The job passes this file's text in LABX_PIN_REQUIREMENTS and runs, in the project's
.venv:  python -c "import os;exec(os.environ['LABX_PIN_REQUIREMENTS'])" requirements.txt numpy scipy>=1.13 ...

- a bare name is written as name==<installed version> ("numpy" -> "numpy==2.5.5");
- a specification with a version ("scipy>=1.13") is written as typed: that is the user's choice;
- an existing line for the same package is replaced in place, otherwise the line is added at the end.
"""
import os
import re
import sys
from importlib import metadata

NAME = re.compile(r'\s*([A-Za-z0-9][A-Za-z0-9._-]*)(\[[^\]]*\])?')


def norm(name):
    return re.sub(r'[-_.]+', '-', name).lower()


def name_of(spec):
    m = NAME.match(spec)
    return (m.group(1), m.group(2) or '') if m else ('', '')


def main():
    req, specs = sys.argv[1], sys.argv[2:]
    lines = []
    if os.path.exists(req):
        with open(req, encoding='utf-8') as f:
            lines = f.read().splitlines()
    for spec in specs:
        name, extras = name_of(spec)
        if not name:
            continue
        if re.search(r'[<>=!~@]', spec):
            line = spec.strip()
        else:
            try:
                line = '%s%s==%s' % (name, extras, metadata.version(name))
            except metadata.PackageNotFoundError:
                line = spec.strip()
        key = norm(name)
        for i, existing in enumerate(lines):
            body = existing.split('#', 1)[0]
            if body.strip() and not body.lstrip().startswith('-') and norm(name_of(body)[0]) == key:
                lines[i] = line
                break
        else:
            lines.append(line)
        print('requirements.txt: %s' % line)
    with open(req, 'w', encoding='utf-8', newline='\n') as f:
        f.write('\n'.join(lines) + '\n')


main()
