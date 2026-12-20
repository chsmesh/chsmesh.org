// What SubmissionForm.astro sends: the form's values, reshaped by the rules in
// its config (src/components/formConfigs.ts). Pure functions, no DOM, so the
// reshaping can be tested on its own.

// Structural mirrors of the `FormField` / `FormConfig` interfaces declared in
// SubmissionForm.astro's frontmatter. The config reaches the browser as parsed
// JSON, so it is re-described here rather than imported.
export type ClientFormField = {
  name: string;
  label: string;
  type: string;
  required?: boolean;
  placeholder?: string;
  options?: { value: string; label: string }[];
  subFields?: ClientFormField[];
};

export type TransformRule = { field: string; type: string; optional?: boolean };

export type PayloadRules = {
  add?: Record<string, unknown>;
  addDynamic?: { field: string; value: string }[];
  nest?: { sourceFields: string[]; targetField: string }[];
  filterArrayFields?: string[];
};

export type ClientFormConfig = {
  id: string;
  successMessage: string;
  fields: ClientFormField[];
  transformRules?: TransformRule[];
  payloadRules?: PayloadRules;
};

type Data = Record<string, unknown>;

const isBlank = (value: unknown) => value === '' || value === null || value === undefined;

/**
 * The form's named values. An empty optional field is left out; an empty
 * required one is kept, so the service reports it like any other mistake.
 */
export function formValues(entries: Iterable<[string, FormDataEntryValue]>, fields: ClientFormField[]): Data {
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

// The rules are for text inputs: each turns the typed string into the type
// the service expects.
const TRANSFORMS: Record<string, (value: string) => unknown> = {
  number: (value) => parseFloat(value),
  splitLines: splitOn('\n'),
  splitCommas: splitOn(','),
};

/** Apply the config's transformRules to `data` in place. */
export function applyTransformRules(data: Data, rules: TransformRule[] = []): void {
  for (const rule of rules) {
    const value = data[rule.field];
    if (value === undefined || value === '') {
      if (rule.optional) delete data[rule.field];
      continue;
    }
    const transform = TRANSFORMS[rule.type];
    // Anything that is not a typed string is left as it is.
    if (transform && typeof value === 'string') data[rule.field] = transform(value);
  }
}

const DYNAMIC_VALUES: Record<string, (now: Date) => string> = {
  currentDate: (now) => now.toISOString().slice(0, 10),
  currentDateTime: (now) => now.toISOString(),
};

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

function isValidLink(item: object): boolean {
  const { label, url } = item as { label?: unknown; url?: unknown };
  return typeof label === 'string' && label.trim() !== '' && typeof url === 'string' && url.trim() !== '';
}

// An array entry worth sending: a link needs both its label and its URL,
// another object needs one filled property, and a primitive must not be blank.
function isFilledEntry(item: unknown): boolean {
  if (typeof item !== 'object' || item === null) return !isBlank(item);
  if ('label' in item && 'url' in item) return isValidLink(item);
  return Object.values(item).some((value) => !isBlank(value));
}

/** A copy of `data` with the config's payloadRules applied, in the order they are listed in PayloadRules. */
export function applyPayloadRules(data: Data, rules: PayloadRules = {}, now = new Date()): Data {
  const payload: Data = { ...data, ...rules.add };
  for (const { field, value } of rules.addDynamic ?? []) {
    const make = DYNAMIC_VALUES[value];
    if (make) payload[field] = make(now);
  }
  for (const rule of rules.nest ?? []) nestFields(payload, rule);
  for (const field of rules.filterArrayFields ?? []) {
    const items = payload[field];
    if (Array.isArray(items)) payload[field] = items.filter(isFilledEntry);
  }
  return payload;
}

const KEPT = 'What you typed is still here.';
export const OFFLINE_MESSAGE = `You appear to be offline, so this was not sent. ${KEPT} Reconnect, then submit again.`;
export const UNREACHABLE_MESSAGE = `We could not reach the submissions service, so this was not sent. ${KEPT} Please try again in a few minutes.`;
export const UNEXPECTED_MESSAGE = `Something went wrong and this was not sent. ${KEPT} Please try again.`;

/**
 * What to tell someone when the service turns a submission down. `discord`
 * is set for failures that trying again will not obviously fix, so the form
 * adds a link to the Discord server.
 */
export async function rejectionMessage(response: Response): Promise<{ message: string; discord: boolean }> {
  const detail: { errors?: unknown } | null = await response.json().catch(() => null);
  if (response.status === 400 && Array.isArray(detail?.errors) && detail.errors.length > 0) {
    return { message: `Please check: ${detail.errors.slice(0, 3).join('; ')}.`, discord: false };
  }
  const known: Record<number, string> = {
    400: 'The verification check failed. Please try again.',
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
