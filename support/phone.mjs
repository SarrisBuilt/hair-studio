// The real public/app.js in a page made of blanks: enough to test what it remembers and what it draws, not how it looks.
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const SOURCE = readFileSync(new URL('../public/app.js', import.meta.url), 'utf8');
/** fetch gets the path and the options, like the browser's. run() reads or calls anything inside the app. */
export function phone({ fetch, saved = {} }) {
  const els = new Map(), store = new Map(Object.entries(saved));
  const element = () => {
    const on = {}, attrs = {};
    return { on, attrs, checked: false, showModal() { this.open = true; }, close() { this.open = false; }, innerHTML: '', textContent: '', value: '', placeholder: '', hidden: false, disabled: false, inert: false, open: false, dataset: {}, children: [], style: { setProperty() {} }, classList: { toggle() {} },
      addEventListener: (type, fn) => { on[type] = fn; }, setAttribute: (k, v) => { attrs[k] = v; }, removeAttribute: (k) => { delete attrs[k]; }, getAttribute: (k) => attrs[k] ?? null, append() {}, remove() {}, contains: () => false, focus() {}, select() {}, querySelector: () => null, querySelectorAll: () => [] };
  };
  const find = (s) => { if (!els.has(s)) els.set(s, element()); return els.get(s); };
  const heard = {};
  const document = { hidden: false, documentElement: element(), body: element(), activeElement: null, addEventListener: (type, fn) => { (heard[type] ??= []).push(fn); }, createElement: element, querySelector: find, querySelectorAll: () => [] };
  const context = vm.createContext({ document, fetch, console, history: { replaceState() {}, pushState() {}, back() {} }, addEventListener() {}, scrollTo() {}, clearTimeout,
    localStorage: { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => store.set(k, String(v)), removeItem: (k) => store.delete(k) }, setTimeout: (fn, ms) => setTimeout(fn, ms).unref() });
  vm.runInContext(SOURCE, context);
  /** Sends an event to what the page listens for on the whole document. */
  const fire = (type, target) => Promise.all((heard[type] ?? []).map((fn) => fn({ target, preventDefault() {} })));
  return { find, store, fire, run: (code) => vm.runInContext(code, context) };
}
