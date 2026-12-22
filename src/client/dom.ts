// Shared by the browser modules: the window type they take, and building small
// pieces of markup from script.

/**
 * The window a browser module is handed: the page's, or a test's fake. It
 * reaches the page's globals (HTMLElement for instanceof checks, timers,
 * CustomEvent, Image) through it, never directly. A module that needs only a
 * few members types its own narrower shape instead (CopyWindow, TrackingWindow).
 */
export type PageWindow = Window & typeof globalThis;

/**
 * An element in `doc`. An empty `className` or `text` is left unset. Every
 * caller passes the document it was handed, so a test can give it a fake one.
 */
export function element<K extends keyof HTMLElementTagNameMap>(tag: K, className: string, text: string, doc: Document): HTMLElementTagNameMap[K] {
  const node = doc.createElement(tag);
  if (className) node.className = className;
  if (text) node.textContent = text;
  return node;
}
