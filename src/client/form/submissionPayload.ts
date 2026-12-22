// What SubmissionForm.astro sends: the form's values, reshaped as its field
// list and payload rules say (src/utils/form/formConfigs.ts). Pure functions,
// no DOM, so the reshaping can be tested on its own.

import type { FormField, PayloadRules } from '../../utils/form/formContract.ts';

type Data = Record<string, unknown>;

const isBlank = (value: unknown) => value === '' || value === null || value === undefined;

/**
 * The form's named values. An empty optional field is left out; an empty
 * required one is kept, so the service reports it like any other mistake.
 */
export function formValues(entries: Iterable<[string, FormDataEntryValue]>, fields: FormField[]): Data {
  const required = new Set(fields.filter((field) => field.required).map((field) => field.name));
  const data: Data = {};
  for (const [key, value] of entries) {
    if (value === '' && !required.has(key)) continue;
    data[key] = value;
  }
  return data;
}

const splitOn = (separator: string) => (value: string) =>
  value
    .split(separator)
    .map((part) => part.trim())
    .filter((part) => part.length > 0);

// How a text field with `split` becomes a list.
const SPLITTERS: Record<NonNullable<FormField['split']>, (value: string) => string[]> = {
  lines: splitOn('\n'),
  commas: splitOn(','),
};

const filled = (value: unknown) => (typeof value === 'string' ? value.trim() !== '' : !isBlank(value));

// A dynamic-array entry worth sending: every required subfield filled (a link
// needs its label and URL) or, when none is required, any one of them.
function isFilledEntry(item: unknown, subFields: FormField[]): boolean {
  if (typeof item !== 'object' || item === null) return filled(item);
  const values = item as Data;
  const required = subFields.filter((field) => field.required);
  return required.length > 0 ? required.every((field) => filled(values[field.name])) : Object.values(values).some(filled);
}

/**
 * A copy of `data` reshaped as `fields` say: a number field's text becomes a
 * number and a field with `split` a list, an optional field left empty is
 * dropped, and a dynamic-array field loses its unfinished entries. A value
 * that is not the typed string a rule expects is left as it is.
 */
export function applyFieldRules(data: Data, fields: FormField[]): Data {
  const result: Data = { ...data };
  for (const field of fields) {
    const value = result[field.name];
    if (value === undefined || value === '') {
      if (!field.required) delete result[field.name];
      continue;
    }
    if (field.type === 'dynamic-array' && Array.isArray(value)) {
      result[field.name] = value.filter((item) => isFilledEntry(item, field.subFields ?? []));
    } else if (typeof value === 'string') {
      if (field.type === 'number') result[field.name] = parseFloat(value);
      else if (field.split) result[field.name] = SPLITTERS[field.split](value);
    }
  }
  return result;
}

// Moves the source fields into one object under targetField when every one
// has a value; otherwise drops them all, so half an object is never sent.
function nestFields(payload: Data, { sourceFields, targetField }: { sourceFields: string[]; targetField: string }): void {
  const complete = sourceFields.every((field) => !isBlank(payload[field]));
  const nested: Data = {};
  for (const field of sourceFields) {
    nested[field] = payload[field];
    delete payload[field];
  }
  if (complete) payload[targetField] = nested;
}

/** A copy of `data` with the config's payloadRules applied. */
export function applyPayloadRules(data: Data, rules: PayloadRules = {}): Data {
  const payload: Data = { ...data };
  for (const rule of rules.nest ?? []) nestFields(payload, rule);
  return payload;
}

const KEPT = 'What you typed is still here.';
export const OFFLINE_MESSAGE = `You appear to be offline, so this was not sent. ${KEPT} Reconnect, then submit again.`;
export const UNREACHABLE_MESSAGE = `We could not reach the submissions service, so this was not sent. ${KEPT} Please try again in a few minutes.`;
export const FORM_UNAVAILABLE_MESSAGE = 'This form could not load, so it cannot be sent. Please try again later.';
export const UNEXPECTED_MESSAGE = `Something went wrong and this was not sent. ${KEPT} Please try again.`;
export const VERIFICATION_BLOCKED_MESSAGE = `The verification check could not load, so this was not sent. ${KEPT} A privacy extension, ad blocker or network filter may be blocking challenges.cloudflare.com: allow it or try another network, then submit again.`;

/**
 * What to tell someone when the service turns a submission down. `discord`
 * is set for failures that trying again will not obviously fix, so the form
 * adds a link to the Discord server.
 */
export async function rejectionMessage(response: Response): Promise<{ message: string; discord: boolean }> {
  const detail: { errors?: unknown; error?: unknown } | null = await response.json().catch(() => null);
  if (response.status === 400) {
    // services/submissions answers every 400 with `error`, one line saying
    // what is wrong, and `errors`, the fields that need fixing (empty when
    // editing the form would not help). Only field errors and a refused
    // Turnstile token ("verification failed, please retry") are something
    // the visitor can fix; anything else, such as "body is not valid JSON",
    // falls through to the general message below.
    if (Array.isArray(detail?.errors) && detail.errors.length > 0) {
      return { message: `Please check: ${detail.errors.slice(0, 3).join('; ')}.`, discord: false };
    }
    if (typeof detail?.error === 'string' && /verification/i.test(detail.error)) {
      return { message: 'The verification check failed. Please try again.', discord: false };
    }
  }
  const known: Record<number, string> = {
    413: 'That is too much to send at once. Try fewer photos.',
    429: 'Too many submissions from your connection. Please try again in an hour.',
  };
  const message = known[response.status];
  if (message) return { message, discord: false };
  return {
    message: `The submissions service could not take this right now (error ${response.status}). ${KEPT} Please try again in a few minutes.`,
    discord: true,
  };
}
