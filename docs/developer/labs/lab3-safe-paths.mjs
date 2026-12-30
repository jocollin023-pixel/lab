// Lab 3: attack a naive path join, then the safe version (chapter 7).
// Run: node docs/developer/labs/lab3-safe-paths.mjs
// Everything happens in a temporary folder, which is deleted at the end.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'labx-lab3-')));
const project = path.join(base, 'projects', 'A');

fs.mkdirSync(project, { recursive: true });
fs.mkdirSync(path.join(base, 'projects', 'A-secret'));
fs.writeFileSync(path.join(project, 'main.py'), 'print("my own file")');
fs.writeFileSync(path.join(base, '.env'), 'DB_PASSWORD=hunter2');
fs.writeFileSync(path.join(base, 'projects', 'A-secret', 'x.txt'), 'another project');

// A link inside the project that points outside. "junction" works on Windows without special rights.
fs.symlinkSync(base, path.join(project, 'link'), 'junction');

const naive = (root, relative) => path.join(root, relative);

// Looks right, but "/projects/A-secret" also starts with "/projects/A"
function prefixOnly(root, relative) {
  const full = path.resolve(root, relative);

  if (!full.startsWith(root)) throw new Error('outside the project');

  return full;
}

function safeJoin(root, relative) {
  if (relative.includes('\0')) throw new Error('invalid path');

  const inside = (p) => p === root || p.startsWith(root + path.sep);
  const full = path.resolve(root, relative);

  if (!inside(full)) throw new Error('outside the project');

  // Follow links: resolve the nearest part that exists
  let existing = full;

  while (!fs.existsSync(existing)) existing = path.dirname(existing);

  if (!inside(fs.realpathSync(existing))) throw new Error('a link leaves the project');

  return full;
}

const attacks = ['main.py', '../../.env', '../A-secret/x.txt', 'link/.env'];

try {
  for (const [name, join] of Object.entries({ naive, prefixOnly, safeJoin })) {
    console.log(`\n${name}`);

    for (const attack of attacks) {
      let result;

      try {
        result = 'READ     ' + fs.readFileSync(join(project, attack), 'utf8');
      } catch (e) {
        result = 'refused  ' + e.message;
      }

      console.log(`  ${attack.padEnd(18)} ${result}`);
    }
  }
} finally {
  fs.unlinkSync(path.join(project, 'link')); // remove the link first, not what it points to
  fs.rmSync(base, { recursive: true, force: true });
}
