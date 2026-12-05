'use strict';

// Match exact origins, not domain prefixes. Only configured legacy origins are
// equivalent to the canonical site; paths and queries are otherwise untouched.
function ownSiteUrl(cfg, value) {
  if (typeof value !== 'string' || !value) return null;
  try {
    const url = new URL(value);
    if (url.username || url.password) return null;
    if (url.origin === cfg.site) return value;
    if (!(cfg.legacySiteOrigins || []).includes(url.origin)) return null;
    const canonical = new URL(cfg.site);
    url.protocol = canonical.protocol;
    url.host = canonical.host;
    return url.href;
  } catch {
    return null;
  }
}
module.exports = { ownSiteUrl };
