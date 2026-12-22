// The CMS at /admin/ (public/admin/config.yml) repeats every collection's
// fields by hand. These tests hold them to the content schemas in
// src/content.config.ts, so a field added, renamed or made required on one
// side fails here, not when an editor saves an entry that then breaks the
// content build.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { parse } from 'yaml';
import './support/astro-content.mjs';

const { z } = await import('astro/zod');
const { collections } = await import('../../src/content.config.ts');

const cms = parse(readFileSync(new URL('../../public/admin/config.yml', import.meta.url), 'utf8'));
const cmsCollection = (name) => cms.collections.find((collection) => collection.name === name);

/** A collection's schema, with image() standing in as a path. */
const schemaOf = (name) => {
  const { schema } = collections[name];
  return typeof schema === 'function' ? schema({ image: () => z.string() }) : schema;
};

/** The object schema inside optional, default, nullable, preprocess and array wrappers, or null. */
function objectIn(schema) {
  const { def } = schema;
  if (def.type === 'object') return schema;
  if (def.type === 'array') return objectIn(def.element);
  if (def.type === 'pipe') return objectIn(def.out);
  if (def.innerType) return objectIn(def.innerType);
  return null;
}

/**
 * The differences between the CMS `fields` and an object schema, as
 * "path: problem" lines: names on one side only, and a field the schema needs
 * (it rejects a missing value) that the CMS lets an editor leave out. Nested
 * objects and lists of objects are compared the same way.
 */
function drift(fields, schema, path) {
  const problems = [];
  const keys = Object.keys(schema.shape);
  // An entry's own markdown body is not front matter.
  const topLevel = !path.includes('.');
  const names = fields.map((field) => field.name).filter((name) => !(topLevel && name === 'body'));
  for (const key of keys.filter((key) => !names.includes(key))) problems.push(`${path}.${key}: in the schema, not in the CMS`);
  for (const name of names.filter((name) => !keys.includes(name))) problems.push(`${path}.${name}: in the CMS, not in the schema`);
  for (const field of fields) {
    const value = schema.shape[field.name];
    if (!value) continue;
    const at = `${path}.${field.name}`;
    if (field.required === false && !value.safeParse(undefined).success) problems.push(`${at}: the schema needs it, but the CMS marks it required: false`);
    const nested = objectIn(value);
    if (field.fields && nested) problems.push(...drift(field.fields, nested, at));
    else if (field.fields || nested) problems.push(`${at}: an object on one side only`);
  }
  return problems;
}

test('every folder collection\'s CMS fields match its content schema', () => {
  const folders = cms.collections.filter((collection) => collection.folder);
  assert.deepEqual(folders.map((collection) => collection.name).sort(), Object.keys(collections).filter((name) => !['taxonomies', 'global'].includes(name)).sort());
  for (const collection of folders) {
    assert.deepEqual(drift(collection.fields, schemaOf(collection.name), collection.name), []);
  }
});

test('the taxonomies file\'s CMS fields match its content schema', () => {
  const [file] = cmsCollection('taxonomies').files;
  assert.deepEqual(drift(file.fields, schemaOf('taxonomies'), 'taxonomies'), []);
});

test('each global file\'s CMS fields match its branch of the content schema', () => {
  const branches = new Map(schemaOf('global').options.map((branch) => [branch.shape.type.def.values[0], branch]));
  const files = cmsCollection('global').files;
  const types = files.map((file) => file.fields.find((field) => field.name === 'type')?.default);
  assert.deepEqual([...types].sort(), [...branches.keys()].sort(), 'one CMS file per branch, its hidden type naming the branch');
  for (const [index, file] of files.entries()) {
    assert.deepEqual(drift(file.fields, branches.get(types[index]), `global/${file.name}`), []);
  }
});
