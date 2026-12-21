// The submission forms (src/utils/formConfigs.ts) restate what the service
// accepts: each field's name, its length limit and a select's fixed options.
// The service validates against its own SPECS (services/submissions/specs.mjs)
// and drops any field it does not list, so the copies must match. A renamed
// field would be silently dropped (or a required one reported missing), and a
// form limit that is missing or above the service's lets a visitor type text
// that is then rejected with a 400. Taxonomy-driven options are checked in
// test/submissions/taxonomy.test.mjs.
import test from 'node:test';
import assert from 'node:assert/strict';
import { SPECS } from '../../services/submissions/specs.mjs';

const configs = await import('../../src/utils/formConfigs.ts');
const forms = Object.values(configs).filter((value) => value && typeof value === 'object' && 'kind' in value && Array.isArray(value.fields));

/**
 * The field names a form's payload carries, after its payload rules: nested
 * fields arrive as their target (lat and lng as `coordinates`). Fields from
 * `payloadRules.add` are fixed values the service sets itself and drops from
 * the payload, so they are left out.
 */
function sentNames(config) {
  const names = new Set(config.fields.map((field) => field.name));
  for (const { sourceFields, targetField } of config.payloadRules?.nest ?? []) {
    for (const source of sourceFields) names.delete(source);
    names.add(targetField);
  }
  return [...names].sort();
}

test('every form kind has a form config, and every form a service spec', () => {
  assert.deepEqual(forms.map((config) => config.kind).sort(), Object.keys(SPECS).sort());
});

for (const config of forms) {
  const spec = SPECS[config.kind];

  test(`the ${config.kind} form sends exactly the fields the service accepts`, () => {
    assert.ok(spec, `the service has a ${config.kind} spec`);
    assert.deepEqual(sentNames(config), Object.keys(spec.fields).sort());
  });

  test(`the ${config.kind} form's length limits and fixed options match the service`, () => {
    for (const field of config.fields) {
      const accepted = spec.fields[field.name];
      // A field the service caps must be capped as tightly in the form, or a
      // visitor can type text the service then rejects.
      if (accepted?.type === 'string') {
        assert.equal(field.maxLength, accepted.max, `${config.kind}.${field.name} needs maxLength ${accepted.max}`);
      }
      if (field.maxLength !== undefined) {
        assert.equal(accepted?.type, 'string', `${config.kind}.${field.name} has a maxLength, so the service must take it as a string`);
        assert.equal(field.maxLength, accepted.max, `${config.kind}.${field.name} maxLength`);
      }
      if (field.options) {
        assert.equal(accepted?.type, 'enum', `${config.kind}.${field.name} has fixed options, so the service must take it as an enum`);
        assert.deepEqual(field.options.map((option) => option.value).filter(Boolean).sort(), [...accepted.values].sort(), `${config.kind}.${field.name} options`);
      }
    }
  });
}
