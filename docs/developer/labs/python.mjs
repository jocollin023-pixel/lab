// Shared by labs 6 and 9: finds a Python. Set PYTHON to choose one yourself.
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

export const repoFile = (relative) => fileURLToPath(new URL(`../../../${relative}`, import.meta.url));

export function findPython() {
  const candidates = [
    process.env.PYTHON,
    ...['data/python/bin/python', 'data/python/Scripts/python.exe'].map(repoFile).filter((file) => existsSync(file)),
    'python3',
    'python',
  ].filter(Boolean);
  const found = candidates.find((candidate) => spawnSync(candidate, ['--version']).status === 0);

  if (!found) throw new Error('Python not found. Set the variable PYTHON to its path.');

  return found;
}
