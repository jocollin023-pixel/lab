import * as path from 'path';
import { config } from '../config';

/**
 * Notebook outputs are never committed. Every git the platform runs (its own git operations and the project
 * terminal) gets a "clean" filter for *.ipynb: as git stages a notebook it stores it without outputs and
 * execution counts, while the file on disk keeps them. Git applies the same filter to status and diff, so a
 * notebook whose only change is its outputs does not show as modified.
 *
 * The filter is given through GIT_CONFIG_* environment variables (git ≥ 2.31) and a global attributes file,
 * so nothing is written into the project. A project turns it off with its "stripNotebookOutputs" setting, or per
 * file with `-filter` in its .gitattributes.
 */
export const NBSTRIP_SCRIPT = path.resolve(__dirname, '..', '..', 'assets', 'nbstrip.py');
export const NBSTRIP_ATTRIBUTES = path.resolve(__dirname, '..', '..', 'assets', 'nbstrip.gitattributes');

/** files the filter needs, readable inside the user-code sandbox */
export const NBSTRIP_FILES = [NBSTRIP_SCRIPT, NBSTRIP_ATTRIBUTES];

const shq = (s: string) => `'${s.replace(/\\/g, '/').replace(/'/g, `'\\''`)}'`;

/** Environment that makes git strip notebook outputs; empty when the project turned stripping off */
export function nbstripGitEnv(enabled = true): Record<string, string> {
  if (!enabled) return {};

  const pairs: [string, string][] = [
    ['core.attributesFile', NBSTRIP_ATTRIBUTES.replace(/\\/g, '/')],
    ['filter.labx-nbstrip.clean', `${shq(config.compute.python)} ${shq(NBSTRIP_SCRIPT)}`],
    // a filter that fails stops the commit instead of storing the outputs
    ['filter.labx-nbstrip.required', 'true'],
  ];
  const env: Record<string, string> = { GIT_CONFIG_COUNT: String(pairs.length) };

  pairs.forEach(([k, v], i) => {
    env[`GIT_CONFIG_KEY_${i}`] = k;
    env[`GIT_CONFIG_VALUE_${i}`] = v;
  });

  return env;
}
