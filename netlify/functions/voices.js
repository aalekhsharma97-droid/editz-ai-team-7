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
  const res = { gemini: !!process.env.GEMINI_API_KEY, elevenlabs: !!key, voices: [] };
  if (key) {
    try {
      const r = await fetch('https://api.elevenlabs.io/v1/voices', { headers: { 'xi-api-key': key } });
      if (r.ok) {
        const all = ((await r.json()).voices || []).map(v => ({ voice_id: v.voice_id, name: v.name }));
        // Optional: ELEVEN_VOICE_IDS = 7 comma-separated voice ids in this order:
        // Research, Script, Voice, Visual, Editor, DM, Team Leader
        const pick = (process.env.ELEVEN_VOICE_IDS || '').split(',').map(s => s.trim()).filter(Boolean);
        res.voices = pick.length
          ? pick.map((id, i) => ({ voice_id: id, name: (all.find(v => v.voice_id === id) || {}).name || 'Custom voice ' + (i + 1) }))
          : all.slice(0, 40);
      } else res.elevenlabsError = r.status;
    } catch (e) { res.elevenlabsError = 'network'; }
  }
  return out(200, res);
};
