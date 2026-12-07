'use strict';

const crypto = require('node:crypto');
const L = require('../_lw');
const IW = require('./iwlib');
const manifest = require('./workbook-manifest.json');

const has = (slug) => typeof slug === 'string' && Object.hasOwn(manifest, slug);
const hash = (buf) => crypto.createHash('sha256').update(buf).digest('hex');
const hashPath = (slug) => 'workbooks-iw/v1/' + slug + '-' + manifest[slug].sha256.slice(0, 24) + '.pdf';
const auth = () => ({ authorization: 'Bearer ' + process.env.BLOB_READ_WRITE_TOKEN, 'x-api-version': '7' });
function blobHost() {
  const id = String(process.env.BLOB_STORE_ID || String(process.env.BLOB_READ_WRITE_TOKEN || '').split('_')[3] || '').replace(/^store_/, '').toLowerCase();
  if (!process.env.BLOB_READ_WRITE_TOKEN || !/^[a-z0-9]+$/.test(id)) throw Error('private storage unavailable');
  return 'https://' + id + '.private.blob.vercel-storage.com/';
}
async function fetchWorkbook(slug) {
  if (!has(slug)) return null;
  if (process.env.LW_STORE === 'memory') return (global.__iwWorkbooks || {})[slug] || null;
  const r = await fetch(blobHost() + hashPath(slug) + '?cache=0', {headers:auth(),signal:AbortSignal.timeout(12000)});
  if (r.status === 404) return null;
  if (!r.ok) throw Error('private download unavailable');
  const body=Buffer.from(await r.arrayBuffer());
  if (body.length !== manifest[slug].bytes || hash(body) !== manifest[slug].sha256) throw Error('private download integrity');
  return body;
}
async function putWorkbook(slug, data) {
  if (!has(slug) || data.length !== manifest[slug].bytes || hash(data) !== manifest[slug].sha256) throw Error('workbook hash mismatch');
  if (await fetchWorkbook(slug)) return 'exists';
  const r=await fetch('https://blob.vercel-storage.com/'+hashPath(slug), {method:'PUT',body:data,signal:AbortSignal.timeout(15000),headers:{
    ...auth(),'x-vercel-blob-access':'private','x-add-random-suffix':'0','x-allow-overwrite':'0','x-content-type':'application/pdf'
  }});
  if (!r.ok && !await fetchWorkbook(slug)) throw Error('private upload unsuccessful');
  return 'uploaded';
}
async function paths(prefix) {
  if (!process.env.BLOB_READ_WRITE_TOKEN) throw Error('private storage unavailable');
  const out=[];let cursor='';
  for(let n=0;n<10;n++){
    const u=new URL('https://blob.vercel-storage.com/');
    u.searchParams.set('prefix',prefix);u.searchParams.set('limit','1000');
    if(cursor)u.searchParams.set('cursor',cursor);
    const r=await fetch(u,{headers:auth(),signal:AbortSignal.timeout(10000)});
    if(!r.ok)throw Error('private listing unavailable');
    const page=await r.json();
    if(!Array.isArray(page.blobs))throw Error('invalid private listing');
    for(const item of page.blobs)out.push(item.pathname);
    if(!page.hasMore)return out;
    if(typeof page.cursor!=='string'||!page.cursor||page.cursor===cursor)throw Error('invalid private listing cursor');
    cursor=page.cursor;
  }
  throw Error('private listing limit');
}
let cache;
function reportDates(){
  if(process.env.LW_STORE==='memory')return Promise.resolve(Object.keys(global.__iwreports||{}).filter(L.reportDate).sort().reverse());
  if(cache&&cache.expires>Date.now())return cache.work;
  const work=paths('reports-iw/').then(entries=>[...new Set(entries.flatMap(path=>{
    const d=/^reports-iw\/intelligenz-welt-tagesausgabe-(\d{4}-\d{2}-\d{2})-[A-Za-z0-9_-]+\.pdf$/.exec(path||'')?.[1];
    return L.reportDate(d)&&IW.iwReportPath(d)===path?[d]:[];
  }))].sort().reverse()).catch(e=>{cache=undefined;throw e;});
  cache={expires:Date.now()+120000,work};return work;
}
module.exports={manifest,has,hash,hashPath,fetchWorkbook,putWorkbook,reportDates};
