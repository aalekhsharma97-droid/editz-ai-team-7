// Gemini proxy. The key lives only in the Netlify environment variable GEMINI_API_KEY.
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
exports.handler = async (event) => {
  if (event.httpMethod !== 'POST') return out(405, { error: 'POST only' });
  const auth = authed(event);
  if (auth === 'missing') return out(503, { error: 'APP_PASSCODE is not set' });
  if (auth !== 'ok') return out(401, { error: 'Wrong passcode' });
  const key = process.env.GEMINI_API_KEY;
  if (!key) return out(503, { error: 'GEMINI_API_KEY is not set' });
  let prompt = '';
  try { prompt = String(JSON.parse(event.body || '{}').prompt || ''); } catch (e) { return out(400, { error: 'Bad JSON' }); }
  if (!prompt || prompt.length > 12000) return out(400, { error: 'Prompt missing or too long' });
  const model = process.env.GEMINI_MODEL || 'gemini-flash-latest';
  let r;
  try {
    r = await fetch('https://generativelanguage.googleapis.com/v1beta/models/' + encodeURIComponent(model) + ':generateContent', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-goog-api-key': key },
      body: JSON.stringify({
        contents: [{ role: 'user', parts: [{ text: prompt }] }],
        generationConfig: { responseMimeType: 'application/json', temperature: 0.7, maxOutputTokens: 1024 }
      })
    });
  } catch (e) { return out(502, { error: 'Could not reach Gemini' }); }
  if (!r.ok) return out(r.status === 429 ? 429 : 502, { error: 'Gemini HTTP ' + r.status });
  const j = await r.json();
  const parts = (((j.candidates || [])[0] || {}).content || {}).parts || [];
  const text = parts.map(p => p.text || '').join('');
  const m = text.match(/\{[\s\S]*\}/);
  if (!m) return out(502, { error: 'Gemini returned no JSON' });
  try { return out(200, JSON.parse(m[0])); } catch (e) { return out(502, { error: 'Gemini JSON was invalid' }); }
};
  
