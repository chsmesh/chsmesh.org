// The handbook page's link rewriting. The guides' markdown links to
// /glossary/#term and /guides/other-guide/. Where that content is also in the
// handbook, point the link at the copy there, so it still works offline and
// inside the PDF. Links to anything the handbook does not contain are left
// alone.
import { handbookAnchor } from '../utils/downloads.ts';

export interface HandbookLinksOptions {
  root?: Document;
}

/** A URL fragment decoded, or null when it is malformed ("%E0%A4%A"). */
function decodeFragment(fragment: string): string | null {
  try {
    return decodeURIComponent(fragment);
  } catch {
    return null;
  }
}

export function setUpHandbookLinks({ root = document }: HandbookLinksOptions = {}): void {
  // Every guide brings its own heading ids, and several share "overview" or
  // "next-steps". Prefix them with the chapter's id so each is unique, and
  // keep a guide's links to its own sections pointing at them.
  for (const chapter of root.querySelectorAll<HTMLElement>('.handbook-chapter[id]')) {
    const prefix = `${chapter.id}--`;
    // Not the glossary tooltips: their ids already carry the guide's name, and
    // the terms point at them with aria-describedby.
    for (const heading of chapter.querySelectorAll<HTMLElement>('.prose [id]:not(.glossary-tip)')) {
      heading.id = prefix + heading.id;
    }
    for (const link of chapter.querySelectorAll<HTMLAnchorElement>('.prose a[href^="#"]')) {
      // A malformed fragment is left as it is; the other links still get rewritten.
      const fragment = decodeFragment((link.getAttribute('href') ?? '').slice(1));
      if (fragment === null) continue;
      const target = prefix + fragment;
      if (root.getElementById(target)) link.setAttribute('href', `#${target}`);
    }
  }

  for (const link of root.querySelectorAll<HTMLAnchorElement>('.handbook .prose a[href^="/"]')) {
    const href = link.getAttribute('href') ?? '';
    const id = handbookAnchor(href);
    if (!id) continue;
    // Prefer the exact section of another guide when the link names one. A
    // malformed fragment is left as it is; the other links still get rewritten.
    const fragment = href.includes('#') ? decodeFragment(href.slice(href.indexOf('#') + 1)) : '';
    if (fragment === null) continue;
    const section = fragment ? `${id}--${fragment}` : '';
    if (section && root.getElementById(section)) link.setAttribute('href', `#${section}`);
    else if (root.getElementById(id)) link.setAttribute('href', `#${id}`);
  }
}
