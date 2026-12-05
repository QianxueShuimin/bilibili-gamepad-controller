/*!
 * B站手柄助手 · service worker
 *
 * 职责：
 *   1. 首次安装时初始化配置、打开设置页做引导
 *   2. 向页面「主世界」注入键盘事件派发器
 *
 * 为什么需要主世界派发器？
 *   content script 运行在隔离世界，它创建的 KeyboardEvent 一旦交给页面（主世界）处理，
 *   页面读到的 keyCode/which 恒为 0 —— 而 B 站播放器用的是旧版 keyCode 判断快捷键。
 *   实测：主世界合成事件并补上 keyCode 后，B 站会正常识别（包括长按 → 进 3.0×）。
 *   因此由 background 用 chrome.scripting 在 MAIN world 注入一个常驻派发器，
 *   content script 通过 window.postMessage 把「按键指令」交给它执行。
 */
'use strict';

var STORAGE_KEY = 'bgp.config';
var MAIN_WORLD_CHANNEL = '__BGP_MAIN_KEY_V1__';

/**
 * 注入到页面主世界的派发器（会被序列化后在 MAIN world 执行，不能引用外部变量）。
 */
function installMainDispatcher() {
  if (window.__BGP_MAIN_DISPATCHER__) return 'already';

  var CHANNEL = '__BGP_MAIN_KEY_V1__';
  var PLAYER_SELECTORS = [
    '.bpx-player-container',
    '.bpx-player-primary-area',
    '.bilibili-player',
    '#bilibili-player',
    '.mplayer',
    '.live-player-container',
    '.bilibili-live-player'
  ];

  function findPlayer() {
    for (var i = 0; i < PLAYER_SELECTORS.length; i++) {
      var element = document.querySelector(PLAYER_SELECTORS[i]);
      if (element) return element;
    }
    return null;
  }

  function resolveTarget(mode) {
    if (mode === 'document') return document;
    if (mode === 'body') return document.body || document.documentElement;
    if (mode === 'player') return findPlayer() || document.body || document.documentElement;

    var player = findPlayer();
    if (player) return player;
    var active = document.activeElement;
    if (active && active !== document.body && active !== document.documentElement) return active;
    return document.body || document.documentElement;
  }

  function createKeyEvent(item) {
    var keyCode = Number(item.keyCode) || 0;
    var event = new KeyboardEvent(item.type, {
      key: item.key || '',
      code: item.code || '',
      bubbles: true,
      cancelable: true,
      composed: true,
      repeat: !!item.repeat,
      isComposing: false,
      view: window
    });

    // 关键一步：补上旧版播放器依赖的 keyCode / which
    try { Object.defineProperty(event, 'keyCode', { get: function () { return keyCode; } }); } catch (error) { /* ignore */ }
    try { Object.defineProperty(event, 'which', { get: function () { return keyCode; } }); } catch (error) { /* ignore */ }
    try {
      Object.defineProperty(event, 'charCode', {
        get: function () { return item.type === 'keypress' ? keyCode : 0; }
      });
    } catch (error) { /* ignore */ }
    return event;
  }

  window.addEventListener('message', function (messageEvent) {
    if (messageEvent.source !== window) return;
    var data = messageEvent.data;
    if (!data || data.__bgpKey !== CHANNEL || !data.events || !data.events.length) return;

    var target = resolveTarget(data.target);
    if (!target) return;
    for (var i = 0; i < data.events.length; i += 1) {
      target.dispatchEvent(createKeyEvent(data.events[i]));
    }
  });

  window.__BGP_MAIN_DISPATCHER__ = true;
  return 'installed';
}

/* ------------------------------------------------------------------ *
 * 消息：content script 请求注入主世界派发器
 * ------------------------------------------------------------------ */
/* ------------------------------------------------------------------ *
 * 开关：手柄按键 / 键盘快捷键 / 扩展界面 都走同一套 storage 状态
 * ------------------------------------------------------------------ */
var COMMAND_TOGGLE = 'toggle-bili-gamepad';

function readConfig() {
  return chrome.storage.local.get(STORAGE_KEY).then(function (items) {
    return (items && items[STORAGE_KEY]) || {};
  }).catch(function () {
    return {};
  });
}

/** 翻转 enabled 并写回 storage；返回新状态 */
function toggleEnabled() {
  return readConfig().then(function (config) {
    var current = config.enabled !== false;
    config.enabled = !current;
    return chrome.storage.local.set({ [STORAGE_KEY]: config }).then(function () {
      syncBadge(config.enabled);
      return config.enabled;
    });
  });
}

/**
 * 带去抖的开关请求：键盘快捷键可能同时经过
 * 「浏览器命令」与「页面内快捷键」两条路径，去抖可避免一次按键切换两次。
 */
var lastToggleAt = 0;

function requestToggle(source) {
  var now = Date.now();
  if (now - lastToggleAt < 450) {
    return Promise.resolve(null);
  }
  lastToggleAt = now;
  return toggleEnabled();
}

/** 扩展图标角标：关闭时显示 OFF */
function syncBadge(enabled) {
  try {
    chrome.action.setBadgeText({ text: enabled ? '' : 'OFF' });
    if (!enabled) chrome.action.setBadgeBackgroundColor({ color: '#9aa3b2' });
  } catch (error) { /* ignore */ }
}

/* ------------------------------------------------------------------ *
 * 键盘快捷键（默认 Alt+Shift+B，可在 edge://extensions/shortcuts 改）
 * ------------------------------------------------------------------ */
if (chrome.commands && chrome.commands.onCommand) {
  chrome.commands.onCommand.addListener(function (command) {
    if (command !== COMMAND_TOGGLE) return;
    requestToggle('command').catch(function () { /* ignore */ });
  });
}

chrome.storage.onChanged.addListener(function (changes, area) {
  if (area !== 'local' || !changes[STORAGE_KEY]) return;
  var next = changes[STORAGE_KEY].newValue || {};
  syncBadge(next.enabled !== false);
});

readConfig().then(function (config) { syncBadge(config.enabled !== false); });

/* ------------------------------------------------------------------ *
 * 消息
 * ------------------------------------------------------------------ */
chrome.runtime.onMessage.addListener(function (message, sender, sendResponse) {
  if (!message || !message.type) return undefined;

  // 页面内快捷键（content script 检测到真实按键后转发到这里）
  if (message.type === 'BGP_KEY_TOGGLE') {
    requestToggle('page-key').then(function (enabled) {
      sendResponse({ ok: true, enabled: enabled, skipped: enabled === null });
    }, function (error) {
      sendResponse({ ok: false, error: String((error && error.message) || error) });
    });
    return true;
  }

  // 扩展界面 / 测试：切换开关
  if (message.type === 'BGP_TOGGLE') {
    requestToggle('ui').then(function (enabled) {
      sendResponse({ ok: true, enabled: enabled, skipped: enabled === null });
    }, function (error) {
      sendResponse({ ok: false, error: String((error && error.message) || error) });
    });
    return true;
  }

  // 设置页：读取当前快捷键
  if (message.type === 'BGP_GET_COMMANDS') {
    try {
      chrome.commands.getAll().then(function (list) {
        sendResponse({
          ok: true,
          commands: (list || []).map(function (command) {
            return { name: command.name, shortcut: command.shortcut, description: command.description };
          })
        });
      }, function () {
        sendResponse({ ok: false, commands: [] });
      });
    } catch (error) {
      sendResponse({ ok: false, commands: [] });
    }
    return true;
  }

  if (message.type !== 'BGP_INSTALL_MAIN_DISPATCHER') return undefined;

  var tabId = sender.tab && sender.tab.id;
  var frameId = typeof sender.frameId === 'number' ? sender.frameId : 0;
  if (tabId === undefined || tabId === null) {
    sendResponse({ ok: false, error: 'no-tab' });
    return undefined;
  }

  try {
    chrome.scripting.executeScript({
      target: { tabId: tabId, frameIds: [frameId] },
      world: 'MAIN',
      func: installMainDispatcher
    }).then(function (results) {
      var value = results && results[0] ? results[0].result : null;
      sendResponse({ ok: true, result: value });
    }).catch(function (error) {
      sendResponse({ ok: false, error: String((error && error.message) || error) });
    });
  } catch (error) {
    sendResponse({ ok: false, error: String((error && error.message) || error) });
    return undefined;
  }
  return true; // 异步响应
});

/* ------------------------------------------------------------------ *
 * 安装引导
 * ------------------------------------------------------------------ */
chrome.runtime.onInstalled.addListener(function (details) {
  chrome.storage.local.get(STORAGE_KEY).then(function (items) {
    if (!items || !items[STORAGE_KEY]) {
      // 写入空对象，真正内容由设置页 / content script 标准化后回填
      return chrome.storage.local.set({ [STORAGE_KEY]: {} });
    }
    return undefined;
  }).catch(function () { /* ignore */ });

  if (details && details.reason === 'install') {
    try {
      chrome.tabs.create({ url: chrome.runtime.getURL('src/pages/options.html') });
    } catch (error) { /* ignore */ }
  }
});

chrome.action.onClicked.addListener(function () {
  try {
    chrome.runtime.openOptionsPage();
  } catch (error) { /* ignore */ }
});
