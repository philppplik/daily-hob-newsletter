'use strict';
process.env.LW_SECRET='x'.repeat(40);
process.env.LW_STORE='memory';
process.env.LW_MAIL='dry';
process.env.API_URL='https://backend.test';
process.env.NL_SEGMENT_ID_IW='iw-segment'; process.env.NL_TOPIC_ID_IW='iw-topic';
process.env.RESEND_API_KEY='fixture-no-network';
const test=require('node:test'); const assert=require('node:assert/strict');
const L=require('../api/_lw'); const IW=require('../api/_iw/iwlib');
const Recovery=require('../api/_iw/weekly-recovery'); const iwsub=require('../api/_iw/iwsub');
const response=()=>({headers:{},setHeader(k,v){this.headers[k]=v;},end(b){this.body=b;}});
const record=async (email, more={})=>{const id=L.idOf(email);const at='2026-11-02T10:00:00.000Z';const r={email,confirmedAt:at,confirmIp:'day',nlOptIn:true,nlSync:{state:'unknown',consentAt:at},...more};await IW.iwStore.put(id,r);return id;};
async function signup(email){const res=response();await iwsub({method:'POST',headers:{},url:'/lw/api/iwsub',body:{email,nl:true,consent:true,website:''}},res);return res;}
const token=()=>new URL(L.sendMail.last.text.split('\n\n')[1]).searchParams.get('t');
async function confirm(method,t,proof, accept='1', origin='https://backend.test'){const r=response();await Recovery.redeem(L,IW,{method,headers:{origin},body:{t,accept}},r,t,proof);return r;}

test('request and GET never change provider state; confirmation is exactly once, weekly-only',async(t)=>{
 const email='work@example.test';const id=await record(email);process.env.IW_WEEKLY_RECOVERY_RECORD=id;
 const other='other@example.test';await record(other); L.sendMail.last=null;
 assert.equal((await signup(other)).statusCode,200);assert.equal(L.sendMail.last,null);
 await signup(email);const mail=L.sendMail.last; const t0=token();assert.equal(mail.to,email);
 L.sendMail.last=null;await signup(email);assert.equal(L.sendMail.last,null);
 let writes=0; t.mock.method(L,'topicSubscribe',async(e,k,choice,opts)=>{assert.equal(e,email);assert.equal(k,'iw-topic');assert.equal(choice,'opt_in');assert.deepEqual(opts,{ensure:false});writes++;});
 t.mock.method(L,'topicList',async()=>({topics:[{id:'iw-topic',subscription:'opt_in'}]}));
 const proof=async()=>true;
 assert.match((await confirm('GET',t0,proof)).body,/type="checkbox"/);
 assert.equal((await confirm('POST',t0,proof,'0')).statusCode,409);
 assert.equal((await confirm('POST',t0,proof,'1','https://other.test')).statusCode,409);
 assert.equal(writes,0);
 const out=await Promise.all([confirm('POST',t0,proof),confirm('POST',t0,proof)]);
 assert.equal(out.filter(x=>x.statusCode===200).length,1);assert.equal(writes,1);
 const r=await IW.iwStore.get(id);
 assert.equal(r.confirmIp,'day');assert.equal(r.nlSync.state,'applied');assert.equal(r.nlSync.source,'iw-weekly-recovery');assert.equal(r.iwWeeklyRecovery.state,'applied');
 assert.equal((await confirm('POST',t0,proof)).statusCode,409);
});
test('read proof rejects any global suppression, wrong addresses, missing membership and unreadable topic',async(t)=>{
 const email='active@example.test';const cid='aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa';
 const mk=(c,segments)=>async(path)=>({ok:true,json:async()=>path.includes('/segments') ? segments : c});
 const base={id:cid,email,unsubscribed:false};const segments={data:[{id:'iw-segment'}],has_more:false};
 t.mock.method(L,'topicList',async()=>({topics:[{id:'iw-topic',subscription:'opt_out'}]}));
 assert.ok(await Recovery.providerProof(L,email,'iw-segment','iw-topic',mk(base,segments)));
 assert.equal(await Recovery.providerProof(L,email,'iw-segment','iw-topic',mk({...base,unsubscribed:true},segments)),false);
 assert.equal(await Recovery.providerProof(L,email,'iw-segment','iw-topic',mk({...base,email:'other@example.test'},segments)),false);
 assert.equal(await Recovery.providerProof(L,email,'iw-segment','iw-topic',mk(base,{data:[],has_more:false})),false);
 assert.equal(await Recovery.providerProof(L,email,'iw-segment','other',mk(base,segments)),false);
});
test('provider acceptance without readable opt-in never changes unknown sync to applied',async(t)=>{
 const email='pending@example.test';const id=await record(email);process.env.IW_WEEKLY_RECOVERY_RECORD=id;
 await signup(email); const t0=token();
 t.mock.method(L,'topicSubscribe',async()=>{});t.mock.method(L,'topicList',async()=>({topics:[]}));
 assert.equal((await confirm('POST',t0,async()=>true)).statusCode,409);
 const r=await IW.iwStore.get(id);assert.equal(r.nlSync.state,'unknown');assert.equal(r.iwWeeklyRecovery.state,'needs_review');
});
