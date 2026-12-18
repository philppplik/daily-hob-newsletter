'use strict';
const { createHash, randomUUID } = require('node:crypto');
const template = require('./iw-welcome-template');

const FROM = 'Intelligenz Welt <aktuelles@intelligenz-welt.de>';
const SUBJECT = 'Willkommen beim Wochenrückblick von Intelligenz Welt';
const BODY = [
  'Hallo,',
  'deine Anmeldung ist bestätigt. Ab jetzt bekommst du den Wochenrückblick von Intelligenz Welt: die wichtigsten KI-Meldungen, neue Modelle und die Debatten dahinter. Wir ordnen ein, was sich geändert hat und warum es zählt.',
  'Bis zum nächsten Wochenrückblick!\nDie Redaktion von Intelligenz Welt',
  'Du kannst den Wochenrückblick jederzeit abbestellen.'
].join('\n\n');

function consentOf(r) {
  if (!r || !r.confirmedAt || r.unsubscribedAt || r.nlOptIn !== true || r.nlUnsub?.iw) return null;
  return String(r.nlOptInConfirmedAt || r.confirmedAt);
}
function escapeAttr(v) {
  return v.replace(/[&"<>]/g, (c) => ({ '&':'&amp;', '"':'&quot;', '<':'&lt;', '>':'&gt;' })[c]);
}

// Only invoked for the winning CAS of a new IW weekly confirmation. No backfill or retry path.
// Before external I/O, store a durable at-most-once claim; the Resend key handles short-lived API replays.
async function deliverFresh({ L, store, id, rec, env = process.env, fetcher = globalThis.fetch }) {
  if (env.IW_WELCOME_ENABLED !== '1' || env.LW_MAIL === 'dry') return 'disabled';
  const key = env.IW_WELCOME_RESEND_API_KEY;
  if (!key) return 'missing-key'; // no fallback to the shared Resend credential
  const consent = consentOf(rec);
  if (!consent || !rec.email || L.idOf(rec.email) !== id) return 'ineligible';
  try {
    const claimId = randomUUID();
    const token = L.token('nl-iw', id, 0);
    const unsub = new URL(L.apiUrl('/lw/api/nlunsub?site=iw&t=' + encodeURIComponent(token)));
    if (unsub.protocol !== 'https:' || unsub.username || unsub.password) return 'invalid-unsubscribe-url';
    const unsubUrl = unsub.href;
    const op = await store.mutateCas(id, (r) => {
      if (consentOf(r) !== consent || !r.email || L.idOf(r.email) !== id || r.iwWelcome) return false;
      r.iwWelcome = { consent, claimId, state: 'attempting', at: new Date().toISOString() };
    });
    if (!op.ok) return 'not-claimed';
    // Narrow the race with a simultaneous opt-out without changing the consent record.
    const latest = await store.get(id);
    let state = 'suppressed';
    let mailId = null;
    if (consentOf(latest) === consent && latest.iwWelcome?.claimId === claimId && L.idOf(latest.email) === id) {
      state = 'needs_review';
      const stableKey = 'iw-welcome/' + createHash('sha256').update(id + '\n' + consent).digest('hex');
      try {
        const response = await fetcher('https://api.resend.com/emails', {
          method: 'POST', redirect: 'error', signal: AbortSignal.timeout(4500),
          headers: { Authorization: 'Bearer ' + key, 'Content-Type': 'application/json', 'Idempotency-Key': stableKey },
          body: JSON.stringify({
            from: FROM, to: [latest.email], subject: SUBJECT,
            html: template.replace('{{UNSUBSCRIBE_URL}}', () => escapeAttr(unsubUrl)),
            text: BODY + ' ' + unsubUrl,
            headers: { 'List-Unsubscribe': '<' + unsubUrl + '>', 'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click' }
          })
        });
        if (response.ok) {
          const j = await response.json();
          if (typeof j?.id === 'string' && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(j.id)) {
            state = 'accepted'; mailId = j.id;
          }
        }
      } catch { /* no error body/credential/recipient stored; no blind retry */ }
    }
    let saved;
    try {
      saved = await store.mutateCas(id, (r) => {
        if (r.iwWelcome?.claimId !== claimId) return false;
        r.iwWelcome = { ...r.iwWelcome, state, updatedAt: new Date().toISOString(), ...(mailId ? { mailId } : {}) };
      });
    } catch { return 'needs-review'; }
    return saved.ok ? state : 'needs-review';
  } catch { return 'needs-review'; } // welcome failures must not break DOI confirmation or repeat a send
}

module.exports = { deliverFresh };
