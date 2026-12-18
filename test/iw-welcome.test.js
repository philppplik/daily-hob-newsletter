'use strict';
const { test } = require('node:test');
const a = require('node:assert/strict');
process.env.LW_SECRET = 'x'.repeat(40);
process.env.LW_STORE = 'memory';
process.env.API_URL = 'https://api.test/lw';
const L = require('../api/_lw');
const { iwStore: store } = require('../api/_iw/iwlib');
const confirm = require('../api/_lwh/confirm');
const welcome = require('../newsletter/iw-welcome');
const env = { IW_WELCOME_ENABLED: '1', IW_WELCOME_RESEND_API_KEY: 'local-dummy-key', RESEND_API_KEY: 'must-not-use' };
let count = 0;
const withRecord = async (extra = {}) => {
  const email = 'fixture'+(++count)+'@example.test';
  const id = L.idOf(email);
  const rec = { email, confirmedAt: '2026-12-17T19:00:00Z', nlOptIn: true, ...extra };
  await store.put(id, rec);
  return { L, store, id, rec, env };
};
const accepted = () => ({ ok: true, json: async () => ({ id: '12345678-1234-1234-1234-123456789abc' }) });

test('disabled, dry, missing key, daily-only, global and weekly opt-outs never send', async () => {
  const fetcher = async () => a.fail('network not permitted');
  const x = await withRecord();
  a.equal(await welcome.deliverFresh({ ...x, fetcher, env: {} }), 'disabled');
  a.equal(await welcome.deliverFresh({ ...x, fetcher, env: { ...env, LW_MAIL: 'dry' } }), 'disabled');
  a.equal(await welcome.deliverFresh({ ...x, fetcher, env: { IW_WELCOME_ENABLED:'1', RESEND_API_KEY:'never' } }), 'missing-key');
  for (const rec of [{nlOptIn:false},{confirmedAt:null},{unsubscribedAt:'a'},{nlUnsub:{iw:{at:'b'}}}]) {
    a.equal(await welcome.deliverFresh({ ...await withRecord(rec), fetcher }), 'ineligible');
  }
  a.equal((await store.get(x.id)).iwWelcome, undefined);
});

test('concurrent confirmation hook claims one email; HTML, headers and credential are isolated', async () => {
  const x = await withRecord();
  let calls = 0;
  const fetcher = async (url, request) => {
    calls++;
    a.equal(url, 'https://api.resend.com/emails');
    a.equal(request.headers.Authorization, 'Bearer local-dummy-key');
    a.match(request.headers['Idempotency-Key'], /^iw-welcome\/[a-f0-9]{64}$/);
    const b = JSON.parse(request.body);
    a.equal(b.from,'Intelligenz Welt <aktuelles@intelligenz-welt.de>');
    a.deepEqual(b.to,[x.rec.email]);
    a.equal(b.subject,'Willkommen beim Wochenrückblick von Intelligenz Welt');
    a.match(b.headers['List-Unsubscribe'], /^<https:\/\/api\.test\/lw\/api\/nlunsub\?site=iw&t=.+>$/);
    a.equal(b.headers['List-Unsubscribe-Post'], 'List-Unsubscribe=One-Click');
    a.match(b.html,/site=iw&amp;t=/);
    a.doesNotMatch(b.html,/\{\{UNSUBSCRIBE_URL\}\}/);
    a.match(b.text,/site=iw&t=/);
    return accepted();
  };
  const rs = await Promise.all(Array.from({length:5}, () => welcome.deliverFresh({...x,fetcher})));
  a.equal(calls,1); a.equal(rs.filter(r=>r==='accepted').length,1);
  a.equal((await store.get(x.id)).iwWelcome.state,'accepted');
});

test('network uncertainty persists for review and cannot re-fire', async () => {
  const x = await withRecord();
  let calls = 0;
  const fetcher = async () => {calls++;throw new Error('must not be copied to records');};
  a.equal(await welcome.deliverFresh({...x,fetcher}),'needs_review');
  a.equal(await welcome.deliverFresh({...x,fetcher}),'not-claimed');
  const saved = (await store.get(x.id)).iwWelcome;
  a.equal(calls,1); a.equal(saved.state,'needs_review'); a.equal(saved.error,undefined);
});

test('aborted opt-in or opt-out during claim suppresses the outbound request', async () => {
  const x = await withRecord();
  const fakeStore = { get: async id => ({ ...await store.get(id), nlUnsub:{iw:{at:'now'}} }), mutateCas: store.mutateCas.bind(store) };
  a.equal(await welcome.deliverFresh({...x,store:fakeStore,fetcher:async()=>a.fail('must not send')}),'suppressed');
});

test('both real DOI routes: newly persisted weekly opt-ins only, never replay or old records', async () => {
  Object.assign(process.env,env);
  const prev = globalThis.fetch;
  const recipients = [];
  globalThis.fetch = async (url, request) => {
    a.equal(url,'https://api.resend.com/emails');
    recipients.push(JSON.parse(request.body).to[0]);
    return accepted();
  };
  const run = async (kind,id) => {
    const res = { setHeader(){}, end(){}, statusCode:0 };
    await confirm({url:'/lw/api/confirm?s=iw&t='+encodeURIComponent(L.token(kind,id,3600)),headers:{},method:'GET'},res);
    a.equal(res.statusCode,303);
  };
  try {
    const first = await withRecord({confirmedAt:null});
    const add = await withRecord({nlOptIn:false});
    const daily = await withRecord({confirmedAt:null,nlOptIn:false});
    const old = await withRecord();
    const opted = await withRecord({nlOptIn:false,nlUnsub:{iw:{at:'past'}}});
    const priorGlobalOptout = await withRecord({confirmedAt:null,unsubscribedAt:'past'});
    await Promise.all([run('doi-iw',first.id),run('doi-iw',first.id)]);
    await Promise.all([run('doi-nl-iw',add.id),run('doi-nl-iw',add.id)]);
    await run('doi-iw',daily.id);
    await run('doi-iw',old.id);
    await run('doi-nl-iw',opted.id);
    await run('doi-iw',priorGlobalOptout.id);
    a.equal((await store.get(priorGlobalOptout.id)).unsubscribedAt,'past');
    a.deepEqual(recipients.sort(),[first.rec.email,add.rec.email].sort());
  } finally { globalThis.fetch = prev; for (const k of Object.keys(env)) delete process.env[k]; }
});

test('generated welcome links reach the real IW unsubscription handler against isolated memory only', async () => {
  const unsubscribe = require('../api/_nlh/unsub');
  const urlFromBody = (b) => b.html.match(/href="([^"]+)"[^>]*>Abmeldelink/)[1].replace('&amp;', '&');
  for (const method of ['GET', 'POST']) {
    const x = await withRecord();
    let payload;
    const fake = async (_, req) => {payload=JSON.parse(req.body); return accepted();};
    a.equal(await welcome.deliverFresh({...x,fetcher:fake}), 'accepted');
    const u = new URL(method==='GET' ? urlFromBody(payload) : payload.headers['List-Unsubscribe'].slice(1,-1));
    a.equal(u.origin,'https://api.test');
    a.equal(u.pathname,'/lw/api/nlunsub');
    a.equal(u.searchParams.get('site'),'iw');
    a.equal(L.verify('nl-iw',u.searchParams.get('t')),x.id);
    let responseBody;
    const headers = {};
    const response = { statusCode:0, setHeader(k,v){headers[k.toLowerCase()]=v;}, end(b){responseBody=b;} };
    const request = {url:u.pathname+u.search,method,headers:{ 'content-type':'application/x-www-form-urlencoded' },body:method==='POST'?'List-Unsubscribe=One-Click':undefined};
    const prev = globalThis.fetch;
    globalThis.fetch = async () => a.fail('isolated unsubscribe cannot use external network');
    try { await unsubscribe(request,response); } finally { globalThis.fetch=prev; }
    if (method==='GET') {
      a.equal(response.statusCode,303); a.match(headers.location,/abmelden/);
    } else {
      a.equal(response.statusCode,200); a.equal(JSON.parse(responseBody).ok,true);
    }
    const after = await store.get(x.id);
    a.equal(after.nlUnsub.iw.provider,'n/a');
    a.equal(after.confirmedAt,x.rec.confirmedAt);
    a.equal(after.unsubscribedAt,undefined);
  }
});
