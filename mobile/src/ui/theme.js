// Morrow's look on iPhone: Apple's system colours and type, calm grouped cards, one blue.
import { useColorScheme } from 'react-native';

const light = {
  bg: '#f2f2f7', card: '#ffffff', card2: '#f7f7fa', text: '#1d1d1f', text2: '#6e6e73', text3: '#a1a1a6',
  accent: '#0071e3', accentSoft: 'rgba(0,113,227,0.10)', red: '#ff3b30', redSoft: 'rgba(255,59,48,0.10)', green: '#34c759', greenSoft: 'rgba(52,199,89,0.12)', orange: '#ff9500',
  fill: 'rgba(120,120,128,0.12)', fill2: 'rgba(120,120,128,0.20)', hair: 'rgba(60,60,67,0.14)', dawn: '#2a5cec', onAccent: '#ffffff',
};
const dark = {
  bg: '#000000', card: '#1c1c1e', card2: '#232326', text: '#f2f2f7', text2: '#98989f', text3: '#636366',
  accent: '#0a84ff', accentSoft: 'rgba(10,132,255,0.16)', red: '#ff453a', redSoft: 'rgba(255,69,58,0.16)', green: '#30d158', greenSoft: 'rgba(48,209,88,0.16)', orange: '#ff9f0a',
  fill: 'rgba(120,120,128,0.24)', fill2: 'rgba(120,120,128,0.36)', hair: 'rgba(84,84,88,0.6)', dawn: '#3a7bff', onAccent: '#ffffff',
};

export function useTheme() {
  return useColorScheme() === 'dark' ? dark : light;
}

export const STATUS_COLORS = { needs_reply: '#ff3b30', todo: '#0a84ff', waiting: '#ff9500', fyi: '#30b0c7', promotion: '#af52de', done: '#34c759', unsorted: '#8e8e93' };
export const STATUS_LABELS = { needs_reply: 'Needs Reply', todo: 'To Do', waiting: 'Waiting', fyi: 'FYI', promotion: 'Promotion', done: 'Done', unsorted: 'Not sorted yet' };

export const type = {
  largeTitle: { fontSize: 34, fontWeight: '700', letterSpacing: 0.37 },
  title: { fontSize: 22, fontWeight: '700', letterSpacing: -0.26 },
  headline: { fontSize: 17, fontWeight: '600', letterSpacing: -0.43 },
  body: { fontSize: 17, letterSpacing: -0.43, lineHeight: 23 },
  callout: { fontSize: 16, letterSpacing: -0.31, lineHeight: 21 },
  sub: { fontSize: 15, letterSpacing: -0.23, lineHeight: 20 },
  foot: { fontSize: 13, letterSpacing: -0.08, lineHeight: 18 },
  caption: { fontSize: 12, letterSpacing: 0, lineHeight: 16 },
};

// When an email came in: 9:41, Yesterday, Mon, or 12 Dec.
export function when(ts, now = Date.now()) {
  if (!ts) return '';
  const d = new Date(ts);
  const n = new Date(now);
  const day = (x) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
  const diff = Math.round((day(n) - day(d)) / 864e5);
  if (diff <= 0) return d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  if (diff === 1) return 'Yesterday';
  if (diff < 7) return d.toLocaleDateString([], { weekday: 'short' });
  return d.toLocaleDateString([], { day: 'numeric', month: 'short' });
}

export function ago(ts, now = Date.now()) {
  if (!ts) return 'not yet';
  const m = Math.round((now - ts) / 60000);
  if (m < 1) return 'just now';
  if (m < 60) return `${m} min ago`;
  const h = Math.round(m / 60);
  if (h < 24) return `${h} h ago`;
  return when(ts, now);
}
