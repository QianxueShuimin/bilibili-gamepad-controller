/*!
 * B站手柄助手 · popup
 */
(function () {
  'use strict';

  var D = window.BiliGamepadDefaults;
  var M = window.BiliGamepadMapping;

  function $(id) { return document.getElementById(id); }

  var config = M.normalizeConfig(null);
  var activeTab = null;
  var isBili = false;
  var padTimer = 0;

  var QUICK_SOURCES = [
    'button:0', 'button:5', 'button:7', 'button:1',
    'button:12', 'button:13', 'button:4', 'button:6'
  ];

  function storageGet(keys) {
    return new Promise(function (resolve) {
      try {
        var ret = chrome.storage.local.get(keys, function (items) { resolve(items || {}); });
        if (ret && typeof ret.then === 'function') {
          ret.then(function (items) { resolve(items || {}); }, function () { resolve({}); });
        }
      } catch (e) { resolve({}); }
    });
  }

  function saveConfig() {
    try {
      var ret = chrome.storage.local.set({ [D.STORAGE_KEY]: config });
      if (ret && typeof ret.catch === 'function') ret.catch(function () { /* ignore */ });
    } catch (e) { /* ignore */ }
  }

  function shortPadName(id) {
    if (!id) return '游戏手柄';
    return String(id).split('(')[0].trim() || '游戏手柄';
  }

  function renderVersion() {
    try {
      $('version').textContent = 'v' + chrome.runtime.getManifest().version;
    } catch (e) {
      $('version').textContent = 'v1.0.0';
    }
  }

  function renderShortcut() {
    var el = $('shortcutTip');
    if (!el) return;
    var def = config.keyToggle && config.keyToggle.def;
    var label = (def && def.label) ? def.label : 'Alt+Shift+B';
    el.textContent = '快捷开关：' + label + ' · 或手柄 View 键';
  }

  function renderQuick() {
    var box = $('quickList');
    box.textContent = '';

    QUICK_SOURCES.forEach(function (source) {
      var action = D.ACTION_MAP[config.mapping[source]];
      var item = document.createElement('div');
      item.className = 'item';

      var keyChip = document.createElement('span');
      keyChip.className = 'btn';
      keyChip.textContent = D.sourceLabel(source);

      var label = document.createElement('span');
      label.className = 'act';
      label.textContent = action && action.kind !== 'none' ? action.label : '未绑定';

      item.appendChild(keyChip);
      item.appendChild(label);
      box.appendChild(item);
    });
  }

  function render() {
    $('enabled').checked = config.enabled;
    renderQuick();
    renderShortcut();
  }

  /* ---------------------------- 页面状态 ---------------------------- */
  function refreshPage() {
    var url = (activeTab && activeTab.url) || '';
    isBili = /^https?:\/\/([^/]*\.)?bilibili\.com(\/|$)/.test(url);

    $('pageState').textContent = isBili ? '哔哩哔哩 ✓' : (url ? '非 B 站页面' : '未知页面');
    if (!isBili) {
      $('runState').textContent = '仅在 B 站生效';
      return;
    }
    if (!activeTab || activeTab.id === undefined) return;

    $('runState').textContent = '连接中…';
    try {
      chrome.tabs.sendMessage(activeTab.id, { type: 'BGP_GET_STATUS' }, { frameId: 0 }, function (res) {
        if (chrome.runtime.lastError || !res || !res.ok) {
          $('runState').textContent = '请刷新 B 站页面';
          return;
        }
        if (!res.enabled) {
          $('runState').textContent = '已关闭';
        } else if (!res.hasVideo) {
          $('runState').textContent = '未检测到视频';
        } else if (res.turbo) {
          $('runState').textContent = '加速中 ▶▶';
        } else {
          $('runState').textContent = '运行中';
        }
      });
    } catch (e) {
      $('runState').textContent = '请刷新 B 站页面';
    }
  }

  /* ---------------------------- 手柄轮询 ---------------------------- */
  function startPadPolling() {
    var lastText = '';

    function tick() {
      padTimer = requestAnimationFrame(tick);
      var pads = null;
      try { pads = navigator.getGamepads ? navigator.getGamepads() : null; } catch (e) { pads = null; }
      var pad = M.pickPad(pads, config.gamepadIndex);
      var text = pad ? shortPadName(pad.id) : '未检测到手柄';
      if (text === lastText) return;
      lastText = text;

      var el = $('padState');
      el.textContent = '';
      var dot = document.createElement('span');
      dot.className = 'dot' + (pad ? ' on' : '');
      el.appendChild(dot);
      el.appendChild(document.createTextNode(text));
    }

    cancelAnimationFrame(padTimer);
    padTimer = requestAnimationFrame(tick);
  }

  /* ---------------------------- 交互 ---------------------------- */
  $('enabled').addEventListener('change', function () {
    config.enabled = this.checked;
    config = M.normalizeConfig(config);
    saveConfig();
    if (isBili && activeTab && activeTab.id !== undefined) {
      try {
        chrome.tabs.sendMessage(activeTab.id, { type: 'BGP_TOGGLE', enabled: config.enabled }, { frameId: 0 }, function () {
          if (chrome.runtime.lastError) return;
        });
      } catch (e) { /* ignore */ }
    }
  });

  $('openOptions').addEventListener('click', function () {
    try { chrome.runtime.openOptionsPage(); } catch (e) { /* ignore */ }
    window.close();
  });

  $('openBili').addEventListener('click', function () {
    try { chrome.tabs.create({ url: 'https://www.bilibili.com' }); } catch (e) { /* ignore */ }
    window.close();
  });

  /* ---------------------------- 启动 ---------------------------- */
  function init() {
    renderVersion();
    storageGet([D.STORAGE_KEY]).then(function (items) {
      config = M.normalizeConfig(items[D.STORAGE_KEY]);
      render();
      startPadPolling();
    });

    chrome.tabs.query({ active: true, currentWindow: true }, function (tabs) {
      activeTab = tabs && tabs[0];
      refreshPage();
    });
  }

  init();
})();
