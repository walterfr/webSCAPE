/**
 * Filtro de qualidade e codec para playlists HLS (.m3u8) e manifestos DASH (.mpd)
 * Inspirado no TV Tools (WebOS-Chromium): limita resolução, FPS e rejeita codecs sem suporte no webOS 5.6.2 (AV1).
 * Mantém compatibilidade total com Node.js 8.12.0.
 */
'use strict';

var DEFAULT_CONFIG = {
  enabled: true,
  maxHeight: 1080,
  maxFps: 60,
  h264Only: false
};

var AV1_RE = /av01|\bav1\b/i;
var NON_H264_RE = /av01|\bav1\b|vp0?9|vp8|hev1|hvc1|dvh1|dvhe/i;

function normalizeConfig(opts) {
  var o = opts || {};
  return {
    enabled: o.enabled !== false,
    maxHeight: typeof o.maxHeight === 'number' && o.maxHeight > 0 ? o.maxHeight : DEFAULT_CONFIG.maxHeight,
    maxFps: typeof o.maxFps === 'number' && o.maxFps > 0 ? o.maxFps : DEFAULT_CONFIG.maxFps,
    h264Only: !!o.h264Only
  };
}

function overSize(w, h, maxHeight) {
  if ((!w && !h) || !maxHeight) return false;
  var shortSide = Math.min(w || h, h || w);
  var longSide = Math.max(w || 0, h || 0);
  return shortSide > maxHeight * 1.05 || longSide > (maxHeight * 16 / 9) * 1.05;
}

function overFps(fps, maxFps) {
  return !!fps && !!maxFps && fps > maxFps + 0.5;
}

function badCodec(codecs, h264Only) {
  if (!codecs) return false;
  if (AV1_RE.test(codecs)) return true;
  return !!h264Only && NON_H264_RE.test(codecs);
}

function keepSet(items, isOver, sizeOf) {
  var keep = [];
  for (var i = 0; i < items.length; i++) {
    if (!isOver(items[i])) keep.push(items[i]);
  }
  if (keep.length > 0) return keep;
  if (!items.length) return items;
  var sorted = items.slice().sort(function (a, b) {
    return sizeOf(a) - sizeOf(b);
  });
  return [sorted[0]];
}

function isManifest(url, contentType) {
  return /\.(m3u8|mpd)(\?|#|$)/i.test(url || '') || /mpegurl|dash\+xml/i.test(contentType || '');
}

function attr(line, name) {
  var rx = new RegExp('[,:]' + name + '=("[^"]*"|[^,]*)', 'i');
  var m = rx.exec(line);
  return m ? m[1].replace(/^"|"$/g, '') : '';
}

function filterHlsManifest(text, opts) {
  var cfg = normalizeConfig(opts);
  if (!cfg.enabled || typeof text !== 'string') return text;

  var lines = text.split(/\r?\n/);
  var variants = [];

  for (var i = 0; i < lines.length; i++) {
    var l = lines[i];
    if (l.indexOf('#EXT-X-STREAM-INF:') === 0 || l.indexOf('#EXT-X-I-FRAME-STREAM-INF:') === 0) {
      var res = /^(\d+)x(\d+)$/.exec(attr(l, 'RESOLUTION'));
      var v = {
        tag: i,
        uri: -1,
        iframe: l.indexOf('#EXT-X-I-FRAME') === 0,
        w: res ? Number(res[1]) : 0,
        h: res ? Number(res[2]) : 0,
        fps: parseFloat(attr(l, 'FRAME-RATE')) || 0,
        codecs: attr(l, 'CODECS')
      };
      if (!v.iframe) {
        for (var j = i + 1; j < lines.length; j++) {
          if (lines[j] && lines[j].charAt(0) !== '#') {
            v.uri = j;
            break;
          }
        }
      }
      variants.push(v);
    }
  }

  if (!variants.length) return text;

  var isOver = function (v) {
    return overSize(v.w, v.h, cfg.maxHeight) || overFps(v.fps, cfg.maxFps) || badCodec(v.codecs, cfg.h264Only);
  };
  var sizeOf = function (v) {
    return (v.w || 0) * (v.h || 0);
  };

  var drop = Object.create(null);
  [false, true].forEach(function (isIframe) {
    var group = [];
    for (var k = 0; k < variants.length; k++) {
      if (variants[k].iframe === isIframe) group.push(variants[k]);
    }
    if (!group.length) return;
    var keep = keepSet(group, isOver, sizeOf);
    for (var m = 0; m < group.length; m++) {
      if (keep.indexOf(group[m]) === -1) {
        drop[group[m].tag] = true;
        if (group[m].uri >= 0) drop[group[m].uri] = true;
      }
    }
  });

  if (!Object.keys(drop).length) return text;
  var out = [];
  for (var n = 0; n < lines.length; n++) {
    if (!drop[n]) out.push(lines[n]);
  }
  return out.join('\n');
}

function xmlAttr(attrText, name) {
  if (!attrText) return '';
  var rx = new RegExp('\\b' + name + '\\s*=\\s*(?:"([^"]*)"|\'([^\']*)\')', 'i');
  var m = rx.exec(attrText);
  return m ? (m[1] !== undefined ? m[1] : m[2]) : '';
}

function parseNumAttr(attrText, name) {
  var v = xmlAttr(attrText, name);
  if (!v) return 0;
  var parts = v.split('/');
  if (parts.length === 2) {
    var den = Number(parts[1]) || 1;
    return Number(parts[0]) / den;
  }
  return Number(v) || 0;
}

function filterDashManifest(text, opts) {
  var cfg = normalizeConfig(opts);
  if (!cfg.enabled || typeof text !== 'string') return text;

  var changed = false;
  var out = text.replace(/<AdaptationSet\b([^>]*)>([\s\S]*?)<\/AdaptationSet>/gi, function (fullSet, setAttrs, inner) {
    var setType = (xmlAttr(setAttrs, 'contentType') || xmlAttr(setAttrs, 'mimeType')).toLowerCase();
    var repRegex = /<Representation\b([^>]*)(?:\/>|>[\s\S]*?<\/Representation>)/gi;
    var reps = [];
    var m;

    while ((m = repRegex.exec(inner)) !== null) {
      var repFull = m[0];
      var repAttrs = m[1];
      reps.push({
        full: repFull,
        start: m.index,
        end: m.index + repFull.length,
        mime: xmlAttr(repAttrs, 'mimeType').toLowerCase(),
        w: parseNumAttr(repAttrs, 'width') || parseNumAttr(setAttrs, 'width'),
        h: parseNumAttr(repAttrs, 'height') || parseNumAttr(setAttrs, 'height'),
        fps: parseNumAttr(repAttrs, 'frameRate') || parseNumAttr(setAttrs, 'frameRate'),
        codecs: xmlAttr(repAttrs, 'codecs') || xmlAttr(setAttrs, 'codecs')
      });
    }

    if (!reps.length) return fullSet;

    var isVideo = /video/i.test(setType);
    if (!isVideo) {
      for (var i = 0; i < reps.length; i++) {
        if (/video/i.test(reps[i].mime) || reps[i].h > 0) {
          isVideo = true;
          break;
        }
      }
    }
    if (!isVideo) return fullSet;

    var isOver = function (it) {
      return overSize(it.w, it.h, cfg.maxHeight) || overFps(it.fps, cfg.maxFps) || badCodec(it.codecs, cfg.h264Only);
    };
    var sizeOf = function (it) {
      return (it.w || 0) * (it.h || 0);
    };

    var keep = keepSet(reps, isOver, sizeOf);
    if (keep.length === reps.length) return fullSet;

    changed = true;
    var rebuilt = '';
    var cursor = 0;
    for (var j = 0; j < reps.length; j++) {
      rebuilt += inner.slice(cursor, reps[j].start);
      if (keep.indexOf(reps[j]) !== -1) {
        rebuilt += reps[j].full;
      }
      cursor = reps[j].end;
    }
    rebuilt += inner.slice(cursor);
    return '<AdaptationSet' + setAttrs + '>' + rebuilt + '</AdaptationSet>';
  });

  return changed ? out : text;
}

function filterManifest(text, opts) {
  if (!opts || opts.enabled === false || typeof text !== 'string') return text;
  try {
    if (/^\s*#EXTM3U/.test(text) && text.indexOf('#EXT-X-STREAM-INF') !== -1) {
      return filterHlsManifest(text, opts);
    }
    if (text.indexOf('<MPD') !== -1) {
      return filterDashManifest(text, opts);
    }
  } catch (_) {}
  return text;
}

module.exports = {
  isManifest: isManifest,
  filterHlsManifest: filterHlsManifest,
  filterDashManifest: filterDashManifest,
  filterManifest: filterManifest,
  overSize: overSize,
  overFps: overFps,
  badCodec: badCodec
};
