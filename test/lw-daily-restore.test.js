'use strict';

const test=require('node:test');
const assert=require('node:assert/strict');
process.env.LW_SECRET='not-a-real-api-secret-test-only'.repeat(2);
process.env.LW_STORE='memory';
process.env.LW_MAIL='dry';
process.env.API_URL='https://test.invalid';
global.fetch=async()=>{throw new Error('Any external fetch is blocked in daily restore tests');};
const L=require('../api/_lw');
const IW=require('../api/_iw/iwlib');
const CONFIRM=require('../api/_lwh/confirm');
const sites={
  iw:{url:IW.SITE_IW,sub:require('../api/_iw/iwsub'),pdf:require('../api/_iw/iwpdf'),store:IW.iwStore,dl:'dl-iw'},
  kifb:{url:L.SITE,sub:require('../api/_lwh/subscribe'),pdf:require('../api/_lwh/pdf'),store:L.store,dl:'dl-daily-kifb'},
};
const request=(site,method,url,body,headers={})=>({method,url,body,
  headers:{origin:sites[site].url,'content-type':'application/json',...headers}});
const res=()=>({headers:{},setHeader(k,v){this.headers[k.toLowerCase()]=v},end(b){this.body=b},status(code){this.statusCode=code;return this}});
const call=async fn=>{const r=res();await fn(r);return r;};
const issue=(site,body,headers)=>call(r=>sites[site].sub(request(site,'POST','/unused',body,headers),r));
const exchange=(site,body,opts={})=>call(r=>CONFIRM(request(opts.origin||site,opts.method||'POST','/lw/api/confirm?s=restore-'+site,body),r));
const read=(site,token)=>call(r=>sites[site].pdf(request(site,'GET','/report?k='+encodeURIComponent(token)),r));
const ok={ok:true};
const body=r=>JSON.parse(r.body);
const record=(email,extras={})=>({email,signupAt:'2026-09-10T12:30:55.000Z',signupIp:'192.0.2.1',confirmedAt:'2026-09-11T12:30:55.000Z',confirmIp:'192.0.2.2',
  textVersion:L.TEXT_VERSION,unsubscribedAt:null,nlOptIn:false,...extras});
const store=async(site,email,extras)=>{
  const r=record(email,{...(site==='iw'?{source:'iw',textVersion:IW.IW_TEXT_VERSION}:{}),...extras});
  await sites[site].store.put(L.idOf(email),r);
  return r;
};
const parseMail=(site,email)=>{
  const mail=L.sendMail.last;
  assert.equal(mail.to,email);
  assert.match(mail.subject,/Zugangslink/);
  assert.match(mail.text,/20 Minuten/);
  assert.equal(mail.html,undefined);
  const link=new URL(mail.text.match(/https:\/\/[^\s]+tagesbericht-bestaetigt\?restore=1#r=[^\s]+/)[0]);
  assert.equal(link.origin,sites[site].url);
  assert.equal(link.searchParams.get('restore'),'1');
  assert.equal(link.searchParams.has('t'),false);
  return new URLSearchParams(link.hash.slice(1)).get('r');
};

test('kill switch: no access mail, no challenge, exact generic response',async()=>{
  process.env.LW_DAILY_RESTORE_ENABLED='0';
  L.sendMail.last=undefined;
  const email='disabled-fixture@example.test';
  await store('iw',email);
  for (const payload of [{email,restore:true},{email,consent:true}]) {
    const r=await issue('iw',payload);
    assert.equal(r.statusCode,200);assert.deepEqual(body(r),ok);
  }
  assert.equal(L.sendMail.last,undefined);
  assert.equal((await L.storeFor('daily-restore-v1-iw/').list()).length,0);
  assert.equal((await exchange('iw',{token:'bad'})).statusCode,403);
});

test('restore only: unknown, pending, opted-out, disabled, wrong source all get generic success without mail or consent write',async()=>{
  process.env.LW_DAILY_RESTORE_ENABLED='1';
  const cases=[
    ['iw','unknown-iw@example.test',null],
    ['kifb','unknown-kifb@example.test',null],
    ['iw','pending-iw@example.test',{confirmedAt:null}],
    ['kifb','unsubscribed-kifb@example.test',{unsubscribedAt:'2026-12-01'}],
    ['iw','explicit-disabled-iw@example.test',{disabled:true}],
    ['kifb','toolkit-only-kifb@example.test',{source:'toolkit',textVersion:L.TK_TEXT_VERSION}],
    ['kifb','atlas-only-kifb@example.test',{source:'atlas',textVersion:L.ATLAS_TEXT_VERSION}],
  ];
  for (const [site,email,state] of cases){
    const before=state&&await store(site,email,state);
    L.sendMail.last=undefined;
    const r=await issue(site,{email,restore:true,nl:true,consent:true});
    assert.equal(r.statusCode,200);assert.deepEqual(body(r),ok);
    assert.equal(L.sendMail.last,undefined);
    assert.deepEqual(await sites[site].store.get(L.idOf(email)),before);
  }
});

for (const site of ['iw','kifb']) {
  test(site+': normal and explicit existing-email path throttled atomically, redemption one-use, report only',async()=>{
    process.env.LW_DAILY_RESTORE_ENABLED='1';
    const email='active-'+site+'@example.test';
    const before=await store(site,email,{nlOptInConfirmedAt:'2026-11-18',nlUnsub:{[site]:'2026-11-19'}});
    const orig=L.sendMail;
    let sent=0;
    L.sendMail=async(message)=>{sent++;return orig(message);};
    try {
      const both=await Promise.all([
        issue(site,{email,consent:true}),
        issue(site,{email,restore:true,nl:true}),
        issue(site,{email,restore:true})
      ]);
      for (const r of both) { assert.equal(r.statusCode,200);assert.deepEqual(body(r),ok); }
      assert.equal(sent,1);
    } finally { L.sendMail=orig; }
    const token=parseMail(site,email);
    assert.equal((await read(site,token)).statusCode,303,'inbox token is not itself a download token');
    assert.equal((await exchange(site,{token},{method:'GET'})).statusCode,405);
    assert.equal((await exchange(site,{token},{origin:site==='iw'?'kifb':'iw'})).statusCode,403);
    assert.equal((await exchange(site==='iw'?'kifb':'iw',{token})).statusCode,403);
    const exchanges=await Promise.all([exchange(site,{token}),exchange(site,{token})]);
    assert.deepEqual(exchanges.map(x=>x.statusCode).sort(),[200,403]);
    const good=exchanges.find(x=>x.statusCode===200);
    const {k}=body(good);
    assert.equal(good.headers['cache-control'],'no-store');
    assert.equal(good.headers['referrer-policy'],'no-referrer');
    assert.equal(L.verify(sites[site].dl,k),L.idOf(email));
    assert.deepEqual(await sites[site].store.get(L.idOf(email)),before,'no consent fields changed');
    assert.equal((await exchange(site,{token})).statusCode,403);
    const date=new Date().toISOString().slice(0,10);
    global.__iwreports={[date]:Buffer.from('%PDF-iw')};
    global.__reports={[date]:Buffer.from('%PDF-kifb')};
    assert.equal((await read(site,k)).body.toString(),'%PDF-'+site);
    assert.equal((await read(site==='iw'?'kifb':'iw',k)).statusCode,303);
    if(site==='kifb'){
      for(const h of [require('../api/_lwh/tkdl'),require('../api/_atlas/atlasdl')]){
        assert.equal((await call(r=>h(request('kifb','GET','/zip?k='+encodeURIComponent(k)),r))).statusCode,303);
      }
    }
    await sites[site].store.put(L.idOf(email),{...before,unsubscribedAt:'2026-12-07'});
    assert.equal((await read(site,k)).statusCode,303);
  });
}

test('revoke between request and redemption, expiry/forgery, and revoked legacy active permission all fail closed',async()=>{
  const email='revoked-during-restore@example.test';
  const before=await store('iw',email);
  await issue('iw',{email,restore:true});
  const t=parseMail('iw',email), id=L.idOf(email);
  const bad=t.split('.').map((x,i)=>i===1?'A'.repeat(43):x).join('.');
  assert.equal((await exchange('iw',{token:bad})).statusCode,403);
  const now=Date.now;
  try {
    Date.now=()=>now()+21*60*1000;
    assert.equal((await exchange('iw',{token:t})).statusCode,403);
  } finally { Date.now=now; }
  await IW.iwStore.put(id,{...before,unsubscribedAt:'2026-12-07'});
  assert.equal((await exchange('iw',{token:t})).statusCode,403);
  assert.equal((await read('iw',L.token('dl-iw',id,0))).statusCode,303);
});

test('weekly explicit remains independent and opt-out does not reactivate weekly; fresh true consent still sends DOI',async()=>{
  for (const site of ['iw','kifb']){
    const email='weekly-'+site+'@example.test';
    const before=await store(site,email);
    L.sendMail.last=undefined;
    await issue(site,{email,consent:true,nl:true});
    assert.match(L.sendMail.last.subject,/Wochenrückblick/);
    assert.doesNotMatch(L.sendMail.last.text,/#r=/);
    const after=await sites[site].store.get(L.idOf(email));
    assert.equal(after.nlOptIn,false);
    assert.equal(after.confirmedAt,before.confirmedAt);
    await sites[site].store.put(L.idOf(email),{...before,nlUnsub:{[site]:'2026-12-01'}});
    L.sendMail.last=undefined;
    await issue(site,{email,consent:true,nl:true});
    assert.equal(L.sendMail.last,undefined);
    assert.deepEqual((await sites[site].store.get(L.idOf(email))).nlUnsub,{[site]:'2026-12-01'});
    const fresh='fresh-'+site+'@example.test';
    const r=await issue(site,{email:fresh,consent:true,nl:false});
    assert.equal(r.statusCode,200);
    assert.match(L.sendMail.last.subject,/Bitte bestätigen/);
    assert.equal((await sites[site].store.get(L.idOf(fresh))).confirmedAt,null);
  }
});

test('fresh-consent collision cannot rewrite a record confirmed by a racing request',async()=>{
  for (const site of ['iw','kifb']){
    const email='consent-race-'+site+'@example.test';
    const id=L.idOf(email), box=sites[site].store, original=box.get;
    const pending=await store(site,email,{confirmedAt:null});
    const confirmed={...pending,confirmedAt:'2026-12-07T12:00:00Z'};
    let first=true;
    box.get=async function(key){
      const seen=await original.call(this,key);
      if (first&&key===id){first=false;await box.put(id,confirmed);}
      return seen;
    };
    try {
      const r=await issue(site,{email,consent:true});
      assert.deepEqual(body(r),ok);
      assert.deepEqual(await original.call(box,id),confirmed);
      assert.ok(parseMail(site,email));
    } finally { box.get=original; }
  }
});

test('two chosen editions survive inbox recovery, without changing either lead',async()=>{
  process.env.LW_DAILY_RESTORE_ENABLED='1';
  const days=['2026-12-05','2026-12-06'];
  global.__iwreports=global.__reports=Object.fromEntries(days.map(day=>[day,Buffer.from('%PDF-'+day)]));
  for (const site of ['iw','kifb']) for (const d of days) {
    const email='dated-'+site+'-'+d+'@example.test', original=await store(site,email);
    assert.deepEqual(body(await issue(site,{email,d,restore:true})),ok);
    const link=new URL(L.sendMail.last.text.match(/https:\/\/[^\s]+\/tagesbericht-bestaetigt\?[^\s]+/)[0]);
    assert.equal(link.searchParams.get('d'),d);
    const token=new URLSearchParams(link.hash.slice(1)).get('r');
    const data=body(await exchange(site,{token,d:'2026-12-01'}));
    assert.equal(data.d,d,'operation state, not the exchange body, owns the choice');
    assert.deepEqual(await sites[site].store.get(L.idOf(email)),original);
    const result=await call(r=>sites[site].pdf(request(site,'GET','/report?k='+encodeURIComponent(data.k)+'&d='+d),r));
    assert.equal(result.statusCode,200);assert.equal(result.body.toString(),'%PDF-'+d);
    assert.match(result.headers['content-disposition'],new RegExp(d+'\\.pdf'));
    assert.equal((await exchange(site,{token})).statusCode,403);
    const missing=await call(r=>sites[site].pdf(request(site,'GET','/report?k='+encodeURIComponent(data.k)+'&d=2026-12-01'),r));
    assert.match(missing.headers.location,/e=nopdf&d=2026-12-01$/);
    const invalid=await call(r=>sites[site].pdf(request(site,'GET','/report?k='+encodeURIComponent(data.k)+'&d=2026-02-31'),r));
    assert.match(invalid.headers.location,/e=nopdf$/);
    const anonym=await call(r=>sites[site].pdf(request(site,'GET','/report?d='+d),r));
    assert.match(anonym.headers.location,new RegExp('tagesbericht-anmelden\\?d='+d+'$'));
  }
});

test('first opt-in carries date to PDF-ready confirmation only, not the lead record',async()=>{
  for (const site of ['iw','kifb']) {
    const d='2026-12-05', email='new-dated-'+site+'@example.test';
    const invalid=await issue(site,{email,d:'2026-02-31',consent:true});
    assert.equal(invalid.statusCode,400);
    assert.equal(await sites[site].store.get(L.idOf(email)),null);
    const result=await issue(site,{email,d,consent:true});
    assert.equal(result.statusCode,200);
    const link=new URL(L.sendMail.last.text.match(/https:\/\/[^\s]+\/lw\/api\/confirm\?[^\s]+/)[0]);
    assert.equal(link.searchParams.get('d'),d);
    const response=await call(r=>CONFIRM(request(site,'GET',link.href),r));
    const hash=new URLSearchParams(new URL(response.headers.location).hash.slice(1));
    assert.equal(hash.get('d'),d);assert.ok(hash.get('k'));
    const record=await sites[site].store.get(L.idOf(email));
    assert.ok(record.confirmedAt);assert.equal(record.d,undefined);
  }
});
