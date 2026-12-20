// Which page and section the site header and footer mark as current, and the
// page title. Used by src/layouts/Layout.astro on every page.

/**
 * Pages that are not in the header but belong under one of its sections. The
 * header marks that section as the current one (`aria-current="true"`, the
 * same as it does for /guides/<slug>/ under Guides). Pages with no entry here
 * (/relay-sites/, /offline/) are marked in the footer links only.
 */
export const HEADER_SECTION_FOR: Readonly<Record<string, string>> = {
  '/glossary/': '/guides/',
  '/handbook/': '/guides/',
};

/**
 * `aria-current` for a link to `href` on the page at `currentPath`: "page" for
 * the page being viewed, "true" (with `sections`, for header links) for the
 * section that contains it, otherwise nothing.
 */
export function ariaCurrentFor(
  href: string,
  currentPath: string,
  { sections = false }: { sections?: boolean } = {}
): 'page' | 'true' | undefined {
  if (href === currentPath) return 'page';
  if (!sections || href === '/' || !href.startsWith('/')) return undefined;
  if (currentPath.startsWith(href) || HEADER_SECTION_FOR[currentPath] === href) return 'true';
  return undefined;
}

/**
 * The page's <title>. A title that already names the site stands as written:
 * the home page's (`pageTitle` in src/content/global/home.md) is one. Any
 * other gets the site name after it.
 */
export function fullPageTitle(title: string, siteTitle: string): string {
  return title.includes(siteTitle) ? title : `${title} | ${siteTitle}`;
}
