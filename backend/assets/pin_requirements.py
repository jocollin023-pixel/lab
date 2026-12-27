"""Record installed packages in requirements.txt with their versions (run by the "pip install" job, see
ExecutionController.install). The job passes this file's text in LABX_PIN_REQUIREMENTS and runs, in the project's
.venv:  python -c "import os;exec(os.environ['LABX_PIN_REQUIREMENTS'])" requirements.txt numpy scipy>=1.13 ...

- a bare name is written as name==<installed version> ("numpy" -> "numpy==2.5.5");
- a specification with a version ("scipy>=1.13") is written as typed: that is the user's choice;
- an existing line for the same package is replaced in place, otherwise the line is added at the end.

After "pip uninstall" the job runs it with --remove first: the lines of those packages are deleted
(python -c "..." --remove requirements.txt numpy ...). Comments, blank lines and "-r"/"-e" lines stay.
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


def package_of(line):
    """The normalised package name a requirements line is about ('' for comments, blank and option lines)"""
    body = line.split('#', 1)[0]
    if not body.strip() or body.lstrip().startswith('-'):
        return ''
    return norm(name_of(body)[0])


def main():
    args = sys.argv[1:]
    remove = bool(args) and args[0] == '--remove'
    if remove:
        args = args[1:]
    req, specs = args[0], args[1:]
    lines = []
    if os.path.exists(req):
        with open(req, encoding='utf-8') as f:
            lines = f.read().splitlines()
    if remove:
        if not os.path.exists(req):
            return
        gone = {norm(name_of(s)[0]) for s in specs} - {''}
        kept = []
        for line in lines:
            if package_of(line) in gone:
                print('requirements.txt: removed %s' % line.strip())
            else:
                kept.append(line)
        with open(req, 'w', encoding='utf-8', newline='\n') as f:
            f.write('\n'.join(kept) + ('\n' if kept else ''))
        return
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
            if package_of(existing) == key:
                lines[i] = line
                break
        else:
            lines.append(line)
        print('requirements.txt: %s' % line)
    with open(req, 'w', encoding='utf-8', newline='\n') as f:
        f.write('\n'.join(lines) + '\n')


main()
