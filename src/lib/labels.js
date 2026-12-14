// Gmail labels by name. Names match case-insensitively, as Gmail does, so labels that
// already exist (for example from another assistant) are reused instead of duplicated.
export const labelKey = (name) => String(name || '').trim().toLowerCase();

export const statusLabelName = (settings, status) => settings.statusLabels?.[status]?.name || '';

export async function labelId(gmail, state, name, refresh = false, create = true) {
  const key = labelKey(name);
  if (!key) return '';
  if (!refresh && state.labelIds[key]) return state.labelIds[key];
  state.labelIds = {};
  for (const l of await gmail.listLabels()) state.labelIds[labelKey(l.name)] = l.id;
  if (!state.labelIds[key] && create) state.labelIds[key] = (await gmail.createLabel(String(name).trim())).id;
  return state.labelIds[key] || '';
}

// Gmail's own labels, used by id. Morrow never creates a label with one of these names.
export const SYSTEM_LABELS = new Set(['INBOX', 'UNREAD', 'STARRED', 'IMPORTANT']);

async function ids(gmail, state, names, refresh, create = true) {
  const out = [];
  for (const n of names.filter(Boolean)) out.push(SYSTEM_LABELS.has(n) ? n : await labelId(gmail, state, n, refresh, create));
  return out.filter(Boolean);
}

// Add and remove labels on one message or thread in a single call.
// If a label was deleted or renamed in Gmail, look the names up again and retry once.
export async function relabel(gmail, state, kind, id, add = [], remove = []) {
  const run = async (refresh) => {
    const a = await ids(gmail, state, add, refresh);
    const r = await ids(gmail, state, remove, false, false);
    if (!a.length && !r.length) return;
    if (kind === 'thread') await gmail.modifyThread(id, a, r);
    else await gmail.modifyMessage(id, a, r);
  };
  try {
    await run(false);
  } catch (e) {
    if (![400, 404, 409].includes(e?.status)) throw e;
    await run(true);
  }
}
