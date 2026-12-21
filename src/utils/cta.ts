import { isExternalHref, newTabAttrs } from './siteLinks.ts';

export type CtaSize = 'sm' | 'lg';

/**
 * The button styles an editor can pick for a CTA. `ctaSchema` in
 * src/content.config.ts builds its `variant` enum from this list.
 */
export const CTA_VARIANTS = ['primary', 'secondary', 'outline', 'ghost'] as const;

export type CtaVariant = (typeof CTA_VARIANTS)[number];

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

/**
 * `target` and `rel` for a CTA's resolved href, by the same rule the header
 * and footer links use (src/utils/siteLinks.ts): a link to another website
 * opens in a new tab.
 */
export const getCtaLinkAttrs = (href: string) => newTabAttrs(isExternalHref(href));
