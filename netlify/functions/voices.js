// Reports what is configured and lists ElevenLabs voices. Never returns any key.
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
  const auth = authed(event);
  if (auth === 'missing') return out(503, { error: 'APP_PASSCODE is not set' });
  if (auth !== 'ok') return out(401, { error: 'Wrong passcode' });
  const key = process.env.ELEVENLABS_API_KEY;
  const res = { ai: !!(process.env.GEMINI_API_KEY || process.env.OPENROUTER_API_KEY), gemini: !!(process.env.GEMINI_API_KEY || process.env.OPENROUTER_API_KEY), elevenlabs: !!key, voices: [], defaults: [] };
  if (key) {
    try {
      const r = await fetch('https://api.elevenlabs.io/v1/voices', { headers: { 'xi-api-key': key } });
      if (r.ok) {
        // Every voice in your ElevenLabs account, with its descriptive labels (gender, age, accent...).
        res.voices = ((await r.json()).voices || []).slice(0, 100).map(v => ({
          voice_id: v.voice_id,
          name: v.name,
          labels: { gender: (v.labels || {}).gender, age: (v.labels || {}).age, accent: (v.labels || {}).accent, descriptive: (v.labels || {}).descriptive },
          category: v.category
        }));
        // Optional: ELEVEN_VOICE_IDS = 7 comma-separated voice ids used as the DEFAULT voices in this order:
        // Research, Script, Voice, Visual, Editor, DM, Team Leader. Choices saved in the app always win.
        res.defaults = (process.env.ELEVEN_VOICE_IDS || '').split(',').map(x => x.trim());
      } else res.elevenlabsError = r.status;
    } catch (e) { res.elevenlabsError = 'network'; }
  }
  return out(200, res);
};
      
