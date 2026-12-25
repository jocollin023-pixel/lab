"""Git clean filter: remove outputs from a Jupyter notebook as git stages it.

Reads the notebook on stdin and writes it without outputs, execution counts and per-run cell metadata.
The file on disk keeps its outputs: only what git stores is stripped. Anything that is not a valid
notebook passes through unchanged, so a broken file never blocks a commit.
The JSON layout matches the platform's notebook writer (indent 1, UTF-8, trailing newline), so a
notebook whose only change is its outputs shows no difference in git.
"""
import json
import sys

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
        sys.stdout.buffer.write(raw)
        return
    out = json.dumps(strip(nb), indent=1, ensure_ascii=False) + '\n'
    sys.stdout.buffer.write(out.encode('utf-8'))


if __name__ == '__main__':
    main()
