'use strict';
process.env.LW_SECRET = 'x'.repeat(40);
process.env.LW_STORE = 'memory';
process.env.LW_MAIL = 'dry';
process.env.IW_MAIL_FROM = 'Intelligenz Welt <iw@example.test>';
const test = require('node:test');
const assert = require('node:assert/strict');
const { SITES } = require('../newsletter/config');
const content = require('../newsletter/content');
const { render } = require('../newsletter/template');
const { iwAutoConfig, iwIssueModel } = require('../newsletter/iw-edition');
const cfg = iwAutoConfig(SITES.iw);
const host = 'https://intelligenz-welt.de';
const date = '2026-12-18';
const item = (title, url, timestamp, img = '') => `<item><title>${title}</title><link>${url}</link><pubDate>${timestamp}</pubDate><description>Der Artikel in Kürze.</description>${img ? `<media:content url="${img}" />` : ''}</item>`;
const mkFeed = (...items) => `<rss><channel>${items.join('')}</channel></rss>`;
const latest = item('Neuester &amp; eigener Bericht', host + '/news/neu/?foo=old', 'Fri, 18 Dec 2026 08:59:59 +0100', host + '/assets/neu.jpg');
const fixture = mkFeed(
  item('Aus dem vorherigen Fenster', host + '/artikel/alt/', 'Fri, 11 Dec 2026 08:59:59 +0100'),
  item('Genau am Anfang', host + '/artikel/anfang/', 'Fri, 11 Dec 2026 09:00:00 +0100'),
  item('Genau am Ende', host + '/artikel/naechste-woche/', 'Fri, 18 Dec 2026 09:00:00 +0100'),
  item('Andere Domain', host + '.example.test/artikel/falsch/', 'Fri, 18 Dec 2026 08:59:59 +0100'),
  item('Kein Artikel', host + '/ki-modelle/modell/', 'Fri, 18 Dec 2026 08:59:59 +0100'),
  item('Zweitneuester Artikel', host + '/artikel/zwei/', 'Fri, 18 Dec 2026 08:40:00 +0100', 'https://cdn.example.test/external.gif'),
  item('Dublette', host + '/news/neu', 'Fri, 18 Dec 2026 08:30:00 +0100'),
  latest,
  item('Dritter Artikel', host + '/artikel/drei/', 'Fri, 18 Dec 2026 08:25:00 +0100')
);
const fetchFixture = async () => ({ ok: true, text: async () => fixture });

test('IW auto fills slots newest first, dedupes article paths, uses same-origin and the half-open Berlin window', async () => {
  const w = await content.fetchWeek(cfg, date, fetchFixture);
  assert.deepEqual(w.items.map(i => i.title), ['Neuester & eigener Bericht', 'Zweitneuester Artikel', 'Dritter Artikel']);
  assert.equal(w.total, 4);
  assert.deepEqual(w.more.map(i => i.title), ['Genau am Anfang']);
  assert.match(w.items[0].url, /^https:\/\/intelligenz-welt\.de\/news\/neu\/\?utm_source=iw-newsletter&/);
  assert.equal(w.items[0].img, host + '/assets/neu.jpg');
  assert.equal(w.items[1].img, null);
});

test('IW HTML and plaintext share the same data; preview, provider and one-click unsubscribe stay distinct', async () => {
  const week = await content.fetchWeek(cfg, date, fetchFixture);
  const model = { cfg: { ...cfg, extra: week.extra }, ...iwIssueModel(cfg, week) };
  model.items[0].imgLabel = 'KI-Illustration · Symbolbild';
  model.items[1].title = 'Artikel <b> & "Zitat"';
  const p = render({ ...model, unsubUrl: null });
  assert.match(p.html, /Artikel &lt;b&gt; &amp; &quot;Zitat&quot;/);
  assert.match(p.html, /<v:roundrect href="https:\/\/intelligenz-welt\.de\/news\/neu\/\?utm_source=iw-newsletter&amp;/);
  assert.match(p.html, /prefers-color-scheme:dark/);
  assert.match(p.html, /KI-Illustration · Symbolbild/);
  assert.equal((p.html.match(/apple-touch-icon\.png/g) || []).length, 2);
  assert.equal((p.html.match(/<img /g) || []).length, 3);
  assert.doesNotMatch(p.html, /href="#"|assets\/hero-banner|KONTUR|external\.gif|RESEND_UNSUBSCRIBE_URL/);
  assert.match(p.text, /Dritter Artikel/);
  assert.match(p.text, /Abmeldelink nur in der versendeten Ausgabe/);
  const tx = render({ ...model, unsubUrl: 'https://api.example.test/lw/api/nlunsub?site=iw&t=test' });
  assert.match(tx.html, /href="https:\/\/api\.example\.test\/lw\/api\/nlunsub\?site=iw&amp;t=test"/);
  const broadcast = render({ ...model, unsubUrl: '{{{RESEND_UNSUBSCRIBE_URL}}}' });
  assert.match(broadcast.html, /href="\{\{\{RESEND_UNSUBSCRIBE_URL\}\}\}"/);
  assert.throws(() => render({ ...model, unsubUrl: 'javascript:void(0)' }), /Invalid IW unsubscribe/);
  const m = { ...model, more: [{ title: 'Fremdlink', url: 'https://example.test/foo' }] };
  assert.doesNotMatch(render(m).html, /example\.test|Fremdlink/);
});

test('IW auto uses authenticated dry preview; curation and dispatch retain separate fail-closed gates', async (t) => {
  const L = require('../api/_lw');
  const handler = require('../api/_nlh/weekly');
  const upstream = content.fetchWeek;
  t.mock.method(content, 'fetchWeek', (c, d) => upstream(c, d, fetchFixture));
  t.mock.method(L, 'sendMail', async () => { throw new Error('unexpected mail'); });
  delete process.env.NL_DISPATCH_ENABLED;
  delete process.env.NL_CAS_VERIFIED;
  const call = async (method, params, auth = true) => {
    const res = { headers: {}, setHeader(k, v) { this.headers[k] = v; }, end(v) { this.body = v; } };
    await handler({ method, url: '/lw/api/nlweekly?site=iw&date=' + date + params, headers: auth ? { 'x-lw-auth': L.sign('nl:iw:' + date) } : {} }, res);
    return res;
  };
  process.env.NL_IW_AUTO_TEMPLATE = '1';
  assert.equal((await call('GET', '&dry=1&format=html', false)).statusCode, 401);
  const p = await call('GET', '&dry=1&format=html');
  assert.equal(p.statusCode, 200);
  assert.equal(p.headers['cache-control'], 'no-store');
  assert.match(p.body, /Leitartikel lesen/);
  process.env.NL_REQUIRE_CURATED = '1';
  const cur = await call('POST', '');
  assert.equal(JSON.parse(cur.body).error, 'needs-curation');
  delete process.env.NL_REQUIRE_CURATED;
  const send = await call('POST', '');
  assert.equal(JSON.parse(send.body).error, 'dispatch-disabled');
  process.env.NL_IW_AUTO_TEMPLATE = '0';
  assert.doesNotMatch((await call('GET', '&dry=1&format=html')).body, /Leitartikel lesen/);
  assert.equal(L.sendMail.mock.callCount(), 0);
});
