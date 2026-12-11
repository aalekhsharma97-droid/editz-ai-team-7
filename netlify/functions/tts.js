// ElevenLabs text-to-speech proxy. The key lives only in ELEVENLABS_API_KEY.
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
  const key = process.env.ELEVENLABS_API_KEY;
  if (!key) return out(503, { error: 'ELEVENLABS_API_KEY is not set' });
  let voiceId = '', text = '';
  try { const b = JSON.parse(event.body || '{}'); voiceId = String(b.voiceId || ''); text = String(b.text || ''); } catch (e) { return out(400, { error: 'Bad JSON' }); }
  if (!/^[A-Za-z0-9]{10,40}$/.test(voiceId)) return out(400, { error: 'Bad voice id' });
  if (!text.trim() || text.length > 600) return out(400, { error: 'Text missing or over 600 characters' });
  let r;
  try {
    r = await fetch('https://api.elevenlabs.io/v1/text-to-speech/' + voiceId, {
      method: 'POST',
      headers: { 'xi-api-key': key, 'content-type': 'application/json', accept: 'audio/mpeg' },
      body: JSON.stringify({ text, model_id: process.env.ELEVENLABS_MODEL || 'eleven_multilingual_v2' })
    });
  } catch (e) { return out(502, { error: 'Could not reach ElevenLabs' }); }
  if (!r.ok) {
    const why = { 401: 'ElevenLabs rejected the API key.', 402: 'This voice needs a paid ElevenLabs plan. Pick a voice from your own account.', 403: 'ElevenLabs refused this request (plan or permission).', 404: 'That voice was not found in your ElevenLabs account.', 422: 'ElevenLabs could not read this text or voice.', 429: 'ElevenLabs rate limit or quota reached. Wait and try again.' }[r.status];
    return out(r.status === 429 ? 429 : 502, { error: why || 'ElevenLabs HTTP ' + r.status });
  }
  const buf = Buffer.from(await r.arrayBuffer());
  return { statusCode: 200, isBase64Encoded: true, headers: { 'content-type': 'audio/mpeg', 'cache-control': 'no-store' }, body: buf.toString('base64') };
};
  
