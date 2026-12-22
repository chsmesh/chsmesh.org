// Building small pieces of markup from script. An empty `className` or `text`
// is left unset. Every caller passes the document it was handed, so a test
// can give it a fake one.

export function element<K extends keyof HTMLElementTagNameMap>(tag: K, className: string, text: string, doc: Document): HTMLElementTagNameMap[K] {
  const node = doc.createElement(tag);
  if (className) node.className = className;
  if (text) node.textContent = text;
  return node;
}
