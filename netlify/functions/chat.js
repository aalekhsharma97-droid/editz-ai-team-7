// OpenRouter FREE-models proxy. Key lives only in the Netlify variable OPENROUTER_API_KEY.
// The model is chosen here on the server and is always free: "openrouter/free" first,
// then explicit ":free" models whose listed price is zero. Paid models are never used.
const crypto = require('crypto');
const H = { 'content-type': 'application/json', 'cache-control': 'no-store' };
const out = (c, o) => ({ statusCode: c, headers: H, body: JSON.stringify(o) });
function authed(event) {
  const want = process.env.APP_PASSCODE;
  if (!want) return 'missing';
  let got = '';
  try { got = decodeURIComponent(event.headers['x-app-passcode'] || ''); } catch (e) {}
  const a = Buffer.from(got), b = Buffer.from(want);
  return a.length === b.length && crypto.timingSafeEqual(a, b) ? 'ok' : 'bad';
}

let cache = { t: 0, list: [] };
async function freeModels() {
  if (cache.list.length && Date.now() - cache.t < 600000) return cache.list;
  try {
    const ctl = new AbortController();
    const to = setTimeout(() => ctl.abort(), 1500);
    const r = await fetch('https://openrouter.ai/api/v1/models', { signal: ctl.signal });
    clearTimeout(to);
    if (!r.ok) return cache.list;
    const j = await r.json();
    const list = (j.data || []).filter(m => {
      if (!m || typeof m.id !== 'string' || !m.id.endsWith(':free') || m.id.startsWith('openrouter/')) return false;
      const p = m.pricing || {};
      if (!Object.keys(p).length || !Object.values(p).every(v => Number(v) === 0)) return false; // every price must be exactly zero
      const arch = m.architecture || {};
      if (!(arch.input_modalities || ['text']).includes('text') || !(arch.output_modalities || ['text']).includes('text')) return false;
      return (m.context_length || 0) >= 8000;
    }).sort((a, b) => {
      const sa = (a.supported_parameters || []).includes('response_format') ? 1 : 0;
      const sb = (b.supported_parameters || []).includes('response_format') ? 1 : 0;
      return (sb - sa) || ((b.context_length || 0) - (a.context_length || 0));
    });
    cache = { t: Date.now(), list };
    return list;
  } catch (e) { return cache.list; }
}

function extract(text) {
  text = String(text || '').replace(/<think>[\s\S]*?<\/think>/gi, '').replace(/```(?:json)?/gi, '');
  const s = text.indexOf('{');
  if (s < 0) return null;
  for (let e = text.lastIndexOf('}'); e > s; e = text.lastIndexOf('}', e - 1)) {
    try { return JSON.parse(text.slice(s, e + 1)); } catch (_) {}
  }
  return null;
}

async function attemptOnce(attempt, prompt, key, ms) {
  // attempt 0 = the free router; attempts 1 and 2 = explicit free models with zero price
  let model = 'openrouter/free';
  if (attempt > 0) {
    const list = await freeModels();
    if (list.length < attempt) return { status: 502, body: { error: 'No other free model is available right now.', retry: false } };
    model = list[attempt - 1].id;
  }
  const ctl = new AbortController();
  const to = setTimeout(() => ctl.abort(), ms);
  let r;
  try {
    r = await fetch('https://openrouter.ai/api/v1/chat/completions', {
      method: 'POST',
      signal: ctl.signal,
      headers: { 'content-type': 'application/json', authorization: 'Bearer ' + key, 'x-title': 'Editz AI Team' },
      body: JSON.stringify({ model, messages: [{ role: 'user', content: prompt }], temperature: 0.7, max_tokens: 600 })
    });
  } catch (e) {
    return { status: 502, body: { error: 'The free model was too slow or unreachable.', retry: true } };
  } finally { clearTimeout(to); }
  if (r.status === 401 || r.status === 403) return { status: 503, body: { error: 'OpenRouter rejected the API key. Check OPENROUTER_API_KEY in Netlify.', retry: false } };
  if (r.status === 402) return { status: 503, body: { error: 'OpenRouter blocked the request (account balance). Free models stay blocked while the balance is negative.', retry: false } };
  if (r.status === 404) return { status: 503, body: { error: 'No free endpoint matches your OpenRouter privacy settings. Allow free models in your OpenRouter privacy settings.', retry: false } };
  if (r.status === 429) return { status: 429, body: { error: 'Free-model rate limit reached (20 per minute, and a daily cap). Wait and try again.', retry: attempt < 1 } };
  if (!r.ok) return { status: 502, body: { error: 'OpenRouter HTTP ' + r.status, retry: true } };
  let j;
  try { j = await r.json(); } catch (e) { return { status: 502, body: { error: 'OpenRouter sent an unreadable reply.', retry: true } }; }
  const content = (((j.choices || [])[0] || {}).message || {}).content;
  const o = extract(content);
  const replies = o && Array.isArray(o.replies) ? o.replies.filter(x => x && typeof x.agent === 'string' && typeof x.text === 'string' && x.text.trim()) : [];
  if (!replies.length) return { status: 502, body: { error: 'The free model gave an unusable answer.', retry: true } };
  return { status: 200, body: { replies, model: String(j.model || model) } };
}

exports.handler = async (event) => {
  const t0 = Date.now();
  if (event.httpMethod !== 'POST') return out(405, { error: 'POST only' });
  const auth = authed(event);
  if (auth === 'missing') return out(503, { error: 'APP_PASSCODE is not set on the server.' });
  if (auth !== 'ok') return out(401, { error: 'Wrong passcode' });
  const key = process.env.OPENROUTER_API_KEY;
  if (!key) return out(503, { error: 'OPENROUTER_API_KEY is not set on the server.' });

  let prompt = '', explicit = false, attempt = 0;
  try {
    const b = JSON.parse(event.body || '{}');
    prompt = String(b.prompt || '');
    if (b.attempt !== undefined) { explicit = true; attempt = Math.min(2, Math.max(0, parseInt(b.attempt, 10) || 0)); }
  } catch (e) { return out(400, { error: 'Bad JSON' }); }
  if (!prompt || prompt.length > 12000) return out(400, { error: 'Prompt missing or too long' });

  if (explicit) { // newer page: it retries by itself, one model per call
    const res = await attemptOnce(attempt, prompt, key, Math.max(3000, 9000 - (Date.now() - t0)));
    return out(res.status, res.body);
  }
  // older page (no attempt number): the server falls back by itself, at most two free tries
  let res = await attemptOnce(0, prompt, key, 4500);
  if (res.status !== 200 && res.body.retry && 9000 - (Date.now() - t0) >= 2500) {
    res = await attemptOnce(1, prompt, key, 9000 - (Date.now() - t0));
  }
  return out(res.status, res.body);
};
