'use strict';
// Weekly Sunday newsletter per site. Auth: HMAC x-lw-auth = sign('nl:<site>:<date>')
// under LW_SECRET or the additive NL_ADMIN_KEY (L.adminOk) - no rotation of LW_SECRET.
// GET  ?site=&date=&dry=1&format=json|html  -> summary or rendered preview (admin only)
// POST ?site=&date=[&to=test@adress.de]     -> real send (per-recipient, one-click unsub)
// ?to= replaces the whole recipient list (template review before first send).
const L = require('../_lw');
const { SITES } = require('../../newsletter/config');
const content = require('../../newsletter/content');
const core = require('../../newsletter/core');
const dispatch = require('../../newsletter/dispatch');
const { render } = require('../../newsletter/template');
const { konturConfig, iwIssueModel } = require('../../newsletter/iw-edition');

const STORES = {
  kifb: () => L.store,
  iw: () => require('../_iw/iwlib').iwStore,
  fa: () => require('../_fa/falib').faStore
};
const logStore = L.storeFor('nl-log/');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
// Fixed, non-leaking error codes for read-only topicstate reporting. _lw provider
// errors are already sanitized ('topic-list 403', 'contact-read 500', 'topic-list
// page-empty'); anything else collapses to '<prefix>-error'. Raw messages never leave.
const KNOWN_ERR = ['topic-list', 'contact-read', 'topic-subscribe', 'broadcast-list'];
const codeOf = (e, prefix) => {
  const m = /^([a-z-]+) ([a-z0-9-]+)$/i.exec(String((e && e.message) || ''));
  return m && KNOWN_ERR.includes(m[1]) ? m[1] + '-' + m[2] : prefix + '-error';
};

async function iwProviderState(rec, topicId) {
  if (!topicId) return 'unconfigured';
  let contact;
  try { contact = await L.contactGet(rec.email); }
  catch (e) { return codeOf(e, 'contact-read'); }
  if (contact && contact.notFound) return 'contact-not-found';
  let list;
  try { list = await L.topicList(rec.email); }
  catch (e) { return codeOf(e, 'topic-list'); }
  if (!list || list.notFound) return 'topic-list-unavailable';
  const hit = (list.topics || []).find((t) => t && t.id === topicId);
  if (!hit) return 'topic-absent';
  return ['opt_in', 'opt_out'].includes(hit.subscription) ? hit.subscription : 'unknown-subscription';
}

module.exports = async (req, res) => {
  const q = new URL(req.url, 'http://x').searchParams;
  const base = SITES[String(q.get('site') || '').toLowerCase()];
  if (!base) return L.json(res, 400, { ok: false, error: 'site' });
  const daily = q.get('edition') === 'daily';
  const auto = ['iw', 'kifb'].includes(base.key) && process.env['NL_' + base.key.toUpperCase() + '_AUTO_TEMPLATE'] === '1';
  const cfg = daily && base.key === 'iw' ? konturConfig(base, true) : auto ? konturConfig(base) : base;
  const readiness = q.get('readiness') === '1';
  const date = /^\d{4}-\d{2}-\d{2}$/.test(q.get('date') || '') ? q.get('date') : new Date().toLocaleDateString('en-CA', { timeZone: 'Europe/Berlin' });
  const got = req.headers['x-lw-auth'];
  if (!L.adminOk(got, 'nl:' + cfg.key + ':' + (daily ? 'daily:' : '') + date)) return L.json(res, 401, { ok: false });

  if (daily) {
    const calendar = new Date(date + 'T12:00:00Z');
    if (isNaN(calendar) || calendar.toISOString().slice(0, 10) !== date) return L.json(res, 400, { ok: false, error: 'date' });
    // Article digest preview only. Never look up subscribers, mutate state or send.
    if (cfg.key !== 'iw' || req.method !== 'GET' || q.get('dry') !== '1' || q.get('to') || q.get('probe') || q.get('readiness') || q.get('topicstate') || q.get('broadcaststate')) {
      return L.json(res, 400, { ok: false, error: 'daily-preview-only' });
    }
    const issue = await content.fetchWeek(cfg, date);
    if (issue.items.length < 3) return L.json(res, 200, { ok: false, error: 'thin-content', items: issue.items.length });
    if (q.get('format') !== 'html') return L.json(res, 200, { ok: true, dry: true, edition: 'daily', date, items: issue.items.length, more: issue.more.length });
    const { html } = render({ cfg: { ...cfg, extra: issue.extra }, ...iwIssueModel(cfg, issue), unsubUrl: null });
    res.statusCode = 200; res.setHeader('content-type', 'text/html; charset=utf-8'); res.setHeader('cache-control', 'no-store');
    return res.end(html);
  }

  // topicstate=1 is a STRICTLY read-only inspection mode. Validate the parameter
  // combination up front, before ANY side-effect branch (storage probe, log read for
  // test sends, real test send) can run: GET + dry=1 only, no probe, no to.
  if (readiness && (cfg.key !== 'iw' || req.method !== 'GET' || q.get('dry') !== '1' || q.get('probe') === '1' || q.get('to') || q.get('format') || q.get('broadcaststate'))) {
    return L.json(res, 400, { ok: false, error: 'readiness-conflict' });
  }
  if ((q.get('topicstate') === '1' || q.get('broadcaststate') === '1') && (req.method !== 'GET' || q.get('dry') !== '1' || q.get('probe') === '1' || q.get('to'))) {
    return L.json(res, 400, { ok: false, error: 'topicstate-conflict' });
  }

  const to = L.norm(q.get('to') || '');
  // No force parameter anywhere (review v2): 'already-sent' and 'needs_review' are
  // terminal; resets are explicit operator decisions routed via main.
  const logKey = cfg.key + '-' + date + (to ? '-test-' + L.idOf(to) : '');
  const old = to ? await logStore.get(logKey) : null;
  if (old && old.sentAt && req.method === 'POST') return L.json(res, 200, { ok: false, error: 'already-sent', log: old });

  // Curated editorial selection (freigegebener Wochenversand): a reviewed
  // nl-curated/<site>-<date>.json at a stable blob URL selects/orders/re-images ONLY
  // this week's feed URLs - it can never inject foreign links, secrets or recipients.
  const { applyCurated } = require('../../newsletter/curated');
  const configuredCuratedUrl = process.env['NL_CURATED_URL_' + cfg.key.toUpperCase()] || '';
  // With auto enabled, the old IW curation is read only for diagnosis, never used.
  const curatedUrl = (!auto || readiness) ? configuredCuratedUrl : '';
  let comparedCurated = curatedUrl ? 'missing' : 'off';
  let curatedArticleCount = null;
  let curatedState = auto ? 'automatic' : curatedUrl ? 'missing' : 'off';
  let curatedSkipped = [];
  let week;
  try { week = await content.fetchWeek(cfg, date); }
  catch (e) {
    if (readiness) return L.json(res, 503, { ok: false, error: 'source-feed-unreadable', site: cfg.key, date });
    throw e;
  }
  const sourceCount = week.total;
  if (curatedUrl) {
    try {
      const cr = await fetch(curatedUrl + (curatedUrl.includes('?') ? '&' : '?') + 'cache=0', { cache: 'no-store' });
      if (cr.ok) {
        const curated = applyCurated(week, await cr.json(), cfg);
        comparedCurated = 'applied';
        curatedArticleCount = curated.items.length;
        if (!auto) {
          week = curated;
          curatedState = 'applied';
          curatedSkipped = week.curatedSkipped;
        }
      }
    } catch (e) {
      comparedCurated = 'unreadable';
      if (!auto) curatedState = 'unreadable';
    }
  }
  const requiresManual = !auto && process.env.NL_REQUIRE_CURATED === '1';
  if (readiness) {
    // Account-private checks, read only, without addresses, record IDs or provider IDs.
    const store = STORES.iw();
    const el = await core.eligible(cfg, { store });
    const states = {};
    for (const r of el.recipients) {
      const rec = await store.get(r.id);
      const code = rec ? await iwProviderState(rec, cfg.topicId) : 'record-missing';
      const key = (r.syncApplied ? 'applied-exact' : (rec && rec.nlSync && rec.nlSync.state) || 'missing') + ':' + code;
      states[key] = (states[key] || 0) + 1;
    }
    const sendConfigured = process.env.NL_IW_AUTO_SEND_ENABLED === '1';
    return L.json(res, 200, { ok: true, dry: true, site: cfg.key, date,
      automatic: auto, feedArticlesInWindow: sourceCount, selected: week.items.length, more: week.more.length,
      legacyCuration: { configured: !!configuredCuratedUrl, state: comparedCurated, selected: curatedArticleCount },
      senderConfigured: !!cfg.from, audienceConfigured: !!(cfg.segmentId && cfg.topicId), registryConfigured: !!process.env.NL_REGISTRY_URL,
      sendConfigured, dispatchEnabled: dispatch.dispatchEnabled(), recordCount: el.recordCount, eligible: el.recipients.length, providerStates: states });
  }
  // The IW-specific auto mode is an explicit source selection, not a global curation override.
  // It still cannot send until the separate IW send guard and both existing shared gates pass.
  if (req.method === 'POST' && q.get('dry') !== '1' && !to && requiresManual && curatedState !== 'applied') {
    return L.json(res, 409, { ok: false, error: 'needs-curation', site: cfg.key, date, curated: curatedState });
  }
  if (week.items.length < 3) return L.json(res, 200, { ok: false, error: 'thin-content', items: week.items.length });
  if (req.method === 'POST' && q.get('dry') !== '1' && !cfg.from) return L.json(res, 503, { ok: false, error: 'sender-unresolved', site: cfg.key });
  const model = auto ? iwIssueModel(cfg, week) : { subject: content.subjectFor(cfg, week.items, week.total, week.more.length), preheader: 'Die Woche vom ' + week.weekLabel.split('· ')[1] + ': ' + week.total + ' Artikel aus ' + cfg.name + '.', weekLabel: week.weekLabel, items: week.items, more: week.more };
  const { subject } = model;
  const cfgExtra = { ...cfg, extra: week.extra };

  if (q.get('probe') === '1') {
    // scoped live storage probe: DISPOSABLE nl-probe/ registry + keys only (never the
    // production registry, never mail), cleaned up afterwards
    const pr = await dispatch.probeStorage({});
    return L.json(res, pr.ok ? 200 : 503, { ok: pr.ok, probe: pr });
  }
  if (req.method !== 'POST' || q.get('dry') === '1') {
    if (q.get('format') === 'html') {
      const { render } = require('../../newsletter/template');
      const { html } = render({ cfg: cfgExtra, subject, preheader: model.preheader, weekLabel: week.weekLabel, items: week.items, more: week.more, unsubUrl: auto ? null : cfg.site + cfg.unsubPage });
      res.statusCode = 200; res.setHeader('content-type', 'text/html; charset=utf-8'); res.setHeader('cache-control', 'no-store');
      return res.end(html);
    }
    let recordCount = null, eligibleCount = null, masked = [];
    if (!to) {
      const el = await core.eligible(cfg, { store: STORES[cfg.key]() });
      recordCount = el.recordCount; eligibleCount = el.recipients.length;
      masked = el.recipients.slice(0, 10).map((r) => r.email.replace(/^(.).*(@.*)$/, '$1***$2'));
    }
    // topicstate=1: READ-ONLY provider topic verification for records with an unresolved
    // nlSync marker (unknown/attempting). Writes nothing anywhere (enforced by the early
    // conflict validation above). Evidence discipline: ONLY a direct contact GET 404
    // proves contact absence; a topic-list 404 is reported as topic-list-unavailable.
    // Output is data-minimal: record hash (no address), no raw provider errors, unknown
    // subscription values are never echoed as evidence.
    let topicStates = null;
    if (q.get('topicstate') === '1') {
      topicStates = [];
      const topicId = L.weeklyTopic(cfg.key);
      const all = await STORES[cfg.key]().list();
      for (const { rec } of all) {
        if (!rec || !rec.email || !rec.nlSync) continue;
        if (rec.nlSync.state !== 'unknown' && rec.nlSync.state !== 'attempting') continue;
        const entry = { record: L.idOf(rec.email), nlSyncState: rec.nlSync.state, topicConfigured: !!topicId };
        if (!topicId) { entry.provider = 'unconfigured'; topicStates.push(entry); continue; }
        let contact;
        try { contact = await L.contactGet(rec.email); }
        catch (e) { entry.provider = 'contact-unreadable'; entry.code = codeOf(e, 'contact-read'); topicStates.push(entry); continue; }
        if (contact && contact.notFound) { entry.provider = 'contact-not-found'; topicStates.push(entry); continue; }
        let list;
        try { list = await L.topicList(rec.email); }
        catch (e) { entry.provider = 'topic-list-unreadable'; entry.code = codeOf(e, 'topic-list'); topicStates.push(entry); continue; }
        if (!list || list.notFound) { entry.provider = 'topic-list-unavailable'; topicStates.push(entry); continue; }
        const hit = (list.topics || []).find((t) => t && t.id === topicId);
        if (!hit) entry.provider = 'topic-absent';
        else if (hit.subscription === 'opt_in' || hit.subscription === 'opt_out') entry.provider = hit.subscription;
        else entry.provider = 'unknown-subscription';
        topicStates.push(entry);
      }
    }
    // broadcaststate=1: READ-ONLY complete provider broadcast inventory (recovery
    // review). Strict fail-closed pagination inside dispatch.listBroadcastInventory;
    // minimal non-PII fields; matchesSite marks this site's issue-name prefix.
    let broadcastStates = null;
    if (q.get('broadcaststate') === '1') {
      try {
        const inv = await dispatch.listBroadcastInventory({});
        broadcastStates = { ok: true, complete: inv.complete, pages: inv.pages, total: inv.broadcasts.length, broadcasts: inv.broadcasts.map((b) => ({ ...b, matchesSite: typeof b.name === 'string' && b.name.startsWith(cfg.product + ' ') })) };
      } catch (e) { broadcastStates = { ok: false, code: codeOf(e, 'broadcast-list') }; }
    }
    return L.json(res, 200, { ok: true, dry: true, site: cfg.key, date, subject, sender: cfg.from, window: week.weekLabel, items: week.items.length, more: week.more.length, feedTotal: week.total, curated: curatedState, curatedSkipped, recordCount, eligible: to ? 1 : eligibleCount, masked, topicStates, broadcastStates, alreadySent: !!(old && old.sentAt) });
  }

  if (to) {
    // template-review path: one explicit address, transactional, unchanged
    const results = await core.sendAll(cfgExtra, model, [{ email: to, id: L.idOf(to) }], {});
    const log = { site: cfg.key, date, test: true, subject, sentAt: new Date().toISOString(), sent: results.sent, failed: results.failed, recipients: 1 };
    await logStore.put(logKey, log);
    return L.json(res, 200, { ok: results.failed.length === 0, ...log });
  }
  // bulk path: rail-A broadcast dispatch (draft-first + atomic ownership).
  // Fail-closed: requires NL_DISPATCH_ENABLED=1 AND NL_CAS_VERIFIED=1 (live probe),
  // plus the audience ids (segment + topic, both mandatory) - PENDING user approval.
  if (auto && process.env['NL_' + cfg.key.toUpperCase() + '_AUTO_SEND_ENABLED'] !== '1') return L.json(res, 503, { ok: false, error: cfg.key + '-auto-send-disabled' });
  if (!dispatch.dispatchEnabled()) return L.json(res, 503, { ok: false, error: 'dispatch-disabled', note: 'awaiting live probe (NL_CAS_VERIFIED) and operator enable (NL_DISPATCH_ENABLED)' });
  if (!process.env.NL_REGISTRY_URL) return L.json(res, 503, { ok: false, error: 'registry-missing', note: 'offline provisioning required (scripts/nl-registry-provision.js); no auto-create' });
  if (!cfg.segmentId || !cfg.topicId) return L.json(res, 503, { ok: false, error: 'audience-unresolved', site: cfg.key, note: 'segmentId AND topicId are both required (pending user approval)' });

  // Unresolved provider opt-outs block the whole site broadcast: our blob may say
  // unsubscribed while the provider topic still includes the recipient. Retry the
  // (idempotent) opt-out, verify the result, and refuse to send while any remains.
  {
    const store = STORES[cfg.key]();
    const all = await store.list();
    const sync = require('../../newsletter/audience-sync');
    const unresolvedOut = [];
    for (const { id, rec } of all) {
      const u = rec && rec.nlUnsub && rec.nlUnsub[cfg.key];
      if (!u || u.provider === 'ok' || u.provider === 'n/a') continue;
      const out = await sync.applyOptOut(L, rec, cfg.key);
      await store.mutateCas(id, (r) => {
        r.nlUnsub = Object.assign({}, r.nlUnsub, { [cfg.key]: { at: u.at, provider: out.status === 'ok' ? 'ok' : (out.status === 'unconfigured' || out.status === 'not-present') ? 'n/a' : 'failed', error: out.error } });
      }).catch(() => {});
      if (out.status !== 'ok' && out.status !== 'unconfigured' && out.status !== 'not-present') unresolvedOut.push(id);
    }
    if (unresolvedOut.length) return L.json(res, 409, { ok: false, error: 'optout-unresolved', blocked: unresolvedOut.sort(), note: 'broadcast held: provider opt-out could not be verified; resolve before any send' });
  }

  const el = await core.eligible(cfg, { store: STORES[cfg.key]() });
  // Broadcast unsubscribe: provider placeholder (topic-scoped preference page). Our
  // per-recipient /nlunsub link cannot be personalized inside a broadcast, so the
  // footer Abmelden link is the provider URL here; nl-unsub stays the transactional path.
  const { html } = render({ cfg: cfgExtra, subject, preheader: model.preheader, weekLabel: week.weekLabel, items: week.items, more: week.more, unsubUrl: '{{{RESEND_UNSUBSCRIBE_URL}}}' });
  // durable audience+consent snapshot: exact hashed eligible ids, never plain emails (M4)
  const snapshot = { recordCount: el.recordCount, recipients: el.recipients.length, ids: el.recipients.map((r) => L.idOf(r.email)).sort(), at: new Date().toISOString() };
  // Apply-once provider audience sync via newsletter/audience-sync.js: durable marker
  // BEFORE any external call, topic opt-in last, unknown never blind-retried.
  // Already-applied records are skipped (provider preferences win). Anything not
  // provably applied (failed-pre, unknown, needs-review, unconfigured) is returned as
  // blocked with hashed IDs and FAILS the dispatch (dispatch.js -> needs_review, no send).
  const sync = require('../../newsletter/audience-sync');
  const syncAudience = async () => {
    const store = STORES[cfg.key]();
    let synced = 0, skippedApplied = 0; const blocked = [];
    for (const r of el.recipients) {
      if (r.syncApplied) { skippedApplied++; continue; }
      const rec = await store.get(r.id);
      if (!rec) { blocked.push(r.id); continue; }
      const out = await sync.applyConsent({ L, store, site: cfg.key }, rec).catch(() => ({ status: 'unknown' }));
      if (out.status === 'applied' || out.status === 'reconciled-applied') synced++;
      else blocked.push(r.id + ':' + out.status);
    }
    return { ok: blocked.length === 0, synced, skippedApplied, failed: blocked, at: new Date().toISOString() };
  };
  let result;
  try {
    result = await dispatch.dispatch(cfg, { ...model, date }, html, {
    segmentIdValue: cfg.segmentId,
    topicIdValue: cfg.topicId,
      eligibleSnapshot: snapshot,
      syncAudience
    });
  } catch (e) {
    // fail closed: a dispatch-layer exception must never surface as a crash or a send
    return L.json(res, 503, { ok: false, error: 'dispatch-error', note: String(e && e.message || e) });
  }
  L.json(res, result.ok ? 200 : 409, { site: cfg.key, date, subject, ...result });
};
