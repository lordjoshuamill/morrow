// A made-up inbox for trying the app without Gmail, and for the App Store screenshots.
// Every name, company and email here is invented. Nothing reaches Google or an AI.
import { withDefaults } from '../../../src/lib/settings.js';
import { normalizeState, freshState } from '../../../src/lib/run.js';

const H = 3600e3;

const PEOPLE = {
  amara: ['Amara Okafor', 'amara@northlight.studio'],
  daniel: ['Daniel Reyes', 'daniel@harbourandco.com'],
  lena: ['Lena Fischer', 'lena.fischer@kestrel.io'],
  tomas: ['Tomás Silva', 'tomas@silvaarchitects.com'],
  priya: ['Priya Nair', 'priya@openfield.org'],
  bank: ['Meridian Bank', 'statements@meridianbank.example'],
  air: ['Aerolinea', 'trips@aerolinea.example'],
  figma: ['Linework', 'hello@linework.example'],
  weekly: ['The Design Weekly', 'news@designweekly.example'],
  shop: ['Fieldnotes Supply', 'offers@fieldnotes.example'],
};

const MAILS = [
  { id: 'd1', who: 'amara', status: 'needs_reply', priority: 'urgent', h: 0.6, subject: 'Final brand files before Friday?',
    summary: 'Amara needs the final logo files and a yes on the colour palette by Friday to send them to print.',
    body: 'Hi Joshua,\n\nThe printer has us booked for Monday morning. Could you send the final logo files (SVG and PDF) and confirm the blue palette by Friday?\n\nIf the darker blue is still in play, tell me and I will ask them to hold the slot.\n\nThanks,\nAmara',
    draft: 'Hi Amara,\n\nYes, the blue palette is final. I will send the SVG and PDF files by Thursday evening so you have them before Friday.\n\nThanks for holding the slot.\n\nJoshua' },
  { id: 'd2', who: 'daniel', status: 'needs_reply', h: 2.2, subject: 'Can we move our call to Thursday?',
    summary: 'Daniel asks to move Wednesday’s call to Thursday afternoon. He suggests 2 or 4 PM.',
    body: 'Hey Joshua,\n\nSomething came up on Wednesday. Would Thursday at 2 or 4 PM work for you instead? Same link as before.\n\nDaniel',
    draft: 'Hi Daniel,\n\nThursday at 2 PM works for me. Same link is fine.\n\nTalk then,\nJoshua' },
  { id: 'd3', who: 'lena', status: 'todo', h: 3.5, subject: 'Contract for the January sprint',
    summary: 'Lena sent the January contract to sign. Payment is 50% up front, due before work starts on the 6th.',
    body: 'Hi Joshua,\n\nAttached is the contract for the January sprint. Could you sign it this week? Payment is 50% up front, and we start on the 6th.\n\nBest,\nLena' },
  { id: 'd4', who: 'tomas', status: 'needs_reply', h: 5, subject: 'Site visit photos',
    summary: 'Tomás shared photos from the site visit and asks if the north wall colour still works for you.',
    body: 'Joshua,\n\nPhotos from this morning are in the shared folder. Does the north wall colour still work for you, or should we try the lighter sample?\n\nTomás',
    draft: 'Hi Tomás,\n\nThanks for the photos. The north wall works, but let’s try the lighter sample on the corner first so I can compare.\n\nJoshua' },
  { id: 'd5', who: 'bank', status: 'todo', h: 9, subject: 'Your December statement is ready', org: true,
    summary: 'Your December statement is ready. The card payment is due on January 3.',
    body: 'Your December statement is ready to view in online banking. Your card payment is due on January 3.' },
  { id: 'd6', who: 'air', status: 'fyi', h: 12, subject: 'Your trip to Cape Town is confirmed', org: true,
    summary: 'Flight to Cape Town on January 14 at 07:40 is confirmed. Check-in opens a day before.',
    body: 'Your booking is confirmed. Departure January 14 at 07:40. Check-in opens 24 hours before.' },
  { id: 'd7', who: 'priya', status: 'fyi', h: 20, subject: 'Notes from the workshop',
    summary: 'Priya shared notes from the workshop. Next session is on the 12th, nothing needed from you.',
    body: 'Hi all,\n\nNotes from yesterday’s workshop are below. Next session is on the 12th.\n\nPriya' },
  { id: 'd8', who: 'figma', status: 'fyi', h: 26, subject: 'Daniel commented on Brand System v4', org: true,
    summary: 'Daniel left two comments on the type scale in Brand System v4.',
    body: 'Daniel left 2 comments on Brand System v4.' },
  { id: 'd9', who: 'weekly', status: 'promotion', h: 30, subject: 'Issue 214: the quiet interface', org: true,
    summary: 'This week: calm interfaces, a new open-source typeface and five portfolio reviews.',
    body: 'This week: calm interfaces, a new open-source typeface and five portfolio reviews.' },
  { id: 'd10', who: 'shop', status: 'promotion', h: 40, subject: 'Year-end sale: 30% off notebooks', org: true,
    summary: 'Fieldnotes Supply has 30% off notebooks until December 31.',
    body: 'Our year-end sale is on: 30% off all notebooks until December 31.' },
];

export function makeDemo(now = Date.now()) {
  const settings = withDefaults({ account: 'you@example.com', provider: 'online', onlineService: 'deepinfra', onlineKey: 'demo', profile: { name: 'Joshua', photo: '' }, voice: { preset: 'friendly', name: 'Joshua' } });
  const items = MAILS.map((m) => ({
    id: m.id, threadId: `t-${m.id}`, from: PEOPLE[m.who][0], fromEmail: PEOPLE[m.who][1], subject: m.subject, status: m.status, smartLabel: '',
    priority: m.priority || 'normal', summary: m.summary, draftId: m.draft ? `dr-${m.id}` : '', draftText: m.draft || '', date: now - m.h * H, at: now, ...(m.org ? { org: true } : {}),
  }));
  const email = (id) => {
    const m = MAILS.find((x) => x.id === id) || MAILS[0];
    const [name, addr] = PEOPLE[m.who];
    return { id: m.id, threadId: `t-${m.id}`, from: `${name} <${addr}>`, fromName: name, fromEmail: addr, to: 'Joshua <you@example.com>', cc: '', date: new Date(now - m.h * H).toUTCString(), internalDate: now - m.h * H, subject: m.subject, body: m.body, earlier: '', html: '' };
  };
  const noop = async () => ({});
  const gmail = { getMessage: async (id) => ({ id, threadId: `t-${id}`, labelIds: ['INBOX'], payload: { headers: [] } }), modifyThread: noop, modifyMessage: noop, listLabels: async () => [], createLabel: async (name) => ({ id: name }), createDraft: async () => ({ id: 'dr-new' }), updateDraft: async (id) => ({ id }), deleteDraft: noop, getThread: async () => ({ messages: [] }), listDrafts: async () => [], listMessages: async () => ({ messages: [] }), listMessageIds: async () => [] };
  const decide = async (e, opts = {}) => {
    await new Promise((r) => setTimeout(r, 700));
    if (opts.mode === 'agent') return { tool: 'answer', answer: 'Two people are waiting on you today. Amara needs the brand files by Friday, and Daniel wants to move your call to Thursday. I saved a reply to Daniel saying 2 PM works.', itemIds: ['d1', 'd2'], action: null };
    if (opts.mode === 'summarize') return { summary: MAILS.find((m) => m.id === e.id)?.summary || 'A short email.' };
    return { draft: 'Hi,\n\nThanks for this. I will get back to you by tomorrow.\n\nJoshua' };
  };
  return {
    gmail,
    decide,
    email,
    workspace: null,
    boot: () => ({ settings, phone: { ai: 'online', pcName: 'DESKTOP', account: 'you@example.com', sortOnPhone: true, calendar: false, lastSync: now - 2 * 60e3, pairing: '' }, state: normalizeState({ ...freshState(), items }) }),
    drafts: async () => items.filter((i) => i.draftText).map((i) => ({ id: i.draftId, threadId: i.threadId, to: `${i.from} <${i.fromEmail}>`, subject: `Re: ${i.subject}`, text: i.draftText, date: i.date + 600e3, emailId: i.id, byMorrow: true })),
    // The Ask screen shows this conversation in the screenshots.
    askHistory: [
      { q: 'What needs me today?', a: 'Two people are waiting on you. Amara needs the final brand files and a yes on the palette by Friday. Daniel wants to move your call to Thursday at 2 or 4 PM. Lena’s January contract is also waiting for your signature.', itemIds: ['d1', 'd2', 'd3'], steps: ['Searching your mail for “newer_than:2d”', 'Reading an email'] },
      { q: 'Tell Daniel 2 PM Thursday works', a: 'Done. I saved a reply to Daniel in Gmail Drafts saying Thursday at 2 PM works and the same link is fine. It isn’t sent, so you can check it first.', itemIds: ['d2'], steps: ['Reading the conversation', 'Writing a draft'], drafts: [{ to: 'Daniel Reyes <daniel@harbourandco.com>', subject: 'Re: Can we move our call to Thursday?' }] },
    ],
  };
}
