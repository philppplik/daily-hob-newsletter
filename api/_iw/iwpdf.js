'use strict';
const L = require('../_lw');
const IW = require('./iwlib');
// GET ?k=<dl-iw token>&d=YYYY-MM-DD (optional). Prueft den IW-Abonnenten, streamt dann aus privatem Speicher.
module.exports = async (req, res) => {
  const q = new URL(req.url, 'http://x').searchParams;
  const d = L.reportDate(q.get('d'));
  const signup = IW.SITE_IW + '/tagesbericht-anmelden';
  const id = L.verify('dl-iw', q.get('k'));
  const rec = id && await IW.iwStore.get(id);
  if (!rec || !rec.confirmedAt || rec.unsubscribedAt || rec.disabledAt || rec.disabled===true) return L.redirect(res, signup + (d ? '?d=' + d : ''));
  if (q.has('d') && !d) return L.redirect(res, signup + '?e=nopdf');
  const hit = d ? { date: d, buf: await IW.fetchIwReport(d) } : await IW.latestIwReport();
  if (!hit || !hit.buf) return L.redirect(res, signup + '?e=nopdf' + (d ? '&d=' + d : ''));
  res.statusCode = 200;
  res.setHeader('content-type', 'application/pdf');
  res.setHeader('content-disposition', 'attachment; filename="intelligenz-welt-tagesausgabe-' + hit.date + '.pdf"');
  res.setHeader('cache-control', 'private, no-store');
  res.setHeader('x-robots-tag', 'noindex');
  res.end(hit.buf);
};
