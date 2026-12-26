// Morrow for iPhone's engine: the same sorting, drafting and Ask code as the Chrome extension and
// Morrow for Windows (../../src/lib), wired to the phone's storage, Google sign-in and AI.
// Like everywhere in Morrow, there is no send code: drafts are saved in Gmail for you to send.
import './polyfills';
import { withDefaults, STATUSES, ownGpu, onlineReady, checkMinutes } from '../../../src/lib/settings.js';
import { makeGmail, GmailAuthError } from '../../../src/lib/gmail.js';
import { makeWorkspace } from '../../../src/lib/workspace.js';
import { appsGranted } from '../../../src/lib/auth.js';
import { parseMessage } from '../../../src/lib/mime.js';
import { runCycle, restoreFromLabels, normalizeState, upsertItem, makeItem, placeReply, isMine, keepItems, freshState } from '../../../src/lib/run.js';
import { readEmail, setStatus, archive, unarchive, markDone, summarize, translate } from '../../../src/lib/inbox.js';
import { redraft, draftReply, MAX_DRAFT } from '../../../src/lib/drafts.js';
import { buildReplyRaw } from '../../../src/lib/reply.js';
import { askAgent, makeTools } from '../../../src/lib/agent.js';
import { makeTimeFinder, userZone } from '../../../src/lib/calendar.js';
import { parsePairing } from '../../../src/lib/phone.js';
import { modalAddress } from '../../../src/lib/providers/modal.js';
import { syncWithHub, applySettings, applyState, addLists, changed } from '../../../src/lib/link.js';
import { STATUS_NAMES } from '../../../src/lib/view.js';
import { GROUPS, groupFor } from './groups.js';
import { readJson, writeJson, readSecret, writeSecret, removeKeys } from './storage';
import * as auth from './auth';
import { makePc } from './pc.js';
import { makeDecide, aiReady, aiLabel, checkOnline } from './ai';

const K = { settings: 'morrow.settings', phone: 'morrow.phone', state: 'morrow.state', online: 'morrow.onlineKey', pairing: 'morrow.pairing', link: 'morrow.link' };

// What the phone keeps for itself, beside Morrow's shared settings.
const PHONE_DEFAULTS = { ai: '', pcName: '', pcBase: '', account: '', sortOnPhone: true, calendar: false, lastSync: 0, lastSort: 0, pcSeen: 0 };

// The phone sorts lightly: no follow-ups, promises, briefs or attachments. Morrow on your computer
// does those, and two copies doing them would double the work.
const PHONE_SETTINGS = { followUps: false, promises: false, meetingBriefs: false, readAttachments: false, screener: false, autoArchive: { on: false, statuses: ['promotion'] }, provider: 'online' };
// Those stay the phone's own when the computer and the phone share settings.
const PHONE_SKIP = Object.keys(PHONE_SETTINGS);


export class Engine {
  constructor({ demo = null } = {}) {
    this.demo = demo;
    this.listeners = new Set();
    this.snapshot = { ready: false, signedIn: false, busy: '', waking: false, error: '', items: [], groups: [], settings: withDefaults({}), phone: { ...PHONE_DEFAULTS }, aiName: '', aiReady: false, progress: null, lastSync: 0 };
    this.state = normalizeState(freshState());
    this.settings = withDefaults({});
    this.phone = { ...PHONE_DEFAULTS };
    this.pc = null;
    this.queue = Promise.resolve();
  }

  // ---------- Subscriptions for React ----------
  subscribe = (fn) => { this.listeners.add(fn); return () => this.listeners.delete(fn); };
  getSnapshot = () => this.snapshot;
  emit(patch = {}) {
    const items = this.visibleItems();
    this.snapshot = {
      ...this.snapshot,
      ...patch,
      items,
      groups: groupFor(items),
      settings: this.settings,
      phone: this.phone,
      aiName: aiLabel(this.settings, this.phone),
      aiReady: aiReady(this.settings, this.phone),
      lastSync: this.phone.lastSync,
    };
    for (const fn of this.listeners) fn();
  }
  // One change to Gmail or the list at a time, as in the extension.
  exclusive(fn) {
    const run = this.queue.then(fn, fn);
    this.queue = run.catch(() => {});
    return run;
  }

  // ---------- Start ----------
  async load() {
    if (this.demo) {
      Object.assign(this, this.demo.boot());
      this.gmail = this.demo.gmail;
      this.emit({ ready: true, signedIn: true });
      return;
    }
    const saved = await readJson(K.settings, {});
    this.phone = { ...PHONE_DEFAULTS, ...(await readJson(K.phone, {})) };
    const onlineKey = await readSecret(K.online);
    const pairing = await readSecret(K.pairing);
    this.phone.pairing = pairing;
    this.settings = withDefaults({ ...saved, ...PHONE_SETTINGS, onlineKey });
    this.state = normalizeState(await readJson(K.state, {}));
    this.makePc();
    this.gmail = makeGmail(auth.getToken, fetch, async () => auth.forgetToken());
    const signedIn = await auth.signedIn();
    this.emit({ ready: true, signedIn });
    if (signedIn) this.refresh().catch(() => {});
  }

  makePc() {
    const p = this.phone.pairing ? parsePairing(this.phone.pairing) : null;
    this.pc = p ? makePc({ ...p, base: this.phone.pcBase }, { onBase: (b) => { this.phone.pcBase = b; this.savePhone(); } }) : null;
  }

  get decide() {
    if (this.demo) return this.demo.decide;
    const ask = makeDecide({ settings: this.settings, phone: this.phone, pc: this.pc, onWake: () => { if (!this.snapshot.waking) this.emit({ waking: true }); } });
    return async (...args) => {
      try { return await ask(...args); } finally { if (this.snapshot.waking) this.emit({ waking: false }); }
    };
  }

  async saveSettings() {
    if (this.demo) return this.emit();
    const { onlineKey, ...rest } = this.settings;
    await writeJson(K.settings, rest);
    this.emit();
  }
  async savePhone() {
    if (this.demo) return this.emit();
    const { pairing, ...rest } = this.phone;
    await writeJson(K.phone, rest);
    this.emit();
  }
  async saveState() {
    this.state.items = keepItems(this.state.items, 400);
    if (!this.demo) await writeJson(K.state, this.state);
    this.emit();
  }

  // ---------- Google ----------
  async signIn() {
    if (this.demo) return true;
    this.emit({ busy: 'signin', error: '' });
    try {
      const out = await auth.signIn({ calendar: this.phone.calendar });
      if (!out) { this.emit({ busy: '' }); return false; }
      const token = await auth.getToken();
      const [profile, gp] = await Promise.all([auth.profileOf(token), this.gmail.profile()]);
      const account = String(gp?.emailAddress || profile.email || '').toLowerCase();
      // A different Gmail than before starts a fresh list.
      if (this.phone.account && account && this.phone.account !== account) this.state = normalizeState(freshState());
      this.phone.account = account;
      this.settings = withDefaults({ ...this.settings, account, googleScopes: out.scopes, googleApps: { ...this.settings.googleApps, calendar: this.phone.calendar }, profile: { name: profile.name, photo: profile.photo }, voice: { ...this.settings.voice, name: this.settings.voice?.name || profile.name || '' }, ...PHONE_SETTINGS, onlineKey: this.settings.onlineKey });
      await this.saveSettings();
      await this.savePhone();
      this.emit({ busy: '', signedIn: true });
      this.refresh().catch(() => {});
      return true;
    } catch (e) {
      this.emit({ busy: '', error: String(e.message || e) });
      return false;
    }
  }

  async signOut() {
    if (this.demo) return;
    await auth.signOut();
    this.state = normalizeState(freshState());
    this.phone = { ...PHONE_DEFAULTS, ai: this.phone.ai, pairing: this.phone.pairing, pcName: this.phone.pcName, calendar: this.phone.calendar };
    await removeKeys([K.state]);
    await this.savePhone();
    this.emit({ signedIn: false });
  }

  // Calendar on or off. On asks Google again, for read-only Calendar access.
  async setCalendar(on) {
    this.phone.calendar = !!on;
    await this.savePhone();
    if (on && !appsGranted(this.settings.googleScopes || []).calendar) return this.signIn();
    this.settings = withDefaults({ ...this.settings, googleApps: { ...this.settings.googleApps, calendar: !!on } });
    await this.saveSettings();
    return true;
  }

  // ---------- AI ----------
  // Modal needs its two-part key and, for a model of your own, its address. A model that sleeps there
  // takes a minute or more to wake up, so `onWait` hears about it and Morrow keeps asking.
  async useOnline({ service, key, model = '', address = '' }, onWait = () => {}) {
    if (modalAddress(address) === null) return { ok: false, text: 'That isn’t an address from Modal. It ends in modal.direct.' };
    const trial = withDefaults({ ...this.settings, provider: 'online', onlineService: service, onlineKey: key.trim(), onlineModel: model, onlineAddress: service === 'modal' ? address : '', onlineServed: [] });
    const look = () => (this.demo ? { ok: true, text: 'Ready.' } : checkOnline(trial, fetch, { test: true }));
    let check = await look();
    for (let n = 0; check.code === 'starting' && n < 40; n++) {
      onWait();
      await new Promise((r) => setTimeout(r, 10000));
      check = await look();
    }
    if (!check.ok) return check;
    this.settings = withDefaults({ ...trial, onlineKey: check.key || trial.onlineKey, onlineServed: check.served || [] });
    if (!this.demo) await writeSecret(K.online, this.settings.onlineKey);
    this.phone.ai = 'online';
    await this.saveSettings();
    await this.savePhone();
    return check;
  }

  async usePc(text) {
    const p = parsePairing(text);
    if (!p) return { ok: false, text: 'That isn’t a Morrow pairing code. In Morrow for Windows, open Settings, then iPhone.' };
    if (this.demo) { this.phone = { ...this.phone, ai: 'pc', pcName: p.name || 'your computer', pairing: text }; await this.savePhone(); return { ok: true, text: 'Linked.' }; }
    const pc = makePc(p);
    try {
      const hello = await pc.hello();
      if (this.phone.account && hello.account && hello.account.toLowerCase() !== this.phone.account) {
        return { ok: false, text: `Morrow on that computer uses ${hello.account}, and this phone uses ${this.phone.account}. Sign in to the same Gmail on both.` };
      }
      await writeSecret(K.pairing, text);
      this.phone = { ...this.phone, ai: 'pc', pairing: text, pcName: p.name || 'your computer', pcBase: '' };
      // Your writing voice comes from the computer, so drafts sound the same from both.
      if (hello.voice) this.settings = withDefaults({ ...this.settings, voice: { ...this.settings.voice, ...hello.voice } });
      this.makePc();
      await this.saveSettings();
      await this.savePhone();
      return { ok: true, text: `Linked to Morrow on ${this.phone.pcName}. It uses ${hello.ai || 'its AI'}.` };
    } catch (e) {
      return { ok: false, text: e.message };
    }
  }

  async forgetPc() {
    if (!this.demo) await writeSecret(K.pairing, '');
    this.phone = { ...this.phone, pairing: '', pcName: '', pcBase: '', ai: this.phone.ai === 'pc' ? (onlineReady(this.settings) ? 'online' : '') : this.phone.ai };
    this.pc = null;
    await this.savePhone();
  }

  async setAi(which) {
    this.phone.ai = which;
    await this.savePhone();
  }

  // ---------- The list ----------
  visibleItems() {
    return (this.state.items || []).filter((i) => !i.skipped && !i.archived && !i.done);
  }

  // Pull the latest: Morrow on your computer's list (with its summaries and drafts), the status
  // labels Morrow put on your mail in Gmail, then sort what nobody has sorted yet.
  refresh({ sort = true, awake = false } = {}) {
    if (this.demo) return Promise.resolve();
    return this.exclusive(async () => {
      this.emit({ busy: 'refresh', error: '' });
      const now = Date.now();
      try {
        let fromPc = false;
        let pcSorts = false;
        if (this.pc) {
          try {
            // The link: what you did here and on the computer, both ways.
            const out = await this.linkPc();
            fromPc = true;
            pcSorts = !!out.info?.sorts;
            this.phone.pcSeen = now;
          } catch (e) {
            // A computer with an older Morrow only lists what it sorted.
            if (e?.status === 404) {
              try {
                const list = await this.pc.list();
                if (!list.account || !this.phone.account || list.account.toLowerCase() === this.phone.account) {
                  this.mergePc(list, now);
                  fromPc = true;
                  this.phone.pcSeen = now;
                }
              } catch { /* The computer is off or away. */ }
            }
            /* Otherwise the computer is off or away. The phone carries on by itself. */
          }
        }
        await restoreFromLabels({ gmail: this.gmail, settings: this.settings, state: this.state, now, days: 14, perStatus: 60 });
        await this.markInbox(now);
        // What already has a Morrow status needs no AI again.
        const sorted = this.state.items.filter((i) => !i.unsorted).map((i) => i.id);
        this.state.processed = [...new Set([...sorted, ...this.state.processed])].slice(0, 3000);
        // With the computer linked and on, it sorts; the phone only reads.
        const sortHere = sort && this.phone.sortOnPhone && aiReady(this.settings, this.phone) && !(fromPc && (this.phone.ai === 'pc' || pcSorts)) && (awake || !this.gpuRests(now));
        if (sortHere) {
          const out = await runCycle({
            parallel: this.phone.ai === 'online' && ownGpu(this.settings) ? 6 : 1,
            gmail: this.gmail,
            decide: this.decide,
            settings: this.settings,
            state: this.state,
            now,
            myEmail: this.phone.account,
            onProgress: async (st) => { this.state = st; this.emit({ progress: st.progress || null }); },
          });
          this.state = out.state;
          if (!out.error) this.phone.lastSort = Date.now();
          this.state.items = this.state.items.map((i) => (i.unsorted && this.state.processed.includes(i.id) ? { ...i, unsorted: false } : i));
          if (out.error && !(out.error instanceof GmailAuthError)) this.snapshot.error = String(out.error.message || out.error);
        }
        this.phone.lastSync = Date.now();
        await this.savePhone();
        await this.saveState();
        this.emit({ busy: '', progress: null });
      } catch (e) {
        const signedOut = e instanceof auth.SignInNeeded || e instanceof GmailAuthError;
        this.emit({ busy: '', progress: null, error: signedOut ? '' : String(e.message || e), signedIn: signedOut ? false : this.snapshot.signedIn });
      }
    });
  }

  // A model of your own on Modal is paid by the minute it runs, so opening the app doesn't wake it
  // each time: the phone sorts at most once per batch. Drafts and Ask still wake it when you ask.
  gpuRests(now) {
    return this.phone.ai === 'online' && ownGpu(this.settings) && now - (this.phone.lastSort || 0) < checkMinutes(this.settings) * 60000;
  }

  // You just had it write or answer something, so it is awake: sort what waits now.
  sortWhileAwake() {
    if (this.demo || this.phone.ai !== 'online' || !ownGpu(this.settings) || Date.now() - (this.phone.lastSort || 0) < 10 * 60000) return;
    this.refresh({ awake: true }).catch(() => {});
  }

  // One pass of the link with Morrow for Windows. Runs inside the queue.
  async linkPc() {
    const base = await readJson(K.link, {});
    const out = await syncWithHub({ pull: (b) => this.pc.linkPull(b), push: (b) => this.pc.linkPush(b) }, {
      account: this.phone.account, settings: this.settings, state: this.phone.account ? this.state : null, base, skip: PHONE_SKIP,
    });
    if (changed(out.cfg)) {
      this.settings = withDefaults({ ...applySettings(this.settings, out.cfg), ...PHONE_SETTINGS, onlineKey: this.settings.onlineKey });
      await this.saveSettings();
    }
    if (out.state || out.lists) {
      const a = applyState(this.state, out.state || {});
      const b = addLists(this.state, out.lists);
      if (a || b) this.state.items = this.state.items.map((i) => (i.unsorted && this.state.processed.includes(i.id) && i.status ? { ...i, unsorted: false } : i));
    }
    await writeJson(K.link, out.base);
    return out;
  }

  // After something you did here: tell the computer soon, if it is linked and on.
  linkSoon() {
    if (this.demo || !this.pc || !this.phone.pcSeen) return;
    clearTimeout(this.linkTimer);
    this.linkTimer = setTimeout(() => {
      this.exclusive(async () => {
        try { await this.linkPc(); await this.saveState(); } catch { /* Off or away: the next refresh tries again. */ }
      });
    }, 2000);
  }

  mergePc(list, now) {
    const have = new Map(this.state.items.map((i) => [i.id, i]));
    for (const p of list.items || []) {
      const mine = have.get(p.id);
      const item = { ...(mine || {}), ...p, at: mine?.at || now, unsorted: false, fromPc: true };
      if (mine?.userEdited && mine.draftText) Object.assign(item, { draftId: mine.draftId, draftText: mine.draftText, userEdited: true });
      upsertItem(this.state, item);
    }
    for (const [t, d] of Object.entries(list.drafted || {})) if (!this.state.drafted[t]) this.state.drafted[t] = d;
    this.state.items.sort((a, b) => (b.date || 0) - (a.date || 0));
  }

  // Which emails are still in the inbox, and the ones nobody has sorted yet.
  async markInbox(now) {
    const ids = await this.gmail.listMessageIds('in:inbox newer_than:14d -in:chats', 150).catch(() => null);
    if (!ids) return;
    const inInbox = new Set(ids.map((m) => m.id));
    const recent = now - 14 * 864e5;
    for (const i of this.state.items) if ((i.date || 0) >= recent && !i.done) i.archived = !inInbox.has(i.id);
    const known = new Set(this.state.items.map((i) => i.id));
    const missing = ids.filter((m) => !known.has(m.id)).slice(0, 25);
    for (const m of missing) {
      const msg = await this.gmail.getMessage(m.id, 'metadata').catch(() => null);
      if (!msg) continue;
      const e = parseMessage(msg);
      if (isMine(e, this.phone.account)) continue;
      upsertItem(this.state, makeItem(e, { status: '' }, now, { unsorted: true }));
    }
    this.state.items.sort((a, b) => (b.date || 0) - (a.date || 0));
  }

  item(id) {
    return this.state.items.find((i) => i.id === id) || null;
  }

  // ---------- One email ----------
  async open(id) {
    const email = this.demo ? this.demo.email(id) : await readEmail(this.gmail, id);
    const item = this.item(id);
    let draft = item?.draftText ? { id: item.draftId, text: item.draftText } : null;
    if (!this.demo) {
      // The draft in this conversation in Gmail, whoever wrote it, so the phone shows what's really there.
      try {
        const thread = await this.gmail.getThread(email.threadId, 'full');
        const d = [...(thread?.messages || [])].reverse().find((m) => (m.labelIds || []).includes('DRAFT'));
        if (d) {
          const drafts = await this.gmail.listDrafts(100).catch(() => []);
          const found = drafts.find((x) => x.message?.id === d.id);
          draft = { id: found?.id || item?.draftId || '', text: parseMessage(d).body || '' };
          if (item && found) Object.assign(item, { draftId: found.id, draftText: draft.text.slice(0, MAX_DRAFT) });
        } else if (item?.draftId) {
          Object.assign(item, { draftId: '', draftText: '' });
          draft = null;
        }
      } catch { /* Show the email even if the conversation won't load. */ }
      if (item) { item.seen = true; this.saveState(); }
    }
    return { email, item, draft };
  }

  ensureItem(email) {
    let item = this.item(email.id);
    if (!item) item = upsertItem(this.state, makeItem(email, { status: '' }, Date.now(), { unsorted: true }));
    return item;
  }

  act(fn) {
    return this.exclusive(async () => {
      const out = await fn();
      if (out?.state) this.state = out.state;
      await this.saveState();
      this.linkSoon();
      return out;
    });
  }

  setStatus(id, status) { return this.act(() => setStatus({ gmail: this.gmail, state: this.state, settings: this.settings, id, status })); }
  archive(id) { return this.act(() => archive({ gmail: this.gmail, state: this.state, id })); }
  markDone(id) { return this.act(() => markDone({ gmail: this.gmail, state: this.state, settings: this.settings, id })); }
  undo(id) { return this.act(() => unarchive({ gmail: this.gmail, state: this.state, settings: this.settings, id })); }

  async summarize(id) {
    const out = await this.act(() => summarize({ gmail: this.gmail, decide: this.decide, state: this.state, id }));
    const item = this.item(id);
    if (item && out.summary) { item.summary = out.summary.slice(0, 400); item.summarized = true; await this.saveState(); }
    return out.summary;
  }
  async translate(id) {
    const out = await this.act(() => translate({ gmail: this.gmail, decide: this.decide, state: this.state, id }));
    return out.text;
  }

  async draft(id) {
    const out = await this.act(() => draftReply({ gmail: this.gmail, decide: this.decide, state: this.state, id }));
    this.sortWhileAwake();
    return { id: out.item.draftId, text: out.item.draftText };
  }

  async redraft(id, instruction, previous) {
    const out = await this.act(() => redraft({ gmail: this.gmail, decide: this.decide, state: this.state, id, instruction, previous }));
    return { id: out.item.draftId, text: out.item.draftText };
  }

  // Save the text you edited. The draft you were looking at is updated in place; with none, a new
  // reply draft is made in the conversation. It is never sent.
  saveDraft(id, text, draftId = '') {
    return this.act(async () => {
      const body = String(text || '').replace(/\r\n/g, '\n').slice(0, MAX_DRAFT);
      if (!body.trim()) throw new Error('The draft is empty');
      const email = parseMessage(await this.gmail.getMessage(id));
      const item = this.ensureItem(email);
      const raw = buildReplyRaw({ to: email.replyTo || email.from, subject: email.subject, inReplyTo: email.messageId, references: email.references, body });
      let saved = '';
      if (draftId) {
        try { saved = (await this.gmail.updateDraft(draftId, raw, email.threadId))?.id || draftId; } catch (e) { if (e?.status !== 404) throw e; }
      }
      if (!saved) saved = (await this.gmail.createDraft(raw, email.threadId)).id;
      Object.assign(item, { draftId: saved, draftText: body, userEdited: true, savedAt: Date.now() });
      this.state.drafted[item.threadId] = saved;
      return { draft: { id: saved, text: body } };
    });
  }

  // ---------- Ask ----------
  async ask(question, history = [], onStep = () => {}) {
    const calendar = appsGranted(this.settings.googleScopes || []).calendar && this.phone.calendar;
    const workspace = this.demo ? this.demo.workspace : calendar ? makeWorkspace(auth.getToken, fetch, async () => auth.forgetToken()) : null;
    const timeZone = userZone();
    const finder = workspace ? makeTimeFinder({ freeBusy: (a, b) => workspace.freeBusy(a, b, timeZone), timeZone }) : null;
    const writeDraft = (id, instruction) => this.exclusive(async () => {
      const email = parseMessage(await this.gmail.getMessage(id));
      if (isMine(email, this.phone.account)) return { kept: 'That email is from the user, so there is nobody to reply to. No draft was written.' };
      const d = await this.decide(email, { mode: 'draft', instruction });
      if (d.skipped || !d.draft) throw new Error('The AI did not write the draft');
      const placed = await placeReply(this.gmail, this.state, email, d.draft.slice(0, MAX_DRAFT));
      if (placed.answered) return { kept: 'The user already replied in that conversation, so no draft was written.' };
      if (!placed.draftId) return { kept: 'That conversation already has a draft the user wrote. Morrow left it alone.' };
      this.state.drafted[email.threadId] = placed.draftId;
      const item = this.ensureItem(email);
      Object.assign(item, { draftId: placed.draftId, draftText: placed.draftText, draftedAt: Date.now(), userEdited: false });
      await this.saveState();
      return { id: email.id, to: email.from, subject: email.subject, text: placed.draftText };
    });
    const kit = makeTools({
      gmail: this.gmail,
      workspace,
      finder: finder ? { times: (m) => finder.times(m) } : null,
      apps: { calendar: !!workspace },
      writeDraft,
      bodyMax: this.phone.ai === 'pc' ? 2500 : 4000,
      stateItems: this.state.items,
    });
    const out = await askAgent({ decide: this.decide, kit, state: this.state, question, history, maxSteps: this.phone.ai === 'pc' ? 6 : 8, onStep });
    this.sortWhileAwake();
    return { answer: out.answer, itemIds: out.itemIds, refs: out.refs, drafts: out.drafts, steps: out.steps };
  }

  // ---------- Drafts ----------
  async drafts() {
    if (this.demo) return this.demo.drafts();
    const list = await this.gmail.listDrafts(30);
    const out = [];
    for (const d of list.slice(0, 30)) {
      try {
        const m = parseMessage((await this.gmail.getDraft(d.id))?.message || {});
        const orig = this.state.items.find((i) => i.threadId === m.threadId && i.id !== m.id);
        out.push({ id: d.id, threadId: m.threadId, to: m.to, subject: m.subject, text: m.body || m.snippet || '', date: m.internalDate, emailId: orig?.id || '', byMorrow: Object.values(this.state.drafted).includes(d.id) });
      } catch { /* A draft deleted a moment ago. */ }
    }
    return out;
  }
}


export { STATUSES, STATUS_NAMES, GROUPS, groupFor };
