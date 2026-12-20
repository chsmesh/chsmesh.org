// The import rule in README.md "Where code lives": src/client/ and src/build/
// may import src/utils/ but not each other, and src/utils/ imports neither.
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

function* modules(dir) {
  for (const entry of readdirSync(join(root, dir), { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) yield* modules(path);
    else if (/\.(ts|mjs|js)$/.test(entry.name)) yield path;
  }
}

/** Relative specifiers in `import ... from '...'`, `export ... from '...'` and `import('...')`. */
const relativeImports = (source) => [...source.matchAll(/(?:from\s+|import\s*\(\s*)['"](\.{1,2}\/[^'"]+)['"]/g)].map((match) => match[1]);

test('should read relative imports, static and dynamic', () => {
  assert.deepEqual(relativeImports(`import { a } from '../build/ogImage.ts';\nimport type { B } from './b.ts';\nconst c = await import('../client/c.ts');\nimport x from 'leaflet';`), [
    '../build/ogImage.ts',
    './b.ts',
    '../client/c.ts',
  ]);
});

test('src/client, src/build and src/utils import only what the layout allows', () => {
  const found = [];
  for (const [dir, banned] of Object.entries(FORBIDDEN)) {
    for (const file of modules(dir)) {
      for (const specifier of relativeImports(readFileSync(join(root, file), 'utf8'))) {
        const target = relative(root, resolve(root, dirname(file), specifier)).replaceAll('\\', '/');
        if (banned.some((folder) => target.startsWith(`${folder}/`))) found.push(`${file} imports ${target}`);
      }
    }
  }
  assert.deepEqual(found, []);
});
