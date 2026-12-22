// Brings part of the page up to date in place, so a redraw only touches what changed.
//
// Background checks redraw often while Morrow syncs and sorts. Throwing the old nodes away, or even
// taking them out and putting them back, shows on screen: pictures load again, entrance animations
// replay, a spinning icon starts over, and whatever is under the pointer loses its hover for a
// moment. morph() keeps every node that looks the same where it is, edits text and attributes in
// place, and only adds or removes what really changed.
//
// It never moves an event handler onto different data: an element with a handler is kept only
// when it looks exactly the same, or when it is keyed by the same data-id (its handlers act on
// that id). Pictures, frames and form fields are kept only when they look exactly the same.
// An element with data-sig (an avatar, say) is compared by that alone, since it changes itself
// once its picture loads.

const LISTENS = Symbol.for('morrow.listens');
const HANDLERS = ['onclick', 'onsubmit', 'oninput', 'onchange', 'onkeydown', 'onkeyup', 'onfocus', 'onblur', 'onpointerdown', 'onmousedown', 'ontoggle', 'onload', 'onerror'];
const WHOLE = new Set(['INPUT', 'TEXTAREA', 'SELECT', 'IFRAME', 'IMG', 'VIDEO', 'AUDIO', 'CANVAS', 'OBJECT', 'EMBED']);

// makeEl marks the elements it gives handlers to, so morph can tell.
export function markListens(node) {
  node[LISTENS] = true;
  return node;
}
const listens = (n) => !!n[LISTENS] || HANDLERS.some((h) => typeof n[h] === 'function');

function sig(n, memo) {
  let s = memo.get(n);
  if (s !== undefined) return s;
  if (n.nodeType === 3) s = `#${n.data}`;
  else if (n.nodeType !== 1) s = `!${n.nodeType}:${n.nodeValue || ''}`;
  else if (n.hasAttribute('data-sig')) s = `<${n.tagName} sig=${n.getAttribute('data-sig')}>`;
  else {
    const attrs = [...n.attributes].map((a) => `${a.name}=${JSON.stringify(a.value)}`).sort().join(' ');
    // A field's own value lives in a property, so it counts too.
    const value = 'value' in n && (n.tagName === 'INPUT' || n.tagName === 'TEXTAREA' || n.tagName === 'SELECT') ? ` value=${JSON.stringify(n.value)}` : '';
    s = `<${n.tagName} ${attrs}${value}>${[...n.childNodes].map((c) => sig(c, memo)).join('')}</>`;
  }
  memo.set(n, s);
  return s;
}

const keyOf = (n) => (n.nodeType === 1 ? n.getAttribute('data-key') || n.getAttribute('id') || n.getAttribute('data-id') || n.getAttribute('data-box') || n.getAttribute('data-sender') || '' : '');

function patchable(o, n) {
  if (o.nodeType !== n.nodeType) return false;
  if (o.nodeType === 3) return true;
  if (o.nodeType !== 1 || o.tagName !== n.tagName || keyOf(o) !== keyOf(n)) return false;
  if (WHOLE.has(o.tagName) || o.hasAttribute('data-sig') || n.hasAttribute('data-sig')) return false;
  if (listens(o) || listens(n)) return !!n.getAttribute('data-id') && o.getAttribute('data-id') === n.getAttribute('data-id');
  return true;
}

function patchNode(o, n, memo) {
  if (o.nodeType === 3) {
    if (o.data !== n.data) o.data = n.data;
    return;
  }
  for (const a of [...o.attributes]) if (!n.hasAttribute(a.name)) o.removeAttribute(a.name);
  for (const a of n.attributes) if (o.getAttribute(a.name) !== a.value) o.setAttribute(a.name, a.value);
  patchChildren(o, [...n.childNodes], memo);
}

// The longest run of nodes already in the right order; those stay put while the rest move.
function steady(order) {
  const tails = [];
  const prev = new Array(order.length);
  for (let i = 0; i < order.length; i++) {
    let lo = 0;
    let hi = tails.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (order[tails[mid]] < order[i]) lo = mid + 1;
      else hi = mid;
    }
    prev[i] = lo ? tails[lo - 1] : -1;
    tails[lo] = i;
  }
  const keep = new Set();
  for (let i = tails.length ? tails[tails.length - 1] : -1; i >= 0; i = prev[i]) keep.add(i);
  return keep;
}

function patchChildren(parent, next, memo) {
  const old = [...parent.childNodes];
  const used = new Set();
  const result = new Array(next.length);
  // First, nodes that look exactly the same: kept as they are.
  const bySig = new Map();
  for (const o of old) {
    const s = sig(o, memo);
    if (!bySig.has(s)) bySig.set(s, []);
    bySig.get(s).push(o);
  }
  next.forEach((n, i) => {
    const o = bySig.get(sig(n, memo))?.shift();
    if (o) { used.add(o); result[i] = o; }
  });
  // Then the same element with something changed: edited in place.
  const byKey = new Map();
  for (const o of old) {
    const k = keyOf(o);
    if (k && !used.has(o) && !byKey.has(`${o.tagName}:${k}`)) byKey.set(`${o.tagName}:${k}`, o);
  }
  let cursor = 0;
  next.forEach((n, i) => {
    if (result[i]) return;
    const k = keyOf(n);
    let o = null;
    if (k) {
      o = byKey.get(`${n.tagName}:${k}`) || null;
      if (o && (used.has(o) || !patchable(o, n))) o = null;
    } else {
      while (cursor < old.length && (used.has(old[cursor]) || keyOf(old[cursor]))) cursor++;
      if (cursor < old.length && patchable(old[cursor], n)) o = old[cursor++];
    }
    if (o) {
      used.add(o);
      patchNode(o, n, memo);
      result[i] = o;
    } else result[i] = n;
  });
  for (const o of old) if (!used.has(o)) o.remove();
  // Put everything in order, moving as few of the kept nodes as possible.
  const at = new Map([...parent.childNodes].map((c, i) => [c, i]));
  const placed = [];
  const order = [];
  result.forEach((n, i) => { if (at.has(n)) { placed.push(i); order.push(at.get(n)); } });
  const stay = new Set([...steady(order)].map((j) => result[placed[j]]));
  let ref = null;
  for (let i = result.length - 1; i >= 0; i--) {
    const n = result[i];
    if (!stay.has(n)) parent.insertBefore(n, ref);
    ref = n;
  }
}

export function morph(parent, kids) {
  const doc = parent.ownerDocument;
  const next = [];
  for (const k of [kids].flat(Infinity)) {
    if (k == null || k === false || k === '') continue;
    if (typeof k === 'string' || typeof k === 'number') next.push(doc.createTextNode(String(k)));
    else if (k.nodeType === 11) next.push(...k.childNodes);
    else next.push(k);
  }
  // Pictures that were drawn before and only sit inside something new are carried over too.
  const pool = new Map();
  for (const n of parent.querySelectorAll('[data-sig]')) {
    const s = n.getAttribute('data-sig');
    if (!pool.has(s)) pool.set(s, []);
    pool.get(s).push(n);
  }
  patchChildren(parent, next, new Map());
  if (!pool.size) return;
  for (const n of [...parent.querySelectorAll('[data-sig]')]) {
    const list = pool.get(n.getAttribute('data-sig'));
    if (!list) continue;
    // The same node is still in the page: nothing to do.
    const i = list.indexOf(n);
    if (i >= 0) { list.splice(i, 1); continue; }
    const spare = list.find((o) => !parent.contains(o));
    if (!spare) continue;
    list.splice(list.indexOf(spare), 1);
    n.replaceWith(spare);
  }
}
