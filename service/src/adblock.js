/**
 * Bloqueador leve de Anúncios, Trackers e Mineradores para LG webOS 5.6.2
 * Essencial para evitar crashes de Out-Of-Memory (OOM) no WAM da TV.
 */
'use strict';

var urlModule = require('url');
var URL = global.URL || urlModule.URL;

var BLOCKED_DOMAINS = [
  'doubleclick.net',
  'googlesyndication.com',
  'googleadservices.com',
  'googletagmanager.com',
  'google-analytics.com',
  'adservice.google.com',
  '2mdn.net',
  'adnxs.com',
  'adsrvr.org',
  'advertising.com',
  'amazon-adsystem.com',
  'criteo.com',
  'criteo.net',
  'facebook.net',
  'Hotjar.com'.toLowerCase(),
  'moatads.com',
  'outbrain.com',
  'pubmatic.com',
  'rubiconproject.com',
  'scorecardresearch.com',
  'smartadserver.com',
  'taboola.com',
  'teads.tv',
  'tiktok.com/i18n/pixel',
  'unityads.unity3d.com',
  'yandex.ru/metrika',
  'zedo.com',
  'popads.net',
  'popcash.net',
  'propellerads.com',
  'adsterra.com',
  'exoclick.com',
  'juicyads.com',
  'trafficjunky.net',
  'clarity.ms',
  'mouseflow.com',
  'fullstory.com',
  'newrelic.com',
  'nr-data.net',
  'bugsnag.com',
  'sentry.io',
  'quantserve.com',
  'mgid.com',
  'revcontent.com',
  'sharethrough.com',
  'openx.net',
  'casalemedia.com',
  'indexww.com',
  '33across.com',
  'bidswitch.net',
  'mediavine.com',
  'adthrive.com',
  'raptive.com',
  'chartbeat.com',
  'segment.io',
  'mixpanel.com',
  'amplitude.com',
  'optimizely.com',
  'branch.io',
  'appsflyer.com',
  'onesignal.com',
  'smartlook.com',
  'adsystem.com',
  'adroll.com',
  'adform.net',
  'yieldmo.com',
  'spotxchange.com'
];

var BLOCKED_PATH_PATTERNS = [
  /\/ads\/|\/adserver|\/adframe|\/adview|\/pagead\//i,
  /\/popunder|\/popup\.js|\/prebid/i,
  /\/analytics\.js|\/gtag\/js|\/fbevents\.js/i
];

var COSMETIC_CSS = 'ins.adsbygoogle,.adsbygoogle,[id^="google_ads_iframe"],[id^="div-gpt-ad"],.ad-banner,.ad-slot,.ad-container,.ad-wrapper,.taboola-widget,#taboola-below-article-thumbnails,.OUTBRAIN,.outbrain-widget,.mgbox,[data-ad-slot],[data-testid="ad"],.sponsored-content,.native-ad{display:none!important;visibility:hidden!important;height:0!important;min-height:0!important;overflow:hidden!important;}';

var enabled = true;
var totalBlocked = 0;
var whitelistedHosts = Object.create(null);

function normalizeHost(host) {
  if (!host || typeof host !== 'string') return '';
  return host.trim().toLowerCase().replace(/^www\./, '');
}

function isYouTubeHost(host) {
  return /^(?:[a-z0-9-]+\.)?(?:youtube\.com|youtu\.be|youtube-nocookie\.com)$/i.test(host || '');
}

function setSiteAllowed(host, allowed) {
  var h = normalizeHost(host);
  if (!h) return false;
  if (allowed) {
    whitelistedHosts[h] = true;
  } else {
    delete whitelistedHosts[h];
  }
  return !!whitelistedHosts[h];
}

function isSiteAllowed(host) {
  var raw = String(host || '').trim().toLowerCase();
  var h = normalizeHost(raw);
  if (!h) return false;
  if (isYouTubeHost(raw) || isYouTubeHost(h)) return true;
  if (whitelistedHosts[h]) return true;
  var keys = Object.keys(whitelistedHosts);
  for (var i = 0; i < keys.length; i++) {
    if (h.endsWith('.' + keys[i])) return true;
  }
  return false;
}

function getWhitelistedHosts() {
  return Object.keys(whitelistedHosts);
}

function setWhitelistedHosts(list) {
  whitelistedHosts = Object.create(null);
  if (!Array.isArray(list)) return;
  for (var i = 0; i < list.length; i++) {
    var h = normalizeHost(list[i]);
    if (h) whitelistedHosts[h] = true;
  }
}

function shouldBlock(rawUrl, pageHost) {
  if (!enabled || !rawUrl) return false;
  if (pageHost && isSiteAllowed(pageHost)) return false;
  try {
    var parsed = new URL(rawUrl);
    var host = parsed.hostname.toLowerCase();
    if (isYouTubeHost(host)) return false;

    for (var i = 0; i < BLOCKED_DOMAINS.length; i++) {
      var d = BLOCKED_DOMAINS[i];
      if (host === d || host.endsWith('.' + d)) {
        totalBlocked++;
        return true;
      }
    }

    var fullPath = parsed.pathname + parsed.search;
    for (var j = 0; j < BLOCKED_PATH_PATTERNS.length; j++) {
      if (BLOCKED_PATH_PATTERNS[j].test(fullPath)) {
        totalBlocked++;
        return true;
      }
    }
  } catch (_) {}
  return false;
}

function getCosmeticCSS(pageHost) {
  if (!enabled || (pageHost && isSiteAllowed(pageHost))) return '';
  return COSMETIC_CSS;
}

function setEnabled(state) {
  enabled = !!state;
  return enabled;
}

function getStats() {
  return {
    enabled: enabled,
    totalBlocked: totalBlocked,
    whitelistedHosts: getWhitelistedHosts()
  };
}

module.exports = {
  shouldBlock: shouldBlock,
  setEnabled: setEnabled,
  getStats: getStats,
  setSiteAllowed: setSiteAllowed,
  isSiteAllowed: isSiteAllowed,
  getWhitelistedHosts: getWhitelistedHosts,
  setWhitelistedHosts: setWhitelistedHosts,
  getCosmeticCSS: getCosmeticCSS,
  normalizeHost: normalizeHost
};
