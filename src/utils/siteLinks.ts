import { normalizeHref } from './href.mjs';

export type SiteLinks = Record<string, string>;

export { normalizeHref };

const TOKEN_PREFIX = '@links.';

/**
 * Resolves an `@links.<key>` token against the link map in
 * `src/content/global/site.md`, which is the single source of truth for the
 * site's Discord and GitHub URLs, then canonicalizes the result with
 * `normalizeHref`.
 *
 * Every content-authored href on the site flows through here, which is what
 * keeps the trailing-slash rule from depending on editors remembering it: the
 * CMS at /admin/ writes these values, so a link added there gets the canonical
 * form whether or not whoever typed it knew about the convention.
 *
 * A token that names no link fails the build. It used to be written into the
 * page as it stood (`href="@links.discrod"`), a dead link nobody was told about.
 */
export const resolveLink = (href: string, links?: SiteLinks): string => {
  if (!href) return href;

  if (href.startsWith(TOKEN_PREFIX)) {
    const key = href.slice(TOKEN_PREFIX.length);
    const target = links?.[key];
    if (!target) {
      const known = Object.keys(links ?? {}).map((name) => TOKEN_PREFIX + name);
      throw new Error(
        `Unknown link "${href}". ` +
          (known.length > 0 ? `The links in src/content/global/site.md are: ${known.join(', ')}.` : 'src/content/global/site.md has no links.')
      );
    }
    return normalizeHref(target);
  }

  return normalizeHref(href);
};

/** A link as an editor writes it in a navigation or footer list. */
export interface AuthoredLink {
  label: string;
  href: string;
  external?: boolean;
}

const EXTERNAL_HREF = /^https?:\/\//i;

/** Whether a resolved href points at another website. */
export const isExternalHref = (href: string): boolean => EXTERNAL_HREF.test(href);

/**
 * The `target` and `rel` a link gets: an external link opens in a new tab,
 * without handing the new page a reference back to this one. Spread it onto
 * the anchor; an internal link gets neither attribute.
 */
export const newTabAttrs = (external: boolean): { target?: '_blank'; rel?: 'noopener noreferrer' } =>
  external ? { target: '_blank', rel: 'noopener noreferrer' } : {};

/**
 * A navigation or footer link ready to render. `external` (opens in a new
 * tab, with the icon) is what the editor ticked; left unset, a link to
 * another website is external and a link within this one is not. The header
 * and the footer both use this, so the same entry behaves the same in each.
 */
export const resolveSiteLink = <T extends AuthoredLink>(link: T, links?: SiteLinks): T & { external: boolean } => {
  const href = resolveLink(link.href, links);
  return { ...link, href, external: link.external ?? isExternalHref(href) };
};
