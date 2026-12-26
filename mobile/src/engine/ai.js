// The phone's AI: an online model with your own key (works anywhere), or Morrow on your computer
// (free, while it is on). Both answer the same shared prompts in ../../src/lib/prompt.js.
import { classifyOnline, checkOnline, onlineName } from '../../../src/lib/providers/online.js';
import { onlineReady } from '../../../src/lib/settings.js';
import { withDraftCheck } from '../../../src/lib/draftcheck.js';
import { cleanEmail, cleanOpts } from '../../../src/lib/phone.js';

export function aiLabel(settings, phone) {
  if (phone.ai === 'pc') return phone.pcName ? `Morrow on ${phone.pcName}` : 'Morrow on your computer';
  if (phone.ai === 'online' && onlineReady(settings)) return onlineName(settings);
  return 'No AI yet';
}

export const aiReady = (settings, phone) => (phone.ai === 'pc' ? !!phone.pairing : phone.ai === 'online' ? onlineReady(settings) : false);

export function makeDecide({ settings, phone, pc, onWake }) {
  let base;
  if (phone.ai === 'pc' && pc) base = async (email, opts = {}) => pc.decide(cleanEmail(email), cleanOpts(opts));
  else if (phone.ai === 'online') base = (email, opts = {}) => classifyOnline(email, settings, fetch, { ...opts, onWake });
  else base = async () => { throw Object.assign(new Error('Pick an AI in Settings first'), { code: 'no_ai', status: 409 }); };
  return withDraftCheck(base, { userName: () => settings.voice?.name || settings.profile?.name || '' });
}

export { checkOnline };
