import { parseMessage } from './mime.js';
import { matchRule } from './rules.js';
import { buildReplyRaw } from './reply.js';
import { GmailAuthError } from './gmail.js';

export const PARENT_LABEL = 'Morrow';
export const MAX_PER_RUN = 15;
const KEEP_IDS = 3000;
const KEEP_ITEMS = 300;
const MAX_ATTEMPTS = 2;

// Errors that will fail for every email (bad key, signed out, rate limit, local model not running) stop the pass.
export function stopsPass(e) {
  return e instanceof GmailAuthError || [401, 403, 429, 503, 529].includes(e?.status);
}

export function dayKey(ts) {
  const d = new Date(ts);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

export function freshState() {
  return { processed: [], labelIds: {}, day: '', usedToday: 0, items: [], lastRun: 0, lastError: '', spentToday: 0 };
}

// Label IDs are cached by lower-case name. Gmail treats label names case-insensitively.
async function ensureLabel(gmail, state, name, refresh = false) {
  const key = (n) => n.toLowerCase();
  const full = `${PARENT_LABEL}/${name}`;
  if (!refresh && state.labelIds[key(full)]) return state.labelIds[key(full)];
  state.labelIds = {};
  for (const l of await gmail.listLabels()) state.labelIds[key(l.name)] = l.id;
  for (const n of [PARENT_LABEL, full]) {
    if (!state.labelIds[key(n)]) state.labelIds[key(n)] = (await gmail.createLabel(n)).id;
  }
  return state.labelIds[key(full)];
}

async function applyLabel(gmail, state, id, name) {
  try {
    await gmail.addLabel(id, await ensureLabel(gmail, state, name));
  } catch (e) {
    if (![400, 404, 409].includes(e?.status)) throw e;
    // The label was deleted or renamed in Gmail: look again and retry once.
    await gmail.addLabel(id, await ensureLabel(gmail, state, name, true));
  }
}

// One sorting pass. Everything external is passed in, so it can be tested.
export async function runCycle({ gmail, decide, settings, state, now = Date.now(), myEmail = '', onProgress = async () => {} }) {
  state = { ...freshState(), ...state, attempts: { ...(state?.attempts || {}) } };
  const today = dayKey(now);
  if (state.day !== today) Object.assign(state, { day: today, usedToday: 0, spentToday: 0 });

  const seen = new Set(state.processed);
  const room = Math.max(0, Math.min(MAX_PER_RUN, settings.dailyCap - state.usedToday));
  const listed = await gmail.listMessages('in:inbox newer_than:3d -in:chats -in:sent', 100);
  const fresh = listed.filter((m) => !seen.has(m.id));
  const batch = fresh.slice(0, room);
  const results = [];

  let error = null;
  for (const ref of batch) {
    try {
    const email = parseMessage(await gmail.getMessage(ref.id));
    if (myEmail && email.fromEmail === myEmail.toLowerCase()) {
      state.processed.push(email.id);
      continue;
    }
    const rule = matchRule(email, settings.rules);
    let d;
    if (rule) {
      d = { label: rule.label, needsReply: false, priority: 'low', summary: '', draft: '', byRule: true };
    } else {
      d = await decide(email);
      state.usedToday += 1;
      if (d.cost) state.spentToday += d.cost;
    }

    if (!d.skipped) await applyLabel(gmail, state, email.id, d.label);

    let draftId = '';
    if (d.needsReply && d.draft) {
      const raw = buildReplyRaw({
        // Always reply to the sender. Reply-To is set by the sender and can point anywhere.
        to: email.from,
        subject: email.subject,
        inReplyTo: email.messageId,
        references: email.references,
        body: d.draft,
      });
      draftId = (await gmail.createDraft(raw, email.threadId)).id;
    }

    const item = {
      id: email.id,
      threadId: email.threadId,
      from: email.fromName,
      subject: email.subject,
      label: d.skipped ? '' : d.label,
      priority: d.priority,
      summary: d.summary || email.snippet.slice(0, 140),
      draftId,
      byRule: !!d.byRule,
      skipped: d.skipped || '',
      at: now,
    };
    results.push(item);
    state.items.unshift(item);
    state.processed.push(email.id);
    delete state.attempts[email.id];
    await onProgress(state);
    } catch (e) {
      error = e;
      if (stopsPass(e)) break;
      // One bad email shouldn't block the rest. Give it one more try next pass, then move on.
      state.attempts[ref.id] = (state.attempts[ref.id] || 0) + 1;
      if (state.attempts[ref.id] >= MAX_ATTEMPTS) {
        state.processed.push(ref.id);
        delete state.attempts[ref.id];
      }
    }
  }

  state.processed = state.processed.slice(-KEEP_IDS);
  state.items = state.items.slice(0, KEEP_ITEMS);
  state.lastRun = now;
  state.lastError = error ? String(error.message || error) : '';
  return {
    state,
    results,
    error,
    waiting: Math.max(0, fresh.length - batch.length),
    capReached: room === 0 || fresh.length > room,
  };
}
