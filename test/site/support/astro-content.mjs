// Lets a unit test import the site's TypeScript utilities that read content
// collections. Importing this file registers two module hooks:
//
//   - `astro:content`, which only exists inside an Astro build, resolves to a
//     stand-in whose getEntry() and getCollection() serve what the test put
//     there with setContent();
//   - an import without a file extension from a .ts file (`./meetups`), which
//     Vite resolves but Node does not, is retried with `.ts`.
//
// Node strips the types itself. Because every `import` statement in a file is
// resolved before any of the file runs, the module under test has to be
// loaded with `await import(...)` after this one.
import { registerHooks } from 'node:module';

const CONTENT_URL = 'chsmesh-test:astro-content';
const STORE = Symbol.for('chsmesh.test.astro-content');
globalThis[STORE] ??= new Map();

const CONTENT_SOURCE = `
const collections = globalThis[Symbol.for('chsmesh.test.astro-content')];
const entries = (collection) => Object.entries(collections.get(collection) ?? {}).map(([id, data]) => ({ id, collection, data }));
export async function getCollection(collection, filter) {
  return filter ? entries(collection).filter(filter) : entries(collection);
}
export async function getEntry(collection, id) {
  return entries(collection).find((entry) => entry.id === id);
}
`;

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === 'astro:content') return { url: CONTENT_URL, shortCircuit: true };
    try {
      return nextResolve(specifier, context);
    } catch (error) {
      const fromTypeScript = context.parentURL?.endsWith('.ts') && /^\.{1,2}\//.test(specifier) && !/\.[a-z]+$/.test(specifier);
      if (error.code !== 'ERR_MODULE_NOT_FOUND' || !fromTypeScript) throw error;
      return nextResolve(`${specifier}.ts`, context);
    }
  },
  load(url, context, nextLoad) {
    if (url === CONTENT_URL) return { format: 'module', source: CONTENT_SOURCE, shortCircuit: true };
    return nextLoad(url, context);
  },
});

/**
 * Replace the content the stand-in serves:
 * setContent({ global: { site: { type: 'site', ... } }, resources: { ... } }).
 * Collections left out are empty.
 */
export function setContent(collections = {}) {
  globalThis[STORE].clear();
  for (const [name, entries] of Object.entries(collections)) globalThis[STORE].set(name, entries);
}

/** An entry shaped like the ones Astro hands to pages. */
export const entry = (collection, id, data) => ({ id, collection, data });
