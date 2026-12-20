// The import rule in README.md "Where code lives": src/client/ and src/build/
// may import src/utils/ but not each other, and src/utils/ imports neither.
// An Astro <script> block is browser code too, so it may not import src/build/.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');

const FORBIDDEN = {
  'src/client': ['src/build'],
  'src/build': ['src/client'],
  'src/utils': ['src/client', 'src/build'],
};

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

test('src/client, src/build and src/utils import only what the layout allows', () => {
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

test('Astro <script> blocks do not import src/build', () => {
  const found = [];
  for (const file of files('src', /\.astro$/)) {
    for (const specifier of scriptBlocks(readFileSync(join(root, file), 'utf8')).flatMap(relativeImports)) {
      const target = repoPath(file, specifier);
      if (target.startsWith('src/build/')) found.push(`${file} <script> imports ${target}`);
    }
  }
  assert.deepEqual(found, []);
});
