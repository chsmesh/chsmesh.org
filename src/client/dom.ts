// Building small pieces of markup from script. An empty `className` or `text`
// is left unset. `doc` is for a caller that was handed its document (the
// status page, the troubleshooter); the rest use the page's own.

export function element<K extends keyof HTMLElementTagNameMap>(tag: K, className = '', text = '', doc: Document = document): HTMLElementTagNameMap[K] {
  const node = doc.createElement(tag);
  if (className) node.className = className;
  if (text) node.textContent = text;
  return node;
}
