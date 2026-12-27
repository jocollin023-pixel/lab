import { execFileSync } from 'child_process';
import * as fs from 'fs';
import * as path from 'path';
import { config } from '../config';

/**
 * The Python versions projects can use.
 *
 * PYTHON_BIN is the platform default. PYTHON_VERSIONS lists more interpreters, as paths separated by commas
 * (or the OS path separator): /opt/python3.11/bin/python3.11,/opt/python3.13/bin/python3.13
 * Each interpreter is asked for its version once; a project picks one by its minor version ("3.11").
 * Interpreters that cannot be run are listed as unavailable and never used.
 */
export interface Interpreter {
  /** minor version, the id a project stores: "3.11" */
  id: string;
  /** full version: "3.11.9" */
  version: string;
  path: string;
  default: boolean;
  available: boolean;
  error?: string;
}

let cache: Interpreter[] | null = null;

function probe(bin: string): { version: string } | { error: string } {
  try {
    const out = execFileSync(bin, ['-c', 'import sys; print("%d.%d.%d" % sys.version_info[:3])'], {
      encoding: 'utf8',
      timeout: 15_000,
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    }).trim();

    if (!/^\d+\.\d+\.\d+$/.test(out)) return { error: `unexpected output: ${out.slice(0, 80)}` };

    return { version: out };
  } catch (e: any) {
    return {
      error: String(e?.code === 'ENOENT' ? 'not found' : e?.message || e)
        .split('\n')[0]
        .slice(0, 200),
    };
  }
}

/** Configured interpreters, the default first. Detected once; `refresh` detects again. */
export function interpreters(refresh = false): Interpreter[] {
  if (cache && !refresh) return cache;

  const extra = (config.compute.pythonVersions || '')
    .split(/[,;\n]/)
    .map((s) => s.trim())
    .filter(Boolean);
  const out: Interpreter[] = [];
  const seen = new Set<string>();

  [config.compute.python, ...extra].forEach((bin, i) => {
    const r = probe(bin);

    if ('error' in r) {
      out.push({ id: '', version: '', path: bin, default: i === 0, available: false, error: r.error });

      return;
    }

    const id = r.version.split('.').slice(0, 2).join('.');

    if (seen.has(id)) return; // one interpreter per minor version: the first listed wins

    seen.add(id);
    out.push({ id, version: r.version, path: bin, default: i === 0, available: true });
  });
  cache = out;

  return out;
}

export function defaultInterpreter(): Interpreter {
  const all = interpreters();

  return (
    all.find((p) => p.default && p.available) ||
    all.find((p) => p.available) || {
      id: '',
      version: '',
      path: config.compute.python,
      default: true,
      available: false,
    }
  );
}

/** The interpreter of a project: its chosen version if this server has it, else the default */
export function interpreterFor(project: { pythonVersion?: string | null } | null | undefined): Interpreter {
  const want = project?.pythonVersion;

  if (want) {
    const p = interpreters().find((x) => x.available && x.id === want);

    if (p) return p;
  }

  return defaultInterpreter();
}

export function availableVersion(id: string): boolean {
  return interpreters().some((p) => p.available && p.id === id);
}

/** Python version of an existing virtual environment ("3.11.9"), from its pyvenv.cfg; '' when unknown */
export function venvVersion(venvDir: string): string {
  try {
    const cfg = fs.readFileSync(path.join(venvDir, 'pyvenv.cfg'), 'utf8');
    const m = cfg.match(/^\s*(?:version|version_info)\s*=\s*(\d+\.\d+(?:\.\d+)?)/m);

    return m ? m[1] : '';
  } catch {
    return '';
  }
}

export const minorOf = (v: string) => v.split('.').slice(0, 2).join('.');
