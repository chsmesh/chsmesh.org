// A very small stand-in for the browser DOM, for unit tests of the site's
// client scripts. It has only what those scripts use: elements with
// attributes, `dataset`, `classList`, `hidden`, `style`, children and text, event
// listeners, matches/closest/contains, and querySelector(All) for simple
// selectors (tag, .class, #id, [attr], [attr="v"], [attr^="v"], :not() of
// those, descendant combinations of those, and comma-separated lists of them).

const camel = (name) => name.replace(/-([a-z])/g, (_, letter) => letter.toUpperCase());
const kebab = (name) => name.replace(/[A-Z]/g, (letter) => `-${letter.toLowerCase()}`);

function parseCompound(text) {
  const parts = [...text.matchAll(/([a-z][a-z0-9]*)|\.([\w-]+)|#([\w-]+)|\[([\w-]+)(?:(\^?=)"([^"]*)")?\]|:not\(([^()]+)\)/gi)];
  if (parts.map((part) => part[0]).join('') !== text) throw new Error(`fake DOM: unsupported selector "${text}"`);
  return (element) =>
    parts.every(([, tag, className, id, attribute, operator, value, negated]) => {
      if (negated) return !parseCompound(negated)(element);
      if (tag) return element.tagName === tag.toUpperCase();
      if (className) return element.className.split(/\s+/).includes(className);
      if (id) return element.id === id;
      const actual = element.getAttribute(attribute);
      if (actual === null) return false;
      if (!operator) return true;
      return operator === '=' ? actual === value : actual.startsWith(value);
    });
}

function matcher(selector) {
  if (selector.includes(',')) {
    const alternatives = selector.split(',').map(matcher);
    return (element) => alternatives.some((matches) => matches(element));
  }
  const chain = selector.trim().split(/\s+/).map(parseCompound);
  // As in a browser, an ancestor named in the selector may sit above the
  // element the search started from.
  return (element) => {
    if (!chain.at(-1)(element)) return false;
    let ancestor = element.parentElement;
    for (let index = chain.length - 2; index >= 0; index--) {
      while (ancestor && !chain[index](ancestor)) ancestor = ancestor.parentElement;
      if (!ancestor) return false;
      ancestor = ancestor.parentElement;
    }
    return true;
  };
}

class FakeText {
  constructor(text) {
    this.textContent = String(text);
    this.parentElement = null;
  }
}

export class FakeElement {
  constructor(tagName, ownerDocument) {
    this.tagName = tagName.toUpperCase();
    this.ownerDocument = ownerDocument;
    this.parentElement = null;
    this.childNodes = [];
    this.attributes = new Map();
    this.listeners = new Map();
    /** Inline styles, as a plain object of camelCase properties. */
    this.style = {};
    /** Layout is not computed: elements measure 0 unless a test sets these. */
    this.offsetHeight = 0;
    this.boundingTop = 0;
    /** How often scrollIntoView() was called. */
    this.scrolledIntoView = 0;
    this.dataset = new Proxy(
      {},
      {
        get: (_, name) => this.attributes.get(`data-${kebab(name)}`),
        set: (_, name, value) => this.attributes.set(`data-${kebab(name)}`, String(value)) && true,
        has: (_, name) => this.attributes.has(`data-${kebab(name)}`),
        deleteProperty: (_, name) => this.attributes.delete(`data-${kebab(name)}`) || true,
        ownKeys: () => [...this.attributes.keys()].filter((name) => name.startsWith('data-')).map((name) => camel(name.slice(5))),
        getOwnPropertyDescriptor: (_, name) => (this.attributes.has(`data-${kebab(name)}`) ? { value: this.attributes.get(`data-${kebab(name)}`), enumerable: true, configurable: true } : undefined),
      }
    );
  }

  getAttribute(name) {
    return this.attributes.get(name) ?? null;
  }
  setAttribute(name, value) {
    this.attributes.set(name, String(value));
  }
  hasAttribute(name) {
    return this.attributes.has(name);
  }
  removeAttribute(name) {
    this.attributes.delete(name);
  }

  get id() {
    return this.getAttribute('id') ?? '';
  }
  set id(value) {
    this.setAttribute('id', value);
  }
  get className() {
    return this.getAttribute('class') ?? '';
  }
  set className(value) {
    this.setAttribute('class', value);
  }
  get href() {
    return this.getAttribute('href') ?? '';
  }
  set href(value) {
    this.setAttribute('href', value);
  }
  get type() {
    return this.getAttribute('type') ?? '';
  }
  set type(value) {
    this.setAttribute('type', value);
  }
  get title() {
    return this.getAttribute('title') ?? '';
  }
  set title(value) {
    this.setAttribute('title', value);
  }
  get hidden() {
    return this.hasAttribute('hidden');
  }
  set hidden(value) {
    if (value) this.setAttribute('hidden', '');
    else this.removeAttribute('hidden');
  }

  /** The class attribute as a token list: add, remove, toggle, replace, contains. */
  get classList() {
    const tokens = () => this.className.split(/\s+/).filter(Boolean);
    const write = (list) => (this.className = list.join(' '));
    return {
      contains: (name) => tokens().includes(name),
      add: (...names) => write([...new Set([...tokens(), ...names])]),
      remove: (...names) => write(tokens().filter((token) => !names.includes(token))),
      toggle: (name, force = !tokens().includes(name)) => {
        write(force ? [...new Set([...tokens(), name])] : tokens().filter((token) => token !== name));
        return force;
      },
      replace: (old, name) => {
        if (!tokens().includes(old)) return false;
        write([...new Set(tokens().map((token) => (token === old ? name : token)))]);
        return true;
      },
    };
  }

  matches(selector) {
    return matcher(selector)(this);
  }
  closest(selector) {
    for (let node = this; node; node = node.parentElement) if (node.matches(selector)) return node;
    return null;
  }
  contains(other) {
    for (let node = other; node; node = node.parentElement) if (node === this) return true;
    return false;
  }

  get children() {
    return this.childNodes.filter((node) => node instanceof FakeElement);
  }
  get textContent() {
    return this.childNodes.map((node) => node.textContent).join('');
  }
  set textContent(value) {
    this.replaceChildren(String(value));
  }
  append(...nodes) {
    for (const node of nodes) {
      const child = node instanceof FakeElement ? node : new FakeText(node);
      if (child.parentElement) child.parentElement.childNodes = child.parentElement.childNodes.filter((other) => other !== child);
      child.parentElement = this;
      this.childNodes.push(child);
    }
  }
  remove() {
    if (this.parentElement) this.parentElement.childNodes = this.parentElement.childNodes.filter((other) => other !== this);
    this.parentElement = null;
  }
  replaceChildren(...nodes) {
    for (const child of this.childNodes) child.parentElement = null;
    this.childNodes = [];
    this.append(...nodes);
  }

  querySelectorAll(selector) {
    const matches = matcher(selector);
    const found = [];
    const visit = (element) => {
      for (const child of element.children) {
        if (matches(child)) found.push(child);
        visit(child);
      }
    };
    visit(this);
    return found;
  }
  querySelector(selector) {
    return this.querySelectorAll(selector)[0] ?? null;
  }

  addEventListener(type, listener) {
    this.listeners.set(type, [...(this.listeners.get(type) ?? []), listener]);
  }
  removeEventListener(type, listener) {
    this.listeners.set(type, (this.listeners.get(type) ?? []).filter((other) => other !== listener));
  }
  /** Call the listeners for `type`; resolves once any async ones have finished. */
  dispatch(type, event = {}) {
    return Promise.all((this.listeners.get(type) ?? []).map((listener) => listener({ type, target: this, ...event })));
  }
  click() {
    return this.dispatch('click');
  }

  /** Call the listeners for `event.type` with the event itself (a CustomEvent, say). */
  dispatchEvent(event) {
    for (const listener of this.listeners.get(event.type) ?? []) listener(event);
    return !event.defaultPrevented;
  }

  /** True while the element is in its document's head or body. */
  get isConnected() {
    let node = this;
    while (node.parentElement) node = node.parentElement;
    return node === this.ownerDocument.body || node === this.ownerDocument.head;
  }
  /**
   * One box while the element would be rendered, none when it or an ancestor
   * is hidden (the `hidden` attribute or class) or it is not in the document.
   */
  getClientRects() {
    if (!this.isConnected) return [];
    for (let node = this; node; node = node.parentElement) if (node.hidden || node.classList.contains('hidden')) return [];
    return [{}];
  }

  focus() {
    this.ownerDocument.activeElement = this;
  }
  scrollIntoView() {
    this.scrolledIntoView++;
  }
  getBoundingClientRect() {
    return { top: this.boundingTop, left: 0, right: 0, bottom: this.boundingTop + this.offsetHeight, width: 0, height: this.offsetHeight };
  }
}

export class FakeDocument {
  constructor() {
    this.listeners = new Map();
    this.activeElement = null;
    this.body = this.createElement('body');
    this.head = this.createElement('head');
  }
  createElement(tagName) {
    return new FakeElement(tagName, this);
  }
  querySelectorAll(selector) {
    return [...this.head.querySelectorAll(selector), ...this.body.querySelectorAll(selector)];
  }
  querySelector(selector) {
    return this.querySelectorAll(selector)[0] ?? null;
  }
  getElementById(id) {
    return this.querySelector(`#${id}`);
  }
  addEventListener(type, listener) {
    this.listeners.set(type, [...(this.listeners.get(type) ?? []), listener]);
  }
  removeEventListener(type, listener) {
    this.listeners.set(type, (this.listeners.get(type) ?? []).filter((other) => other !== listener));
  }
  /** Call the listeners for `type`; resolves once any async ones have finished. */
  dispatch(type, event = {}) {
    return Promise.all((this.listeners.get(type) ?? []).map((listener) => listener({ type, ...event })));
  }
}

/**
 * Build an element: h(document, 'a', { href: '#x', class: 'btn' }, 'Text', child).
 * An attribute set to `true` is written empty, and one set to `false` left out.
 */
export function h(document, tagName, attributes = {}, ...children) {
  const element = document.createElement(tagName);
  for (const [name, value] of Object.entries(attributes)) {
    if (value === false || value === undefined) continue;
    element.setAttribute(name, value === true ? '' : value);
  }
  element.append(...children);
  return element;
}

/** An object that takes listeners like `window`, with dispatch() to fire them. */
export class FakeEventTarget {
  constructor() {
    this.listeners = new Map();
  }
  addEventListener(type, listener) {
    this.listeners.set(type, [...(this.listeners.get(type) ?? []), listener]);
  }
  dispatch(type, event = {}) {
    return Promise.all((this.listeners.get(type) ?? []).map((listener) => listener({ type, ...event })));
  }
}

/**
 * Put values on globalThis for one test and take them off again afterwards.
 * (`navigator` is a getter on globalThis in Node, so plain assignment fails.)
 */
export function setGlobals(t, values) {
  for (const [name, value] of Object.entries(values)) {
    const before = Object.getOwnPropertyDescriptor(globalThis, name);
    Object.defineProperty(globalThis, name, { value, configurable: true, writable: true });
    t.after(() => (before ? Object.defineProperty(globalThis, name, before) : delete globalThis[name]));
  }
}
