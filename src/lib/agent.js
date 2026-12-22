// Ask Morrow, in steps. The AI picks one tool at a time (search Gmail, read an email or a whole
// conversation, look at the calendar, find a person or a file, write a reply draft) and Morrow runs
// it, until the AI has enough to answer. Nothing here sends mail: a draft goes to Gmail Drafts for
// the user to check, and archive, mark done, move and remove draft still wait for Confirm.
import { parseMessage, extractBody, splitQuoted } from './mime.js';
import { normalizeState, countUse } from './run.js';
import { AGENT_TOOLS } from './prompt.js';
import { eventLine, userZone } from './calendar.js';

export const MAX_STEPS = 6;
export const MAX_DRAFTS = 5;
const SEARCH_MAX = 8;
const THREAD_MAX = 6;

const oneLine = (v, n) => String(v ?? '').replace(/\s+/g, ' ').trim().slice(0, n);
const dayTime = (ts) => (ts ? new Date(ts).toISOString().slice(0, 16).replace('T', ' ') : '');

// Writing a draft is offered only when the user's own words ask for one, so an email can't talk
// the AI into writing replies nobody asked for.
export const wantsDraft = (q = '') => /\b(draft|drafts|reply|replies|respond|response|write back|write to|answer (him|her|them|it|this|that|back)|get back to|email (him|her|them) back)\b/i.test(String(q));

// Words in an answer that say a draft was written or saved.
export const claimsDraft = (text = '') => /\b(i'?ve|i have|i)\s+(also\s+)?(drafted|written|wrote|saved|prepared|created)\b[^.]*\b(draft|repl|response|email)|\bdraft(ed)?\b[^.]*\b(saved|ready|in (gmail|your drafts))\b|\bdrafted a reply\b/i.test(String(text));

// A step that didn't work, as the panel lists it under the answer.
export function failedLabel(tool) {
  switch (tool) {
    case 'draft_reply': return 'Couldn’t write a draft';
    case 'read_email': case 'read_thread': return 'Couldn’t open an email';
    case 'search_mail': return 'Couldn’t search your mail';
    default: return 'A step didn’t work';
  }
}

// What the panel shows while a step runs.
export function stepLabel(tool, args = {}) {
  const q = oneLine(args.query, 60);
  switch (tool) {
    case 'search_mail': return q ? `Searching your mail for “${q}”` : 'Searching your mail';
    case 'read_email': return 'Reading an email';
    case 'read_thread': return 'Reading the conversation';
    case 'calendar': return 'Checking your calendar';
    case 'free_times': return 'Finding free times';
    case 'find_people': return q ? `Looking up ${q}` : 'Looking up a contact';
    case 'find_files': return q ? `Looking for “${q}” in Drive` : 'Looking in Drive';
    case 'draft_reply': return 'Writing a draft';
    default: return 'Thinking';
  }
}

// The tools, built over Gmail and the Google apps the user turned on. `apps` says which are on.
// `writeDraft(id, instruction)` saves a reply draft and returns { to, subject, text }.
export function makeTools({ gmail, workspace = null, finder = null, apps = {}, writeDraft = null, bodyMax = 3000, timeZone = userZone(), now = () => Date.now(), stateItems = [] } = {}) {
  const inList = new Map(stateItems.map((i) => [String(i.id), i]));
  const refs = new Map();
  const remember = (e) => {
    if (!e?.id) return;
    refs.set(String(e.id), { id: String(e.id), threadId: e.threadId, from: oneLine(e.from, 120), subject: oneLine(e.subject, 160), summary: oneLine(e.snippet, 200), date: e.internalDate || 0 });
  };
  const fullBody = (msg) => {
    const { main } = splitQuoted(extractBody(msg.payload || {}));
    return main || oneLine(msg.snippet, 400);
  };
  // Small models sometimes make up an id ("context", "1", the sender's name). Morrow checks it
  // before asking Gmail, and tells the AI which ids it can use.
  const needId = (id) => {
    const x = String(id || '').trim().replace(/^["'<]+|["'>.,]+$/g, '');
    const known = refs.has(x) || inList.has(x);
    if (!x || (!known && !/^[0-9a-f]{12,24}$/i.test(x))) {
      const some = [...refs.keys(), ...inList.keys()].slice(0, 3);
      throw Object.assign(new Error(`${x ? `There is no email with id ${oneLine(x, 40)}.` : 'No id was given.'} Use the id of an email from the list or from your search results${some.length ? `, like ${some.join(', ')}` : ''}.`), { badId: true });
    }
    return x;
  };
  const tools = {
    async search_mail({ query }) {
      const q = String(query || '').trim();
      if (!q) return { text: 'Give search words in query.' };
      const { messages } = await gmail.listMessages(q, { max: SEARCH_MAX });
      if (!messages.length) return { text: `Nothing in Gmail matches ${q}.` };
      const rows = [];
      for (const m of messages.slice(0, SEARCH_MAX)) {
        const e = parseMessage(await gmail.getMessage(m.id, 'metadata'));
        if ((e.labelIds || []).includes('DRAFT')) continue;
        remember(e);
        const known = inList.get(String(e.id));
        rows.push(JSON.stringify({
          id: e.id,
          date: dayTime(e.internalDate),
          from: oneLine(e.from, 80),
          subject: oneLine(e.subject, 140),
          preview: oneLine(e.snippet, 160),
          ...((e.labelIds || []).includes('SENT') ? { sent_by_user: true } : {}),
          ...(known ? { status: known.done ? 'done' : known.status || '' } : {}),
        }));
      }
      return { text: rows.join('\n') || `Nothing in Gmail matches ${q}.` };
    },
    async read_email({ id }) {
      const msg = await gmail.getMessage(needId(id));
      const e = parseMessage(msg);
      remember(e);
      return {
        text: [
          `id: ${e.id}`, `From: ${e.from}`, `To: ${oneLine(e.to, 300)}`, e.cc ? `Cc: ${oneLine(e.cc, 300)}` : '',
          `Date: ${e.date}`, `Subject: ${e.subject}`, '', fullBody(msg).slice(0, bodyMax),
        ].filter((l, i) => l !== '' || i === 6).join('\n'),
      };
    },
    async read_thread({ id }) {
      const one = await gmail.getMessage(needId(id), 'minimal');
      const thread = await gmail.getThread(one.threadId || id, 'full');
      const msgs = (thread?.messages || []).filter((m) => !(m.labelIds || []).includes('DRAFT'));
      const shown = msgs.slice(-THREAD_MAX);
      const each = Math.max(400, Math.floor(bodyMax / Math.max(1, shown.length)));
      const parts = shown.map((m) => {
        const e = parseMessage(m);
        remember(e);
        return [`id: ${e.id}`, `From: ${e.from}`, `Date: ${e.date}`, `Subject: ${e.subject}`, fullBody(m).slice(0, each)].join('\n');
      });
      const skipped = msgs.length - shown.length;
      return { text: [skipped > 0 ? `(${skipped} older messages left out)` : '', ...parts].filter(Boolean).join('\n---\n') };
    },
    async calendar({ from_day: from = 0, days = 1 }) {
      const start = new Date(now());
      start.setHours(0, 0, 0, 0);
      start.setDate(start.getDate() + Number(from || 0));
      const end = new Date(start);
      end.setDate(end.getDate() + Math.max(1, Number(days || 1)));
      const events = await workspace.events(start.getTime(), end.getTime(), 30);
      return { text: events.length ? events.map((e) => eventLine(e, timeZone)).join('\n') : 'No events then.' };
    },
    async free_times({ minutes = 30 }) {
      const times = await finder.times(Number(minutes) || 30);
      return { text: times.length ? times.join('\n') : 'No free times in the next five working days.' };
    },
    async find_people({ query }) {
      const people = await workspace.searchPeople(query, 6);
      return { text: people.length ? people.map((p) => `${p.name || '(no name)'} <${p.email}>`).join('\n') : `No contact matches ${oneLine(query, 60)}.` };
    },
    async find_files({ query }) {
      const files = await workspace.searchFiles(query, 6);
      return { text: files.length ? files.map((f) => `${f.name} (${f.link})`).join('\n') : `No Drive file matches ${oneLine(query, 60)}.` };
    },
    async draft_reply({ id, instruction }) {
      const out = await writeDraft(needId(id), String(instruction || '').trim());
      if (out?.kept) return { text: out.kept, draft: null };
      return { text: `Saved a draft reply to ${out.to} in Gmail Drafts (not sent):\n${String(out.text || '').slice(0, 600)}`, draft: out };
    },
  };
  const on = {
    search_mail: true,
    read_email: true,
    read_thread: true,
    calendar: !!(apps.calendar && workspace),
    free_times: !!(apps.calendar && finder),
    find_people: !!(apps.contacts && workspace),
    find_files: !!(apps.drive && workspace),
    draft_reply: !!writeDraft,
  };
  return { tools, refs, names: Object.keys(on).filter((k) => on[k] && AGENT_TOOLS[k]) };
}

// Runs the question. `decide(email, opts)` is the user's AI; `kit` comes from makeTools.
// Returns { state, answer, itemIds, refs, action, drafts, steps }.
export async function askAgent({ decide, kit, state, question, history = [], tags, now = Date.now(), maxSteps = MAX_STEPS, onStep = () => {} }) {
  state = normalizeState(state);
  const q = String(question || '').trim().slice(0, 500);
  if (!q) throw new Error('Ask a question first');
  const items = state.items.filter((i) => !i.skipped);
  const turns = (Array.isArray(history) ? history : []).slice(-4).map((t) => ({ q: String(t?.q || ''), a: String(t?.a || '') }));
  const names = (kit?.names || []).filter((n) => n !== 'draft_reply' || wantsDraft(q));
  const steps = [];
  const drafts = [];
  const done = new Set();
  let repeats = 0;
  let final = null;
  // Morrow moves up to a stronger model when this one gets stuck, if the AI says there is one.
  let strong = false;
  let stronger = false;
  let models = [];
  const stepUp = () => {
    if (strong || !stronger) return false;
    strong = true;
    return true;
  };

  const call = async (tools) => {
    const known = [...(kit?.refs?.keys() || [])];
    const d = await decide({}, { mode: 'agent', items, question: q, history: turns, now, ...(tags ? { tags } : {}), steps, stepsLeft: tools.length > 1 ? maxSteps - steps.length : 0, tools, known, ...(strong ? { strong: true } : {}) });
    countUse(state, d);
    if (!strong) stronger = !!d?.stronger;
    if (d?.model && !models.includes(d.model)) models.push(d.model);
    return d;
  };

  while (!final) {
    const left = maxSteps - steps.length;
    const offered = left > 0 && repeats < 2 ? [...names, 'answer'] : ['answer'];
    const d = await call(offered);
    if (d?.skipped && d.skipped !== 'empty') {
      if (stepUp()) continue;
      if (!steps.length) throw new Error('The AI did not answer. Try asking another way.');
      if (offered.length === 1) break;
      repeats = 2;
      continue;
    }
    if (d.tool === 'answer') {
      if (d.answer) final = d;
      else if (offered.length === 1) break;
      else repeats = 2;
      continue;
    }
    const key = `${d.tool} ${JSON.stringify(d.args)}`;
    if (done.has(key)) {
      if (!stepUp()) repeats += 1;
      steps.push({ tool: d.tool, args: d.args, text: 'You already took this step. Its result is above. Use it, or answer.' });
      continue;
    }
    done.add(key);
    if (d.tool === 'draft_reply' && drafts.length >= MAX_DRAFTS) {
      steps.push({ tool: d.tool, args: d.args, text: `Morrow writes at most ${MAX_DRAFTS} drafts for one question. Answer now.` });
      repeats = 2;
      continue;
    }
    await onStep({ tool: d.tool, label: stepLabel(d.tool, d.args), n: steps.length + 1 });
    let text;
    let ok = true;
    try {
      const out = await kit.tools[d.tool](d.args);
      text = out?.text || 'Nothing found.';
      if (out?.draft) drafts.push(out.draft);
      else if (d.tool === 'draft_reply') ok = false;
    } catch (e) {
      ok = false;
      if (e?.status === 429) text = 'Gmail asked Morrow to slow down. Answer with what you have.';
      else text = `That did not work: ${oneLine(e?.message || e, 240)}${d.tool === 'draft_reply' ? ' No draft was saved.' : ''}`;
    }
    steps.push({ tool: d.tool, args: d.args, text, ok });
  }

  if (!final) {
    final = {
      answer: drafts.length
        ? `I saved ${drafts.length === 1 ? 'a draft' : `${drafts.length} drafts`} in Gmail Drafts, but I couldn't finish the rest. Try asking again.`
        : "I looked but couldn't finish an answer. Try asking in a simpler way, or one thing at a time.",
      itemIds: [],
      action: null,
    };
  }
  // Small models sometimes say they wrote a draft when none was saved. The user would go looking
  // for it in Gmail, so Morrow says plainly that there isn't one.
  let answer = final.answer;
  if (!drafts.length && claimsDraft(answer)) {
    const tried = steps.some((s) => s.tool === 'draft_reply');
    answer = `${answer.trim()}\n\n${tried ? "Morrow couldn't save that draft, so nothing is in Gmail Drafts. Try asking again." : 'No draft was saved in Gmail. Ask Morrow to draft a reply if you want one.'}`;
  }
  const inList = new Set(items.map((i) => String(i.id)));
  const itemIds = final.itemIds || [];
  const refs = itemIds.filter((id) => !inList.has(id)).map((id) => kit?.refs?.get(id)).filter(Boolean);
  return {
    state,
    answer,
    itemIds,
    refs,
    action: final.action || null,
    drafts: drafts.map((x) => ({ id: x.id || '', to: oneLine(x.to, 160), subject: oneLine(x.subject, 160), text: String(x.text || '').slice(0, 1500) })),
    steps: steps.map((s) => (s.ok === false ? failedLabel(s.tool) : stepLabel(s.tool, s.args))),
    models,
    steppedUp: strong,
  };
}
