// The import rule in README.md "Where code lives": src/client/ and src/build/
// may import src/utils/ but not each other, src/integrations/ (build-only, like
// src/build/) may not import src/client/ either, and src/utils/ imports only
// src/utils/ (plus the one service file README "Code shared with the
// services" allows).
// An Astro <script> block is browser code too, so it may not import src/build/
// or src/integrations/.
// And no browser code, src/client/ or a <script> block, may reach a module
// that imports a Node built-in or an astro:* virtual module (src/utils/
// taxonomy.ts reads astro:content, which only exists while pages render),
// directly or through other modules.
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { builtinModules } from 'node:module';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');

const FORBIDDEN = {
  'src/client': ['src/build', 'src/integrations'],
  'src/build': ['src/client'],
  'src/integrations': ['src/client'],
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

/**
 * Modules that cannot run in the browser, named in `from '...'`, a
 * side-effect `import '...'` or `import('...')`: Node built-ins (`node:fs`,
 * `fs`, `fs/promises`) and Astro's virtual modules (`astro:content`), which
 * exist only on the server while pages render.
 */
const NODE_BUILTINS = new Set(builtinModules);
const serverOnlyImports = (source) =>
  [...source.matchAll(/(?:\bfrom\s*|\bimport\s*\(\s*|\bimport\s+)(['"`])([^'"`./][^'"`]*)\1/g)]
    .map((match) => match[2])
    .filter((specifier) => specifier.startsWith('node:') || specifier.startsWith('astro:') || NODE_BUILTINS.has(specifier.split('/')[0]));

/**
 * The relative imports a bundle follows: all of them but whole `import type`
 * and `export type` statements, which are erased. (`import { type X }` is
 * kept, to be safe: the import itself can survive with nothing named.)
 */
const bundledImports = (source) =>
  relativeImports(source.replace(/^\s*(?:import|export)\s+type\s+(?:\{[^}]*\}|\*\s+as\s+\w+|\w+)\s+from\s*(['"`])[^'"`]+\1/gm, ''));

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
 * built-in or an astro:* module, e.g.
 * `src/client/a.ts -> src/utils/taxonomy.ts (astro:content)`. A
 * start is `{ file, via }`; `via`, if given, heads the path (an Astro file
 * whose <script> imports `file`). `read` and `isFile` are injectable for the
 * walker's own test.
 */
function serverOnlyReachableFrom(starts, read, isFile) {
  const found = [];
  const seen = new Set();
  const visit = (file, trail) => {
    if (seen.has(file)) return;
    seen.add(file);
    const source = read(file);
    const serverOnly = serverOnlyImports(source);
    if (serverOnly.length > 0) found.push(`${[...trail, file].join(' -> ')} (${serverOnly.join(', ')})`);
    for (const specifier of bundledImports(source)) {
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

test('src/client, src/build and src/integrations import only what the layout allows', () => {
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

test('Astro <script> blocks do not import src/build or src/integrations', () => {
  const found = [];
  for (const file of files('src', /\.astro$/)) {
    for (const specifier of scriptImports(readFileSync(join(root, file), 'utf8'))) {
      const target = repoPath(file, specifier);
      if (target.startsWith('src/build/') || target.startsWith('src/integrations/')) found.push(`${file} <script> imports ${target}`);
    }
  }
  assert.deepEqual(found, []);
});

test('should follow imports through other modules to one that uses Node or astro:content', () => {
  const fake = {
    'src/client/a.ts': "import { b } from '../utils/b';",
    'src/utils/b.ts': "export { glossaryHref } from './glossary.ts';",
    'src/utils/glossary.ts': "import fs from 'node:fs';\nimport path from 'path';",
    'src/utils/pure.ts': "import { z } from 'astro/zod';",
    'src/client/c.ts': "import { d } from '../utils/d.ts';",
    'src/utils/d.ts': "import type { Taxonomy } from './taxonomy.ts';\nimport { e } from './e.ts';",
    'src/utils/e.ts': "export { f } from './taxonomy.ts';",
    'src/utils/taxonomy.ts': "import { getEntry, type CollectionEntry } from 'astro:content';",
    'src/client/g.ts': "import type { Taxonomy } from '../utils/taxonomy.ts';\nexport type { Entry } from '../utils/taxonomy.ts';",
    'src/client/h.ts': "export type Foo = Bar\nimport { b } from '../utils/taxonomy.ts';",
    'src/client/i.ts': "export type Foo = { a: A }\nexport { f } from '../utils/taxonomy.ts';",
    'src/client/j.ts': "import type {\n  A,\n  B,\n} from '../utils/taxonomy.ts';\nimport type * as T from '../utils/taxonomy.ts';\nimport type Default from '../utils/taxonomy.ts';",
  };
  const read = (file) => fake[file];
  const isFile = (file) => file in fake;
  assert.deepEqual(serverOnlyReachableFrom([{ file: 'src/client/a.ts' }], read, isFile), [
    'src/client/a.ts -> src/utils/b.ts -> src/utils/glossary.ts (node:fs, path)',
  ]);
  assert.deepEqual(serverOnlyReachableFrom([{ file: 'src/utils/b.ts', via: 'src/pages/p.astro <script>' }], read, isFile), [
    'src/pages/p.astro <script> -> src/utils/b.ts -> src/utils/glossary.ts (node:fs, path)',
  ]);
  assert.deepEqual(serverOnlyReachableFrom([{ file: 'src/utils/pure.ts' }], read, isFile), []);
  assert.deepEqual(
    serverOnlyReachableFrom([{ file: 'src/client/c.ts' }], read, isFile),
    ['src/client/c.ts -> src/utils/d.ts -> src/utils/e.ts -> src/utils/taxonomy.ts (astro:content)'],
    'found through a value import, not the type-only one'
  );
  assert.deepEqual(serverOnlyReachableFrom([{ file: 'src/client/g.ts' }], read, isFile), [], 'type-only imports are erased');
  assert.deepEqual(serverOnlyReachableFrom([{ file: 'src/client/j.ts' }], read, isFile), [], 'in every form');
  for (const file of ['src/client/h.ts', 'src/client/i.ts']) {
    assert.deepEqual(
      serverOnlyReachableFrom([{ file }], read, isFile),
      [`${file} -> src/utils/taxonomy.ts (astro:content)`],
      'a type alias is not an import: the value import after it still counts'
    );
  }
});

test('browser code never reaches a module that imports a Node built-in or astro:*', () => {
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
  assert.deepEqual(serverOnlyReachableFrom(starts, read, isFile), []);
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
