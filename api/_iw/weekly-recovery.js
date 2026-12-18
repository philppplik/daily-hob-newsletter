'use strict';
// One-record recovery, enabled only for the previously verified IW record. This
// path cannot create contacts or silently re-subscribe anybody from a public POST.
const { randomBytes, createHash } = require('node:crypto');
const { applyOptOut } = require('../../newsletter/audience-sync');
const ACTION = 'iw-weekly-recovery';
const newDay = 86400 * 1000;
const hash = (s) => createHash('sha256').update(s).digest('hex');
const allowed = (id) => /^[a-f0-9]{40}$/.test(id) && id === process.env.IW_WEEKLY_RECOVERY_RECORD;
const eligible = (L, r, id) => r && L.idOf(r.email) === id && r.confirmedAt && !r.unsubscribedAt && !r.nlUnsub?.iw && r.nlOptIn === true && r.nlSync?.state === 'unknown' && r.nlSync.consentAt === r.confirmedAt;
const htmlEscape = (s) => String(s).replace(/[&<>"']/g, (c) => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));

async function request(L, IW, id) {
  if (!allowed(id)) return;
  const nonce = randomBytes(16).toString('hex');
  const key = hash(nonce);
  const m = await IW.iwStore.mutateCas(id, (r) => {
    if (!eligible(L,r,id) || (r.iwWeeklyRecovery && Date.now() - Date.parse(r.iwWeeklyRecovery.requestedAt) < newDay)) return false;
    const at = new Date().toISOString();
    r.iwWeeklyRecovery = { key, requestedAt: at, consent: r.confirmedAt, state: 'pending' };
  });
  if (!m.ok) return;
  const t = L.token(ACTION, id + '-' + nonce, 24 * 3600);
  const url = L.apiUrl('/lw/api/confirm?s=' + ACTION + '&t=' + encodeURIComponent(t));
  try {
    await L.sendMail({ to: m.rec.email, from: IW.IW_FROM, replyTo: null,
      subject: 'Bitte bestätigen: Wochenrückblick von Intelligenz Welt reaktivieren',
      text: 'Bitte bestätige, wenn du den IW-Wochenrückblick wieder freitags per E-Mail erhalten möchtest:\n\n' + url + '\n\nDer Link ist 24 Stunden gültig. Wenn du das nicht warst, ignoriere die E-Mail. Dein Tageszugang bleibt unverändert.',
      html: '<p>Bitte bestätige, wenn du den IW-Wochenrückblick wieder freitags per E-Mail erhalten möchtest:</p><p><a href="' + htmlEscape(url) + '">Reaktivierung bestätigen</a></p><p>Der Link ist 24 Stunden gültig. Wenn du das nicht warst, ignoriere die E-Mail. Dein Tageszugang bleibt unverändert.</p>' });
  } catch { /* Unknown delivery is never retried automatically. Claim still throttles. */ }
}

// Check the exact provider contact and existing weekly audience, before any write.
async function providerProof(L, email, segment, topic, fetcher = globalThis.fetch) {
  const api = process.env.RESEND_API_KEY;
  if (!api || !segment || !topic) return false;
  const read = async (path) => {
    const r = await fetcher('https://api.resend.com' + path, { redirect:'error', signal:AbortSignal.timeout(5000), headers:{authorization:'Bearer ' + api} });
    return r.ok ? r.json() : null;
  };
  const c = await read('/contacts/' + encodeURIComponent(email));
  if (!c || L.norm(c.email) !== L.norm(email) || c.unsubscribed !== false || !/^[a-f0-9-]{36}$/i.test(c.id || '')) return false;
  // Positive membership can be verified early; otherwise bound and fail closed.
  let cursor = '';
  let member = false;
  for (let page=0; page<5;page++) {
    const d = await read('/contacts/' + encodeURIComponent(c.id) + '/segments?limit=100' + (cursor ? '&after=' + encodeURIComponent(cursor) : ''));
    if (!d || !Array.isArray(d.data)) return false;
    if (d.data.some((x) => x?.id === segment)) { member = true; break; }
    if (!d.has_more) break;
    const next = d.data.at(-1)?.id;
    if (!next || next === cursor) break;
    cursor = next;
  }
  if (!member) return false;
  const list = await L.topicList(email);
  return list?.topics?.some((x) => x?.id === topic && x.subscription === 'opt_out') || false;
}

function page(res, code, main) {
  res.statusCode = code;
  res.setHeader('content-type','text/html; charset=utf-8');
  res.setHeader('cache-control','no-store');
  res.setHeader('referrer-policy','no-referrer');
  res.setHeader('content-security-policy',"default-src 'none'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'");
  res.end('<!doctype html><html lang="de"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>IW-Wochenrückblick</title><main><h1>IW-Wochenrückblick</h1>' + main + '</main></html>');
}
const refused = (res) => page(res, 409, '<p>Die Reaktivierung wurde nicht bestätigt. Wenn du die Anfrage selbst gestellt hast, wende dich bitte an Intelligenz Welt.</p>');
async function form(req) {
  if (req.body && typeof req.body === 'object' && !Buffer.isBuffer(req.body)) return req.body;
  let s = req.body == null ? '' : String(req.body);
  if (req.body == null) for await (const x of req) { s += x; if (s.length > 1024) return {}; }
  return s.length > 1024 ? {} : Object.fromEntries(new URLSearchParams(s));
}
async function redeem(L, IW, req, res, queryToken, proof = providerProof) {
  const submit = req.method === 'POST';
  if (!submit && req.method !== 'GET') return refused(res);
  const b = submit ? await form(req) : {};
  const t = submit ? b.t : queryToken;
  if (!/^[\w-]{1,235}\.[\w-]{43}$/.test(typeof t === 'string' ? t : '')) return refused(res);
  const match = /^([a-f0-9]{40})-([a-f0-9]{32})$/.exec(L.verify(ACTION,t) || '');
  if (!match || !allowed(match[1])) return refused(res);
  const [, id, nonce] = match;
  const key = hash(nonce);
  const active = (r, state) => eligible(L,r,id) && r.iwWeeklyRecovery?.key === key && r.iwWeeklyRecovery.state === state && r.iwWeeklyRecovery.consent === r.confirmedAt;
  const rec = await IW.iwStore.get(id);
  if (!active(rec,'pending')) return refused(res);
  if (!submit) return page(res,200,'<p>Entscheide, ob du den Wochenrückblick freitags wieder per E-Mail erhalten möchtest. Dein Tageszugang bleibt unverändert.</p><form action="/lw/api/confirm?s=' + ACTION + '" method="post"><input type="hidden" name="t" value="' + htmlEscape(t) + '"><label><input type="checkbox" name="accept" value="1" required> Ja, ich möchte den IW-Wochenrückblick wieder erhalten.</label> <button type="submit">Reaktivierung bestätigen</button></form><p>Du kannst deine Einwilligung jederzeit widerrufen.</p>');
  if (b.accept !== '1' || req.headers?.origin !== new URL(L.apiUrl('/lw/api/confirm')).origin) return refused(res);
  const topic = L.weeklyTopic('iw');
  const segment = L.weeklySegmentId('iw');
  if (!topic || !segment) return refused(res);
  const canWrite = await proof(L,rec.email,segment,topic).catch(() => false);
  if (!canWrite) return refused(res);
  const claimed = await IW.iwStore.mutateCas(id, (r) => {
    if (!active(r,'pending')) return false;
    r.iwWeeklyRecovery = { ...r.iwWeeklyRecovery, state:'attempting', clickedAt:new Date().toISOString(), confirmIp:L.ip(req) };
  });
  if (!claimed.ok || !active(await IW.iwStore.get(id),'attempting')) return refused(res);
  let providerOk = false;
  try {
    await L.topicSubscribe(rec.email,topic,'opt_in',{ensure:false});
    const verify = await L.topicList(rec.email);
    providerOk = verify?.topics?.some((x) => x?.id === topic && x.subscription === 'opt_in') || false;
  } catch { /* An unknown outcome is never treated as success. */ }
  const saved = await IW.iwStore.mutateCas(id, (r) => {
    if (!active(r,'attempting')) return false;
    const reactedAt = new Date().toISOString();
    r.iwWeeklyRecovery = { ...r.iwWeeklyRecovery, state:providerOk ? 'applied' : 'needs_review', completedAt:reactedAt, version:'iw-weekly-friday-recovery-2026-12-18' };
    if (providerOk) r.nlSync = { consentAt:r.confirmedAt, state:'applied', at:reactedAt, source:ACTION };
  });
  if (!saved.ok) {
    const after = await IW.iwStore.get(id);
    if (after?.unsubscribedAt || after?.nlUnsub?.iw) await applyOptOut(L,rec,'iw');
    return refused(res);
  }
  if (!providerOk) return refused(res);
  return page(res,200,'<p>Dein IW-Wochenrückblick ist wieder aktiv. Dein Tageszugang bleibt unverändert.</p>');
}
module.exports = { request, redeem, providerProof };
