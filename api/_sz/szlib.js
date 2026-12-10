'use strict';
// Schulzukunft-Newsletter: eigene Einwilligungs-Records (Prefix optin-sz/).
// Newsletter in Vorbereitung: Anmeldung per Double-Opt-In, noch kein Versand;
// der Weekly-Dispatch (newsletter/) kennt 'sz' nicht und wird nicht angetastet.
const L = require('../_lw');
const SITE_SZ = process.env.SZ_SITE_URL || 'https://schulzukunft.wasmer.app';
const SZ_TEXT_VERSION = 'sz-2026-12-10-v1'; // Einwilligungstext Schulzukunft-Newsletter (10.12.2026)
const SZ_FROM = process.env.SZ_MAIL_FROM || 'Schulzukunft <schulzukunft@hob.philipp-paulik.de>'; // gleiche verifizierte Versanddomain wie KIFB/FA; leer per Env = fail-closed
const szStore = L.storeFor('optin-sz/');
module.exports = { SITE_SZ, SZ_TEXT_VERSION, SZ_FROM, szStore };
