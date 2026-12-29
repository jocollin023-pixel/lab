#!/usr/bin/env node
/**
 * Converts Markdown files to standalone HTML pages (styles inlined, light and dark, no internet needed).
 * Uses the Markdown packages of frontend/, so run `npm install` there first.
 *
 *   node scripts/md-to-html.mjs docs/DEPLOY.md           # writes docs/DEPLOY.html
 *   node scripts/md-to-html.mjs docs README.md           # folders are searched recursively
 *   node scripts/md-to-html.mjs docs --out build/docs    # writes to another folder, keeping the structure
 *
 * Headings get the same ids as on GitHub, and links between files converted in the same run point to the .html pages.
 * HTML inside the Markdown is kept as is, scripts included: only convert files you trust.
 */
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const USAGE = 'Usage: node scripts/md-to-html.mjs <file.md | folder>... [--out <folder>]';
/** Marks our own pages, so that a hand-written .html is never overwritten */
const GENERATOR = '<meta name="generator" content="labx md-to-html">';
const SKIPPED_FOLDERS = new Set(['node_modules', 'venv', '__pycache__']);
const VOID_TAGS = new Set(['br', 'hr', 'img', 'input']);

const CSS = `
:root { color-scheme: light dark; --fg: #1f2328; --bg: #fff; --soft: #f6f8fa; --line: #d1d9e0; --muted: #59636e; --link: #0969da; }
@media (prefers-color-scheme: dark) {
  :root { --fg: #e6edf3; --bg: #0d1117; --soft: #161b22; --line: #30363d; --muted: #9198a1; --link: #4493f8; }
}
body { max-width: 860px; margin: 0 auto; padding: 32px 20px 80px; color: var(--fg); background: var(--bg);
  font: 16px/1.6 system-ui, -apple-system, "Segoe UI", sans-serif; overflow-wrap: break-word; }
h1, h2, h3, h4, h5, h6 { margin: 1.6em 0 .6em; line-height: 1.25; }
h1, h2 { padding-bottom: .3em; border-bottom: 1px solid var(--line); }
a { color: var(--link); }
img { max-width: 100%; }
hr { border: 0; border-top: 1px solid var(--line); margin: 2em 0; }
code { font: .875em/1.5 ui-monospace, Consolas, Menlo, monospace; background: var(--soft); padding: .15em .35em; border-radius: 5px; }
pre { background: var(--soft); border: 1px solid var(--line); border-radius: 6px; padding: 14px; overflow-x: auto; }
pre code, pre code.hljs { padding: 0; background: none; overflow: visible; }
table { display: block; max-width: 100%; overflow-x: auto; border-collapse: collapse; }
th, td { border: 1px solid var(--line); padding: 6px 12px; }
th { background: var(--soft); }
blockquote { margin: 1em 0; padding: 0 1em; color: var(--muted); border-left: 4px solid var(--line); }
summary { cursor: pointer; }
.contains-task-list { list-style: none; padding-left: 1em; }
.sr-only { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); }
@media print { body { max-width: none; padding: 0; } pre { white-space: pre-wrap; } }
`;

const requireFrontend = createRequire(path.join(ROOT, 'frontend', 'package.json'));

const importFrontend = async (name) => {
  try {
    return await import(pathToFileURL(requireFrontend.resolve(name)).href);
  } catch (error) {
    throw new Error(`Cannot load "${name}": run "npm install" in frontend/ first (${error.message})`);
  }
};

const escapeText = (text) => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const escapeAttribute = (text) => escapeText(text).replace(/"/g, '&quot;');

const textOf = (node) => (node.type === 'text' ? node.value : (node.children ?? []).map(textOf).join(''));

const visitElements = (node, visitor) => {
  if (node.type === 'element') visitor(node);

  for (const child of node.children ?? []) visitElements(child, visitor);
};

/** Turns the parsed HTML tree into text; `raw` nodes are HTML written in the Markdown itself. */
const serialize = (node, attributes) => {
  if (node.type === 'text') return escapeText(node.value);

  if (node.type === 'raw') return node.value;

  const content = (node.children ?? []).map((child) => serialize(child, attributes)).join('');

  if (node.type !== 'element') return content;

  const attrs = Object.entries(node.properties ?? {})
    .filter(([, value]) => value !== null && value !== undefined && value !== false)
    .map(([key, value]) => {
      const name = attributes.find(attributes.html, key).attribute;

      if (value === true) return ` ${name}`;

      return ` ${name}="${escapeAttribute(Array.isArray(value) ? value.join(' ') : String(value))}"`;
    })
    .join('');

  return VOID_TAGS.has(node.tagName) ? `<${node.tagName}${attrs}>` : `<${node.tagName}${attrs}>${content}</${node.tagName}>`;
};

/** Same ids as GitHub: lower case, punctuation dropped, spaces to dashes, -1, -2… for repeated headings. */
const addHeadingIds = (tree) => {
  const used = new Set();

  visitElements(tree, (node) => {
    if (!/^h[1-6]$/.test(node.tagName) || node.properties.id) return;

    const slug = textOf(node).trim().toLowerCase().replace(/[^\p{L}\p{M}\p{N}\p{Pc}\- ]/gu, '').replace(/ /g, '-');
    let id = slug;

    for (let n = 1; used.has(id); n++) id = `${slug}-${n}`;

    used.add(id);
    node.properties.id = id;
  });
};

const safeDecode = (text) => {
  try {
    return decodeURIComponent(text);
  } catch {
    return text;
  }
};

/** Relative links keep working from the output folder; links to files converted in this run go to their page. */
const rewriteUrl = (url, source, outputs) => {
  if (/^([a-z][a-z\d+.-]*:|[/#?])/i.test(url) || url === '') return url;

  const [, file, suffix] = url.match(/^([^?#]*)(.*)$/s);
  const target = path.resolve(path.dirname(source), safeDecode(file));
  const relative = path.relative(path.dirname(outputs.get(source)), outputs.get(target) ?? target);

  // Another Windows drive: there is no relative path
  if (path.isAbsolute(relative)) return pathToFileURL(relative).href + suffix;

  const encoded = relative.split(path.sep).map(encodeURIComponent).join('/') || '.';

  return encoded + (/\/$/.test(file) ? '/' : '') + suffix;
};

const findMarkdown = (folder) =>
  fs.readdirSync(folder, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(folder, entry.name);

    if (entry.isDirectory()) return entry.name.startsWith('.') || SKIPPED_FOLDERS.has(entry.name) ? [] : findMarkdown(full);

    return /\.md$/i.test(entry.name) ? [full] : [];
  });

const collectSources = (inputs) => {
  const files = inputs.flatMap((input) => {
    const full = path.resolve(input);

    if (!fs.existsSync(full)) throw new Error(`Not found: ${input}`);

    if (fs.statSync(full).isDirectory()) return findMarkdown(full);

    if (!/\.md$/i.test(full)) throw new Error(`Not a .md file: ${input}`);

    return [full];
  });

  return [...new Set(files)];
};

const commonFolder = (files) => {
  let folder = path.dirname(files[0]);

  const contains = (file) => {
    const relative = path.relative(folder, file);

    return relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative);
  };

  while (!files.every(contains)) {
    if (folder === path.dirname(folder)) throw new Error('With --out, all files must be on the same drive');

    folder = path.dirname(folder);
  }

  return folder;
};

const createConverter = async () => {
  const [{ unified }, parse, gfm, toHtmlTree, highlight, attributes] = await Promise.all(
    ['unified', 'remark-parse', 'remark-gfm', 'remark-rehype', 'rehype-highlight', 'property-information'].map(importFrontend),
  );
  const processor = unified()
    .use(parse.default)
    .use(gfm.default)
    .use(toHtmlTree.default, { allowDangerousHtml: true })
    .use(highlight.default);
  const theme = (name) => fs.readFileSync(requireFrontend.resolve(`highlight.js/styles/${name}.css`), 'utf8');
  const css = `${theme('github')}\n@media (prefers-color-scheme: dark) {\n${theme('github-dark')}\n}\n${CSS}`;

  return (source, outputs) => {
    const markdown = fs.readFileSync(source, 'utf8').replace(/^\uFEFF/, '');
    const tree = processor.runSync(processor.parse(markdown));
    let title = '';

    addHeadingIds(tree);
    visitElements(tree, (node) => {
      if (node.tagName === 'h1') title ||= textOf(node).trim();

      for (const key of ['href', 'src']) {
        if (typeof node.properties[key] === 'string') node.properties[key] = rewriteUrl(node.properties[key], source, outputs);
      }
    });

    return `<!DOCTYPE html>
<html>
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
${GENERATOR}
<title>${escapeText(title || path.parse(source).name)}</title>
<style>
${css}</style>
</head>
<body>
${serialize(tree, attributes)}
</body>
</html>
`;
  };
};

const main = async () => {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: { out: { type: 'string', short: 'o' }, help: { type: 'boolean', short: 'h' } },
  });

  if (values.help) {
    console.log(USAGE);

    return;
  }

  if (!positionals.length) throw new Error(USAGE);

  const sources = collectSources(positionals);

  if (!sources.length) throw new Error('No .md files found');

  const base = values.out === undefined ? null : commonFolder(sources);
  const outputs = new Map(
    sources.map((source) => {
      const page = source.replace(/\.md$/i, '.html');

      return [source, base === null ? page : path.resolve(values.out, path.relative(base, page))];
    }),
  );

  // Checked before anything is written
  for (const output of outputs.values()) {
    if (fs.existsSync(output) && !fs.readFileSync(output, 'utf8').includes(GENERATOR)) {
      throw new Error(`${output} exists and was not made by this script: move it or use --out`);
    }
  }

  const convert = await createConverter();

  for (const [source, output] of outputs) {
    const html = convert(source, outputs);

    fs.mkdirSync(path.dirname(output), { recursive: true });
    fs.writeFileSync(output, html);
    console.log(`${path.relative('.', source)} -> ${path.relative('.', output) || output}`);
  }
};

main().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
