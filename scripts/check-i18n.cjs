// Lists t('...') strings in frontend/src that have no Russian translation in src/lib/i18n-ru.ts.
// Usage: node scripts/check-i18n.cjs [frontend-dir] [unused]   (exit code 1 when something is missing)
const fs = require('fs'), path = require('path');
const root = path.resolve(process.argv[2] || path.join(__dirname, '..', 'frontend'));
const ru = fs.readFileSync(path.join(root, 'src/lib/i18n-ru.ts'), 'utf8');
const keys = new Set([...ru.matchAll(/^\s*'((?:[^'\\]|\\.)*)':/gm)].map((m) => m[1].replace(/\\'/g, "'")));
const used = new Map();
const walk = (d) => fs.readdirSync(d, { withFileTypes: true }).forEach((e) => {
  const p = path.join(d, e.name);
  if (e.isDirectory()) walk(p);
  else if (/\.tsx?$/.test(e.name) && !p.includes('i18n')) {
    const s = fs.readFileSync(p, 'utf8');
    for (const m of s.matchAll(/\bt\(\s*'((?:[^'\\]|\\.)*)'/g)) used.set(m[1].replace(/\\'/g, "'"), p.replace(root, ''));
  }
});
walk(path.join(root, 'src'));
const missing = [...used].filter(([k]) => !keys.has(k));
const unused = [...keys].filter((k) => !used.has(k));
console.log(`used ${used.size}, ru keys ${keys.size}, missing ${missing.length}, unused ${unused.length}`);
missing.forEach(([k, f]) => console.log('MISSING', JSON.stringify(k), f));
if (process.argv[3] === 'unused') unused.forEach((k) => console.log('UNUSED', JSON.stringify(k)));
process.exitCode = missing.length ? 1 : 0;
