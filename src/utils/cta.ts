export type CtaSize = 'sm' | 'lg';

/**
 * The button styles an editor can pick for a CTA. `ctaSchema` in
 * src/content.config.ts builds its `variant` enum from this list.
 */
export const CTA_VARIANTS = ['primary', 'secondary', 'outline', 'ghost'] as const;

export type CtaVariant = (typeof CTA_VARIANTS)[number];

/**
 * A button link as CtaLink.astro takes it: a `ctaSchema` entry as an editor
 * wrote it, or a label and href a page builds itself (an RSVP or map link).
 */
export interface Cta {
  label: string;
  href: string;
  variant?: CtaVariant;
  /** Opens in a new tab; left unset, a link to another website does (resolveSiteLink). */
  external?: boolean;
}

/** Each variant's button classes. Typed by CtaVariant, so a new variant needs one. */
const VARIANT_CLASS: Record<CtaVariant, string> = {
  primary: 'btn-primary',
  secondary: 'btn bg-primary-100 text-primary-700 hover:bg-primary-200',
  outline: 'btn-outline',
  ghost: 'btn-ghost',
};

/**
 * Canonical CTA class builder, shared by every page that renders a `ctaSchema`
 * entry from the global content collection.
 *
 * `size` is optional: omit it to get the unsized base button class.
 */
export const getCtaClass = (variant: CtaVariant = 'primary', size?: CtaSize): string => {
  // A value outside the type at run time (bad data) still gets a button.
  const base = VARIANT_CLASS[variant] ?? VARIANT_CLASS.primary;
  return size ? `${base} btn-${size}` : base;
};
