'use strict';
// Read-only paper preview: never contacts a subscriber or mail provider.
const { SITES } = require('../newsletter/config');
const { fetchWeek } = require('../newsletter/content');
const { render } = require('../newsletter/template');
const { konturConfig, iwIssueModel } = require('../newsletter/iw-edition');
(async () => {
  const [mode, date, format, ...rest] = process.argv.slice(2);
  const daily = mode === 'iw-daily';
  const day = /^\d{4}-\d{2}-\d{2}$/.test(date || '') ? new Date(date + 'T12:00:00Z') : null;
  if (!['iw-daily', 'kifb-weekly'].includes(mode) || !day || isNaN(day) || day.toISOString().slice(0, 10) !== date || (!daily && day.getUTCDay() !== 5) || (format && format !== '--text') || rest.length) throw new Error('Aufruf: node scripts/kontur-preview.js iw-daily|kifb-weekly YYYY-MM-DD [--text] (wöchentlich: Freitag).');
  const cfg = konturConfig(daily ? SITES.iw : SITES.kifb, daily);
  const issue = await fetchWeek(cfg, date, (url, opts) => fetch(url, { ...opts, redirect: 'error', cache: 'no-store', signal: AbortSignal.timeout(12000) }));
  if (issue.items.length < 3) throw new Error('thin-content: ' + issue.items.length + ' Artikel.');
  const out = render({ cfg: { ...cfg, extra: issue.extra }, ...iwIssueModel(cfg, issue), unsubUrl: null });
  process.stdout.write(out[format ? 'text' : 'html'] + '\n');
})().catch((e) => { process.stderr.write(String(e.message) + '\n'); process.exitCode = 1; });
