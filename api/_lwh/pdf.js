'use strict';
const L = require('../_lw');
const Restore = require('./daily-restore');
// GET ?k=<download token>&d=YYYY-MM-DD (optional). Checks the subscriber, then streams the PDF from private storage.
module.exports = async (req, res) => {
  const q = new URL(req.url, 'http://x').searchParams;
  const d = L.reportDate(q.get('d'));
  const signup = L.SITE + '/tagesbericht-anmelden';
  const k = q.get('k');
  const dailyId = L.verify('dl-daily-kifb', k);
  const id = dailyId || L.verify('dl', k);
  const rec = id && await L.store.get(id);
  if (!rec || !rec.confirmedAt || rec.unsubscribedAt || (dailyId && !Restore.eligible('kifb',rec))) return L.redirect(res, signup + (d ? '?d=' + d : ''));
  if (q.has('d') && !d) return L.redirect(res, signup + '?e=nopdf');
  const hit = d ? { date: d, buf: await L.fetchReport(d) } : await L.latestReport();
  if (!hit || !hit.buf) return L.redirect(res, signup + '?e=nopdf' + (d ? '&d=' + d : ''));
  res.statusCode = 200;
  res.setHeader('content-type', 'application/pdf');
  res.setHeader('content-disposition', 'attachment; filename="ki-tagesbericht-' + hit.date + '.pdf"');
  res.setHeader('cache-control', 'private, no-store');
  res.setHeader('x-robots-tag', 'noindex');
  res.end(hit.buf);
};
