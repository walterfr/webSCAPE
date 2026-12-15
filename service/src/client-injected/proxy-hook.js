/**
 * Hook de Runtime do Proxy & Media Sniffer (Injetado nas páginas)
 * - Redireciona fetch/XHR/scripts dinâmicos para o proxy transpilador
 * - Captura streams .m3u8 / .mp4 para o Player Nativo de Hardware da TV LG
 * - Recebe comandos do controle remoto (Scroll, Zoom, D-Pad) via postMessage
 */
(function () {
  'use strict';

  var PROXY_BASE = window.__WEBOS_PROXY_BASE__ || 'http://127.0.0.1:8899';
  var TARGET_URL = window.__WEBOS_PROXY_TARGET__ || window.location.href;
  var PAGE_CFG = (typeof window !== 'undefined' && window.__WEBOS_PAGE_CONFIG__) || {};
  var VIDEO_CFG = PAGE_CFG.video || { enabled: true, maxHeight: 1080, maxFps: 60, h264Only: false };

  function isCloudflarePage() {
    if (PAGE_CFG.isChallenge) return true;
    try {
      var loc = typeof window !== 'undefined' ? window.location : null;
      if (!loc) return false;
      if (/(^|\.)challenges\.cloudflare\.com$/.test(loc.hostname || '')) return true;
      if (String(loc.pathname || '').indexOf('/cdn-cgi/challenge-platform/') === 0) return true;
    } catch (_) {}
    return false;
  }

  // Consistency JS User-Agent (TV Tools): omite navigator.userAgentData e alinha navigator.userAgent com o cabeçalho HTTP
  if (!isCloudflarePage() && PAGE_CFG.ua && typeof Navigator !== 'undefined' && Navigator.prototype) {
    try {
      var dUA = Object.getOwnPropertyDescriptor(Navigator.prototype, 'userAgent');
      var dAV = Object.getOwnPropertyDescriptor(Navigator.prototype, 'appVersion');
      var dUD = Object.getOwnPropertyDescriptor(Navigator.prototype, 'userAgentData');
      if (dUA && dUA.get) {
        Object.defineProperty(Navigator.prototype, 'userAgent', {
          configurable: true,
          enumerable: dUA.enumerable,
          get: function () { return PAGE_CFG.ua; }
        });
      }
      if (dAV && dAV.get) {
        Object.defineProperty(Navigator.prototype, 'appVersion', {
          configurable: true,
          enumerable: dAV.enumerable,
          get: function () { return PAGE_CFG.ua.replace(/^Mozilla\//, ''); }
        });
      }
      if (dUD && dUD.get) {
        Object.defineProperty(Navigator.prototype, 'userAgentData', {
          configurable: true,
          enumerable: dUD.enumerable,
          get: function () { return undefined; }
        });
      }
    } catch (_) {}
  }

  // Controle de resolução, FPS e codecs de vídeo (TV Tools - WebOS-Chromium)
  if (!isCloudflarePage() && VIDEO_CFG.enabled !== false && typeof window !== 'undefined') {
    var AV1_CODEC_RE = /av01|\bav1\b/i;
    var NON_H264_RE = /av01|\bav1\b|vp0?9|vp8|hev1|hvc1|dvh1|dvhe/i;

    var overVideoSize = function (w, h) {
      if ((!w && !h) || !VIDEO_CFG.maxHeight) return false;
      var lim = VIDEO_CFG.maxHeight;
      var shortSide = Math.min(w || h, h || w);
      var longSide = Math.max(w || 0, h || 0);
      return shortSide > lim * 1.05 || longSide > (lim * 16 / 9) * 1.05;
    };
    var overVideoFps = function (f) {
      return !!f && !!VIDEO_CFG.maxFps && f > VIDEO_CFG.maxFps + 0.5;
    };
    var badVideoCodec = function (c) {
      if (!c) return false;
      if (AV1_CODEC_RE.test(c)) return true;
      return !!VIDEO_CFG.h264Only && NON_H264_RE.test(c);
    };
    var isTypeOverLimit = function (t) {
      if (typeof t !== 'string') return false;
      var w = /width=(\d+)/.exec(t);
      var h = /height=(\d+)/.exec(t);
      var f = /framerate=([\d.]+)/.exec(t);
      return badVideoCodec(t) || overVideoSize(w ? +w[1] : 0, h ? +h[1] : 0) || overVideoFps(f ? +f[1] : 0);
    };

    var wrapMediaCheck = function (obj, name, rejectedVal) {
      var orig = obj && obj[name];
      if (typeof orig !== 'function') return;
      obj[name] = function (t) {
        return isTypeOverLimit(t) ? rejectedVal : orig.apply(this, arguments);
      };
    };

    wrapMediaCheck(window.MediaSource, 'isTypeSupported', false);
    wrapMediaCheck(window.ManagedMediaSource, 'isTypeSupported', false);
    if (typeof HTMLMediaElement !== 'undefined' && HTMLMediaElement.prototype) {
      wrapMediaCheck(HTMLMediaElement.prototype, 'canPlayType', '');
    }

    var mc = typeof navigator !== 'undefined' ? navigator.mediaCapabilities : null;
    if (mc && typeof mc.decodingInfo === 'function') {
      var origDecodingInfo = mc.decodingInfo.bind(mc);
      mc.decodingInfo = function (c) {
        var v = c && c.video;
        if (v && (badVideoCodec(v.contentType) || overVideoSize(v.width, v.height) || overVideoFps(v.framerate))) {
          return Promise.resolve({ supported: false, smooth: false, powerEfficient: false, configuration: c });
        }
        var p = origDecodingInfo(c);
        if (v && p && typeof p.then === 'function') {
          p = p.then(function (r) {
            return r && r.supported ? Object.assign({}, r, { smooth: true, powerEfficient: true }) : r;
          });
        }
        return p;
      };
    }
  }

  function getProxyBaseForUrl(targetUrl) {
    var origin = new URL(targetUrl).origin;
    var first = 0x811c9dc5;
    var second = 0x9e3779b9;
    for (var i = 0; i < origin.length; i++) {
      var code = origin.charCodeAt(i);
      first = Math.imul(first ^ code, 0x01000193);
      second = Math.imul(second ^ code, 0x85ebca6b);
    }
    var hash = ('00000000' + (first >>> 0).toString(16)).slice(-8) +
      ('00000000' + (second >>> 0).toString(16)).slice(-8);
    var port = new URL(PROXY_BASE).port;
    return 'http://w' + hash + '.localhost' + (port ? ':' + port : '');
  }

  function isProxyEndpoint(value) {
    try {
      var parsed = new URL(value, window.location.href);
      return parsed.pathname === '/proxy' && parsed.port === new URL(PROXY_BASE).port &&
        (parsed.hostname === new URL(PROXY_BASE).hostname || /^w[0-9a-f]{16}\.localhost$/.test(parsed.hostname));
    } catch (_) {
      return false;
    }
  }

  function isProxyUrl(value) {
    try {
      return isProxyEndpoint(value) && !!new URL(value, window.location.href).searchParams.get('url');
    } catch (_) {
      return false;
    }
  }

  function unwrapProxyUrl(value) {
    if (!value || typeof value !== 'string') return value;
    try {
      if (isProxyUrl(value) || value.indexOf('/proxy?url=') === 0) {
        var parsed = new URL(value, window.location.href);
        return parsed.searchParams.get('url') || value;
      }
    } catch (_) {}
    return value;
  }

  function resolveTargetUrl(inputUrl) {
    if (!inputUrl || typeof inputUrl !== 'string') return inputUrl;
    var trimmed = inputUrl.replace(/&amp;/g, '&').trim();
    if (
      !trimmed ||
      trimmed.indexOf('data:') === 0 ||
      trimmed.indexOf('blob:') === 0 ||
      trimmed.indexOf('javascript:') === 0 ||
      trimmed.indexOf('mailto:') === 0 ||
      trimmed.indexOf('about:') === 0 ||
      trimmed.charAt(0) === '#'
    ) {
      return inputUrl;
    }
    if (isProxyUrl(trimmed) || trimmed.indexOf('/proxy?url=') === 0) {
      return inputUrl;
    }
    if (isProxyEndpoint(trimmed)) return TARGET_URL;
    try {
      // Se o script tentou usar a origem do proxy (127.0.0.1:8899/caminho), corrige para a origem real do site
      if (trimmed.indexOf(window.location.origin) === 0 && trimmed.indexOf('/proxy?') === -1) {
        var relPath = trimmed.slice(window.location.origin.length);
        var targetOrigin = new URL(TARGET_URL).origin;
        return targetOrigin + relPath;
      }
      return new URL(trimmed, TARGET_URL).href;
    } catch (_) {
      return inputUrl;
    }
  }

  function toProxyUrl(inputUrl, typeHint) {
    if (!inputUrl || typeof inputUrl !== 'string') return inputUrl;
    var trimmed = inputUrl.trim();
    if (
      !trimmed ||
      trimmed.indexOf('data:') === 0 ||
      trimmed.indexOf('blob:') === 0 ||
      trimmed.indexOf('javascript:') === 0 ||
      trimmed.indexOf('mailto:') === 0 ||
      trimmed.indexOf('about:') === 0 ||
      trimmed.charAt(0) === '#'
    ) {
      return inputUrl;
    }
    if (isProxyUrl(trimmed) || trimmed.indexOf('/proxy?url=') === 0) {
      return inputUrl;
    }
    var resolved = resolveTargetUrl(trimmed);
    if (!resolved || resolved.indexOf('http') !== 0) return inputUrl;
    checkMediaUrl(resolved);
    var suffix = typeHint ? '&type=' + encodeURIComponent(typeHint) : '';
    return getProxyBaseForUrl(resolved) + '/proxy?url=' + encodeURIComponent(resolved) + suffix;
  }

  function getFormTargetUrl(form) {
    var rawAction = form.getAttribute('action') || form.action || TARGET_URL;
    try {
      var actionUrl = new URL(rawAction, window.location.href);
      var proxyOrigin = new URL(PROXY_BASE).origin;
      if ((actionUrl.origin === proxyOrigin || isProxyEndpoint(actionUrl.href)) && actionUrl.pathname === '/proxy') {
        var targetUrl = actionUrl.searchParams.get('url');
        if (targetUrl) return new URL(targetUrl).href;
        return TARGET_URL;
      }
      return resolveTargetUrl(rawAction);
    } catch (_) {
      return null;
    }
  }

  function serializeForm(form, submitter) {
    var values = [];
    var elements = form.elements || [];
    for (var i = 0; i < elements.length; i++) {
      var element = elements[i];
      var name = element.name;
      var type = String(element.type || '').toLowerCase();
      if (!name || element.disabled) continue;
      if (type === 'submit' || type === 'button' || type === 'reset' || type === 'image' || type === 'file') {
        if (element !== submitter) continue;
      }
      if ((type === 'checkbox' || type === 'radio') && !element.checked) continue;
      if (element.tagName && element.tagName.toLowerCase() === 'select' && element.multiple) {
        for (var j = 0; j < element.options.length; j++) {
          if (element.options[j].selected && !element.options[j].disabled) {
            values.push(encodeURIComponent(name) + '=' + encodeURIComponent(element.options[j].value).replace(/%20/g, '+'));
          }
        }
      } else {
        values.push(encodeURIComponent(name) + '=' + encodeURIComponent(element.value || '').replace(/%20/g, '+'));
      }
    }
    return values.join('&');
  }

  // Notifica a casca da TV quando vídeos HLS (.m3u8) ou MP4 diretos são detectados
  var detectedMedia = Object.create(null);
  function checkMediaUrl(url) {
    if (!url || typeof url !== 'string') return;
    if (/\.(m3u8|mp4|webm)(\?|$)/i.test(url) && !detectedMedia[url]) {
      detectedMedia[url] = true;
      try {
        window.parent.postMessage({
          type: 'WEBOS_BROWSER_MEDIA_DETECTED',
          mediaUrl: url,
          pageTitle: document.title || TARGET_URL
        }, '*');
      } catch (_) {}
    }
  }

  // 1. Hook window.fetch
  if (typeof window.fetch === 'function') {
    var origFetch = window.fetch;
    window.fetch = function (input, init) {
      try {
        if (typeof input === 'string') {
          input = toProxyUrl(input, 'xhr');
        } else if (typeof URL !== 'undefined' && input instanceof URL) {
          input = toProxyUrl(input.href, 'xhr');
        } else if (typeof Request !== 'undefined' && input instanceof Request) {
          input = new Request(toProxyUrl(input.url, 'xhr'), input);
        }
      } catch (_) {}
      return origFetch.call(this, input, init);
    };
  }

  // 2. Hook XMLHttpRequest.prototype.open & responseURL
  if (typeof XMLHttpRequest !== 'undefined' && XMLHttpRequest.prototype) {
    var origOpen = XMLHttpRequest.prototype.open;
    XMLHttpRequest.prototype.open = function (method, url) {
      var args = Array.prototype.slice.call(arguments);
      if (typeof url === 'string') {
        args[1] = toProxyUrl(url, 'xhr');
      }
      return origOpen.apply(this, args);
    };
    try {
      var xhrRespUrlDesc = Object.getOwnPropertyDescriptor(XMLHttpRequest.prototype, 'responseURL');
      if (xhrRespUrlDesc && xhrRespUrlDesc.get) {
        Object.defineProperty(XMLHttpRequest.prototype, 'responseURL', {
          configurable: true,
          enumerable: xhrRespUrlDesc.enumerable,
          get: function () {
            return unwrapProxyUrl(xhrRespUrlDesc.get.call(this));
          }
        });
      }
    } catch (_) {}
  }

  // 3. Hook navigator.sendBeacon (bloqueia telemetria pesada ou roteia)
  if (typeof navigator !== 'undefined' && typeof navigator.sendBeacon === 'function') {
    navigator.sendBeacon = function () { return true; };
  }

  // 4. Hook History.pushState / replaceState para não quebrar em cross-origin dentro do proxy
  if (typeof History !== 'undefined') {
    var origPushState = History.prototype.pushState;
    var origReplaceState = History.prototype.replaceState;
    History.prototype.pushState = function (state, title, url) {
      if (url) {
        var resolved = resolveTargetUrl(String(url));
        window.__WEBOS_PROXY_TARGET__ = resolved;
        TARGET_URL = resolved;
        try {
          window.parent.postMessage({
            type: 'WEBOS_BROWSER_URL_CHANGED',
            url: resolved,
            title: document.title || resolved
          }, '*');
        } catch (_) {}
      }
      try {
        return origPushState.call(this, state, title, url ? toProxyUrl(String(url), 'doc') : url);
      } catch (_) {
        return;
      }
    };
    History.prototype.replaceState = function (state, title, url) {
      if (url) {
        var resolved = resolveTargetUrl(String(url));
        window.__WEBOS_PROXY_TARGET__ = resolved;
        TARGET_URL = resolved;
      }
      try {
        return origReplaceState.call(this, state, title, url ? toProxyUrl(String(url), 'doc') : url);
      } catch (_) {
        return;
      }
    };
  }

  // 5. Hook setAttribute/getAttribute para <script>, <link>, <iframe>, <a>, <video>, <source> dinâmicos
  if (typeof Element !== 'undefined' && Element.prototype) {
    var origSetAttribute = Element.prototype.setAttribute;
    var origGetAttribute = Element.prototype.getAttribute;
    Element.prototype.setAttribute = function (name, value) {
      var attr = String(name).toLowerCase();
      var tag = this.tagName ? this.tagName.toUpperCase() : '';
      if ((attr === 'src' || attr === 'href' || attr === 'action') && typeof value === 'string') {
        if (tag === 'SCRIPT') {
          value = toProxyUrl(value, 'js');
        } else if (tag === 'LINK') {
          var isCssLink = this.rel === 'stylesheet' || /\.css(\?|$)/i.test(value);
          value = toProxyUrl(value, isCssLink ? 'css' : 'raw');
        } else if (tag === 'A' || tag === 'FORM' || tag === 'IFRAME') {
          value = toProxyUrl(value, 'doc');
        } else if (tag === 'VIDEO' || tag === 'SOURCE') {
          checkMediaUrl(resolveTargetUrl(value));
        }
      }
      if (attr === 'integrity' || attr === 'nonce') {
        return; // Ignora SRI pois o código JS/CSS é transpilado para Chrome 68
      }
      return origSetAttribute.call(this, name, value);
    };
    if (typeof origGetAttribute === 'function') {
      Element.prototype.getAttribute = function (name) {
        var val = origGetAttribute.call(this, name);
        var attr = String(name).toLowerCase();
        var tag = this.tagName ? this.tagName.toUpperCase() : '';
        if ((tag === 'SCRIPT' && attr === 'src') || (tag === 'LINK' && attr === 'href')) {
          return unwrapProxyUrl(val);
        }
        return val;
      };
    }
  }

  // Hook propriedade .src de HTMLScriptElement para chunks Webpack/Closure/Vite dinâmicos + leitura da URL real
  if (typeof HTMLScriptElement !== 'undefined' && HTMLScriptElement.prototype) {
    var scriptSrcDesc = Object.getOwnPropertyDescriptor(HTMLScriptElement.prototype, 'src');
    if (scriptSrcDesc && scriptSrcDesc.set && scriptSrcDesc.get) {
      Object.defineProperty(HTMLScriptElement.prototype, 'src', {
        configurable: true,
        enumerable: true,
        get: function () { return unwrapProxyUrl(scriptSrcDesc.get.call(this)); },
        set: function (val) {
          if (typeof this.removeAttribute === 'function') this.removeAttribute('integrity');
          return scriptSrcDesc.set.call(this, val ? toProxyUrl(String(val), 'js') : val);
        }
      });
    }
  }

  // Hook propriedade .href de HTMLLinkElement para manter leitura da URL real pelo app (YouTube/Boq/Closure)
  if (typeof HTMLLinkElement !== 'undefined' && HTMLLinkElement.prototype) {
    var linkHrefDesc = Object.getOwnPropertyDescriptor(HTMLLinkElement.prototype, 'href');
    if (linkHrefDesc && linkHrefDesc.set && linkHrefDesc.get) {
      Object.defineProperty(HTMLLinkElement.prototype, 'href', {
        configurable: true,
        enumerable: true,
        get: function () { return unwrapProxyUrl(linkHrefDesc.get.call(this)); },
        set: function (val) {
          var s = val ? String(val) : '';
          var isCss = this.rel === 'stylesheet' || /\.css(\?|$)/i.test(s);
          return linkHrefDesc.set.call(this, val ? toProxyUrl(s, isCss ? 'css' : 'raw') : val);
        }
      });
    }
  }

  // 6. Intercepta cliques em links <a> e window.open para manter dentro do navegador da TV
  window.open = function (url) {
    if (url) {
      var resolved = resolveTargetUrl(String(url));
      try {
        window.parent.postMessage({
          type: 'WEBOS_BROWSER_OPEN_TAB',
          url: resolved
        }, '*');
      } catch (_) {
        window.location.href = toProxyUrl(resolved, 'doc');
      }
    }
    return window;
  };

  document.addEventListener('click', function (e) {
    var el = e.target;
    while (el && el.tagName !== 'A') {
      el = el.parentElement;
    }
    if (!el || !el.getAttribute) return;
    var rawHref = el.getAttribute('href');
    if (!rawHref || rawHref.charAt(0) === '#' || rawHref.indexOf('javascript:') === 0) return;

    if (isProxyEndpoint(rawHref) && !isProxyUrl(rawHref)) {
      e.preventDefault();
      window.location.href = toProxyUrl(TARGET_URL, 'doc');
      return;
    }

    var resolved = resolveTargetUrl(rawHref);
    if (el.getAttribute('target') === '_blank') {
      e.preventDefault();
      window.parent.postMessage({
        type: 'WEBOS_BROWSER_OPEN_TAB',
        url: resolved
      }, '*');
      return;
    }
    if (rawHref.indexOf(PROXY_BASE) !== 0 && rawHref.indexOf('/proxy?url=') !== 0) {
      e.preventDefault();
      window.location.href = toProxyUrl(resolved, 'doc');
    }
  }, true);

  document.addEventListener('submit', function (e) {
    var form = e.target;
    if (!form || !form.tagName || form.tagName.toLowerCase() !== 'form') return;
    if (String(form.method || 'get').toLowerCase() !== 'get') return;

    var targetUrl = getFormTargetUrl(form);
    if (!targetUrl) return;

    var query = serializeForm(form, e.submitter);
    if (query) {
      targetUrl += (targetUrl.indexOf('?') === -1 ? '?' : '&') + query;
    }

    e.preventDefault();
    window.location.href = toProxyUrl(targetUrl, 'doc');
  }, true);

  // 7. Notifica título e URL carregada + escaneia elementos <video> na página
  function notifyPageReady() {
    try {
      window.parent.postMessage({
        type: 'WEBOS_BROWSER_URL_CHANGED',
        url: TARGET_URL,
        title: document.title || TARGET_URL
      }, '*');
      var videos = document.querySelectorAll('video, video source');
      for (var i = 0; i < videos.length; i++) {
        var vSrc = videos[i].currentSrc || videos[i].src || videos[i].getAttribute('src');
        if (vSrc) checkMediaUrl(resolveTargetUrl(vSrc));
      }
    } catch (_) {}
  }

  window.addEventListener('DOMContentLoaded', notifyPageReady);
  window.addEventListener('load', notifyPageReady);

  // 8. Comandos vindos da UI da TV (Zoom, Scroll por D-Pad, Teclas de Mídia)
  function collectMediaElements(doc, out) {
    try {
      if (!doc || typeof doc.querySelectorAll !== 'function') return out;
      var list = doc.querySelectorAll('video, audio');
      for (var i = 0; i < list.length; i++) out.push(list[i]);
      var frames = doc.querySelectorAll('iframe');
      for (var j = 0; j < frames.length; j++) {
        try {
          if (frames[j].contentDocument) collectMediaElements(frames[j].contentDocument, out);
        } catch (_) {}
      }
    } catch (_) {}
    return out;
  }

  function findMainMedia() {
    if (typeof document === 'undefined') return null;
    var all = collectMediaElements(document, []);
    for (var i = 0; i < all.length; i++) {
      if (!all[i].paused && !all[i].ended) return all[i];
    }
    var best = null;
    var bestArea = 0;
    for (var j = 0; j < all.length; j++) {
      var r = all[j].getBoundingClientRect ? all[j].getBoundingClientRect() : { width: 0, height: 0 };
      var area = (r.width || 0) * (r.height || 0);
      if (area > bestArea) {
        bestArea = area;
        best = all[j];
      }
    }
    return best;
  }

  function handleMediaCommand(action) {
    var m = findMainMedia();
    if (!m) return;
    try {
      if (action === 'toggle') action = m.paused ? 'play' : 'pause';
      if (action === 'play') {
        var p = m.play();
        if (p && typeof p.catch === 'function') p.catch(function () {});
      } else if (action === 'pause') {
        m.pause();
      } else if (action === 'stop') {
        m.pause();
        m.currentTime = 0;
      } else if (action === 'rewind') {
        m.currentTime = Math.max(0, (m.currentTime || 0) - 10);
      } else if (action === 'fastforward') {
        m.currentTime = (m.currentTime || 0) + 10;
      }
    } catch (_) {}
  }

  var currentZoom = 1;
  window.addEventListener('message', function (event) {
    var data = event.data;
    if (!data || typeof data !== 'object') return;
    if (data.type === 'WEBOS_CMD_SCROLL') {
      window.scrollBy({ top: data.deltaY || 0, left: data.deltaX || 0, behavior: 'smooth' });
    } else if (data.type === 'WEBOS_CMD_ZOOM') {
      currentZoom = data.zoom || 1;
      if (document.documentElement) {
        document.documentElement.style.zoom = String(currentZoom);
      }
    } else if (data.type === 'WEBOS_CMD_MEDIA_KEY') {
      handleMediaCommand(data.action);
    }
  });

  // Teclas de mídia nativas do controle LG (Play/Pause/Stop/Rew/FF) — respeita sites que tratam preventDefault (YouTube TV)
  var MEDIA_KEY_MAP = {
    MediaPlay: 'play',
    MediaPause: 'pause',
    Pause: 'pause',
    MediaPlayPause: 'toggle',
    MediaStop: 'stop'
  };
  var MEDIA_CODE_MAP = {
    415: 'play',
    19: 'pause',
    413: 'stop',
    412: 'rewind',
    417: 'fastforward'
  };

  if (typeof window !== 'undefined' && (!window.top || window === window.top || window.parent !== window)) {
    window.addEventListener('keydown', function (e) {
      var act = MEDIA_KEY_MAP[e.key] || MEDIA_CODE_MAP[e.keyCode || e.which];
      if (!act) return;
      setTimeout(function () {
        if (e.defaultPrevented) return;
        handleMediaCommand(act);
      }, 0);
    }, false);
  }

  // 10. Economia de RAM/CPU (Robin & Lite mode): pausa vídeos fora da tela e limita previews mudos a 2 simultâneos
  if (!isCloudflarePage() && typeof IntersectionObserver === 'function' && typeof document !== 'undefined') {
    var activeMutedPreviews = [];
    var observedVideos = typeof WeakSet === 'function' ? new WeakSet() : null;

    var onMutedPlay = function (ev) {
      var vid = ev.target;
      if (!vid || !vid.muted) return;
      var idx = activeMutedPreviews.indexOf(vid);
      if (idx !== -1) activeMutedPreviews.splice(idx, 1);
      activeMutedPreviews.push(vid);
      while (activeMutedPreviews.length > 2) {
        var oldest = activeMutedPreviews.shift();
        try {
          if (oldest && !oldest.paused) oldest.pause();
        } catch (_) {}
      }
    };

    var videoObserver = new IntersectionObserver(function (entries) {
      for (var i = 0; i < entries.length; i++) {
        var entry = entries[i];
        var v = entry.target;
        if (!entry.isIntersecting && !v.paused && (v.muted || PAGE_CFG.liteMode)) {
          try { v.pause(); } catch (_) {}
        }
      }
    }, { threshold: 0.05 });

    var attachVideo = function (v) {
      if (!v || v.tagName !== 'VIDEO') return;
      if (observedVideos) {
        if (observedVideos.has(v)) return;
        observedVideos.add(v);
      }
      if (PAGE_CFG.liteMode && v.muted) {
        v.autoplay = false;
      }
      v.addEventListener('play', onMutedPlay);
      videoObserver.observe(v);
    };

    var scanVideos = function () {
      try {
        if (typeof document.querySelectorAll !== 'function') return;
        var vids = document.querySelectorAll('video');
        for (var i = 0; i < vids.length; i++) attachVideo(vids[i]);
      } catch (_) {}
    };

    if (document.readyState === 'loading') {
      document.addEventListener('DOMContentLoaded', scanVideos);
    } else {
      scanVideos();
    }

    if (typeof MutationObserver === 'function' && document.documentElement) {
      var mo = new MutationObserver(function (mutations) {
        for (var i = 0; i < mutations.length; i++) {
          var added = mutations[i].addedNodes;
          if (!added) continue;
          for (var j = 0; j < added.length; j++) {
            var node = added[j];
            if (!node || node.nodeType !== 1) continue;
            if (node.tagName === 'VIDEO') {
              attachVideo(node);
            } else if (typeof node.querySelectorAll === 'function') {
              var nested = node.querySelectorAll('video');
              for (var k = 0; k < nested.length; k++) attachVideo(nested[k]);
            }
          }
        }
      });
      mo.observe(document.documentElement, { childList: true, subtree: true });
    }
  }

  // 9. Encaminhamento de Teclas do Controle Remoto LG para a Janela Pai
  var okPressTimer = null;
  var longPressFired = false;

  window.addEventListener('keydown', function (e) {
    var code = e.keyCode || e.which;

    // Teclas globais do controle LG
    if (
      code === 461 || code === 27 || // Back / Esc
      code === 403 || code === 404 || code === 405 || code === 406 || // Red, Green, Yellow, Blue
      code === 427 || code === 428 || code === 33 || code === 34 // Channel Up/Down, Page Up/Down
    ) {
      e.preventDefault();
      try {
        window.parent.postMessage({
          type: 'WEBOS_REMOTE_KEY',
          keyCode: code,
          altKey: !!e.altKey
        }, '*');
      } catch (_) {}
      return;
    }

    // Seta para cima no topo da página revela a barra superior (estilo Wren)
    if (code === 38 && (window.pageYOffset || window.scrollY || 0) <= 5) {
      try {
        window.parent.postMessage({ type: 'WEBOS_PAGE_TOP_REACHED' }, '*');
      } catch (_) {}
    }

    // Detecção de segurar botão OK (Long-press OK para menu rápido)
    if (code === 13 && !okPressTimer && !longPressFired) {
      okPressTimer = setTimeout(function () {
        longPressFired = true;
        try {
          window.parent.postMessage({ type: 'WEBOS_LONG_PRESS_OK' }, '*');
        } catch (_) {}
      }, 550);
    }
  }, true);

  window.addEventListener('keyup', function (e) {
    var code = e.keyCode || e.which;
    if (code === 13) {
      if (okPressTimer) {
        clearTimeout(okPressTimer);
        okPressTimer = null;
      }
      if (longPressFired) {
        e.preventDefault();
        e.stopPropagation();
        longPressFired = false;
      }
    }
  }, true);
})();
