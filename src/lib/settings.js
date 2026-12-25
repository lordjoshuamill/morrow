import { BUILT_IN_CLIENT_ID } from '../config.js';
import { normalizePerson } from './people.js';
import { modalAddress, paysByGpu } from './providers/modal.js';

export const VERSION = 4;

// True inside the Morrow for Windows app, which has no Chrome built-in AI.
export const onDesktop = () => !!globalThis.chrome?.morrowDesktop;

export const PROVIDERS = {
  ollama: { name: 'Ollama', note: 'Free and open source. Runs a model you choose on this computer.' },
  chrome: { name: "Chrome's built-in AI", note: "Free. Google's Gemini Nano, built into Chrome. Needs about 16 GB of memory and 22 GB of free disk." },
  online: { name: 'Online AI', note: 'Open-source models run online by Modal, DeepInfra or OpenRouter. You pay them for what you use, and nothing heavy runs on this computer.' },
  claude: { name: 'Claude', note: 'The best drafts. Paid per email to Anthropic.' },
};

export const MODELS = {
  'claude-haiku-5-5': { name: 'Claude Haiku 5.5', note: 'Fast and very cheap', inPerM: 0.1, outPerM: 0.5 },
  'claude-sonnet-5-5': { name: 'Claude Sonnet 5.5', note: 'Sharper replies', inPerM: 2, outPerM: 10 },
  'claude-opus-5-5': { name: 'Claude Opus 5.5', note: 'Best writing, highest cost', inPerM: 4, outPerM: 20 },
};

export const DEFAULT_MODEL = 'claude-opus-5-5';

export const SWATCHES = ['#C2410C', '#B45309', '#4D7C0F', '#0F766E', '#1D4ED8', '#7C3AED', '#BE185D', '#57534E'];

// Every email gets exactly one status. Waiting is set by Morrow, not the AI.
export const STATUSES = ['needs_reply', 'todo', 'fyi', 'promotion'];
export const STATUS_KEYS = [...STATUSES, 'waiting'];

export const DEFAULT_STATUS_LABELS = {
  needs_reply: { name: '↩️ Needs Reply', color: '#C2410C', description: 'A real person is waiting on an answer from me.' },
  todo: { name: '📋 To Do', color: '#1D4ED8', description: 'I need to do something, but not write back: pay, sign, book, read closely, decide.' },
  fyi: { name: '📌 FYI', color: '#0F766E', description: 'Worth knowing, nothing to do: updates, confirmations, mail where I am only copied.' },
  promotion: { name: '🏷️ Promotion', color: '#7C3AED', description: 'Marketing, sales pitches, newsletters and offers.' },
  waiting: { name: '⏳ Waiting', color: '#B45309', description: 'I wrote last and am waiting for an answer.' },
};

export const DEFAULT_SMART_LABELS = [
  { name: '💰 Finance & Invoices', color: '#4D7C0F', description: 'Payments, invoices, receipts, subscriptions, anything for accounting.' },
  { name: '📅 Calendar', color: '#1D4ED8', description: 'Meeting invites, schedule changes, event confirmations.' },
  { name: '🔔 App Notifications', color: '#57534E', description: 'Automatic notices from apps and services, sign-in alerts.' },
];

export const VOICE_PRESETS = {
  friendly: { name: 'Friendly', text: 'Warm and friendly. Plain words, a little personal, never gushing.' },
  professional: { name: 'Professional', text: 'Polite and professional. Clear, complete sentences. No slang.' },
  brief: { name: 'Brief', text: 'Very brief. One to three short sentences. Straight to the point.' },
};

export const CHECK_OPTIONS = [5, 15, 30, 60, 120, 240, 360, 720];
export const IMPORT_OPTIONS = [7, 30, 90];

export const DEFAULTS = {
  version: VERSION,
  anthropicKey: '',
  googleClientId: '',
  account: '',
  onboarded: false,
  styleSkipped: false,
  extensionOffered: false,
  signedOut: false,
  accounts: [],
  provider: 'ollama',
  model: DEFAULT_MODEL,
  ollamaUrl: 'http://localhost:11434',
  ollamaModel: '',
  // Morrow picks the model that fits each job: sorting and drafts, translating, and Ask in steps,
  // which moves up to a stronger model when it gets stuck. Off: one model does everything.
  autoModels: true,
  // The model Ask uses. Empty: Morrow picks (the biggest Qwen3 up to 8B, else Qwen2.5, else the sorting model).
  ollamaAskModel: '',
  // Online AI: which service, your key there, and the model (empty: the service's default). Modal
  // only: the address of a GPU endpoint of your own (empty: paid per use), and the models found there.
  onlineService: 'deepinfra',
  onlineKey: '',
  onlineModel: '',
  onlineAddress: '',
  onlineServed: [],
  statusLabels: DEFAULT_STATUS_LABELS,
  smartLabels: DEFAULT_SMART_LABELS,
  instructions: [],
  // Filters: { field: 'from' | 'subject' | 'any', contains, target: 'status:todo' | 'smart:<name>' }
  rules: [],
  people: [],
  voice: { preset: 'friendly', name: '', signOff: '', notes: '', sample: '' },
  everyMinutes: 0, // 0 means the provider's default
  importDays: 30,
  followUps: true,
  followUpDays: 3,
  // How long Send waits, with Undo, before an email goes out: 5, 10, 20 or 30 seconds.
  undoSeconds: 10,
  digestTime: '07:30',
  // One AI sentence on top of the morning brief.
  briefAI: true,
  dailyCap: 60,
  paused: false,
  // Google apps the user turned on in Settings, and the scopes Google granted at the last sign-in.
  googleApps: { calendar: false, contacts: false, drive: false },
  googleScopes: [],
  profile: { name: '', photo: '' },
  imageSenders: [],
  // Pictures in emails load on their own, as in Gmail and Apple Mail. Turn off to ask each time.
  loadImages: true,
  // Companies' mail shows their logo instead of initials.
  showLogos: true,
  // The tour of the app, and the setup card that points out skipped steps.
  tourDone: false,
  setupHidden: false,
  // Smart inbox. Learning is on; the rest waits until the user turns it on.
  learnFromFixes: true,
  autoArchive: { on: false, statuses: ['promotion'] },
  screener: false,
  newsletters: { batch: false, times: ['12:00'] },
  // Drafts in the sender's language, or always in the user's own.
  draftLanguage: 'sender',
  myLanguage: '',
  // Read attached PDF, Word, Excel and text files with the email.
  readAttachments: true,
  // Standing rules in plain words: { id: 'r1', when, then, on }.
  standing: [],
  // Read sent mail for promises, and keep track of dates people ask for.
  promises: true,
  // Meeting briefs before meetings on Google Calendar, and Granola notes with your own API key.
  meetingBriefs: true,
  granolaKey: '',
  // Other AI apps (MCP) on this computer, Morrow for Windows only: read mail and save drafts.
  mcp: { on: false, key: '' },
  // Phone link, Morrow for Windows only: Morrow for iPhone uses this computer's AI and list.
  phone: { on: false, key: '' },
  // Link, Morrow for Windows: the Chrome extension on this computer shares what you did with this
  // app. On by itself; the extension links with no code.
  chromeLink: { on: true, key: '' },
  // Link, Chrome extension: share what you did with Morrow for Windows on this computer. Links by
  // itself when the Windows app is there; off is true once you unlink, so it doesn't link again.
  windowsLink: { on: false, key: '', off: false },
  // With several Gmail accounts, keep sorting all of them, not only the open one.
  sortAllAccounts: true,
};

export const UNDO_CHOICES = [5, 10, 20, 30];
// How long Send waits for Undo. Anything but the choices in Settings means the usual 10 seconds.
export const undoMs = (settings) => (UNDO_CHOICES.includes(Number(settings?.undoSeconds)) ? Number(settings.undoSeconds) : 10) * 1000;

export const LANGUAGES = ['English', 'French', 'Portuguese', 'Spanish', 'German', 'Italian', 'Dutch', 'Swahili', 'Arabic', 'Chinese', 'Japanese', 'Korean', 'Hindi', 'Russian', 'Turkish'];

const OLD_DEFAULT_LABELS = ['important', 'clients', 'money', 'updates', 'newsletters', 'notifications'];
// Where 0.3 filters pointed at the old default labels.
const OLD_LABEL_TARGETS = {
  important: 'status:todo',
  clients: 'status:todo',
  money: `smart:${DEFAULT_SMART_LABELS[0].name}`,
  updates: 'status:fyi',
  newsletters: 'status:promotion',
  notifications: `smart:${DEFAULT_SMART_LABELS[2].name}`,
};

const clone = (o) => JSON.parse(JSON.stringify(o));

// Settings saved by Morrow 0.3 and earlier: flat labels under "Morrow/", rules that point at a label.
function migrate(saved) {
  const out = { ...saved };
  if (Array.isArray(saved.labels)) {
    const kept = saved.labels.filter((l) => l?.name && !OLD_DEFAULT_LABELS.includes(l.name.toLowerCase()));
    out.smartLabels = kept.length ? kept.map(({ name, color, description }) => ({ name, color, description: description || '' })) : clone(DEFAULT_SMART_LABELS);
    out.rules = (saved.rules || []).map((r) => {
      const key = String(r.label || '').toLowerCase();
      const target = OLD_LABEL_TARGETS[key] || (kept.some((l) => l.name === r.label) ? `smart:${r.label}` : 'status:fyi');
      return { field: r.field || 'from', contains: r.contains || '', target };
    });
  }
  delete out.labels;
  // The old schedule (every 1 to 8 hours, 2 by default) gives way to the near-real-time default.
  // Someone who picked hourly keeps it.
  out.everyMinutes = saved.everyMinutes === 60 ? 60 : 0;
  if (saved.voice && saved.voice.notes === 'Warm, direct and brief. Plain words. No filler.') out.voice = { ...saved.voice, notes: '' };
  // Anyone already connected has been through setup.
  if (saved.onboarded === undefined) out.onboarded = !!saved.account;
  out.version = VERSION;
  return out;
}

export function withDefaults(saved = {}) {
  const s = saved && (saved.version || 0) < VERSION && Object.keys(saved).length ? migrate(saved) : { ...(saved || {}) };
  const statusLabels = {};
  for (const k of STATUS_KEYS) statusLabels[k] = { ...DEFAULT_STATUS_LABELS[k], ...(s.statusLabels?.[k] || {}) };
  return {
    ...clone(DEFAULTS),
    ...s,
    version: VERSION,
    statusLabels,
    smartLabels: Array.isArray(s.smartLabels) ? s.smartLabels : clone(DEFAULT_SMART_LABELS),
    instructions: Array.isArray(s.instructions) ? s.instructions.filter((x) => String(x).trim()) : [],
    rules: Array.isArray(s.rules) ? s.rules : [],
    people: Array.isArray(s.people) ? s.people.map(normalizePerson).filter((r) => r.match) : [],
    voice: { ...DEFAULTS.voice, ...(s.voice || {}) },
    googleApps: { ...DEFAULTS.googleApps, ...(s.googleApps && typeof s.googleApps === 'object' ? s.googleApps : {}) },
    googleScopes: Array.isArray(s.googleScopes) ? s.googleScopes.filter((x) => typeof x === 'string') : [],
    loadImages: s.loadImages !== false,
    showLogos: s.showLogos !== false,
    tourDone: !!s.tourDone,
    learnFromFixes: s.learnFromFixes !== false,
    autoArchive: {
      on: !!s.autoArchive?.on,
      statuses: Array.isArray(s.autoArchive?.statuses) ? s.autoArchive.statuses.filter((x) => ['promotion', 'fyi'].includes(x)) : ['promotion'],
    },
    screener: !!s.screener,
    newsletters: {
      batch: !!s.newsletters?.batch,
      times: Array.isArray(s.newsletters?.times) ? [...new Set(s.newsletters.times.filter((t) => /^\d{1,2}:\d{2}$/.test(String(t))))].slice(0, 4) : ['12:00'],
    },
    draftLanguage: s.draftLanguage === 'mine' ? 'mine' : 'sender',
    readAttachments: s.readAttachments !== false,
    standing: cleanStanding(s.standing),
    promises: s.promises !== false,
    meetingBriefs: s.meetingBriefs !== false,
    granolaKey: typeof s.granolaKey === 'string' ? s.granolaKey.trim().slice(0, 200) : '',
    sortAllAccounts: s.sortAllAccounts !== false,
    onlineAddress: modalAddress(s.onlineAddress) || '',
    onlineServed: Array.isArray(s.onlineServed) ? s.onlineServed.filter((m) => m && typeof m.id === 'string' && m.id).slice(0, 30).map((m) => ({ id: m.id, model: String(m.model || ''), name: String(m.name || '') })) : [],
    mcp: { on: !!s.mcp?.on, key: /^[0-9a-f]{64}$/.test(s.mcp?.key || '') ? s.mcp.key : '' },
    phone: { on: !!s.phone?.on, key: /^[0-9a-f]{64}$/.test(s.phone?.key || '') ? s.phone.key : '' },
    chromeLink: { on: s.chromeLink?.on !== false, key: /^[0-9a-f]{64}$/.test(s.chromeLink?.key || '') ? s.chromeLink.key : '' },
    windowsLink: { on: !!s.windowsLink?.on, key: /^[0-9a-f]{64}$/.test(s.windowsLink?.key || '') ? s.windowsLink.key : '', off: !!s.windowsLink?.off },
    myLanguage: typeof s.myLanguage === 'string' ? s.myLanguage.trim().slice(0, 40) : '',
    setupHidden: !!s.setupHidden,
    imageSenders: Array.isArray(s.imageSenders) ? [...new Set(s.imageSenders.filter((x) => typeof x === 'string' && x.includes('@')).map((x) => x.trim().toLowerCase()))].slice(-300) : [],
    profile: { name: String(s.profile?.name || ''), photo: /^https:\/\//.test(s.profile?.photo || '') ? s.profile.photo : '' },
    accounts: Array.isArray(s.accounts) ? s.accounts.filter((a) => a && typeof a.email === 'string' && a.email.includes('@')).slice(0, 10) : [],
  };
}

// Standing rules as Settings saved them, made safe: an id each, a condition, an action, on or off.
function cleanStanding(list) {
  const used = new Set();
  const out = [];
  for (const r of Array.isArray(list) ? list : []) {
    if (!r || typeof r !== 'object' || out.length >= 12) continue;
    let id = /^r\d{1,3}$/.test(r.id) && !used.has(r.id) ? r.id : '';
    for (let n = 1; !id; n++) if (!used.has(`r${n}`)) id = `r${n}`;
    used.add(id);
    out.push({ id, when: String(r.when || '').slice(0, 300), then: typeof r.then === 'string' && r.then ? r.then.slice(0, 120) : 'todo', on: r.on !== false });
  }
  return out;
}

export const clientIdOf = (s) => s.googleClientId || BUILT_IN_CLIENT_ID;

// The AI runs on a rented GPU of your own (Modal), which sleeps between batches.
export const ownGpu = (s) => s.provider === 'online' && paysByGpu(s);

// Free providers check every 5 minutes, Claude every 15, unless the user picked a time. A GPU of your
// own costs money each time it wakes up, so it gets the day's mail in four batches.
export const checkMinutes = (s) => s.everyMinutes || (s.provider === 'claude' ? 15 : ownGpu(s) ? 360 : 5);

// The daily cap only matters when each email costs money.
export const usesCap = (s) => s.provider === 'claude';

// Modal also needs a model that Morrow found there.
export const onlineReady = (s) => !!s.onlineKey && (s.onlineService !== 'modal' || !!s.onlineServed?.length);

export function aiReady(s) {
  if (s.provider === 'claude') return !!s.anthropicKey;
  if (s.provider === 'online') return onlineReady(s);
  // Ollama picks an installed model by itself when none is chosen.
  return true;
}
