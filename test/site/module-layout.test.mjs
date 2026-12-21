// The import rule in README.md "Where code lives": src/client/ and src/build/
// may import src/utils/ but not each other, and src/utils/ imports only
// src/utils/ (plus the one service file README "Code shared with the
// services" allows).
// An Astro <script> block is browser code too, so it may not import src/build/.
// And no browser code, src/client/ or a <script> block, may reach a module
// that imports a Node built-in (src/utils/glossary.ts reads files with
// node:fs), directly or through other modules.
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { builtinModules } from 'node:module';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');

const FORBIDDEN = {
  'src/client': ['src/build'],
  'src/build': ['src/client'],
};

/**
 * The imports from src/utils/ that leave the folder on purpose: README "Code
 * shared with the services" lets meetupDates.ts, and only it, import the
 * meetup time zone helpers.
 */
const UTILS_EXCEPTIONS = new Set(['src/utils/meetupDates.ts -> services/submissions/time-zone.mjs']);

function* files(dir, pattern) {
  for (const entry of readdirSync(join(root, dir), { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) yield* files(path, pattern);
    else if (pattern.test(entry.name)) yield path;
  }
}

/**
 * Relative specifiers in `import ... from '...'`, `export ... from '...'`,
 * a side-effect `import '...'` and `import('...')`, with any kind of quote.
 */
const relativeImports = (source) =>
  [...source.matchAll(/(?:\bfrom\s*|\bimport\s*\(\s*|\bimport\s+)(['"`])(\.{1,2}\/[^'"`]+)\1/g)].map((match) => match[2]);

/** The bodies of an Astro file's <script> blocks, which Astro bundles for the browser. */
const scriptBlocks = (source) => [...source.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/g)].map((match) => match[1]);

/**
 * Every relative module an Astro file's <script> tags load: the imports in
 * their bodies, and a relative `src`, which Astro bundles too unless the tag
 * is `is:inline`.
 */
const scriptImports = (source) => [
  ...scriptBlocks(source).flatMap(relativeImports),
  ...[...source.matchAll(/<script\b([^>]*)>/g)]
    .map((match) => match[1])
    .filter((attrs) => !/\bis:inline\b/.test(attrs))
    .map((attrs) => /\bsrc\s*=\s*(['"])(\.{1,2}\/[^'"]+)\1/.exec(attrs)?.[2])
    .filter(Boolean),
];

/** Node built-ins named in `from '...'`, a side-effect `import '...'` or `import('...')`: `node:fs`, `fs`, `fs/promises`. */
const NODE_BUILTINS = new Set(builtinModules);
const nodeImports = (source) =>
  [...source.matchAll(/(?:\bfrom\s*|\bimport\s*\(\s*|\bimport\s+)(['"`])([^'"`./][^'"`]*)\1/g)]
    .map((match) => match[2])
    .filter((specifier) => specifier.startsWith('node:') || NODE_BUILTINS.has(specifier.split('/')[0]));

/**
 * The repo file a relative specifier names, trying the extensions a bundler
 * would when it has none.
 */
const resolveImport = (file, specifier, isFile) => {
  const base = repoPath(file, specifier.replace(/[?#].*$/, ''));
  return ['', '.ts', '.mjs', '.js', '/index.ts'].map((suffix) => base + suffix).find(isFile);
};

/**
 * Follow relative imports from each start file through every module it
 * reaches, and list each path that ends at a module importing a Node
 * built-in, e.g. `src/client/a.ts -> src/utils/glossary.ts (node:fs)`. A
 * start is `{ file, via }`; `via`, if given, heads the path (an Astro file
 * whose <script> imports `file`). `read` and `isFile` are injectable for the
 * walker's own test.
 */
function nodeReachableFrom(starts, read, isFile) {
  const found = [];
  const seen = new Set();
  const visit = (file, trail) => {
    if (seen.has(file)) return;
    seen.add(file);
    const source = read(file);
    const builtins = nodeImports(source);
    if (builtins.length > 0) found.push(`${[...trail, file].join(' -> ')} (${builtins.join(', ')})`);
    for (const specifier of relativeImports(source)) {
      const target = resolveImport(file, specifier, isFile);
      if (target) visit(target, [...trail, file]);
    }
  };
  for (const { file, via } of starts) visit(file, via ? [via] : []);
  return found;
}

const repoPath = (file, specifier) => relative(root, resolve(root, dirname(file), specifier)).replaceAll('\\', '/');

test('should read relative imports: static, side-effect and dynamic', () => {
  const source = [
    "import { a } from '../build/ogImage.ts';",
    "import type { B } from './b.ts';",
    "import '../build/side-effect.ts';",
    "const c = await import('../client/c.ts');",
    'const d = await import(`../client/d.ts?copy=${n}`);',
    "import x from 'leaflet';",
  ].join('\n');
  assert.deepEqual(relativeImports(source), ['../build/ogImage.ts', './b.ts', '../build/side-effect.ts', '../client/c.ts', '../client/d.ts?copy=${n}']);
});

test('should read only the <script> blocks of an Astro file', () => {
  const astro = "---\nimport { qrPath } from '../build/qr.ts';\n---\n<p>Hi</p>\n<script>\n  import { setUpModals } from '../client/modal.ts';\n  setUpModals();\n</script>";
  assert.deepEqual(scriptBlocks(astro).flatMap(relativeImports), ['../client/modal.ts']);
});

test('should read the src of a bundled <script> tag, but not of an is:inline one', () => {
  const astro = '<script src="../client/a.ts"></script>\n<script is:inline src="../client/b.js"></script>\n<script src="https://example.com/c.js"></script>';
  assert.deepEqual(scriptImports(astro), ['../client/a.ts']);
});

test('src/client and src/build import only what the layout allows', () => {
  const found = [];
  for (const [dir, banned] of Object.entries(FORBIDDEN)) {
    for (const file of files(dir, /\.(ts|mjs|js)$/)) {
      for (const specifier of relativeImports(readFileSync(join(root, file), 'utf8'))) {
        const target = repoPath(file, specifier);
        if (banned.some((folder) => target.startsWith(`${folder}/`))) found.push(`${file} imports ${target}`);
      }
    }
  }
  assert.deepEqual(found, []);
});

test('src/utils imports nothing outside src/utils', () => {
  const found = [];
  for (const file of files('src/utils', /\.(ts|mjs|js)$/)) {
    for (const specifier of relativeImports(readFileSync(join(root, file), 'utf8'))) {
      const target = repoPath(file, specifier);
      if (target.startsWith('src/utils/') || UTILS_EXCEPTIONS.has(`${file} -> ${target}`)) continue;
      found.push(`${file} imports ${target}`);
    }
  }
  assert.deepEqual(
    found,
    [],
    `src/utils/ may import only src/utils/ (README "Where code lives"). Move what these modules need into src/utils/:\n${found.join('\n')}`
  );
});

test('Astro <script> blocks do not import src/build', () => {
  const found = [];
  for (const file of files('src', /\.astro$/)) {
    for (const specifier of scriptImports(readFileSync(join(root, file), 'utf8'))) {
      const target = repoPath(file, specifier);
      if (target.startsWith('src/build/')) found.push(`${file} <script> imports ${target}`);
    }
  }
  assert.deepEqual(found, []);
});

test('should follow imports through other modules to one that uses Node', () => {
  const fake = {
    'src/client/a.ts': "import { b } from '../utils/b';",
    'src/utils/b.ts': "export { glossaryHref } from './glossary.ts';",
    'src/utils/glossary.ts': "import fs from 'node:fs';\nimport path from 'path';",
    'src/utils/pure.ts': "import { z } from 'astro/zod';",
  };
  const read = (file) => fake[file];
  const isFile = (file) => file in fake;
  assert.deepEqual(nodeReachableFrom([{ file: 'src/client/a.ts' }], read, isFile), [
    'src/client/a.ts -> src/utils/b.ts -> src/utils/glossary.ts (node:fs, path)',
  ]);
  assert.deepEqual(nodeReachableFrom([{ file: 'src/utils/b.ts', via: 'src/pages/p.astro <script>' }], read, isFile), [
    'src/pages/p.astro <script> -> src/utils/b.ts -> src/utils/glossary.ts (node:fs, path)',
  ]);
  assert.deepEqual(nodeReachableFrom([{ file: 'src/utils/pure.ts' }], read, isFile), []);
});

test('browser code never reaches a module that imports a Node built-in', () => {
  const read = (file) => readFileSync(join(root, file), 'utf8');
  const isFile = (file) => existsSync(join(root, file)) && statSync(join(root, file)).isFile();
  const starts = [...files('src/client', /\.(ts|mjs|js)$/)].map((file) => ({ file }));
  for (const astro of files('src', /\.astro$/)) {
    for (const specifier of scriptImports(read(astro))) {
      const file = resolveImport(astro, specifier, isFile);
      if (file) starts.push({ file, via: `${astro} <script>` });
    }
  }
  assert.ok(starts.length > 0, 'found browser code to check');
  assert.deepEqual(nodeReachableFrom(starts, read, isFile), []);
});

// README "TypeScript and plain JavaScript": import another module with its
// `.ts` extension. Node runs these modules directly (tests, scripts), and it
// only resolves a relative import that names the file.
test('every relative import of a TypeScript module under src/ names its .ts extension', () => {
  const missing = [];
  for (const file of files('src', /\.(ts|astro)$/)) {
    for (const specifier of relativeImports(readFileSync(join(root, file), 'utf8'))) {
      if (/\.[a-z]+$/i.test(specifier)) continue;
      if (existsSync(resolve(root, dirname(file), `${specifier}.ts`))) missing.push(`${file}: '${specifier}'`);
    }
  }
  assert.deepEqual(missing, [], `add the .ts extension:\n${missing.join('\n')}`);
});
