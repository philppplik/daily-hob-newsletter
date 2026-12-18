'use strict';
// Read-only preview of a Friday issue. No credentials, provider calls, or writes to
// the production state. Redirect stdout to a local file to keep the HTML preview.
const { SITES } = require('../newsletter/config');
const { fetchWeek } = require('../newsletter/content');
const { render } = require('../newsletter/template');
const { iwAutoConfig, iwIssueModel } = require('../newsletter/iw-edition');

async function main() {
  const date = process.argv[2];
  const day = /^\d{4}-\d{2}-\d{2}$/.test(date || '') ? new Date(date + 'T12:00:00Z') : null;
  if (!day || isNaN(day) || day.getUTCDay() !== 5 || day.toISOString().slice(0, 10) !== date || process.argv.length > 4 || (process.argv[3] && process.argv[3] !== '--text')) {
    throw new Error('Aufruf: node scripts/iw-weekly-preview.js YYYY-MM-DD [--text], Datum muss ein Freitag sein.');
  }
  const cfg = iwAutoConfig(SITES.iw);
  const fresh = (url, opts) => fetch(url, { ...opts, cache: 'no-store', redirect: 'error', signal: AbortSignal.timeout(12000) });
  const week = await fetchWeek(cfg, date, fresh);
  if (week.items.length < 3) throw new Error('thin-content: ' + week.items.length + ' Artikel im Wochenfenster.');
  const { html, text } = render({ cfg: { ...cfg, extra: week.extra }, ...iwIssueModel(cfg, week), unsubUrl: null });
  process.stdout.write(process.argv[3] === '--text' ? text + '\n' : html + '\n');
}
main().catch((e) => { process.stderr.write(String(e.message) + '\n'); process.exitCode = 1; });
