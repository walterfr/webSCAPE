/**
 * Suite de Verificação End-to-End do Navegador Moderno webOS 5.6.2
 * Testa:
 * 1. Transpilador JS (?. / ?? / ??= / ||= / #private / class fields / 1_000_000)
 * 2. Transformador CSS (inset / clamp / :where / url rewrite)
 * 3. HTML Rewriter + AdBlock (remoção de CSP/integrity, bloqueio de ads, injeção de polyfills)
 * 4. Proxy Reverso HTTP E2E (remoção de X-Frame-Options/CSP e transpilação em tempo real)
 */
'use strict';

var assert = require('assert');
var http = require('http');
var vm = require('vm');
var fs = require('fs');
var path = require('path');

var transpiler = require('../service/src/transpiler');
var htmlRewriter = require('../service/src/html-rewriter');
var adblock = require('../service/src/adblock');
var proxyModule = require('../service/src/proxy');
var originMap = require('../service/src/origin-map');
var mediaFilter = require('../service/src/media-filter');

async function runTests() {
  console.log('--- [1/11] Testando Polyfills Chromium 68 ---');
  var polyfillCode = fs.readFileSync(
    path.join(__dirname, '../service/src/client-injected/polyfills-chrome68.js'),
    'utf8'
  );
  var sandbox = {
    Object: Object,
    Array: Array,
    String: String,
    Promise: Promise,
    Map: Map,
    Set: Set,
    Date: Date,
    RegExp: RegExp,
    Error: Error,
    TypeError: TypeError,
    RangeError: RangeError,
    Math: Math,
    Number: Number,
    Symbol: Symbol,
    JSON: JSON,
    setTimeout: setTimeout
  };
  vm.createContext(sandbox);
  vm.runInContext(polyfillCode, sandbox);
  var polyRes = vm.runInContext(
    'JSON.stringify({' +
      'flat: [1, [2, [3]]].flat(2),' +
      'at: [10, 20, 30].at(-1),' +
      'hasOwn: Object.hasOwn({ a: 1 }, "a"),' +
      'fromEntries: Object.fromEntries([["k", "v"]]),' +
      'replaceAll: "a-b-a".replaceAll("a", "z"),' +
      'toSorted: [3, 1, 2].toSorted(),' +
      'hasStyleSheet: typeof CSSStyleSheet === "function",' +
      'hasResizeObserver: typeof ResizeObserver === "function"' +
    '})',
    sandbox
  );
  var parsedPoly = JSON.parse(polyRes);
  assert.deepStrictEqual(parsedPoly.flat, [1, 2, 3]);
  assert.strictEqual(parsedPoly.at, 30);
  assert.strictEqual(parsedPoly.hasOwn, true);
  assert.strictEqual(parsedPoly.fromEntries.k, 'v');
  assert.strictEqual(parsedPoly.replaceAll, 'z-b-z');
  assert.deepStrictEqual(parsedPoly.toSorted, [1, 2, 3]);
  assert.strictEqual(parsedPoly.hasStyleSheet, true);
  assert.strictEqual(parsedPoly.hasResizeObserver, true);
  console.log('   OK: Polyfills Chrome 68 validados.');

  console.log('--- [2/11] Testando Transpilador JS (ES2024 -> Chrome 68) ---');
  var modernJS = [
    'class Counter {',
    '  base = 1_000;',
    '  #secret = 42;',
    '  compute(input) {',
    '    let x = input?.nested?.value ?? 10;',
    '    x ??= 5;',
    '    x ||= 20;',
    '    const hasPriv = #secret in this;',
    '    return hasPriv ? (this.base + this.#secret + x) : 0;',
    '  }',
    '}',
    'globalResult = new Counter().compute({ nested: {} });'
  ].join('\n');

  var transpiled = transpiler.transpileJS(modernJS, 'https://example.com/app.js');
  assert.strictEqual(transpiled.indexOf('?.'), -1, 'Não deve restar optional chaining ?.');
  assert.strictEqual(transpiled.indexOf('??'), -1, 'Não deve restar nullish coalescing ??');
  assert.strictEqual(transpiled.indexOf('#secret'), -1, 'Não deve restar private field #secret');

  var execCtx = { globalResult: 0 };
  vm.createContext(execCtx);
  vm.runInContext(transpiled, execCtx);
  assert.strictEqual(execCtx.globalResult, 1052, 'Resultado da execução do código transpilado deve ser 1052');
  console.log('   OK: Sintaxe ES2024 transpilada e executada com sucesso (resultado = ' + execCtx.globalResult + ').');

  console.log('--- [3/11] Testando Transformador CSS (inset / clamp / :where) ---');
  var modernCSS = '.modal { position: fixed; inset: 10px 20px; font-size: clamp(14px, 18px, 24px); background: url("/bg.png"); } :where(.btn) { color: red; }';
  var fixedCSS = transpiler.transpileCSS(modernCSS, 'https://site.com/css/main.css', 'http://127.0.0.1:8899');
  assert(fixedCSS.indexOf('top:10px;right:20px;bottom:10px;left:20px') !== -1, 'inset deve virar top/right/bottom/left');
  assert(fixedCSS.indexOf('font-size: 18px') !== -1, 'clamp deve usar valor preferido');
  assert(fixedCSS.indexOf(':where') === -1, ':where deve ser simplificado');
  assert(fixedCSS.indexOf(originMap.getProxyBaseForUrl('https://site.com/bg.png', 'http://127.0.0.1:8899') + '/proxy?url=') !== -1, 'url() relativo deve apontar para o proxy');
  console.log('   OK: CSS moderno convertido para Chrome 68.');

  console.log('--- [4/11] Testando HTML Rewriter & AdBlock ---');
  var sampleHTML = [
    '<!DOCTYPE html><html><head>',
    '<meta http-equiv="Content-Security-Policy" content="default-src \'self\'">',
    '<script src="https://pagead2.googlesyndication.com/pagead/js/adsbygoogle.js"></script>',
    '<script src="https://example.com/api?k&#x3D;1&amp;v&#x3D;2"></script>',
    '<script src="/static/chunk.js" integrity="sha384-abc"></script>',
    '<script>const a = window?.foo ?? "bar";</script>',
    '<img src="/img/art.jpg" srcset="/img/art.jpg 1x, /img/art-2x.jpg 2x" loading="lazy">',
    '</head><body><h1>Teste</h1></body></html>'
  ].join('\n');

  var rewritten = htmlRewriter.rewriteHTML(sampleHTML, 'https://portal.com/noticias', 'http://127.0.0.1:8899');
  assert(rewritten.indexOf('Content-Security-Policy') === -1, 'Meta CSP deve ser removida');
  assert(rewritten.indexOf('blocked ad script') !== -1, 'Script do Google Ads deve ser bloqueado');
  assert(rewritten.indexOf('integrity=') === -1, 'Atributo integrity deve ser removido');
  assert(rewritten.indexOf('/client/polyfills-chrome68.js') !== -1, 'Polyfills devem ser injetados');
  assert(rewritten.indexOf('_nullishCoalesce') !== -1, 'Script inline deve ser transpilado');
  assert(rewritten.indexOf('srcset="') !== -1 && rewritten.indexOf('art-2x.jpg') !== -1, 'srcset deve ser reescrito para o proxy');
  assert(rewritten.indexOf('loading="lazy"') === -1 && rewritten.indexOf('loading="eager"') !== -1, 'loading=lazy deve virar eager');
  assert(rewritten.indexOf(encodeURIComponent('https://example.com/api?k=1&v=2')) !== -1, 'Entidades hex HTML (&#x3D;) devem ser decodificadas na URL');
  console.log('   OK: HTML Rewriter e AdBlock funcionando.');

  console.log('--- [5/11] Testando envio de formulários pelo proxy ---');
  var submitListener;
  var proxiedLocation = {
    href: 'http://127.0.0.1:8899/proxy?url=' +
      encodeURIComponent('https://www.youtube.com/results') + '&type=doc',
    origin: 'http://127.0.0.1:8899'
  };
  var hookWindow = {
    __WEBOS_PROXY_BASE__: 'http://127.0.0.1:8899',
    __WEBOS_PROXY_TARGET__: 'https://www.youtube.com',
    location: proxiedLocation,
    parent: { postMessage: function () {} },
    addEventListener: function () {}
  };
  var hookDocument = {
    title: 'YouTube',
    addEventListener: function (name, listener) {
      if (name === 'submit') submitListener = listener;
    },
    querySelectorAll: function () { return []; }
  };
  function MockElement() { this._attrs = {}; }
  MockElement.prototype.setAttribute = function (k, v) { this._attrs[k] = v; };
  MockElement.prototype.getAttribute = function (k) { return this._attrs[k] !== undefined ? this._attrs[k] : null; };
  MockElement.prototype.removeAttribute = function (k) { delete this._attrs[k]; };

  function MockScript() { MockElement.call(this); this.tagName = 'SCRIPT'; }
  MockScript.prototype = Object.create(MockElement.prototype);
  Object.defineProperty(MockScript.prototype, 'src', {
    configurable: true, enumerable: true,
    get: function () { return this._attrs.src || ''; },
    set: function (v) { this._attrs.src = v; }
  });

  function MockLink() { MockElement.call(this); this.tagName = 'LINK'; this.rel = 'stylesheet'; }
  MockLink.prototype = Object.create(MockElement.prototype);
  Object.defineProperty(MockLink.prototype, 'href', {
    configurable: true, enumerable: true,
    get: function () { return this._attrs.href || ''; },
    set: function (v) { this._attrs.href = v; }
  });

  var hookSandbox = {
    window: hookWindow,
    document: hookDocument,
    URL: URL,
    Element: MockElement,
    HTMLScriptElement: MockScript,
    HTMLLinkElement: MockLink
  };
  vm.createContext(hookSandbox);
  vm.runInContext(
    fs.readFileSync(path.join(__dirname, '../service/src/client-injected/proxy-hook.js'), 'utf8'),
    hookSandbox
  );

  var mockScriptEl = new MockScript();
  var ytKabukiUrl = 'https://www.youtube.com/s/_/kabuki/_/js/k=test/m=base';
  mockScriptEl.src = ytKabukiUrl;
  assert(mockScriptEl._attrs.src.indexOf('/proxy?url=') !== -1 && mockScriptEl._attrs.src.indexOf('&type=js') !== -1,
    'script.src interno deve apontar para o proxy');
  assert.strictEqual(mockScriptEl.src, ytKabukiUrl, 'Leitura de script.src deve devolver URL real para loader do YouTube');
  assert.strictEqual(mockScriptEl.getAttribute('src'), ytKabukiUrl, 'getAttribute("src") deve devolver URL real para loader do YouTube');

  var mockLinkEl = new MockLink();
  var ytCssUrl = 'https://www.youtube.com/s/_/kabuki/_/ss/k=test/style.css';
  mockLinkEl.href = ytCssUrl;
  assert(mockLinkEl._attrs.href.indexOf('/proxy?url=') !== -1 && mockLinkEl._attrs.href.indexOf('&type=css') !== -1,
    'link.href interno deve apontar para o proxy');
  assert.strictEqual(mockLinkEl.href, ytCssUrl, 'Leitura de link.href deve devolver URL real');
  assert.strictEqual(mockLinkEl.getAttribute('href'), ytCssUrl, 'getAttribute("href") deve devolver URL real');

  var form = {
    tagName: 'FORM',
    method: 'get',
    action: proxiedLocation.href,
    getAttribute: function () { return this.action; },
    elements: [
      { name: 'search_query', type: 'text', value: 'webOS TV & navegador' },
      { name: 'sp', type: 'hidden', value: 'EgIQAQ==' },
      { name: 'ignored', type: 'checkbox', value: '1', checked: false }
    ]
  };
  var submitPrevented = false;
  submitListener({
    target: form,
    preventDefault: function () { submitPrevented = true; }
  });

  assert.strictEqual(submitPrevented, true, 'Busca GET deve ser interceptada antes de substituir os parâmetros do proxy');
  var searchProxyUrl = new URL(proxiedLocation.href);
  var searchTarget = new URL(searchProxyUrl.searchParams.get('url'));
  assert.strictEqual(searchTarget.origin, 'https://www.youtube.com');
  assert.strictEqual(searchTarget.pathname, '/results');
  assert.strictEqual(searchTarget.searchParams.get('search_query'), 'webOS TV & navegador');
  assert.strictEqual(searchTarget.searchParams.get('sp'), 'EgIQAQ==');
  console.log('   OK: Campos da busca foram acrescentados à URL original do YouTube dentro do proxy.');

  console.log('--- [6/11] Testando Servidor Proxy Reverso E2E ---');
  await new Promise(function (resolve, reject) {
    // Servidor mock simulando um site moderno com X-Frame-Options: DENY
    var upstream = http.createServer(function (req, res) {
      if (req.url === '/headers') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        return res.end(JSON.stringify({
          origin: req.headers.origin || '',
          referer: req.headers.referer || ''
        }));
      }
      res.writeHead(200, {
        'Content-Type': 'text/html; charset=utf-8',
        'X-Frame-Options': 'DENY',
        'Content-Security-Policy': "frame-ancestors 'none'"
      });
      res.end('<html><head></head><body><script>const status = { ok: true }?.ok ?? false;</script></body></html>');
    });

    upstream.listen(0, '127.0.0.1', function () {
      var upPort = upstream.address().port;
      var proxyInst = proxyModule.createProxyServer(18899, '127.0.0.1', { allowLocalTargets: true });
      proxyInst.start(function (err) {
        if (err) return reject(err);

        var target = 'http://127.0.0.1:' + upPort + '/index.html';
        var docProxyBase = originMap.getProxyBaseForUrl(target, 'http://127.0.0.1:18899');
        var docHost = new (require('url').URL)(docProxyBase).host;
        http.get('http://127.0.0.1:18899/proxy?url=' + encodeURIComponent(target) + '&type=doc', { headers: { Host: docHost } }, function (res) {
          assert.strictEqual(res.headers['x-frame-options'], undefined, 'X-Frame-Options deve ser removido pelo proxy');
          assert.strictEqual(res.headers['content-security-policy'], undefined, 'CSP deve ser removido pelo proxy');

          var body = '';
          res.on('data', function (c) { body += c; });
          res.on('end', function () {
            assert(body.indexOf('_optionalChain') !== -1, 'HTML retornado pelo proxy deve ter JS transpilado');
            var sourcePage = 'https://m.youtube.com/watch?v=abc';
            var browserReferer = 'http://127.0.0.1:18899/proxy?url=' +
              encodeURIComponent(sourcePage) + '&type=doc';
            var apiTarget = 'http://127.0.0.1:' + upPort + '/headers';
            var apiProxyBase = originMap.getProxyBaseForUrl(apiTarget, 'http://127.0.0.1:18899');
            var apiHost = new (require('url').URL)(apiProxyBase).host;
            var headersUrl = 'http://127.0.0.1:18899/proxy?url=' +
              encodeURIComponent(apiTarget) + '&type=xhr';

            console.log('--- [7/11] Testando cabeçalhos de origem no Proxy ---');
            http.get(headersUrl, {
              headers: {
                Host: apiHost,
                Origin: 'http://127.0.0.1:18899',
                Referer: browserReferer
              }
            }, function (headersRes) {
              var headersBody = '';
              headersRes.on('data', function (c) { headersBody += c; });
              headersRes.on('end', function () {
                try {
                  var forwarded = JSON.parse(headersBody);
                  assert.strictEqual(forwarded.origin, 'https://m.youtube.com',
                    'Origin encaminhado deve usar a origem real da página');
                  assert.strictEqual(forwarded.referer, sourcePage,
                    'Referer encaminhado deve usar a URL real da página');
                  proxyInst.server.close();
                  upstream.close();
                  console.log('   OK: Proxy removeu bloqueios, transpilou HTML e preservou Origin/Referer reais.');

                  console.log('--- [8/11] Testando Certificados CA Mozilla e mediaExtension no appinfo.json ---');
                  var caFile = path.join(__dirname, '../service/certs/cacert.pem');
                  assert(fs.existsSync(caFile), 'Arquivo cacert.pem deve existir');
                  assert(fs.statSync(caFile).size > 100000, 'cacert.pem deve ter o bundle completo Mozilla (>100KB)');

                  var appinfo = JSON.parse(fs.readFileSync(path.join(__dirname, '../app/appinfo.json'), 'utf8'));
                  assert(appinfo.trustExternal === true, 'trustExternal deve estar ativo');
                  assert(appinfo.mediaExtension && appinfo.mediaExtension.mse, 'mediaExtension.mse deve estar configurado');
                  assert(appinfo.mediaExtension.mse.maxVideoSourceBuffer === 150, 'maxVideoSourceBuffer deve ser 150MB');
                  console.log('   OK: Bundle CA e otimizações de buffer de mídia validadas.');

                  resolve();
                } catch (err) {
                  proxyInst.server.close();
                  upstream.close();
                  reject(err);
                }
              });
            }).on('error', function (err) {
              proxyInst.server.close();
              upstream.close();
              reject(err);
            });
          });
        }).on('error', reject);
      });
    });
  });

  console.log('--- [9/11] Testando Media Filter (HLS .m3u8 & DASH .mpd) ---');
  var sampleHls = [
    '#EXTM3U',
    '#EXT-X-STREAM-INF:BANDWIDTH=8000000,RESOLUTION=3840x2160,FRAME-RATE=60,CODECS="avc1.640033,mp4a.40.2"',
    '4k.m3u8',
    '#EXT-X-STREAM-INF:BANDWIDTH=3000000,RESOLUTION=1920x1080,FRAME-RATE=30,CODECS="av01.0.08M.08,mp4a.40.2"',
    '1080p_av1.m3u8',
    '#EXT-X-STREAM-INF:BANDWIDTH=2500000,RESOLUTION=1920x1080,FRAME-RATE=30,CODECS="avc1.640028,mp4a.40.2"',
    '1080p_h264.m3u8',
    '#EXT-X-STREAM-INF:BANDWIDTH=1500000,RESOLUTION=1280x720,FRAME-RATE=30,CODECS="vp09.00.41.08"',
    '720p_vp9.m3u8'
  ].join('\n');

  var filteredHls = mediaFilter.filterManifest(sampleHls, { enabled: true, maxHeight: 1080, maxFps: 60, h264Only: false });
  assert.strictEqual(filteredHls.indexOf('4k.m3u8'), -1, 'HLS 4K deve ser filtrado com limite 1080p');
  assert.strictEqual(filteredHls.indexOf('1080p_av1.m3u8'), -1, 'HLS AV1 deve ser filtrado sempre no webOS 5');
  assert(filteredHls.indexOf('1080p_h264.m3u8') !== -1, 'HLS 1080p H.264 deve ser mantido');
  assert(filteredHls.indexOf('720p_vp9.m3u8') !== -1, 'HLS 720p VP9 deve ser mantido quando h264Only=false');

  var filteredH264Only = mediaFilter.filterManifest(sampleHls, { enabled: true, maxHeight: 1080, maxFps: 60, h264Only: true });
  assert.strictEqual(filteredH264Only.indexOf('720p_vp9.m3u8'), -1, 'VP9 deve ser filtrado quando h264Only=true');
  assert(filteredH264Only.indexOf('1080p_h264.m3u8') !== -1, 'H.264 1080p deve ficar quando h264Only=true');

  var allOverHls = [
    '#EXTM3U',
    '#EXT-X-STREAM-INF:BANDWIDTH=9000000,RESOLUTION=3840x2160,CODECS="avc1.640033"',
    '4k.m3u8',
    '#EXT-X-STREAM-INF:BANDWIDTH=3000000,RESOLUTION=1920x1080,CODECS="avc1.640028"',
    '1080p.m3u8'
  ].join('\n');
  var fallbackHls = mediaFilter.filterManifest(allOverHls, { enabled: true, maxHeight: 720, maxFps: 60, h264Only: true });
  assert(fallbackHls.indexOf('1080p.m3u8') !== -1, 'Menor stream deve ser mantido se todos excederem limite');

  var sampleDash = [
    '<MPD>',
    '<Period>',
    '<AdaptationSet contentType="video">',
    '<Representation id="v4k" mimeType="video/mp4" codecs="avc1.640033" width="3840" height="2160" frameRate="60/1"></Representation>',
    '<Representation id="vav1" mimeType="video/mp4" codecs="av01.0.08M.08" width="1280" height="720" frameRate="30"></Representation>',
    '<Representation id="v720" mimeType="video/mp4" codecs="avc1.4d401f" width="1280" height="720" frameRate="30"></Representation>',
    '</AdaptationSet>',
    '<AdaptationSet contentType="audio">',
    '<Representation id="a1" mimeType="audio/mp4" codecs="mp4a.40.2"></Representation>',
    '</AdaptationSet>',
    '</Period>',
    '</MPD>'
  ].join('');
  var filteredDash = mediaFilter.filterManifest(sampleDash, { enabled: true, maxHeight: 1080, maxFps: 60, h264Only: false });
  assert.strictEqual(filteredDash.indexOf('id="v4k"'), -1, 'DASH 4K deve ser removido');
  assert.strictEqual(filteredDash.indexOf('id="vav1"'), -1, 'DASH AV1 deve ser removido');
  assert(filteredDash.indexOf('id="v720"') !== -1, 'DASH 720p H.264 deve ser mantido');
  assert(filteredDash.indexOf('id="a1"') !== -1, 'AdaptationSet de áudio deve ser preservado intacto');
  console.log('   OK: Filtro HLS e DASH validado.');

  console.log('--- [10/11] Testando AdBlock Cosmético e Whitelist por Site ---');
  assert.strictEqual(adblock.shouldBlock('https://static.mgid.com/widget.js', 'news.com'), true, 'Domínio mgid.com deve ser bloqueado');
  assert(adblock.getCosmeticCSS('news.com').indexOf('display:none!important') !== -1, 'CSS cosmético deve estar ativo por padrão');
  adblock.setSiteAllowed('www.news.com', true);
  assert.strictEqual(adblock.shouldBlock('https://static.mgid.com/widget.js', 'news.com'), false, 'Whitelist do site deve liberar scripts no domínio');
  assert.strictEqual(adblock.getCosmeticCSS('news.com'), '', 'Whitelist do site deve desativar CSS cosmético no domínio');
  assert.strictEqual(adblock.shouldBlock('https://doubleclick.net/ad.js', 'www.youtube.com'), false, 'YouTube deve ser isento de bloqueio');
  adblock.setSiteAllowed('news.com', false);
  console.log('   OK: AdBlock expandido, cosmético e whitelist por site validados.');

  console.log('--- [11/11] Testando TV Tools Proxy E2E (Lite Mode, HLS filter, Cloudflare fallback) ---');
  await new Promise(function (resolve, reject) {
    var cfAttempts = [];
    var upstream = http.createServer(function (req, res) {
      if (req.url === '/master.m3u8') {
        res.writeHead(200, { 'Content-Type': 'application/vnd.apple.mpegurl' });
        return res.end([
          '#EXTM3U',
          '#EXT-X-STREAM-INF:BANDWIDTH=4000000,RESOLUTION=1920x1080,FRAME-RATE=60,CODECS="avc1.640028"',
          '1080.m3u8',
          '#EXT-X-STREAM-INF:BANDWIDTH=1500000,RESOLUTION=1280x720,FRAME-RATE=30,CODECS="avc1.4d401f"',
          '720.m3u8'
        ].join('\n'));
      }
      if (req.url === '/lite') {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        return res.end('<html><head></head><body><p>Lite</p></body></html>');
      }
      if (req.url === '/cf-recover') {
        var ua = req.headers['user-agent'] || '';
        cfAttempts.push(ua);
        if (ua.indexOf('Web0S') !== -1) {
          res.writeHead(403, {
            'Content-Type': 'text/html; charset=utf-8',
            'cf-mitigated': 'challenge'
          });
          return res.end('<html><head></head><body>/cdn-cgi/challenge-platform/</body></html>');
        }
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        return res.end('<html><head></head><body>Recovered Desktop</body></html>');
      }
      if (req.url === '/cf-always') {
        res.writeHead(403, {
          'Content-Type': 'text/html; charset=utf-8',
          'server-timing': 'chlray;desc="test"'
        });
        return res.end('<html><head></head><body>Just a moment...</body></html>');
      }
      res.writeHead(404);
      res.end('nope');
    });

    function httpRequest(opts, bodyStr, cb) {
      var r = http.request(opts, function (res) {
        var chunks = [];
        res.on('data', function (c) { chunks.push(c); });
        res.on('end', function () {
          cb(null, res, Buffer.concat(chunks).toString('utf8'));
        });
      });
      r.on('error', cb);
      if (bodyStr) r.write(bodyStr);
      r.end();
    }

    upstream.listen(0, '127.0.0.1', function () {
      var upPort = upstream.address().port;
      var proxyInst = proxyModule.createProxyServer(18900, '127.0.0.1', { allowLocalTargets: true });
      proxyInst.start(function (err) {
        if (err) return reject(err);
        var cleanup = function (fnErr) {
          proxyInst.server.close();
          upstream.close();
          if (fnErr) reject(fnErr);
          else resolve();
        };

        var cfgPayload = JSON.stringify({
          liteMode: true,
          userAgentMode: 'tv',
          adblock: true,
          video: { enabled: true, maxHeight: 720, maxFps: 30, h264Only: false }
        });

        httpRequest({
          hostname: '127.0.0.1',
          port: 18900,
          path: '/config',
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'X-WebOS-Control-Token': proxyInst.controlToken,
            'Content-Length': Buffer.byteLength(cfgPayload)
          }
        }, cfgPayload, function (e1, r1, b1) {
          try {
            if (e1) return cleanup(e1);
            assert.strictEqual(r1.statusCode, 200);
            var cfgRes = JSON.parse(b1);
            assert.strictEqual(cfgRes.liteMode, true);
            assert.strictEqual(cfgRes.video.maxHeight, 720);

            var m3u8Target = 'http://127.0.0.1:' + upPort + '/master.m3u8';
            var m3u8Host = new URL(originMap.getProxyBaseForUrl(m3u8Target, 'http://127.0.0.1:18900')).host;
            httpRequest({
              hostname: '127.0.0.1',
              port: 18900,
              path: '/proxy?url=' + encodeURIComponent(m3u8Target) + '&type=raw',
              method: 'GET',
              headers: { Host: m3u8Host }
            }, null, function (e2, r2, b2) {
              try {
                if (e2) return cleanup(e2);
                assert.strictEqual(r2.statusCode, 200);
                assert.strictEqual(b2.indexOf('1080.m3u8'), -1, 'Proxy deve filtrar 1080p do HLS quando maxHeight=720');
                assert(b2.indexOf('720.m3u8') !== -1, 'Proxy deve preservar stream 720p no HLS');

                var liteTarget = 'http://127.0.0.1:' + upPort + '/lite';
                var docHost = new URL(originMap.getProxyBaseForUrl(liteTarget, 'http://127.0.0.1:18900')).host;
                httpRequest({
                  hostname: '127.0.0.1',
                  port: 18900,
                  path: '/proxy?url=' + encodeURIComponent(liteTarget) + '&type=doc',
                  method: 'GET',
                  headers: { Host: docHost }
                }, null, function (e3, r3, b3) {
                  try {
                    if (e3) return cleanup(e3);
                    assert(b3.indexOf('__WEBOS_PAGE_CONFIG__') !== -1, 'HTML deve conter __WEBOS_PAGE_CONFIG__');
                    assert(b3.indexOf('id="webscape-lite"') !== -1, 'Lite Mode deve injetar style #webscape-lite');
                    assert(b3.indexOf('id="webscape-cosmetic"') !== -1, 'AdBlock deve injetar style #webscape-cosmetic');

                    var cfTarget = 'http://127.0.0.1:' + upPort + '/cf-recover';
                    httpRequest({
                      hostname: '127.0.0.1',
                      port: 18900,
                      path: '/proxy?url=' + encodeURIComponent(cfTarget) + '&type=doc',
                      method: 'GET',
                      headers: { Host: docHost }
                    }, null, function (e4, r4, b4) {
                      try {
                        if (e4) return cleanup(e4);
                        assert.strictEqual(r4.statusCode, 200, 'Cloudflare challenge deve fazer retry automático em Desktop UA');
                        assert.strictEqual(cfAttempts.length, 2, 'Deve tentar TV UA e depois Desktop UA');
                        assert(cfAttempts[0].indexOf('Web0S') !== -1, 'Primeira tentativa deve usar TV UA');
                        assert(cfAttempts[1].indexOf('Windows NT') !== -1, 'Segunda tentativa deve usar Desktop UA');
                        assert(b4.indexOf('Recovered Desktop') !== -1);

                        var cfAlwaysTarget = 'http://127.0.0.1:' + upPort + '/cf-always';
                        httpRequest({
                          hostname: '127.0.0.1',
                          port: 18900,
                          path: '/proxy?url=' + encodeURIComponent(cfAlwaysTarget) + '&type=doc',
                          method: 'GET',
                          headers: { Host: docHost }
                        }, null, function (e5, r5, b5) {
                          try {
                            if (e5) return cleanup(e5);
                            assert.strictEqual(r5.statusCode, 403);
                            assert.strictEqual(b5.indexOf('id="webscape-lite"'), -1, 'Página de challenge não deve receber CSS de Lite mode');
                            assert.strictEqual(b5.indexOf('id="webscape-cosmetic"'), -1, 'Página de challenge não deve receber CSS cosmético');
                            console.log('   OK: Lite Mode, filtro HLS no proxy e Cloudflare fallback E2E validados.');
                            cleanup();
                          } catch (err5) { cleanup(err5); }
                        });
                      } catch (err4) { cleanup(err4); }
                    });
                  } catch (err3) { cleanup(err3); }
                });
              } catch (err2) { cleanup(err2); }
            });
          } catch (err1) { cleanup(err1); }
        });
      });
    });
  });

  console.log('\nTODOS OS TESTES PASSARAM COM SUCESSO!');
}

runTests().catch(function (err) {
  console.error('FALHA NOS TESTES:', err);
  process.exit(1);
});
