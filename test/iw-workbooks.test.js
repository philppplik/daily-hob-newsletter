'use strict';
const test=require('node:test');
const A=require('node:assert/strict');
process.env.LW_SECRET='not-a-real-api-secret-test-only'.repeat(2);
process.env.LW_STORE='memory';
process.env.LW_MAIL='dry';
global.fetch=async()=>{throw Error('Network disabled for tests')};
const L=require('../api/_lw');
const IW=require('../api/_iw/iwlib');
const api=require('../api/_iw/workbooks');
const origin=new URL(IW.SITE_IW).origin;
const synth=Buffer.from('%PDF-1.6\nTest\n%%EOF');
global.__iwWorkbooks={runway:synth};
global.__iwreports={'2026-12-05':synth,'2026-12-06':Buffer.from('%PDF-1.6\nSecond date\n%%EOF')};

const example='reader-new@example.test';
const legacy='reader-legacy@example.test';
const single='reader-workbook@example.test';
const revoked='reader-revoked@example.test';
function mock(op,{method='GET',query={},data,token,o=origin,ip='192.0.2.1'}={}){
 const req={method,query:{op,...query},headers:{origin:o,authorization:token?'Bearer '+token:'','content-type':'application/json','x-forwarded-for':ip},...(data?{body:data}:{})};
 const r={headers:{},setHeader(k,v){this.headers[k]=v},end(b){this.b=b}};
 return api(req,r).then(()=>r);
}
function mailed(){
 const m=L.sendMail.last;
 A.equal(m.replyTo,null);
 A.match(m.text,/nicht zu einem Newsletter/);
 const u=new URL(m.text.match(/https:\/\/[^\s]+\/workbook-bestaetigen\/#[^\s]+/)[0]);
 const h=new URLSearchParams(u.hash.slice(1));
 A.equal(u.origin,origin);A.ok(!u.search);A.ok(!decodeURIComponent(u.href).includes(m.to));
 return {token:h.get('t'),slug:h.get('slug')};
}
const p=(r)=>JSON.parse(r.b);
let issued;
test('public crossover: allow exact origin only, CORS authorizes bearer, forbid anonymous files',async()=>{
 const good=await mock('archive-status',{method:'OPTIONS'});
 A.equal(good.statusCode,204);A.equal(good.headers['access-control-allow-origin'],origin);
 A.match(good.headers['access-control-allow-headers'],/authorization/);
 A.equal((await mock('status',{query:{slug:'archive'}})).statusCode,200);
 A.equal((await mock('archive-status')).statusCode,401);
 A.equal((await mock('download',{query:{slug:'runway'}})).statusCode,404);
 A.equal((await mock('archive-daily',{query:{date:'2026-12-05'}})).statusCode,404);
 A.equal((await mock('archive-request',{method:'POST',o:'https://example.test',data:{email:example,consent:true}})).statusCode,403);
});
test('new lead requires explicit consent and inbox proof; replay and throttled duplicates do not send/register',async()=>{
 const id=L.idOf(example), records=L.storeFor('optin-iw-archive/');
 const before=await records.get(id);A.equal(before,null);
 L.sendMail.last=null;
 A.equal((await mock('archive-request',{method:'POST',data:{email:example,consent:false}})).statusCode,400);
 A.equal(L.sendMail.last,null);
 A.deepEqual(p(await mock('archive-request',{method:'POST',data:{email:example,consent:true,website:'trap'}})),{ok:true});
 A.equal(L.sendMail.last,null);
 A.deepEqual(p(await mock('archive-request',{method:'POST',data:{email:example.toUpperCase(),consent:true}})),{ok:true});
 const mail=mailed();A.equal(mail.slug,'archive');A.equal(await records.get(id),null);
 L.sendMail.last=null;
 A.deepEqual(p(await mock('archive-request',{method:'POST',data:{email:example,consent:true}})),{ok:true});A.equal(L.sendMail.last,null);
 const deny=await mock('archive-confirm',{method:'POST',data:{token:mail.token+'x'}});
 A.equal(deny.statusCode,403);
 const r=await mock('archive-confirm',{method:'POST',data:{token:mail.token}});
 A.equal(r.statusCode,200);
 issued=p(r).archiveToken;
 const member=await records.get(id);A.equal(member.email,example);A.equal(member.source,'iw-archive');
 A.equal(await IW.iwStore.get(id),null);
 A.equal((await mock('archive-confirm',{method:'POST',data:{token:mail.token}})).statusCode,403);
});
test('archive session gets both exact dates, one tested PDF and no unrelated brand access',async()=>{
 const r=await mock('archive-status',{token:issued});
 A.equal(r.statusCode,200);A.equal(p(r).workbooks.length,40);
 A.deepEqual(p(r).dailyDates,['2026-12-06','2026-12-05']);
 const pdf=await mock('download',{query:{slug:'runway'},token:issued});
 A.equal(pdf.statusCode,200);A.deepEqual(pdf.b,synth);A.equal(pdf.headers['cache-control'],'private, no-store');
 const old=await mock('archive-daily',{query:{date:'2026-12-05'},token:issued});
 const newer=await mock('archive-daily',{query:{date:'2026-12-06'},token:issued});
 A.notDeepEqual(old.b,newer.b);
 A.equal((await mock('archive-daily',{query:{date:'2026-02-31'},token:issued})).statusCode,404);
 A.equal((await mock('archive-daily',{query:{date:'2026-12-04'},token:issued})).statusCode,404);
 A.equal((await mock('archive-status',{token:L.token('dl',L.idOf(example),300)})).statusCode,401);
});
test('confirmed IW legacy readers pass without re-registering, revoked daily token does not pass',async()=>{
 const id=L.idOf(legacy),bad=L.idOf(revoked);
 await IW.iwStore.put(id,{source:'iw',email:legacy,confirmedAt:'2026-12-06T00:00:00Z',nlOptIn:true});
 await IW.iwStore.put(bad,{source:'iw',email:revoked,confirmedAt:'2026-12-06T00:00:00Z',unsubscribedAt:'2026-12-07T00:00:00Z'});
 const original=await IW.iwStore.get(id);
 A.equal((await mock('archive-status',{token:L.token('dl-iw',id,300)})).statusCode,200);
 A.equal((await mock('archive-status',{token:L.token('dl-iw',bad,300)})).statusCode,401);
 A.equal((await mock('archive-request',{method:'POST',data:{email:legacy,consent:true},ip:'192.0.2.2'})).statusCode,200);
 const mail=mailed();const c=await mock('archive-confirm',{method:'POST',data:{token:mail.token}});
 A.equal(c.statusCode,200);A.deepEqual(await IW.iwStore.get(id),original);
 A.equal(await L.storeFor('optin-iw-archive/').get(id),null);
});
test('a dossier link is scoped, a wrong slug cannot consume it, newsletter/legacy consent stay untouched',async()=>{
 await mock('request',{method:'POST',data:{email:single,consent:true,slug:'runway'},ip:'192.0.2.3'});
 const mail=mailed();A.equal(mail.slug,'runway');
 A.equal((await mock('confirm',{method:'POST',data:{slug:'elicit',token:mail.token}})).statusCode,403);
 const result=await mock('confirm',{method:'POST',data:{slug:'runway',token:mail.token}});
 A.equal(result.statusCode,200);const token=p(result).downloadToken;
 A.equal((await mock('download',{query:{slug:'runway'},token})).statusCode,200);
 A.equal((await mock('download',{query:{slug:'elicit'},token})).statusCode,404);
 A.equal((await mock('archive-status',{token})).statusCode,401);
 A.equal(await IW.iwStore.get(L.idOf(single)),null);
});
