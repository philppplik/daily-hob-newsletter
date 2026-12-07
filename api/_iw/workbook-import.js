'use strict';
// Temporary importer restricted to the approved published catalogue assets.
// Only a random credential's SHA-256 digest and immutable file hashes are tracked.
const crypto = require('node:crypto');
const cfg = require('./workbook-import-config.json');
const S = require('./workbooks-storage');
const L = require('../_lw');

function authorized(req) {
  if(Date.now()>cfg.expires*1000)return false;
  const token=/^Bearer ([A-Za-z0-9_-]{48})$/.exec(req.headers.authorization||'')?.[1];
  return !!token&&crypto.timingSafeEqual(Buffer.from(S.hash(token),'hex'),Buffer.from(cfg.sha256,'hex'));
}
module.exports=async(req,res)=>{
  res.setHeader('referrer-policy','no-referrer');
  if(!authorized(req))return L.json(res,404,{ok:false});
  const slug=req.query.slug;
  try {
    if(req.method==='GET'){
      if(slug===undefined){
        const d=await S.reportDates();
        return L.json(res,200,{ok:true,dailyCount:d.length,newest:d[0]||null,oldest:d.at(-1)||null});
      }
      if(!S.has(slug))return L.json(res,404,{ok:false});
      const data=await S.fetchWorkbook(slug);
      return data?L.json(res,200,{ok:true,bytes:data.length}):L.json(res,404,{ok:false});
    }
    if(req.method!=='POST'||!S.has(slug)||!Object.hasOwn(cfg.manifest,slug))return L.json(res,404,{ok:false});
    if(!/^application\/pdf(?:$|;)/i.test(req.headers['content-type']||''))return L.json(res,415,{ok:false});
    const spec=cfg.manifest[slug],chunks=[];let count=0;
    for await(const c of req){count+=c.length;if(count>spec.bytes)return L.json(res,413,{ok:false});chunks.push(c);}
    const data=Buffer.concat(chunks);
    if(count!==spec.bytes||S.hash(data)!==spec.sha256||data.subarray(0,5).toString()!=='%PDF-')return L.json(res,400,{ok:false});
    const state=await S.putWorkbook(slug,data);
    return L.json(res,200,{ok:true,state});
  }catch{return L.json(res,503,{ok:false});}
};
