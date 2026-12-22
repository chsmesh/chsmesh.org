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
}

/**
 * Canonical CTA class builder, shared by every page that renders a `ctaSchema`
 * entry from the global content collection.
 *
 * `size` is optional: omit it to get the unsized base button class.
 */
export const getCtaClass = (variant?: CtaVariant, size?: CtaSize): string => {
  const sizeClass = size ? ` btn-${size}` : '';

  if (variant === 'outline') return `btn-outline${sizeClass}`;
  if (variant === 'ghost') return `btn-ghost${sizeClass}`;
  if (variant === 'secondary') {
    return `btn${sizeClass} bg-primary-100 text-primary-700 hover:bg-primary-200`;
  }
  return `btn-primary${sizeClass}`;
};
