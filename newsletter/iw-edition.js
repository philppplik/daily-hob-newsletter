'use strict';
// IW adaptation of the supplied KONTUR layout: utility row, masthead, full-bleed
// lead, modular article grid, related links and legal footer. No sample content.
const { POSTAL } = require('./config');
const { subjectFor } = require('./content');
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const FONT = "-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Arial,sans-serif";
const UNSUB = '{{{RESEND_UNSUBSCRIBE_URL}}}';

function konturConfig(base, daily = false) {
  if (!['iw', 'kifb'].includes(base.key) || (daily && base.key !== 'iw')) throw new Error('Unsupported edition');
  const label = base.key === 'iw' ? (daily ? 'IW-Tagesrückblick' : 'IW-Wochenrückblick') : 'KIFB-Wochenrückblick';
  const iw = base.key === 'iw';
  return { ...base, newestFirst: true, selection: daily ? 'day' : 'week', layout: 'kontur',
    editionLabel: daily ? 'Tagesrückblick' : 'Wochenrückblick', subjectPrefix: label,
    intro: daily ? 'Die neuesten KI-Meldungen und Analysen von Intelligenz Welt im Tagesrückblick.' : `Neue KI-Meldungen und Analysen von ${base.name} im Wochenrückblick.`,
    sectionLabel: daily ? 'Der KI-Tag' : base.sectionLabel,
    moreLabel: daily ? 'Weitere Artikel des Tages' : base.moreLabel,
    recommendPath: iw ? '/newsletter/' : '/newsletter',
    imprintPath: iw ? '/impressum/' : '/impressum', privacyPath: iw ? '/datenschutz/' : '/datenschutz' };
}
function iwAutoConfig(base) { return konturConfig(base); }
function iwIssueModel(cfg, week) {
  return {
    subject: subjectFor(cfg, week.items, week.total, week.more.length),
    preheader: (cfg.key === 'iw' && cfg.selection !== 'day' ? 'Die neuesten KI-Artikel im IW-Wochenrückblick, ' : 'Die neuesten KI-Artikel von ' + cfg.name + ', ') + week.weekLabel + '.',
    weekLabel: week.weekLabel, items: week.items, more: week.more
  };
}
function safeHttps(value, origin) {
  try {
    const u = new URL(value);
    return u.protocol === 'https:' && !u.username && !u.password && (!origin || u.origin === origin) ? u.href : null;
  } catch { return null; }
}
const table = (body, attr = '') => `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" ${attr}>${body}</table>`;
const row = (body, css = '', cl = '') => `<tr><td class="${cl}" style="${css}">${body}</td></tr>`;
const label = (s, dark = false) => `<p style="margin:0 0 10px;font:700 11px/16px ${FONT};letter-spacing:.10em;text-transform:uppercase;color:${dark ? '#9BC8FF' : '#1D59A7'}" class="${dark ? '' : 'dm-accent'}">${esc(s)}</p>`;
const link = (url, s, css, cl = '') => `<a href="${esc(url)}" style="${css}" class="${cl}">${esc(s)}</a>`;
const image = (it, width, background = '') => !it.img ? '' :
  `${linkWrap(it.url, `<img src="${esc(it.img)}" alt="" width="${width}" class="fluid-img" style="display:block;width:100%;max-width:${width}px;height:auto;border:0;background:${background || '#F6F5F1'}">`)}${it.imgLabel ? `<p style="margin:0;padding:6px 12px;font:11px/16px ${FONT};color:${background ? '#CBD5E1' : '#525866'}" class="${background ? '' : 'dm-muted'}">${esc(it.imgLabel)}</p>` : ''}`;
const linkWrap = (url, body) => `<a href="${esc(url)}" style="display:block;text-decoration:none">${body}</a>`;
const meta = (it) => [it.cat, it.dayLabel].filter(Boolean).join(' · ');

function renderIw({ cfg, subject, preheader, weekLabel, items = [], more = [], unsubUrl }) {
  const site = new URL(cfg.site).origin;
  const safeItem = (it) => ({ ...it, url: safeHttps(it.url, site), img: safeHttps(it.img, site) });
  const main = items.map(safeItem).filter((i) => i.url);
  const other = more.map(safeItem).filter((i) => i.url);
  if (!main.length) throw new Error('IW edition has no valid article');
  const logo = safeHttps(cfg.logo, site);
  const [lead, ...cards] = main;
  const modelLink = safeHttps(cfg.extra && cfg.extra.url, site);
  const unsubscribe = unsubUrl === UNSUB ? UNSUB : safeHttps(unsubUrl);
  if (unsubUrl != null && !unsubscribe) throw new Error('Invalid IW unsubscribe destination');
  const darkText = `color:#111318;text-decoration:none`;
  const accent = cfg.key === 'kifb' ? '#6231AC' : '#1D59A7';
  const buttonColor = cfg.key === 'kifb' ? '#6231AC' : '#2563EB';
  const accentText = `color:${accent};text-decoration:underline`;
  const h2 = `margin:0 0 8px;font:700 18px/24px ${FONT};color:#111318`;
  const muted = `font:14px/22px ${FONT};color:#525866`;
  const brand = (size) => `<table role="presentation" cellpadding="0" cellspacing="0" border="0"><tr>${logo ? `<td width="${size}" valign="middle"><img src="${esc(logo)}" alt="" width="${size}" height="${size}" style="display:block;width:${size}px;height:${size}px;border-radius:6px"></td>` : ''}<td valign="middle" style="padding-left:${logo ? 11 : 0}px;font:700 ${size > 32 ? 23 : 14}px/1.2 ${FONT}">${link(site + '/', cfg.name, darkText, 'dm-text')}</td></tr></table>`;
  const utility = row(`${esc(weekLabel)} &nbsp;&middot;&nbsp; ${esc(cfg.editionLabel)}`, `padding:13px 28px;background:#F6F5F1;border-bottom:1px solid #E2E0D8;font:700 11px/16px ${FONT};color:#525866;letter-spacing:.06em;text-transform:uppercase`, 'mobile-pad dm-outer dm-muted dm-border');
  const header = row(brand(44), 'padding:19px 28px;background:#FFFFFF', 'mobile-pad dm-container');
  const hero = (lead.img ? row(image(lead, 600, '#111318'), 'background:#111318;padding:0') : '') + row(
    label(['Leitartikel', meta(lead)].filter(Boolean).join(' · '), true) +
    `<h1 class="hero-h1" style="margin:0 0 12px;font:700 30px/36px ${FONT};color:#FFFFFF">${esc(lead.title)}</h1>` +
    (lead.teaser ? `<p style="margin:0 0 20px;font:15px/24px ${FONT};color:#E2E8F0">${esc(lead.teaser)}</p>` : '') +
    `<!--[if mso]><v:roundrect href="${esc(lead.url)}" style="height:44px;v-text-anchor:middle;width:205px;" arcsize="14%" strokecolor="${buttonColor}" fillcolor="${buttonColor}"><w:anchorlock/><center style="color:#FFFFFF;font-family:Arial,sans-serif;font-size:14px;font-weight:bold;">Leitartikel lesen &rarr;</center></v:roundrect><![endif]--><!--[if !mso]><!-->${link(lead.url, 'Leitartikel lesen →', `display:inline-block;padding:12px 19px;background:${buttonColor};color:#FFFFFF;font:700 14px/20px ${FONT};text-decoration:none;border-radius:6px`)}<!--<![endif]-->`,
    'background:#111318;padding:27px 30px 30px', 'mobile-pad');
  const cardsSection = cards.length ? row(label(cfg.sectionLabel) + table(`<tr>${cards.map((it, i) => `<td width="50%" valign="top" style="padding:${i % 2 ? '0 0 0 7px' : '0 7px 0 0'}" class="stack-col">${table(
    (it.img ? row(image(it, 260), 'padding:0') : '') + row(label(meta(it) || 'Artikel') + `<h2 style="${h2}">${link(it.url, it.title, darkText, 'dm-text')}</h2>` +
    (it.teaser ? `<p style="margin:0 0 12px;${muted}" class="dm-muted">${esc(it.teaser)}</p>` : '') + link(it.url, 'Weiterlesen →', `font:700 13px/20px ${FONT};${accentText}`, 'dm-accent'), 'padding:15px 14px'), 'class="dm-card dm-border" style="background:#FFFFFF;border:1px solid #E2E0D8;border-radius:7px;overflow:hidden"')}</td>`).join('')}</tr>`),
    'padding:25px 28px;background:#F6F5F1', 'mobile-pad dm-outer') : '';
  const list = other.length ? row(`<h2 style="${h2}" class="dm-text">${esc(cfg.moreLabel)}</h2>` + table(other.map((it) => row(link(it.url, it.title, `font:600 14px/21px ${FONT};${accentText}`, 'dm-accent'), 'padding:8px 0;border-bottom:1px solid #E2E0D8', 'dm-border')).join('')),
    'padding:24px 28px;background:#FFFFFF', 'mobile-pad dm-container') : '';
  const extra = modelLink ? row(label(cfg.extra.label) + `<p style="margin:0 0 8px;${muted}" class="dm-muted">${esc(cfg.extra.text)}</p>` + link(modelLink, cfg.extra.cta + ' →', `font:700 14px/20px ${FONT};${accentText}`, 'dm-accent'), 'padding:22px 28px;background:#EDF3FD', 'mobile-pad dm-soft') : '';
  const consent = cfg.selection === 'day' ? 'Unverbindliche Tagesvorschau. Bestehende PDF-Zugänge sind kein Tagesmail-Abo.' : 'Du erhältst diese E-Mail, weil du deine Anmeldung zum ' + cfg.subjectPrefix + ' bestätigt hast.';
  const unsubText = 'Abmeldelink nur in der versendeten Ausgabe.';
  const contact = 'philipp.l.paulik@gmail.com'; // published IW imprint
  const recommend = site + cfg.recommendPath;
  const imprint = site + cfg.imprintPath;
  const privacy = site + cfg.privacyPath;
  const preferences = unsubscribe === UNSUB ? UNSUB : null;
  const copyright = '© ' + new Date().getUTCFullYear() + ' ' + cfg.name;
  const legalStyle = 'color:#525866;text-decoration:underline';
  const small = `font:12px/19px ${FONT};color:#525866;text-align:center`;
  const nav = [preferences ? link(preferences, 'Einstellungen', legalStyle, 'dm-muted') : 'Einstellungen',
    unsubscribe ? link(unsubscribe, 'Abmelden', legalStyle, 'dm-muted') : 'Abmelden',
    link(recommend, 'Weiterempfehlen', legalStyle, 'dm-muted')].join(' &nbsp;·&nbsp; ');
  const footer = row(`<p style="margin:0 0 12px;${small}" class="dm-muted">${nav}</p>` +
    (!unsubscribe ? `<p style="margin:0 0 10px;${small}" class="dm-muted">Einstellungen und Abmeldung sind in dieser Vorschau nicht aktiv.</p>` : '') +
    `<div class="dm-border" style="border-top:1px solid #E2E0D8;padding-top:14px"><table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0"><tr><td align="center">${brand(28)}</td></tr></table>` +
    `<p style="margin:10px 0 6px;${small}" class="dm-muted"><strong>${link(imprint, 'Impressum', legalStyle, 'dm-muted')}</strong><br>${esc(cfg.name)} · ${esc(POSTAL)}<br>Kontakt: ${link('mailto:' + contact, contact, legalStyle, 'dm-muted')}<br>Verantwortlich: Philipp Paulik</p>` +
    `<p style="margin:0 0 6px;${small}" class="dm-muted">Deine E-Mail-Adresse verwenden wir zur Verwaltung deines Abos und für den Versand. ${link(privacy, 'Datenschutz', legalStyle, 'dm-muted')}</p>` +
    `<p style="margin:0 0 4px;${small}" class="dm-muted">${consent}</p><p style="margin:0;${small}" class="dm-muted">${esc(copyright)}</p></div>`,
    'padding:20px 28px;background:#F6F5F1;border-top:1px solid #E2E0D8', 'mobile-pad dm-outer dm-border');
  const css = `body,table,td,a{-webkit-text-size-adjust:100%;-ms-text-size-adjust:100%}table,td{mso-table-lspace:0pt;mso-table-rspace:0pt}img{-ms-interpolation-mode:bicubic}a[x-apple-data-detectors]{color:inherit!important;text-decoration:none!important}
@media only screen and (max-width:620px){.email-container{width:100%!important;max-width:100%!important}.stack-col{display:block!important;width:100%!important;padding:0 0 12px!important}.stack-col:last-child{padding-bottom:0!important}.fluid-img{width:100%!important;max-width:100%!important;height:auto!important}.mobile-pad{padding-left:18px!important;padding-right:18px!important}.hero-h1{font-size:24px!important;line-height:30px!important}}
@media (prefers-color-scheme:dark){.dm-outer{background:#0B0D11!important}.dm-container,.dm-card{background:#171B24!important}.dm-soft{background:#1A273D!important}.dm-border{border-color:#2A303E!important}.dm-text{color:#F1F5F9!important}.dm-muted{color:#B4C0D2!important}.dm-accent{color:#9BC8FF!important}}
[data-ogsc] .dm-outer{background:#0B0D11!important}[data-ogsc] .dm-container,[data-ogsc] .dm-card{background:#171B24!important}[data-ogsc] .dm-soft{background:#1A273D!important}[data-ogsc] .dm-border{border-color:#2A303E!important}[data-ogsc] .dm-text{color:#F1F5F9!important}[data-ogsc] .dm-muted{color:#B4C0D2!important}[data-ogsc] .dm-accent{color:#9BC8FF!important}`;
  const html = `<!DOCTYPE html><html lang="de" xmlns:v="urn:schemas-microsoft-com:vml" xmlns:w="urn:schemas-microsoft-com:office:word" xmlns:o="urn:schemas-microsoft-com:office:office"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="x-apple-disable-message-reformatting"><meta name="color-scheme" content="light dark"><meta name="supported-color-schemes" content="light dark"><title>${esc(subject)}</title><!--[if mso]><xml><o:OfficeDocumentSettings><o:AllowPNG/><o:PixelsPerInch>96</o:PixelsPerInch></o:OfficeDocumentSettings></xml><![endif]--><style>${css}</style></head><body style="margin:0;padding:0;background:#F6F5F1" class="dm-outer"><div style="display:none;font-size:1px;max-height:0;max-width:0;opacity:0;overflow:hidden;mso-hide:all">${esc(preheader)}${'&#847;&zwnj;&nbsp;'.repeat(12)}</div><table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" class="dm-outer" bgcolor="#F6F5F1"><tr><td align="center" style="padding:18px 10px 28px"><!--[if mso]><table role="presentation" width="600" align="center" cellpadding="0" cellspacing="0" border="0"><tr><td><![endif]-->${table(utility + header + hero + cardsSection + list + extra + footer, 'class="email-container dm-container dm-border" style="max-width:600px;background:#FFFFFF;border:1px solid #E2E0D8;border-radius:8px;overflow:hidden"')}<!--[if mso]></td></tr></table><![endif]--></td></tr></table></body></html>`;
  const text = [subject, weekLabel, cfg.intro, ...main.map((i) => [i.title, i.teaser, i.url].filter(Boolean).join('\n')),
    ...(other.length ? [cfg.moreLabel + '\n' + other.map((i) => '- ' + i.title + '\n  ' + i.url).join('\n')] : []),
    ...(modelLink ? [cfg.extra.label + ': ' + cfg.extra.text + '\n' + modelLink] : []), consent,
    [preferences ? 'Einstellungen: ' + preferences : '', unsubscribe ? 'Abmelden: ' + unsubscribe : unsubText, 'Weiterempfehlen: ' + recommend, 'Impressum: ' + imprint, cfg.name + ' · ' + POSTAL, 'Kontakt: ' + contact, 'Verantwortlich: Philipp Paulik', 'Datenschutz: ' + privacy, copyright].filter(Boolean).join('\n')].join('\n\n');
  return { html, text };
}
module.exports = { konturConfig, iwAutoConfig, iwIssueModel, renderIw };
