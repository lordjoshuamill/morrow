// Redraws in place: what looks the same keeps its node, so nothing blinks while Morrow sorts.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { morph, markListens } from '../src/lib/morph.js';
import { makeEl } from '../src/lib/view.js';

// Just enough of a DOM for morph, with a count of every node taken out of the page.
let removed = 0;
class N {
  constructor(doc, type, tag = '', data = '') { Object.assign(this, { ownerDocument: doc, nodeType: type, tagName: tag.toUpperCase(), data, parentNode: null, childNodes: [], attrs: new Map() }); }
  get attributes() { return [...this.attrs].map(([name, value]) => ({ name, value })); }
  get nodeValue() { return this.nodeType === 3 ? this.data : null; }
  get children() { return this.childNodes.filter((c) => c.nodeType === 1); }
  get childElementCount() { return this.children.length; }
  get className() { return this.getAttribute('class') || ''; }
  set className(v) { this.setAttribute('class', v); }
  get style() { const n = this; return { set cssText(v) { n.setAttribute('style', v); } }; }
  set textContent(v) { this.childNodes = []; this.append(String(v)); }
  get textContent() { return this.nodeType === 3 ? this.data : this.childNodes.map((c) => c.textContent).join(''); }
  hasAttribute(k) { return this.attrs.has(k); }
  getAttribute(k) { return this.attrs.has(k) ? this.attrs.get(k) : null; }
  setAttribute(k, v) { this.attrs.set(k, String(v)); }
  removeAttribute(k) { this.attrs.delete(k); }
  addEventListener() {}
  append(...kids) { for (const k of kids) this.insertBefore(typeof k === 'string' ? this.ownerDocument.createTextNode(k) : k, null); }
  insertBefore(n, ref) {
    if (n.parentNode) n.remove();
    n.parentNode = this;
    const i = ref ? this.childNodes.indexOf(ref) : -1;
    if (i < 0) this.childNodes.push(n); else this.childNodes.splice(i, 0, n);
    return n;
  }
  remove() {
    if (!this.parentNode) return;
    removed++;
    this.parentNode.childNodes.splice(this.parentNode.childNodes.indexOf(this), 1);
    this.parentNode = null;
  }
  replaceWith(n) { const p = this.parentNode; p.insertBefore(n, this); this.remove(); }
  contains(n) { for (let x = n; x; x = x.parentNode) if (x === this) return true; return false; }
  querySelectorAll(sel) {
    const attr = sel.match(/^\[([\w-]+)\]$/)[1];
    const out = [];
    const walk = (n) => n.children.forEach((c) => { if (c.hasAttribute(attr)) out.push(c); walk(c); });
    walk(this);
    return out;
  }
}
const doc = { createElement: (t) => new N(doc, 1, t), createTextNode: (d) => new N(doc, 3, '', d) };
const el = makeEl(doc);
const html = (n) => (n.nodeType === 3 ? n.data : `<${n.tagName.toLowerCase()}${n.attributes.map((a) => ` ${a.name}="${a.value}"`).join('')}>${n.childNodes.map(html).join('')}</>`);

const rows = (list) => list.map(([id, text]) => el('li', { 'data-key': id }, el('button', { class: 'open', 'data-id': id, onclick: () => {} }, text)));

test('a redraw that changes nothing keeps every node and takes none out', () => {
  const ul = el('ul', {});
  morph(ul, rows([['a', 'Ada'], ['b', 'Ben']]));
  const before = [...ul.childNodes];
  removed = 0;
  morph(ul, rows([['a', 'Ada'], ['b', 'Ben']]));
  assert.deepEqual(ul.childNodes, before);
  assert.equal(removed, 0);
});

test('a changed row is edited in place; new rows are added around the ones that stay', () => {
  const ul = el('ul', {});
  morph(ul, rows([['a', 'Ada'], ['b', 'Ben']]));
  const [a, b] = ul.childNodes;
  removed = 0;
  morph(ul, rows([['n', 'New'], ['a', 'Ada, edited'], ['b', 'Ben']]));
  assert.equal(ul.childNodes[1], a);
  assert.equal(ul.childNodes[2], b);
  assert.equal(removed, 0, 'nothing was taken out and put back');
  assert.equal(html(ul), html(el('ul', {}, rows([['n', 'New'], ['a', 'Ada, edited'], ['b', 'Ben']]))));
});

test('a row that leaves goes, and one that moves is the only one moved', () => {
  const ul = el('ul', {});
  morph(ul, rows([['a', 'A'], ['b', 'B'], ['c', 'C'], ['d', 'D']]));
  const [, b, c, d] = ul.childNodes;
  removed = 0;
  morph(ul, rows([['b', 'B'], ['c', 'C'], ['d', 'D']]));
  assert.deepEqual(ul.childNodes, [b, c, d]);
  assert.equal(removed, 1);
  removed = 0;
  morph(ul, rows([['d', 'D'], ['b', 'B'], ['c', 'C']]));
  assert.deepEqual(ul.childNodes, [d, b, c]);
  assert.equal(removed, 1, 'only the row that moved left its place');
});

test('a button with a handler is never edited into a different one', () => {
  const box = el('div', {});
  morph(box, el('button', { class: 'small', onclick: () => 'pause' }, 'Pause'));
  const old = box.childNodes[0];
  morph(box, el('button', { class: 'small', onclick: () => 'resume' }, 'Resume'));
  assert.notEqual(box.childNodes[0], old, 'a new button, with the new handler');
  assert.equal(box.textContent, 'Resume');
  // Handlers set as properties count too.
  const form = el('form', {});
  form.onsubmit = () => {};
  morph(box, form);
  const kept = box.childNodes[0];
  morph(box, el('form', {}, 'changed'));
  assert.notEqual(box.childNodes[0], kept);
  assert.equal(markListens(el('span', {}))[Symbol.for('morrow.listens')], true);
});

test('an avatar is compared by what it shows, so its loaded picture is kept even inside something new', () => {
  const avatar = (who) => { const s = el('span', { class: 'avatar', 'data-sig': `28|${who}` }, el('img', { src: `${who}.png` })); return s; };
  const box = el('div', {});
  morph(box, el('section', { class: 'card' }, avatar('ada'), 'Ada'));
  const pic = box.childNodes[0].childNodes[0];
  pic.className = 'avatar has-photo'; // What the page does once the picture loads.
  morph(box, el('section', { class: 'card' }, avatar('ada'), 'Ada'));
  assert.equal(box.childNodes[0].childNodes[0], pic);
  // Inside a button with a handler, which is drawn new when its words change, the picture still carries over.
  morph(box, el('button', { onclick: () => {} }, avatar('ada'), 'Ada'));
  assert.equal(box.childNodes[0].childNodes[0], pic);
  morph(box, el('button', { onclick: () => {} }, avatar('ada'), 'Ada, 2 new'));
  assert.equal(box.childNodes[0].childNodes[0], pic);
  morph(box, el('button', { onclick: () => {} }, avatar('ben'), 'Ben'));
  assert.notEqual(box.childNodes[0].childNodes[0], pic, 'someone else gets their own picture');
});

test('a field keeps its node only while its value is the same', () => {
  const box = el('div', {});
  const field = (v) => { const t = el('textarea', { id: 'draft' }); t.value = v; return t; };
  morph(box, field('Hi'));
  const old = box.childNodes[0];
  morph(box, field('Hi'));
  assert.equal(box.childNodes[0], old);
  morph(box, field('Hello'));
  assert.notEqual(box.childNodes[0], old);
});
