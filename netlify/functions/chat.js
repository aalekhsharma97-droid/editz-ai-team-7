// AI brain proxy: Gemini first (GEMINI_API_KEY), then OpenRouter FREE models (OPENROUTER_API_KEY).
// Keys live only in Netlify environment variables. OpenRouter is used only with "openrouter/free"
// or explicit ":free" models whose listed prices are all zero. Paid OpenRouter models are never used.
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

const clean = (replies) => (Array.isArray(replies) ? replies : []).filter(x => x && typeof x.agent === 'string' && typeof x.text === 'string' && x.text.trim());

async function post(url, headers, body, ms) {
  const ctl = new AbortController();
  const to = setTimeout(() => ctl.abort(), ms);
  try { return await fetch(url, { method: 'POST', signal: ctl.signal, headers, body: JSON.stringify(body) }); }
  finally { clearTimeout(to); }
}

async function callGemini(prompt, ms) {
  const model = process.env.GEMINI_MODEL || 'gemini-flash-latest';
  let r;
  try {
    r = await post('https://generativelanguage.googleapis.com/v1beta/models/' + encodeURIComponent(model) + ':generateContent',
      { 'content-type': 'application/json', 'x-goog-api-key': process.env.GEMINI_API_KEY },
      { contents: [{ role: 'user', parts: [{ text: prompt }] }], generationConfig: { responseMimeType: 'application/json', temperature: 0.7, maxOutputTokens: 1024 } }, ms);
  } catch (e) { return { status: 502, body: { error: 'Gemini was too slow or unreachable.', retry: true } }; }
  // Any Gemini problem lets the next step (OpenRouter free) try.
  if (r.status === 401 || r.status === 403) return { status: 503, body: { error: 'Gemini rejected the API key. Check GEMINI_API_KEY in Netlify.', retry: true } };
  if (r.status === 429) return { status: 429, body: { error: 'Gemini free limit reached for now.', retry: true } };
  if (!r.ok) return { status: 502, body: { error: 'Gemini HTTP ' + r.status + '. Check GEMINI_MODEL.', retry: true } };
  let j;
  try { j = await r.json(); } catch (e) { return { status: 502, body: { error: 'Gemini sent an unreadable reply.', retry: true } }; }
  const parts = (((j.candidates || [])[0] || {}).content || {}).parts || [];
  const o = extract(parts.map(p => p.text || '').join(''));
  const replies = clean(o && o.replies);
  if (!replies.length) return { status: 502, body: { error: 'Gemini gave an unusable answer.', retry: true } };
  return { status: 200, body: { replies, model: 'gemini:' + model } };
}

async function callOpenRouter(model, prompt, ms) {
  let r;
  try {
    r = await post('https://openrouter.ai/api/v1/chat/completions',
      { 'content-type': 'application/json', authorization: 'Bearer ' + process.env.OPENROUTER_API_KEY, 'x-title': 'Editz AI Team' },
      { model, messages: [{ role: 'user', content: prompt }], temperature: 0.7, max_tokens: 600 }, ms);
  } catch (e) { return { status: 502, body: { error: 'The free model was too slow or unreachable.', retry: true } }; }
  if (r.status === 401 || r.status === 403) return { status: 503, body: { error: 'OpenRouter rejected the API key. Check OPENROUTER_API_KEY in Netlify.', retry: false } };
  if (r.status === 402) return { status: 503, body: { error: 'OpenRouter blocked the request (account balance). Free models stay blocked while the balance is negative.', retry: false } };
  if (r.status === 404) return { status: 503, body: { error: 'No free endpoint matches your OpenRouter privacy settings. Allow free models in your OpenRouter privacy settings.', retry: false } };
  if (r.status === 429) return { status: 429, body: { error: 'Free-model rate limit reached (20 per minute, and a daily cap). Wait and try again.', retry: false } };
  if (!r.ok) return { status: 502, body: { error: 'OpenRouter HTTP ' + r.status, retry: true } };
  let j;
  try { j = await r.json(); } catch (e) { return { status: 502, body: { error: 'OpenRouter sent an unreadable reply.', retry: true } }; }
  const o = extract((((j.choices || [])[0] || {}).message || {}).content);
  const replies = clean(o && o.replies);
  if (!replies.length) return { status: 502, body: { error: 'The free model gave an unusable answer.', retry: true } };
  return { status: 200, body: { replies, model: String(j.model || model) } };
}

// Step order: Gemini (if its key exists) > openrouter/free > explicit free models (price exactly zero).
async function attemptOnce(attempt, prompt, ms) {
  const steps = [];
  if (process.env.GEMINI_API_KEY) steps.push({ kind: 'gemini' });
  if (process.env.OPENROUTER_API_KEY) steps.push({ kind: 'or', model: 'openrouter/free' });
  let step = steps[attempt];
  if (!step && process.env.OPENROUTER_API_KEY) {
    const list = await freeModels();
    const m = list[attempt - steps.length];
    if (m) step = { kind: 'or', model: m.id };
  }
  if (!step) return { status: 502, body: { error: 'No other AI option is available right now.', retry: false } };
  return step.kind === 'gemini' ? callGemini(prompt, ms) : callOpenRouter(step.model, prompt, ms);
}

exports.handler = async (event) => {
  const t0 = Date.now();
  if (event.httpMethod !== 'POST') return out(405, { error: 'POST only' });
  const auth = authed(event);
  if (auth === 'missing') return out(503, { error: 'APP_PASSCODE is not set on the server.' });
  if (auth !== 'ok') return out(401, { error: 'Wrong passcode' });
  if (!process.env.GEMINI_API_KEY && !process.env.OPENROUTER_API_KEY) return out(503, { error: 'No AI key is set. Add GEMINI_API_KEY or OPENROUTER_API_KEY in Netlify.' });

  let prompt = '', explicit = false, attempt = 0;
  try {
    const b = JSON.parse(event.body || '{}');
    prompt = String(b.prompt || '');
    if (b.attempt !== undefined) { explicit = true; attempt = Math.min(2, Math.max(0, parseInt(b.attempt, 10) || 0)); }
  } catch (e) { return out(400, { error: 'Bad JSON' }); }
  if (!prompt || prompt.length > 12000) return out(400, { error: 'Prompt missing or too long' });

  if (explicit) { // newer page: it retries by itself, one step per call
    const res = await attemptOnce(attempt, prompt, Math.max(3000, 9000 - (Date.now() - t0)));
    return out(res.status, res.body);
  }
  // older page (no attempt number): the server falls back by itself, at most two tries
  let res = await attemptOnce(0, prompt, 4500);
  if (res.status !== 200 && res.body.retry && 9000 - (Date.now() - t0) >= 2500) {
    res = await attemptOnce(1, prompt, 9000 - (Date.now() - t0));
  }
  return out(res.status, res.body);
};
            
