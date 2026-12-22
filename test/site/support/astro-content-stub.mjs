// The stand-in for `astro:content` that astro-content.mjs points imports at.
// getEntry() and getCollection() serve what a test put there with
// setContent(). defineCollection() and reference() are just enough for a test
// to import src/content.config.ts and read its schemas.
import { z } from 'astro/zod';

const collections = (globalThis[Symbol.for('chsmesh.test.astro-content')] ??= new Map());
const entries = (collection) => Object.entries(collections.get(collection) ?? {}).map(([id, data]) => ({ id, collection, data }));

export async function getCollection(collection, filter) {
  return filter ? entries(collection).filter(filter) : entries(collection);
}

export async function getEntry(collection, id) {
  return entries(collection).find((entry) => entry.id === id);
}

export const defineCollection = (config) => config;

/** An entry id in another collection; the build checks the entry exists. */
export const reference = () => z.string();
