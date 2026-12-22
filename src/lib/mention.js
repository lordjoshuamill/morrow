// The @ menu for a text field: type @ and pick a person, email, label, file, attachment, event, Granola note or free times.
// Built from DOM nodes and textContent only, so names and subjects can never become markup.
import { atQuery, flat } from './tags.js';

const ICONS = {
  person: 'M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8zm-7 8c.8-3.4 3.6-5.5 7-5.5s6.2 2.1 7 5.5',
  email: 'M3.5 6.5h17v11h-17zM4 7l8 6 8-6',
  label: 'M3.5 12V5.5a2 2 0 0 1 2-2H12l8.5 8.5-8.5 8.5z',
  file: 'M6.5 3.5h7l4 4v13h-11zM13.5 3.5v4h4',
  times: 'M12 3.5a8.5 8.5 0 1 0 0 17 8.5 8.5 0 0 0 0-17zM12 7.5V12l3 2',
  attachment: 'M16.5 7.5 9 15a2.1 2.1 0 0 1-3-3l8-8a3.5 3.5 0 0 1 5 5l-8.5 8.5a5 5 0 0 1-7-7L11 3',
  doc: 'M6.5 3.5h7l4 4v13h-11zM13.5 3.5v4h4M9 13h6M9 16.5h4',
  event: 'M4 6h16v14H4zM4 10h16M8.5 3.5v4M15.5 3.5v4',
  note: 'M5.5 4.5h13v15h-13zM8.5 8.5h7M8.5 12h7M8.5 15.5h4',
};

function icon(doc, kind) {
  const svg = doc.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('aria-hidden', 'true');
  const path = doc.createElementNS('http://www.w3.org/2000/svg', 'path');
  path.setAttribute('d', ICONS[kind] || ICONS.label);
  svg.append(path);
  return svg;
}

let uid = 0;

// field: an <input> or <textarea>. host: the positioned box the menu sits in.
// load(query) -> Promise<{ groups, note }> where note is { text, link } for a problem to show.
// pick(item, at) is called with the chosen item and the @query's place in the text.
export function attachMention(field, { host = field.parentElement, load, pick, placement = 'above', doc = field.ownerDocument } = {}) {
  const id = `mention-${++uid}`;
  const menu = doc.createElement('div');
  menu.className = `mention ${placement}`;
  menu.id = id;
  menu.setAttribute('role', 'listbox');
  menu.setAttribute('aria-label', 'Tag something');
  menu.hidden = true;
  host.append(menu);
  field.setAttribute('aria-autocomplete', 'list');
  field.setAttribute('aria-controls', id);
  field.setAttribute('aria-expanded', 'false');

  let at = null;
  let items = [];
  let active = 0;
  let seq = 0;

  const close = () => {
    at = null;
    items = [];
    menu.hidden = true;
    menu.classList.remove('show');
    field.setAttribute('aria-expanded', 'false');
    field.removeAttribute('aria-activedescendant');
  };

  function mark() {
    menu.querySelectorAll('.mention-item').forEach((n, i) => {
      const on = i === active;
      n.classList.toggle('on', on);
      n.setAttribute('aria-selected', on ? 'true' : 'false');
      if (on) {
        field.setAttribute('aria-activedescendant', n.id);
        n.scrollIntoView?.({ block: 'nearest' });
      }
    });
  }

  function draw(groups, note) {
    items = flat(groups);
    active = Math.min(active, Math.max(0, items.length - 1));
    const kids = [];
    let n = 0;
    for (const g of groups) {
      const head = doc.createElement('div');
      head.className = 'mention-head';
      head.textContent = g.title;
      kids.push(head);
      for (const it of g.items) {
        const i = n++;
        const row = doc.createElement('div');
        row.className = 'mention-item';
        row.id = `${id}-${i}`;
        row.setAttribute('role', 'option');
        row.dataset.kind = it.kind;
        const ic = doc.createElement('span');
        ic.className = `mention-ic k-${it.kind}`;
        ic.append(icon(doc, it.kind));
        const text = doc.createElement('span');
        text.className = 'mention-text';
        const main = doc.createElement('span');
        main.className = 'mention-label';
        main.textContent = it.label;
        text.append(main);
        if (it.sub) {
          const sub = doc.createElement('span');
          sub.className = 'mention-sub';
          sub.textContent = it.sub;
          text.append(sub);
        }
        row.append(ic, text);
        row.addEventListener('mousedown', (e) => e.preventDefault());
        row.addEventListener('mousemove', () => { if (active !== i) { active = i; mark(); } });
        row.addEventListener('click', () => choose(i));
        kids.push(row);
      }
    }
    if (note?.text) {
      const p = doc.createElement('div');
      p.className = 'mention-note';
      p.append(doc.createTextNode(note.text));
      if (note.link) {
        const a = doc.createElement('a');
        a.href = note.link;
        a.target = '_blank';
        a.rel = 'noopener noreferrer';
        a.textContent = 'Open Google Cloud';
        a.addEventListener('mousedown', (e) => e.preventDefault());
        p.append(' ', a);
      }
      kids.push(p);
    }
    if (!items.length && !note?.text) {
      const p = doc.createElement('div');
      p.className = 'mention-empty';
      p.textContent = at?.query ? `Nothing matches "${at.query}"` : 'Type a name, a subject or a label';
      kids.push(p);
    }
    menu.replaceChildren(...kids);
    menu.hidden = false;
    requestAnimationFrame?.(() => menu.classList.add('show'));
    field.setAttribute('aria-expanded', 'true');
    mark();
  }

  async function update() {
    const found = atQuery(field.value, field.selectionStart ?? field.value.length);
    if (!found) return close();
    const changed = !at || found.query !== at.query;
    at = found;
    if (changed) active = 0;
    const mine = ++seq;
    // Local matches first, then whatever Google adds.
    await load(found.query, (res) => { if (mine === seq && at) draw(res.groups || [], res.note); });
  }

  function choose(i) {
    const it = items[i];
    if (!it || !at) return;
    const place = { ...at };
    const caret = field.selectionStart ?? field.value.length;
    close();
    pick(it, place, caret);
    field.focus();
  }

  field.addEventListener('input', update);
  field.addEventListener('click', update);
  field.addEventListener('blur', () => setTimeout(close, 120));
  field.addEventListener('keydown', (e) => {
    if (menu.hidden) return;
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      if (!items.length) return;
      active = (active + (e.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length;
      mark();
    } else if ((e.key === 'Enter' || e.key === 'Tab') && items.length && !e.shiftKey && !e.isComposing) {
      e.preventDefault();
      e.stopPropagation();
      choose(active);
    } else if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      close();
    }
  }, true);

  return { close, isOpen: () => !menu.hidden, menu };
}
