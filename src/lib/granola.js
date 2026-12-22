// Granola, the meeting notes app: Morrow reads your notes with your own Granola API key, to show
// what was said last time in meeting briefs and to let you @ tag a note in Ask. Read only.
// Granola gives API keys on its Business and Enterprise plans (Settings > Connectors > API keys).
export const GRANOLA_API = 'https://public-api.granola.ai';
export const GRANOLA_ORIGIN = `${GRANOLA_API}/*`;

export class GranolaError extends Error {
  constructor(message, status) {
    super(message);
    this.status = status;
  }
}

const oneLine = (v, n) => String(v ?? '').replace(/\s+/g, ' ').trim().slice(0, n);
export const keyLooksRight = (k) => /^[A-Za-z0-9_\-.]{16,200}$/.test(String(k || '').trim());

export function makeGranola(key, fetchImpl = fetch) {
  async function call(path, init = {}) {
    if (!keyLooksRight(key)) throw new GranolaError('Add your Granola API key in Settings', 0);
    let res;
    try {
      res = await fetchImpl(`${GRANOLA_API}${path}`, { ...init, headers: { Authorization: `Bearer ${String(key).trim()}`, Accept: 'application/json', ...(init.body ? { 'Content-Type': 'application/json' } : {}) } });
    } catch {
      throw new GranolaError('Morrow could not reach Granola. Check your connection.', 0);
    }
    if (res.status === 401) throw new GranolaError('Granola did not accept the API key. Make a new one in Granola, Settings, Connectors, API keys.', 401);
    if (res.status === 429) throw new GranolaError('Granola asked Morrow to slow down. Try again in a minute.', 429);
    if (res.status === 404) return null;
    if (!res.ok) throw new GranolaError(`Granola answered ${res.status}`, res.status);
    return res.json();
  }

  const brief = (n) => ({ id: String(n.id || ''), title: oneLine(n.title || 'Untitled meeting', 140), at: Date.parse(n.meeting_at || n.created_at || '') || 0 });

  return {
    // Checks the key with one small request.
    async check() {
      await call('/v1/notes?page_size=1');
      return true;
    },
    // Notes by words in their title or summary, or by someone who was there (an email or a domain).
    async search({ keywords = [], participant = '', max = 5, fromDate = '' } = {}) {
      const body = { page_size: Math.min(30, Math.max(1, max)) };
      const words = keywords.map((k) => oneLine(k, 200)).filter(Boolean).slice(0, 20);
      if (words.length) body.keywords = words;
      if (participant) body.participant = oneLine(participant, 200);
      if (fromDate) body.from_date = fromDate;
      const r = await call('/v1/notes/search', { method: 'POST', body: JSON.stringify(body) });
      return (r?.notes || []).filter((n) => !n.deleted_at).map(brief).sort((a, b) => b.at - a.at);
    },
    async recent(max = 8) {
      const r = await call(`/v1/notes?page_size=${Math.min(30, max)}`);
      return (r?.notes || []).filter((n) => !n.deleted_at).map(brief).sort((a, b) => b.at - a.at);
    },
    // One note's summary and who was there. Never the transcript.
    async note(id) {
      if (!/^not_[A-Za-z0-9]{14}$/i.test(String(id))) return null;
      const n = await call(`/v1/notes/${encodeURIComponent(id)}`);
      if (!n) return null;
      return {
        ...brief({ ...n, meeting_at: n.calendar_event?.scheduled_start_time || n.created_at }),
        summary: String(n.summary_markdown || n.summary_text || '').slice(0, 4000),
        attendees: (n.attendees || []).map((a) => ({ name: oneLine(a?.name, 80), email: oneLine(a?.email, 120).toLowerCase() })).filter((a) => a.email),
      };
    },
  };
}
