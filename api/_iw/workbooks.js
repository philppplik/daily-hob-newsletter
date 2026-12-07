'use strict';

const crypto = require('node:crypto');
const L = require('../_lw');
const IW = require('./iwlib');
const S = require('./workbooks-storage');
const Daily = require('../_lwh/daily-restore');

const active = true;
const origin = new URL(IW.SITE_IW).origin;
const textVersion = 'iw-workbook-archive-2026-12-07-v1';
const requestTTL = 20 * 60 * 1000;
const sessionTTL = 60 * 60;
const windowMs = 10 * 60 * 1000;
const members = L.storeFor('optin-iw-archive/');
const requests = L.storeFor('iw-wb-challenge-v1/');
const counters = L.storeFor('iw-wb-rate-v1/');
const emailId = (id) => typeof id === 'string' && /^[a-f0-9]{40}$/.test(id);
const nonceOk = (id) => typeof id === 'string' && /^[a-f0-9]{48}$/.test(id);
const scopeOk = (scope) => scope === 'archive' || S.has(scope);
const right = (req) => /^Bearer ([A-Za-z0-9_-]{1,600}\.[A-Za-z0-9_-]{43})$/.exec(req.headers.authorization || '')?.[1] || null;
const date = (req) => typeof req.query?.date === 'string' ? L.reportDate(req.query.date) : '';
const jsonHeaders = (req,res) => {
  res.setHeader('vary','Origin');
  res.setHeader('cache-control','no-store');
  res.setHeader('referrer-policy','no-referrer');
  res.setHeader('x-content-type-options','nosniff');
  res.setHeader('x-robots-tag','noindex');
  if(req.headers.origin === origin) {
    res.setHeader('access-control-allow-origin',origin);
    res.setHeader('access-control-allow-methods','GET, POST, OPTIONS');
    res.setHeader('access-control-allow-headers','authorization, content-type');
  }
};
function shield(req,res,pdf,filename){
  res.setHeader('content-type','application/pdf');
  res.setHeader('content-disposition','attachment; filename="'+filename+'"');
  res.setHeader('cache-control','private, no-store');
  res.statusCode=200;res.end(pdf);
}
async function body(req){
  if(!/^application\/json(?:;|$)/i.test(req.headers['content-type']||''))return null;
  if(Number(req.headers['content-length']||0)>4096)return null;
  if(req.body){
    try{
      const data=Buffer.isBuffer(req.body)?req.body.toString():typeof req.body==='string'?req.body:JSON.stringify(req.body);
      if(Buffer.byteLength(data)>4096)return null;
      const decoded=JSON.parse(data);
      return decoded && typeof decoded==='object' && !Array.isArray(decoded)?decoded:null;
    }catch{return null;}
  }
  let n=0;const chunks=[];
  for await(const c of req){n+=c.length;if(n>4096)return null;chunks.push(c);}
  try{const p=JSON.parse(Buffer.concat(chunks).toString());return p && typeof p==='object' && !Array.isArray(p)?p:null;}catch{return null;}
}
function encryptionKey(){
  return Buffer.from(L.sign('iw-workbook-email-proof-aes256gcm-v1'),'base64url');
}
function seal(record){
  const iv=crypto.randomBytes(12);
  const c=crypto.createCipheriv('aes-256-gcm',encryptionKey(),iv);
  c.setAAD(Buffer.from('iw-workbook-confirm-v1'));
  const encrypted=Buffer.concat([c.update(JSON.stringify(record),'utf8'),c.final()]);
  return [iv,encrypted,c.getAuthTag()].map(x=>x.toString('base64url')).join('.');
}
function open(sealed){
  if(typeof sealed!=='string'||sealed.length>1300||!/^([A-Za-z0-9_-]+\.){2}[A-Za-z0-9_-]+$/.test(sealed))return null;
  try{
    const [iv,enc,tag]=sealed.split('.').map(x=>Buffer.from(x,'base64url'));
    if(iv.length!==12||tag.length!==16)return null;
    const c=crypto.createDecipheriv('aes-256-gcm',encryptionKey(),iv);
    c.setAAD(Buffer.from('iw-workbook-confirm-v1'));c.setAuthTag(tag);
    const v=JSON.parse(Buffer.concat([c.update(enc),c.final()]).toString());
    return v && emailId(v.id)&&L.validEmail(v.email)&&L.idOf(v.email)===v.id&&scopeOk(v.scope)
      && nonceOk(v.nonce)&&Number.isSafeInteger(v.exp)&&Date.now()<v.exp ? v : null;
  }catch{return null;}
}
const purposeKey=(id)=>L.sign('iw-workbook-challenge-v1:'+id);
const counterKey=(name)=>L.sign('iw-workbook-rate-v1:'+name);
async function limited(name,max,now){
  const id=counterKey(name);
  const hit=now-(now%windowMs);
  const m=await counters.mutateCas(id,r=>{
    if(r.hit!==hit){r.hit=hit;r.count=1;return;}
    if(!Number.isSafeInteger(r.count)||r.count>=max)return false;
    r.count++;
  });
  if(m.ok)return true;
  if(m.error!=='record-missing')return false;
  return counters.putIfAbsent(id,{hit,count:1});
}
async function issue(req,res,scope){
  const ok=()=>L.json(res,200,{ok:true});
  const p=await body(req);
  if(!p||!scopeOk(scope))return L.json(res,400,{ok:false});
  if(p.website)return ok();
  const email=L.norm(p.email);
  if(p.consent!==true||!L.validEmail(email))return L.json(res,400,{ok:false});
  const now=Date.now();
  if(!await limited('network:'+L.ip(req),6,now)||!await limited('global',80,now))return ok();
  const id=L.idOf(email),kid=purposeKey(id);
  const v={email,id,scope,nonce:crypto.randomBytes(24).toString('hex'),exp:now+requestTTL};
  const proposed={nonce:v.nonce,scope,exp:v.exp,issuedAt:now,usedAt:null};
  const old=await requests.getWithEtag(kid);
  if(old){
    const reservation=await requests.mutateCas(kid,r=>{
      if(!Number.isSafeInteger(r.issuedAt)||now-r.issuedAt<windowMs)return false;
      Object.assign(r,proposed);
    });
    if(!reservation.ok)return ok();
  }else if(!await requests.putIfAbsent(kid,proposed))return ok();
  const link=origin+'/workbook-bestaetigen/#t='+encodeURIComponent(seal(v))+'&slug='+scope;
  try{
    await L.sendMail({to:email,from:IW.IW_FROM,replyTo:null,subject:'Dein PDF-Zugangslink | Intelligenz Welt',
      text:'Du hast einen Zugangslink für Intelligenz Welt angefordert. Öffne diesen Link und bestätige den PDF-Zugang:\n\n'+link+
      '\n\nDer Link gilt 20 Minuten und kann einmal verwendet werden. Du meldest dich damit nicht zu einem Newsletter an. Falls du nichts angefordert hast, kannst du diese Nachricht ignorieren.\n\nDatenschutz: '+origin+'/datenschutz/#workbooks-und-archiv-pdf-zugang\nImpressum: '+origin+'/impressum/'});
  }catch{/* same public result for all addresses; no email or token in logs */}
  return ok();
}
async function confirm(req,res,scope){
  const deny=()=>L.json(res,403,{ok:false});
  const p=await body(req),v=open(p?.token);
  if(!v||v.scope!==scope)return deny();
  const used=await requests.mutateCas(purposeKey(v.id),r=>{
    if(r.usedAt||r.scope!==scope||r.nonce!==v.nonce||r.exp!==v.exp||Date.now()>=r.exp)return false;
    r.usedAt=Date.now();
  });
  if(!used.ok)return deny();
  // Existing active IW daily subscribers are not registered again.
  if(!Daily.eligible('iw',await IW.iwStore.get(v.id))){
    const next={email:v.email,confirmedAt:new Date().toISOString(),textVersion,source:'iw-archive'};
    const prior=await members.get(v.id);
    if(!prior){
      if(!await members.putIfAbsent(v.id,next)){
        const current=await members.get(v.id);
        if(!current?.confirmedAt||current.revokedAt)return deny();
      }
    }else if(prior.revokedAt){
      const renewal=await members.mutateCas(v.id,current=>{
        if(!current.revokedAt)return false;
        Object.assign(current,next);delete current.revokedAt;
      });
      if(!renewal.ok)return deny();
    }else if(!prior.confirmedAt)return deny();
  }
  return scope==='archive'
    ? L.json(res,200,{ok:true,archiveToken:L.token('iw-wb-archive-v1',v.id,sessionTTL)})
    : L.json(res,200,{ok:true,downloadToken:L.token('iw-wb-file-v1',v.id+'_'+scope,sessionTTL)});
}
async function canRead(req,scope){
  const token=right(req);if(!token)return false;
  const legacy=L.verify('dl-iw',token);
  if(emailId(legacy))return Daily.eligible('iw',await IW.iwStore.get(legacy));
  let id=L.verify('iw-wb-archive-v1',token);
  if(!emailId(id)&&S.has(scope)){
    const raw=L.verify('iw-wb-file-v1',token);
    if(raw&&raw.slice(41)===scope&&raw[40]==='_')id=raw.slice(0,40);
  }
  if(!emailId(id))return false;
  if(Daily.eligible('iw',await IW.iwStore.get(id)))return true;
  const m=await members.get(id);
  return !!m?.confirmedAt&&!m.revokedAt&&m.source==='iw-archive';
}
module.exports=async(req,res)=>{
  jsonHeaders(req,res);
  const op=req.query?.op;
  if(req.method==='OPTIONS'){res.statusCode=req.headers.origin===origin?204:403;return res.end();}
  if(!active)return L.json(res,503,{ok:false});
  if(req.headers.origin&&req.headers.origin!==origin)return L.json(res,403,{ok:false});
  const slug=req.query?.slug;
  try {
    if(req.method==='GET'){
      if(op==='status')return scopeOk(slug)?L.json(res,200,{ok:true}):L.json(res,404,{ok:false});
      if(op==='archive-status'){
        if(!await canRead(req,'archive'))return L.json(res,401,{ok:false});
        const dailyDates=await S.reportDates();
        return L.json(res,200,{ok:true,dailyDates,workbooks:Object.keys(S.manifest).map(slug=>({slug}))});
      }
      if(op==='download'){
        if(!S.has(slug)||!await canRead(req,slug))return L.json(res,404,{ok:false});
        const pdf=await S.fetchWorkbook(slug);
        if(!pdf)return L.json(res,404,{ok:false});
        return shield(req,res,pdf,'IW-'+slug+'.pdf');
      }
      if(op==='archive-daily'){
        const d=date(req);
        if(!d||!await canRead(req,'archive'))return L.json(res,404,{ok:false});
        const pdf=await IW.fetchIwReport(d);
        if(!pdf)return L.json(res,404,{ok:false});
        return shield(req,res,pdf,'IW-Tagesausgabe-'+d+'.pdf');
      }
    }
    if(req.method==='POST'&&req.headers.origin===origin){
      if(op==='archive-request')return await issue(req,res,'archive');
      if(op==='archive-confirm')return await confirm(req,res,'archive');
      // These small forms already supply the scoped slug as JSON. Cache a
      // validated request body so both streaming and parsed Vercel forms work.
      if(op==='request'||op==='confirm'){
        const p=await body(req);
        if(!p||!S.has(p.slug))return L.json(res,400,{ok:false});
        req.body=p;
        return op==='request'?await issue(req,res,p.slug):await confirm(req,res,p.slug);
      }
    }
    return L.json(res,404,{ok:false});
  }catch{return L.json(res,503,{ok:false});}
};
