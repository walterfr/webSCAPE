/**
 * Controlador Principal do webSCAPE para LG webOS 5.6.2
 * - Acorda e mantém vivo o JS Service local via PalmServiceBridge (Luna Bus)
 * - Usa arquitetura de Iframe Único com Troca de Estado (Tab Suspension nativa: 0 MB RAM por aba inativa)
 * - Integra AdBlock, Zoom, Alternador de User-Agent e Sniffer de Vídeo Nativo
 */
(function () {
  'use strict';

  var DEFAULT_PROXY = localStorage.getItem('neo_proxy_base') || 'http://127.0.0.1:8899';
  var proxyBase = DEFAULT_PROXY;

  var SPEED_DIAL_SITES = [
    { name: 'Google', url: 'https://www.google.com.br', color: '#2563eb', icon: 'G' },
    { name: 'YouTube TV', url: 'https://www.youtube.com/tv', color: '#dc2626', icon: '▶' },
    { name: 'Globo / G1', url: 'https://g1.globo.com', color: '#b91c1c', icon: 'G1' },
    { name: 'Wikipedia', url: 'https://pt.wikipedia.org', color: '#475569', icon: 'W' },
    { name: 'Reddit', url: 'https://old.reddit.com', color: '#ea580c', icon: 'R' },
    { name: 'Twitch', url: 'https://m.twitch.tv', color: '#7c3aed', icon: 'T' },
    { name: 'DuckDuckGo', url: 'https://html.duckduckgo.com/html', color: '#d97706', icon: 'D' },
    { name: 'GitHub', url: 'https://github.com', color: '#1e293b', icon: 'GH' }
  ];

  var MAX_TABS = 8;
  var PREFS_KEY = 'webscape_prefs_v1';
  var ZOOM_LEVELS = [1, 1.25, 1.5, 0.85];
  var UA_MODES = ['desktop', 'mobile', 'tv'];
  var UA_LABELS = { desktop: 'Desktop', mobile: 'Mobile', tv: 'SmartTV' };
  var VIDEO_PRESETS = [
    { label: '1080p', maxHeight: 1080, maxFps: 60, h264Only: false },
    { label: '720p', maxHeight: 720, maxFps: 60, h264Only: false },
    { label: '720p H.264', maxHeight: 720, maxFps: 30, h264Only: true },
    { label: '480p H.264', maxHeight: 480, maxFps: 30, h264Only: true }
  ];

  var state = {
    tabs: [],
    activeTabId: null,
    zoomIndex: 0,
    uaIndex: 0,
    videoPresetIndex: 0,
    liteMode: false,
    adblockEnabled: true,
    adblockCount: 0,
    siteOverrides: {},
    serviceOnline: false,
    chromeCollapsed: false
  };

  // Referências DOM
  var topChrome = document.getElementById('top-chrome');
  var topHoverZone = document.getElementById('top-hover-zone');
  var serviceDot = document.getElementById('service-dot');
  var serviceLabel = document.getElementById('service-status-label');
  var tabsContainer = document.getElementById('tabs-container');
  var btnNewTab = document.getElementById('btn-new-tab');
  var btnBack = document.getElementById('btn-back');
  var btnForward = document.getElementById('btn-forward');
  var btnReload = document.getElementById('btn-reload');
  var btnHome = document.getElementById('btn-home');
  var urlForm = document.getElementById('url-form');
  var urlInput = document.getElementById('url-input');
  var btnNativeVideo = document.getElementById('btn-native-video');
  var mediaCountEl = document.getElementById('media-count');
  var btnZoom = document.getElementById('btn-zoom');
  var zoomLabel = document.getElementById('zoom-label');
  var btnAdblock = document.getElementById('btn-adblock');
  var adblockLabel = document.getElementById('adblock-label');
  var btnUa = document.getElementById('btn-ua');
  var uaLabel = document.getElementById('ua-label');
  var homeScreen = document.getElementById('home-screen');
  var speedDialGrid = document.getElementById('speed-dial-grid');
  var browserFrame = document.getElementById('browser-frame');
  var proxyEndpointDisplay = document.getElementById('proxy-endpoint-display');
  var btnChangeProxy = document.getElementById('btn-change-proxy');
  var btnClearSession = document.getElementById('btn-clear-session');
  var toastEl = document.getElementById('tv-toast');
  var quickActionsModal = document.getElementById('quick-actions-modal');
  var qaSiteLabel = document.getElementById('qa-site-label');
  var qaReload = document.getElementById('qa-reload');
  var qaZoom = document.getElementById('qa-zoom');
  var qaZoomVal = document.getElementById('qa-zoom-val');
  var qaAdblock = document.getElementById('qa-adblock');
  var qaAdblockVal = document.getElementById('qa-adblock-val');
  var qaUa = document.getElementById('qa-ua');
  var qaUaVal = document.getElementById('qa-ua-val');
  var qaVideo = document.getElementById('qa-video');
  var qaVideoVal = document.getElementById('qa-video-val');
  var qaLite = document.getElementById('qa-lite');
  var qaLiteVal = document.getElementById('qa-lite-val');
  var qaHome = document.getElementById('qa-home');
  var qaClear = document.getElementById('qa-clear');
  var qaCloseTab = document.getElementById('qa-close-tab');
  var qaClose = document.getElementById('qa-close');

  function normalizeHost(host) {
    return String(host || '').trim().toLowerCase().replace(/^www\./, '');
  }

  function getHostFromUrl(url) {
    if (!url || url.indexOf('http') !== 0) return '';
    try {
      return normalizeHost(new URL(url).hostname);
    } catch (_) {
      var m = String(url).match(/^https?:\/\/([^/:?#]+)/i);
      return m ? normalizeHost(m[1]) : '';
    }
  }

  function getActiveSiteHost() {
    var tab = getActiveTab();
    return tab && tab.url ? getHostFromUrl(tab.url) : '';
  }

  function loadPrefs() {
    try {
      var raw = localStorage.getItem(PREFS_KEY);
      if (!raw) return;
      var saved = JSON.parse(raw);
      if (!saved || typeof saved !== 'object') return;
      if (typeof saved.liteMode === 'boolean') state.liteMode = saved.liteMode;
      if (typeof saved.videoPresetIndex === 'number' && VIDEO_PRESETS[saved.videoPresetIndex]) {
        state.videoPresetIndex = saved.videoPresetIndex;
      }
      if (typeof saved.adblockEnabled === 'boolean') state.adblockEnabled = saved.adblockEnabled;
      if (typeof saved.uaIndex === 'number' && UA_MODES[saved.uaIndex]) {
        state.uaIndex = saved.uaIndex;
      }
      if (saved.siteOverrides && typeof saved.siteOverrides === 'object') {
        state.siteOverrides = saved.siteOverrides;
      }
    } catch (_) {}
  }

  function savePrefs() {
    try {
      localStorage.setItem(PREFS_KEY, JSON.stringify({
        liteMode: state.liteMode,
        videoPresetIndex: state.videoPresetIndex,
        adblockEnabled: state.adblockEnabled,
        uaIndex: state.uaIndex,
        siteOverrides: state.siteOverrides
      }));
    } catch (_) {}
  }

  var toastTimer = null;
  function showToast(msg) {
    toastEl.textContent = msg;
    toastEl.classList.remove('hidden');
    if (toastTimer) clearTimeout(toastTimer);
    toastTimer = setTimeout(function () {
      toastEl.classList.add('hidden');
    }, 2800);
  }

  // 1. Acorda o JS Service nativo no webOS via PalmServiceBridge (Luna Bus)
  var lunaBridge = null;
  var proxyControlToken = '';
  var prefsSynced = false;

  function syncPrefsToProxy() {
    if (!proxyControlToken) return;
    prefsSynced = true;
    var preset = VIDEO_PRESETS[state.videoPresetIndex] || VIDEO_PRESETS[0];
    sendProxyConfig({
      syncPrefs: {
        liteMode: state.liteMode,
        userAgentMode: UA_MODES[state.uaIndex],
        adblock: state.adblockEnabled,
        video: {
          enabled: true,
          maxHeight: preset.maxHeight,
          maxFps: preset.maxFps,
          h264Only: preset.h264Only
        },
        siteOverrides: state.siteOverrides
      }
    });
  }

  function startLunaService() {
    try {
      if (typeof PalmServiceBridge !== 'undefined') {
        lunaBridge = new PalmServiceBridge();
        lunaBridge.onservicecallback = function (msg) {
          try {
            var res = JSON.parse(msg);
            if (res && res.proxyBase) {
              proxyBase = res.proxyBase;
              proxyControlToken = res.controlToken || proxyControlToken;
              proxyEndpointDisplay.textContent = proxyBase;
              updateServiceUI(true, res.adblock);
              if (proxyControlToken && !prefsSynced) syncPrefsToProxy();
            }
          } catch (_) {}
        };
        lunaBridge.call(
          'luna://com.webscape.app.service/startProxy',
          JSON.stringify({ subscribe: true })
        );
      }
    } catch (_) {}
  }

  // 2. Verifica saúde do Proxy Transpilador HTTP
  function checkProxyHealth() {
    var xhr = new XMLHttpRequest();
    xhr.open('GET', proxyBase + '/health', true);
    xhr.timeout = 3000;
    xhr.onload = function () {
      if (xhr.status === 200) {
        try {
          var data = JSON.parse(xhr.responseText);
          updateServiceUI(true, data.adblock);
        } catch (_) {
          updateServiceUI(false);
        }
      } else {
        updateServiceUI(false);
      }
    };
    xhr.onerror = function () { updateServiceUI(false); };
    xhr.ontimeout = function () { updateServiceUI(false); };
    xhr.send();
  }

  function updateServiceUI(online, adblockStats) {
    state.serviceOnline = online;
    serviceDot.className = 'brand-dot ' + (online ? 'online' : 'offline');
    serviceLabel.textContent = online ? 'Chrome 68 Transpiler Ativo' : 'Proxy Offline';
    if (adblockStats) {
      state.adblockEnabled = !!adblockStats.enabled;
      state.adblockCount = adblockStats.totalBlocked || 0;
      adblockLabel.textContent = (state.adblockEnabled ? 'ON' : 'OFF') + ' (' + state.adblockCount + ')';
      if (state.adblockEnabled) btnAdblock.classList.add('active');
      else btnAdblock.classList.remove('active');
    }
  }

  function sendProxyConfig(payload, cb) {
    var xhr = new XMLHttpRequest();
    xhr.open('POST', proxyBase + '/config', true);
    xhr.setRequestHeader('Content-Type', 'application/json');
    if (proxyControlToken) xhr.setRequestHeader('X-WebOS-Control-Token', proxyControlToken);
    xhr.onload = function () {
      if (xhr.status === 200) {
        try {
          var res = JSON.parse(xhr.responseText);
          updateServiceUI(true, res.adblock);
          if (cb) cb(res);
        } catch (_) {}
      }
    };
    xhr.send(JSON.stringify(payload));
  }

  // 3. Gerenciamento de Abas com Suspensão Automática de Memória
  function createTab(initialUrl) {
    if (state.tabs.length >= MAX_TABS) {
      var lru = null;
      for (var i = 0; i < state.tabs.length; i++) {
        var t = state.tabs[i];
        if (t.id === state.activeTabId) continue;
        if (!lru || (t.lastAccessed || 0) < (lru.lastAccessed || 0)) lru = t;
      }
      if (lru) closeTab(lru.id);
    }
    var id = 'tab_' + Date.now() + '_' + Math.floor(Math.random() * 1000);
    var tab = {
      id: id,
      title: initialUrl ? initialUrl : 'Nova Aba',
      url: initialUrl || '',
      history: initialUrl ? [initialUrl] : [],
      historyIndex: initialUrl ? 0 : -1,
      mediaUrls: [],
      lastAccessed: Date.now()
    };
    state.tabs.push(tab);
    switchTab(id);
    return tab;
  }

  function getActiveTab() {
    for (var i = 0; i < state.tabs.length; i++) {
      if (state.tabs[i].id === state.activeTabId) return state.tabs[i];
    }
    return null;
  }

  function switchTab(tabId) {
    state.activeTabId = tabId;
    var tab = getActiveTab();
    if (tab) tab.lastAccessed = Date.now();
    renderTabs();
    if (!tab) return;

    updateMediaButton(tab);
    if (!tab.url) {
      urlInput.value = '';
      browserFrame.src = 'about:blank';
      browserFrame.classList.add('hidden');
      homeScreen.classList.remove('hidden');
      applyZoomForCurrentTab();
    } else {
      urlInput.value = tab.url;
      homeScreen.classList.add('hidden');
      browserFrame.classList.remove('hidden');
      loadUrlInFrame(tab.url);
    }
  }

  function closeTab(tabId, e) {
    if (e) e.stopPropagation();
    if (state.tabs.length <= 1) {
      // Se for a última aba, reseta para a Home Screen
      var onlyTab = state.tabs[0];
      onlyTab.url = '';
      onlyTab.title = 'Nova Aba';
      onlyTab.history = [];
      onlyTab.historyIndex = -1;
      onlyTab.mediaUrls = [];
      switchTab(onlyTab.id);
      return;
    }
    var idx = -1;
    for (var i = 0; i < state.tabs.length; i++) {
      if (state.tabs[i].id === tabId) { idx = i; break; }
    }
    if (idx !== -1) {
      state.tabs.splice(idx, 1);
      if (state.activeTabId === tabId) {
        var nextTab = state.tabs[Math.max(0, idx - 1)];
        switchTab(nextTab.id);
      } else {
        renderTabs();
      }
    }
  }

  function renderTabs() {
    tabsContainer.innerHTML = '';
    for (var i = 0; i < state.tabs.length; i++) {
      (function (tab) {
        var item = document.createElement('div');
        item.className = 'tab-item focusable' + (tab.id === state.activeTabId ? ' active' : '');
        item.tabIndex = 0;

        var titleSpan = document.createElement('span');
        titleSpan.className = 'tab-title';
        titleSpan.textContent = tab.title || 'Nova Aba';

        var closeBtn = document.createElement('button');
        closeBtn.className = 'tab-close';
        closeBtn.textContent = '✕';
        closeBtn.title = 'Fechar aba';
        closeBtn.addEventListener('click', function (ev) { closeTab(tab.id, ev); });

        item.appendChild(titleSpan);
        item.appendChild(closeBtn);
        item.addEventListener('click', function () { switchTab(tab.id); });
        item.addEventListener('keydown', function (ev) {
          if (ev.keyCode === 13) switchTab(tab.id);
        });
        tabsContainer.appendChild(item);
      })(state.tabs[i]);
    }
  }

  // 4. Navegação de URL / Pesquisa
  function normalizeInputToUrl(raw) {
    var input = String(raw || '').trim();
    if (!input) return '';
    if (/^https?:\/\//i.test(input)) return input;
    if (/^[a-zA-Z0-9-]+\.[a-zA-Z]{2,}(\/.*)?$/.test(input) && input.indexOf(' ') === -1) {
      return 'https://' + input;
    }
    return 'https://www.google.com.br/search?q=' + encodeURIComponent(input);
  }

  function navigateActiveTab(rawInput, pushHistory) {
    var targetUrl = normalizeInputToUrl(rawInput);
    if (!targetUrl) return;

    var tab = getActiveTab();
    if (!tab) return;

    tab.url = targetUrl;
    tab.title = targetUrl.replace(/^https?:\/\/(www\.)?/i, '').split('/')[0];
    tab.mediaUrls = [];
    updateMediaButton(tab);

    if (pushHistory !== false) {
      tab.history = tab.history.slice(0, tab.historyIndex + 1);
      tab.history.push(targetUrl);
      tab.historyIndex = tab.history.length - 1;
    }

    urlInput.value = targetUrl;
    renderTabs();
    homeScreen.classList.add('hidden');
    browserFrame.classList.remove('hidden');
    loadUrlInFrame(targetUrl);
  }

  function loadUrlInFrame(targetUrl, forceReload) {
    var proxied = proxyBase + '/proxy?url=' + encodeURIComponent(targetUrl) + '&type=doc';
    if (forceReload) proxied += '&_t=' + Date.now();
    if (forceReload || browserFrame.src !== proxied) {
      browserFrame.src = proxied;
    }
  }

  function updateMediaButton(tab) {
    if (!tab || !tab.mediaUrls || tab.mediaUrls.length === 0) {
      btnNativeVideo.classList.add('hidden');
      mediaCountEl.textContent = '0';
    } else {
      btnNativeVideo.classList.remove('hidden');
      mediaCountEl.textContent = String(tab.mediaUrls.length);
    }
  }

  // 5. Renderiza Speed Dial na tela inicial
  function renderSpeedDial() {
    speedDialGrid.innerHTML = '';
    for (var i = 0; i < SPEED_DIAL_SITES.length; i++) {
      (function (site) {
        var card = document.createElement('div');
        card.className = 'dial-card focusable';
        card.tabIndex = 0;

        var icon = document.createElement('div');
        icon.className = 'dial-icon';
        icon.style.backgroundColor = site.color;
        icon.textContent = site.icon;

        var info = document.createElement('div');
        info.className = 'dial-info';

        var name = document.createElement('div');
        name.className = 'dial-name';
        name.textContent = site.name;

        var urlText = document.createElement('div');
        urlText.className = 'dial-url';
        urlText.textContent = site.url;

        info.appendChild(name);
        info.appendChild(urlText);
        card.appendChild(icon);
        card.appendChild(info);

        card.addEventListener('click', function () {
          navigateActiveTab(site.url, true);
        });
        card.addEventListener('keydown', function (ev) {
          if (ev.keyCode === 13) navigateActiveTab(site.url, true);
        });

        speedDialGrid.appendChild(card);
      })(SPEED_DIAL_SITES[i]);
    }
  }

  // 6. Ações de Barra e Atalhos Coloridos do Controle LG
  function toggleTopChrome(forceState) {
    state.chromeCollapsed = typeof forceState === 'boolean' ? forceState : !state.chromeCollapsed;
    if (state.chromeCollapsed) {
      topChrome.classList.add('collapsed');
      showToast('Barra oculta (Botão Vermelho ou mova o cursor ao topo para exibir)');
    } else {
      topChrome.classList.remove('collapsed');
    }
  }

  function getZoomIndexForHost(host) {
    var ov = host && state.siteOverrides[host];
    if (ov && typeof ov.zoomIndex === 'number' && ZOOM_LEVELS[ov.zoomIndex] !== undefined) {
      return ov.zoomIndex;
    }
    return state.zoomIndex;
  }

  function applyZoomForCurrentTab() {
    var host = getActiveSiteHost();
    var zIdx = getZoomIndexForHost(host);
    var z = ZOOM_LEVELS[zIdx] || 1;
    var label = Math.round(z * 100) + '%';
    zoomLabel.textContent = label;
    if (qaZoomVal) qaZoomVal.textContent = label;
    if (host && browserFrame.contentWindow) {
      browserFrame.contentWindow.postMessage({ type: 'WEBOS_CMD_ZOOM', zoom: z }, '*');
    }
  }

  function updateQuickActionsUI() {
    var host = getActiveSiteHost();
    var ov = host && state.siteOverrides[host];
    if (qaSiteLabel) qaSiteLabel.textContent = host ? ('Site: ' + host) : 'Global (Tela Inicial)';

    var zIdx = getZoomIndexForHost(host);
    if (qaZoomVal) qaZoomVal.textContent = Math.round((ZOOM_LEVELS[zIdx] || 1) * 100) + '%';

    if (qaAdblockVal) {
      if (host && ov && ov.adblockOff) qaAdblockVal.textContent = 'OFF (site)';
      else qaAdblockVal.textContent = state.adblockEnabled ? 'ON' : 'OFF';
    }

    var effectiveUaMode = (host && ov && ov.uaMode) ? ov.uaMode : UA_MODES[state.uaIndex];
    uaLabel.textContent = UA_LABELS[effectiveUaMode] || 'Desktop';
    if (qaUaVal) {
      qaUaVal.textContent = (UA_LABELS[effectiveUaMode] || 'Desktop') + (host && ov && ov.uaMode ? ' (site)' : '');
    }

    var preset = VIDEO_PRESETS[state.videoPresetIndex] || VIDEO_PRESETS[0];
    if (qaVideoVal) qaVideoVal.textContent = preset.label;
    if (qaLiteVal) qaLiteVal.textContent = state.liteMode ? 'ON' : 'OFF';
  }

  function cycleZoom() {
    var host = getActiveSiteHost();
    var nextIdx = (getZoomIndexForHost(host) + 1) % ZOOM_LEVELS.length;
    if (host) {
      state.siteOverrides[host] = Object.assign({}, state.siteOverrides[host] || {}, { zoomIndex: nextIdx });
      savePrefs();
    } else {
      state.zoomIndex = nextIdx;
    }
    var z = ZOOM_LEVELS[nextIdx];
    applyZoomForCurrentTab();
    showToast('Zoom' + (host ? ' (' + host + ')' : '') + ': ' + Math.round(z * 100) + '%');
  }

  function toggleAdblock(perSite) {
    var host = perSite ? getActiveSiteHost() : '';
    if (host) {
      var cur = state.siteOverrides[host] || {};
      var nextOff = !cur.adblockOff;
      state.siteOverrides[host] = Object.assign({}, cur, { adblockOff: nextOff });
      savePrefs();
      updateQuickActionsUI();
      sendProxyConfig({ siteOverride: { host: host, adblockOff: nextOff } }, function () {
        showToast('AdBlock em ' + host + ': ' + (nextOff ? 'PAUSADO' : 'ATIVO'));
        loadUrlInFrame(getActiveTab().url, true);
      });
      return;
    }
    var nextState = !state.adblockEnabled;
    state.adblockEnabled = nextState;
    savePrefs();
    sendProxyConfig({ adblock: nextState }, function () {
      updateQuickActionsUI();
      showToast('AdBlock ' + (nextState ? 'ATIVADO' : 'DESATIVADO'));
    });
  }

  function cycleUserAgent(perSite) {
    var host = perSite ? getActiveSiteHost() : '';
    if (host) {
      var cur = state.siteOverrides[host] || {};
      var curMode = cur.uaMode || UA_MODES[state.uaIndex];
      var nextIdx = (UA_MODES.indexOf(curMode) + 1) % UA_MODES.length;
      var nextMode = UA_MODES[nextIdx];
      state.siteOverrides[host] = Object.assign({}, cur, { uaMode: nextMode });
      savePrefs();
      updateQuickActionsUI();
      sendProxyConfig({ siteOverride: { host: host, uaMode: nextMode } }, function () {
        showToast('UA em ' + host + ': ' + UA_LABELS[nextMode] + ' (recarregando...)');
        var tab = getActiveTab();
        if (tab && tab.url) loadUrlInFrame(tab.url, true);
      });
      return;
    }
    state.uaIndex = (state.uaIndex + 1) % UA_MODES.length;
    var mode = UA_MODES[state.uaIndex];
    savePrefs();
    updateQuickActionsUI();
    sendProxyConfig({ userAgentMode: mode }, function () {
      showToast('Modo User-Agent: ' + UA_LABELS[mode] + ' (recarregando...)');
      var tab = getActiveTab();
      if (tab && tab.url) loadUrlInFrame(tab.url, true);
    });
  }

  function cycleVideoPreset() {
    state.videoPresetIndex = (state.videoPresetIndex + 1) % VIDEO_PRESETS.length;
    var preset = VIDEO_PRESETS[state.videoPresetIndex];
    savePrefs();
    updateQuickActionsUI();
    sendProxyConfig({
      video: {
        enabled: true,
        maxHeight: preset.maxHeight,
        maxFps: preset.maxFps,
        h264Only: preset.h264Only
      }
    }, function () {
      showToast('Limite de vídeo: ' + preset.label + ' (recarregando...)');
      var tab = getActiveTab();
      if (tab && tab.url) loadUrlInFrame(tab.url, true);
    });
  }

  function toggleLiteMode() {
    state.liteMode = !state.liteMode;
    savePrefs();
    updateQuickActionsUI();
    sendProxyConfig({ liteMode: state.liteMode }, function () {
      showToast('Modo Lite: ' + (state.liteMode ? 'ATIVADO (economiza RAM)' : 'DESATIVADO'));
      var tab = getActiveTab();
      if (tab && tab.url) loadUrlInFrame(tab.url, true);
    });
  }

  function openQuickActions(show) {
    if (show === undefined) show = quickActionsModal.classList.contains('hidden');
    if (show) {
      updateQuickActionsUI();
      quickActionsModal.classList.remove('hidden');
      if (qaReload) qaReload.focus();
    } else {
      quickActionsModal.classList.add('hidden');
      var tab = getActiveTab();
      if (tab && tab.url && browserFrame.contentWindow) {
        browserFrame.focus();
      } else {
        urlInput.focus();
      }
    }
  }

  function cycleTabs(direction) {
    if (state.tabs.length <= 1) return;
    var idx = -1;
    for (var i = 0; i < state.tabs.length; i++) {
      if (state.tabs[i].id === state.activeTabId) {
        idx = i;
        break;
      }
    }
    if (idx === -1) idx = 0;
    var nextIdx = (idx + direction + state.tabs.length) % state.tabs.length;
    var targetTab = state.tabs[nextIdx];
    switchTab(targetTab.id);
    showToast('Aba ' + (nextIdx + 1) + '/' + state.tabs.length + ': ' + (targetTab.title || 'Página Inicial'));
  }

  function navigateToHome() {
    var tab = getActiveTab();
    if (!tab) return;
    tab.url = '';
    tab.title = 'Nova Aba';
    switchTab(tab.id);
  }

  function goBack() {
    var tab = getActiveTab();
    if (!tab) return;
    if (tab.historyIndex > 0) {
      tab.historyIndex--;
      navigateActiveTab(tab.history[tab.historyIndex], false);
    } else if (tab.url) {
      tab.url = '';
      tab.title = 'Nova Aba';
      switchTab(tab.id);
    }
  }

  function goForward() {
    var tab = getActiveTab();
    if (!tab) return;
    if (tab.historyIndex < tab.history.length - 1) {
      tab.historyIndex++;
      navigateActiveTab(tab.history[tab.historyIndex], false);
    }
  }

  // 7. Eventos de UI e PostMessage vindos do Iframe
  btnNewTab.addEventListener('click', function () { createTab(''); });
  btnBack.addEventListener('click', goBack);
  btnForward.addEventListener('click', goForward);
  btnReload.addEventListener('click', function () {
    var tab = getActiveTab();
    if (tab && tab.url) loadUrlInFrame(tab.url, true);
  });
  btnHome.addEventListener('click', function () {
    var tab = getActiveTab();
    if (!tab) return;
    tab.url = '';
    tab.title = 'Nova Aba';
    switchTab(tab.id);
  });

  urlForm.addEventListener('submit', function (e) {
    e.preventDefault();
    navigateActiveTab(urlInput.value, true);
    urlInput.blur();
  });

  btnZoom.addEventListener('click', cycleZoom);
  btnAdblock.addEventListener('click', function () { toggleAdblock(false); });
  btnUa.addEventListener('click', function () { cycleUserAgent(false); });

  btnNativeVideo.addEventListener('click', function () {
    var tab = getActiveTab();
    if (tab && tab.mediaUrls.length > 0) {
      var latestMedia = tab.mediaUrls[tab.mediaUrls.length - 1];
      window.NeoNativePlayer.open(latestMedia, tab.title);
    }
  });

  topHoverZone.addEventListener('mouseenter', function () {
    if (state.chromeCollapsed) toggleTopChrome(false);
  });

  btnChangeProxy.addEventListener('click', function () {
    var nextProxy = window.prompt('Endereço do Proxy Transpilador (padrão local na TV: http://127.0.0.1:8899):', proxyBase);
    if (nextProxy && /^https?:\/\//i.test(nextProxy.trim())) {
      proxyBase = nextProxy.trim().replace(/\/+$/, '');
      localStorage.setItem('neo_proxy_base', proxyBase);
      proxyEndpointDisplay.textContent = proxyBase;
      checkProxyHealth();
      showToast('Proxy atualizado para ' + proxyBase);
    }
  });

  btnClearSession.addEventListener('click', function () {
    sendProxyConfig({ clearSession: true }, function () {
      showToast('Cookies e sessão do proxy limpos com sucesso');
    });
  });

  // Eventos do Modal de Ações Rápidas (Estilo Wren + TV Tools)
  if (qaReload) {
    qaReload.addEventListener('click', function () {
      openQuickActions(false);
      var tab = getActiveTab();
      if (tab && tab.url) loadUrlInFrame(tab.url, true);
    });
  }
  if (qaZoom) {
    qaZoom.addEventListener('click', function () {
      cycleZoom();
    });
  }
  if (qaAdblock) {
    qaAdblock.addEventListener('click', function () {
      toggleAdblock(true);
    });
  }
  if (qaUa) {
    qaUa.addEventListener('click', function () {
      cycleUserAgent(true);
    });
  }
  if (qaVideo) {
    qaVideo.addEventListener('click', function () {
      cycleVideoPreset();
    });
  }
  if (qaLite) {
    qaLite.addEventListener('click', function () {
      toggleLiteMode();
    });
  }
  if (qaHome) {
    qaHome.addEventListener('click', function () {
      openQuickActions(false);
      navigateToHome();
    });
  }
  if (qaClear) {
    qaClear.addEventListener('click', function () {
      openQuickActions(false);
      sendProxyConfig({ clearSession: true }, function () {
        showToast('Cookies e sessão limpos com sucesso');
      });
    });
  }
  if (qaCloseTab) {
    qaCloseTab.addEventListener('click', function () {
      openQuickActions(false);
      closeTab(state.activeTabId);
    });
  }
  if (qaClose) {
    qaClose.addEventListener('click', function () {
      openQuickActions(false);
    });
  }

  window.addEventListener('message', function (event) {
    var data = event.data;
    if (!data || typeof data !== 'object') return;
    var tab = getActiveTab();
    if (!tab) return;

    if (data.type === 'WEBOS_REMOTE_KEY') {
      if (navInstance && navInstance.dispatchKey) {
        navInstance.dispatchKey(data.keyCode, !!data.altKey);
      }
    } else if (data.type === 'WEBOS_PAGE_TOP_REACHED') {
      if (state.chromeCollapsed) {
        toggleTopChrome(false);
      }
    } else if (data.type === 'WEBOS_LONG_PRESS_OK') {
      openQuickActions(true);
    } else if (data.type === 'WEBOS_BROWSER_URL_CHANGED') {
      if (data.url && data.url.indexOf('http') === 0) {
        tab.url = data.url;
        urlInput.value = data.url;
      }
      if (data.title) {
        tab.title = data.title;
        renderTabs();
      }
      applyZoomForCurrentTab();
      updateQuickActionsUI();
      checkProxyHealth();
    } else if (data.type === 'WEBOS_BROWSER_OPEN_TAB') {
      if (data.url) {
        createTab(data.url);
        showToast('Nova aba aberta: ' + data.url);
      }
    } else if (data.type === 'WEBOS_BROWSER_MEDIA_DETECTED') {
      if (data.mediaUrl && tab.mediaUrls.indexOf(data.mediaUrl) === -1) {
        tab.mediaUrls.push(data.mediaUrl);
        updateMediaButton(tab);
        showToast('Vídeo detectado! Clique em "▶ Vídeo Nativo" para reproduzir via hardware');
      }
    }
  });

  // Inicializa atalhos do Controle Remoto LG (Sofa-First UX)
  var navInstance = window.NeoRemoteNav.init({
    onBack: function () {
      if (quickActionsModal && !quickActionsModal.classList.contains('hidden')) {
        openQuickActions(false);
      } else if (state.chromeCollapsed) {
        toggleTopChrome(false);
      } else {
        goBack();
      }
    },
    onRedButton: function () { toggleTopChrome(); },
    onGreenButton: function () { navigateToHome(); },
    onYellowButton: function () { openQuickActions(); },
    onBlueButton: function () { createTab(''); showToast('Nova aba criada'); },
    onChannelUp: function () { cycleTabs(1); },
    onChannelDown: function () { cycleTabs(-1); },
    onLongPressOK: function () { openQuickActions(true); },
    onMediaKey: function (action) {
      if (window.NeoNativePlayer && window.NeoNativePlayer.isOpen()) {
        var v = document.getElementById('native-video-el');
        if (!v) return;
        if (action === 'play') { var p = v.play(); if (p && p.catch) p.catch(function () {}); }
        else if (action === 'pause') v.pause();
        else if (action === 'stop') { v.pause(); v.currentTime = 0; }
        else if (action === 'rewind') v.currentTime = Math.max(0, (v.currentTime || 0) - 10);
        else if (action === 'fastforward') v.currentTime = (v.currentTime || 0) + 10;
        return;
      }
      if (browserFrame.contentWindow) {
        browserFrame.contentWindow.postMessage({ type: 'WEBOS_CMD_MEDIA_KEY', action: action }, '*');
      }
    },
    onScrollPage: function (deltaY) {
      if (browserFrame.contentWindow) {
        browserFrame.contentWindow.postMessage({ type: 'WEBOS_CMD_SCROLL', deltaY: deltaY }, '*');
      }
    }
  });

  // Inicialização
  loadPrefs();
  updateQuickActionsUI();
  proxyEndpointDisplay.textContent = proxyBase;
  renderSpeedDial();
  createTab('');
  startLunaService();
  checkProxyHealth();
  setInterval(checkProxyHealth, 8000);
})();
