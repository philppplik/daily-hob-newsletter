'use strict';
const L = require('../_lw');
const SZ = require('./szlib');
// POST {email, consent:true, website:''} -> nur DOI-Mail. Produkt ist der
// Schulzukunft-Newsletter selbst (in Vorbereitung), wie beim FA-Wochenrückblick.
module.exports = async (req, res) => {
  if (L.cors(req, res)) return;
  if (req.method !== 'POST') return L.json(res, 405, { ok: false });
  let b; try { b = await L.readBody(req); } catch (e) { return L.json(res, 400, { ok: false }); }
  if (b.website) return L.json(res, 200, { ok: true }); // honeypot
  const email = L.norm(b.email);
  if (!L.validEmail(email)) return L.json(res, 400, { ok: false, error: 'email' });
  if (b.consent !== true) return L.json(res, 400, { ok: false, error: 'consent' });
  if (!SZ.SZ_FROM) return L.json(res, 503, { ok: false, error: 'sender-unresolved' });
  const id = L.idOf(email);
  const old = await SZ.szStore.get(id);
  if (old && old.confirmedAt && !old.unsubscribedAt) return L.json(res, 200, { ok: true }); // keine Enumeration
  const rec = { email, source: 'sz-nl', signupAt: new Date().toISOString(), signupIp: L.ip(req), textVersion: SZ.SZ_TEXT_VERSION, nlOptIn: true, confirmedAt: null, confirmIp: null, unsubscribedAt: null }; // Produkt ist der Newsletter selbst
  await SZ.szStore.put(id, rec);
  const t = L.token('doi-sz', id, 48 * 3600);
  const link = L.apiUrl('/lw/api/confirm?s=sz&t=' + encodeURIComponent(t));
  await L.sendMail({
    to: email,
    from: SZ.SZ_FROM,
    replyTo: null,
    subject: 'Bitte bestätigen: Schulzukunft-Newsletter',
    text: 'Hallo,\n\nbitte bestätige deine Anmeldung zum Schulzukunft-Newsletter (in Vorbereitung: neue Ratgeber und Beiträge wöchentlich per E-Mail, sobald der Newsletter startet):\n\n' + link + '\n\nDer Link ist 48 Stunden gültig. Wenn du dich nicht angemeldet hast, ignoriere diese E-Mail, es passiert nichts.\n\nVersand über Resend (PLUS FIVE FIVE, Inc., USA). Datenschutz: ' + SZ.SITE_SZ + '/datenschutz\nSchulzukunft, Philipp Paulik, ' + SZ.SITE_SZ + '/impressum\n',
    html: '<p>Hallo,</p><p>bitte bestätige deine Anmeldung zum <strong>Schulzukunft-Newsletter</strong> (in Vorbereitung: neue Ratgeber und Beiträge wöchentlich per E-Mail, sobald der Newsletter startet):</p><p><a href="' + link + '">Anmeldung bestätigen</a></p><p>Der Link ist 48 Stunden gültig. Wenn du dich nicht angemeldet hast, ignoriere diese E-Mail, es passiert nichts.</p><p style="color:#666;font-size:12px">Versand über Resend (PLUS FIVE FIVE, Inc., USA). <a href="' + SZ.SITE_SZ + '/datenschutz">Datenschutz</a> · <a href="' + SZ.SITE_SZ + '/impressum">Impressum</a></p>'
  });
  L.json(res, 200, { ok: true });
};
