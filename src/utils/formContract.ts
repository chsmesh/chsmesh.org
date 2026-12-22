// The shape of a submission form config (src/utils/formConfigs.ts): what
// SubmissionForm.astro renders from and, after it reaches the browser as JSON,
// what submissionForm.ts and its helpers read. Declared once here so the
// build side and the browser side cannot drift apart.
import type { TaxonomyData } from './taxonomy.ts';

type FieldType = 'text' | 'email' | 'textarea' | 'number' | 'select' | 'datetime-local' | 'url' | 'dynamic-array' | 'photos';

/** Submissions service route and Turnstile action. */
type FormKind = 'guide' | 'meetup' | 'resource' | 'build' | 'host';

/**
 * The Turnstile action a form's widget is rendered with. Cloudflare echoes it
 * back from siteverify, and the submissions service refuses a token whose
 * action is not `submit-<kind>` for the route it arrived on
 * (services/submissions/turnstile.mjs), so a token minted for one form, or
 * for another site using the same key, cannot be replayed against another.
 * test/site/turnstile-action.test.mjs runs each form's action through the
 * service's check.
 */
export const turnstileAction = (kind: FormKind): string => `submit-${kind}`;

/** How a transform rule turns a typed string into what the service expects. */
export type TransformType = 'number' | 'splitLines' | 'splitCommas';

interface SelectOption {
  value: string;
  label: string;
}

/**
 * Select options taken from a list in src/content/taxonomies/default.md, so
 * the form offers exactly the categories the site shows. SubmissionForm.astro
 * fills them in at build time. `withDescription` adds each item's description
 * to its label ("Beginner - No prior experience needed").
 */
interface TaxonomyOptions {
  taxonomy: keyof TaxonomyData;
  withDescription?: boolean;
}

export interface FormField {
  name: string;
  label: string;
  type: FieldType;
  required?: boolean;
  placeholder?: string;
  helpText?: string;
  rows?: number;
  maxLength?: number; // Keep in step with the service's limit for the field
  min?: number;
  max?: number; // For photos fields: the most photos accepted
  step?: number | string;
  options?: SelectOption[];
  optionsFrom?: TaxonomyOptions; // Instead of `options`
  gridCol?: 1 | 2; // 2 = half width from the `sm` breakpoint up, beside its neighbours
  className?: string; // Extra classes for the control itself
  autocomplete?: string; // Autofill hint; email fields default to "email"
  subFields?: FormField[]; // For dynamic-array fields
  // Sent as a list: the text split into lines or at commas, blanks dropped.
  // formConfigs.ts turns this, and a number field's type, into transformRules.
  split?: 'lines' | 'commas';
}

// Derived from fields[] by formConfigs.ts (a number field, or one with
// `split`), so a rule cannot name a field the form does not have.
export interface TransformRule {
  field: string;
  type: TransformType;
  optional?: boolean; // Drop the field when it is empty
}

// Fields the site sets itself (order, featured) are not sent: the submissions
// service sets them when it writes the file and drops anything not in its spec.
export interface PayloadRules {
  nest?: { sourceFields: string[]; targetField: string }[]; // Fields to nest into one object
  // Array fields to drop empty entries from: a link needs both label and url,
  // any other object one non-empty property.
  filterArrayFields?: string[];
}

export interface FormConfig {
  id: string;
  kind: FormKind;
  title: string;
  description: string;
  fields: FormField[];
  transformRules?: TransformRule[];
  payloadRules?: PayloadRules;
  successMessage: string;
  disclaimerText: string;
}

/**
 * The JSON data block SubmissionForm.astro writes beside each form and
 * submissionForm.ts reads back. The build fills in every field; an empty
 * string means "none" (no Turnstile site key, no Discord link).
 */
export interface FormConfigBlock {
  config: FormConfig;
  /** Same-origin URL the form posts to. */
  submitUrl: string;
  /** Cloudflare Turnstile site key; empty when the form has no check. */
  turnstileSiteKey: string;
  /** The action Turnstile signs into its token, `submit-<kind>`. */
  turnstileAction: string;
  /** Discord invite offered with some errors; empty when the site has none. */
  discordUrl: string;
}

/**
 * Classes for a text input, textarea or select, in SubmissionForm.astro's
 * markup and in the rows and boxes the client modules add. text-base (16px)
 * on every control: iOS Safari zooms the page when a smaller one takes focus.
 */
export const CONTROL_CLASS =
  'w-full px-3 py-2 text-base border border-neutral-300 rounded-md focus:outline-none focus:ring-2 focus:ring-primary-500 focus:border-transparent';
