'use strict';

const crypto = require('node:crypto');
const L = require('../_lw');
const IW = require('../_iw/iwlib');

// Change to true only after both deployed confirmation pages support ?restore=1.
// A runtime LW_DAILY_RESTORE_ENABLED=0 remains an emergency kill switch.
const RELEASE_DEFAULT = true;
const enabled = () => process.env.LW_DAILY_RESTORE_ENABLED === undefined
  ? RELEASE_DEFAULT : process.env.LW_DAILY_RESTORE_ENABLED === '1';

const MAIL_TTL = 20 * 60;
const REQUEST_WINDOW = 10 * 60 * 1000;
const sites = {
  iw: {
    origin: new URL(IW.SITE_IW).origin, name: 'Intelligenz Welt', report: 'Tagesausgabe',
    access: IW.iwStore, challenge: L.storeFor('daily-restore-v1-iw/'),
    downloadPurpose: 'dl-iw', from: IW.IW_FROM, replyTo: null,
  },
  kifb: {
    origin: new URL(L.SITE).origin, name: 'KI Fachblatt', report: 'KI-Tagesbericht',
    access: L.store, challenge: L.storeFor('daily-restore-v1-kifb/'),
    downloadPurpose: 'dl-daily-kifb',
  },
};
const issuePurpose = site => 'daily-restore-mail-v1-' + site;
const recordKey = (site,id) => L.sign('daily-restore-challenge-v1:' + site + ':' + id);
const eligible = (site,r) => {
  if (!r?.confirmedAt || r.unsubscribedAt || r.disabledAt || r.disabled===true) return false;
  if (site === 'iw') return r.source == null || r.source === 'iw';
  // The KIFB daily form historically has no source. Records sourced from the
  // separate Toolkit/Atlas forms must not be used to mint a daily login.
  return (r.source == null || ['kifb','daily','report'].includes(r.source)) &&
    r.textVersion !== L.TK_TEXT_VERSION && r.textVersion !== L.ATLAS_TEXT_VERSION;
};

async function send(site,email,req,requestedDay) {
  if (!enabled()) return;
  const cfg = sites[site];
  const origin = req?.headers?.origin;
  if (!cfg || (origin && origin !== cfg.origin)) return;
  try {
    const id = L.idOf(email), lead = await cfg.access.get(id);
    if (!eligible(site,lead) || L.norm(lead.email) !== email) return;
    const now=Date.now(), key=recordKey(site,id), nonce=crypto.randomBytes(24).toString('hex');
    const d=L.reportDate(requestedDay);
    const proposed={nonce,issuedAt:now,expiresAt:now+MAIL_TTL*1000,usedAt:null,d};
    const existing = await cfg.challenge.getWithEtag(key);
    let reserved=false;
    if (existing === null) {
      // Exact pathname, no overwrite. A racing creator is deliberately suppressed.
      reserved = await cfg.challenge.putIfAbsent(key,proposed);
    } else {
      const claim = await cfg.challenge.mutateCas(key,current=>{
        if (!Number.isFinite(current.issuedAt) || now-current.issuedAt<REQUEST_WINDOW) return false;
        Object.assign(current,proposed);
      });
      reserved=claim.ok;
    }
    if (!reserved) return;
    // Unsubscribe can happen while claiming. Recheck before any transactional mail.
    const reloaded = await cfg.access.get(id);
    if (!eligible(site,reloaded) || L.norm(reloaded.email)!==email) return;
    const token = L.token(issuePurpose(site),id+'_'+nonce,MAIL_TTL);
    const link = cfg.origin+'/tagesbericht-bestaetigt?restore=1'+(d?'&d='+d:'')+'#r='+encodeURIComponent(token);
    await L.sendMail({
      to:email,from:cfg.from,replyTo:cfg.replyTo,
      subject:'Dein Zugangslink: '+cfg.report+' | '+cfg.name,
      text:'Du hast einen Zugangslink für '+cfg.report+' angefordert. Öffne diesen Link und bestätige den Zugang auf der Seite:\n\n'+link+
        '\n\nDer Link gilt 20 Minuten und kann einmal verwendet werden. Deine bestehende Anmeldung bleibt unverändert. Kein neuer Newsletter. Warst du das nicht, ignoriere die E-Mail.\n\nDatenschutz: '+cfg.origin+'/datenschutz\nImpressum: '+cfg.origin+'/impressum',
      // Transactional plaintext: no external images, attachment, or newsletter API.
    });
  } catch {
    // Don't vary the public result by recipient or disclose upstream errors.
    // Keep an ambiguous provider attempt reserved until the ten-minute cooldown.
    console.error('daily restore: request not completed for site '+site);
  }
}

async function redeem(site,req,res) {
  const cfg=sites[site];
  if (L.cors(req,res)) return;
  res.setHeader('referrer-policy','no-referrer');
  res.setHeader('x-content-type-options','nosniff');
  const deny=()=>L.json(res,403,{ok:false});
  if (!enabled() || !cfg || req.headers.origin!==cfg.origin) return deny();
  if (req.method!=='POST') {
    res.setHeader('allow','POST, OPTIONS');
    return L.json(res,405,{ok:false});
  }
  if (!/^application\/json(?:\s*;|$)/i.test(req.headers['content-type'] || '') ||
    Number(req.headers['content-length'] || 0)>512) return deny();
  try {
    const body=await L.readBody(req), token=body?.token;
    if (typeof token!=='string' || !/^[a-zA-Z0-9_-]{20,220}\.[a-zA-Z0-9_-]{43}$/.test(token)) return deny();
    const proof=L.verify(issuePurpose(site),token);
    const match=proof&&/^([a-f0-9]{40})_([a-f0-9]{48})$/.exec(proof);
    if (!match) return deny();
    const [,id,nonce]=match, key=recordKey(site,id);
    if (!eligible(site,await cfg.access.get(id))) return deny();
    const used=await cfg.challenge.mutateCas(key,current=>{
      if (current.usedAt || current.nonce!==nonce || !Number.isFinite(current.expiresAt) || current.expiresAt<=Date.now()) return false;
      current.usedAt=Date.now();
    });
    if (!used.ok || !eligible(site,await cfg.access.get(id))) return deny();
    // Only the KIFB PDF handler recognizes dl-daily-kifb; the legacy token also
    // unlocks other products and is deliberately never issued for this flow.
    return L.json(res,200,{ok:true,k:L.token(cfg.downloadPurpose,id,0),...(used.rec.d ? {d:L.reportDate(used.rec.d)} : {})});
  } catch {
    // Deny rather than promising a session on provider or CAS failure.
    return deny();
  }
}
// Close the narrow race in which a fresh-consent request reads an unconfirmed
// record, another request confirms it, and the first would overwrite that
// established consent. Existing signed-out behavior otherwise stays intact.
async function reserveFreshConsent(store,id,record) {
  const prior=await store.getWithEtag(id);
  if (!prior) return store.putIfAbsent(id,record);
  const updated=await store.mutateCas(id,current=>{
    if (current.confirmedAt && !current.unsubscribedAt) return false;
    // The existing intentional fresh-consent path replaced non-active records.
    for(const key of Object.keys(current)) delete current[key];
    Object.assign(current,record);
  });
  return updated.ok;
}
module.exports={ send,redeem,eligible,reserveFreshConsent };
