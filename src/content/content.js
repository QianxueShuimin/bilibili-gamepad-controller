/*!
 * B站手柄助手 · content script
 *
 * 只做一件核心的事：把手柄按键「翻译」成播放器能识别的键盘事件。
 *   - 点按类动作（播放暂停、弹幕开关…）：模拟 keydown + keyup
 *   - 长按类动作（→ 快进、↑ 音量…）：模拟 keydown + 系统节奏的重复 keydown + keyup
 *     → B 站播放器自己的「长按 → 进 3.0 倍速」逻辑就会被触发
 *   - 兜底类动作（RT 按住 3.0×、直接快进）：直接操作 <video>，不依赖播放器是否响应合成事件
 *
 * 顶层框架负责轮询手柄（Gamepad API 只对获得焦点的文档暴露数据），
 * 若播放器在 iframe 内，则通过 postMessage 把动作中继给子框架执行。
 */
(function () {
  'use strict';

  var D = window.BiliGamepadDefaults;
  var M = window.BiliGamepadMapping;
  var K = window.BiliGamepadKeys;
  if (!D || !M || !K) return;
  if (window.__BGP_CONTENT_LOADED__) return;
  window.__BGP_CONTENT_LOADED__ = true;

  var VERSION = '1.0.0';
  var IS_TOP = window.top === window;
  var TOAST_MS = 1500;
  var VIDEO_CACHE_MS = 600;
  var FAKE_PAD_TTL_MS = 3000;
  var AUTO_FALLBACK_DELAY = 700;
  var RELAY_TAG = '__BGP_RELAY_V1__';

  var WEB_FULLSCREEN_SELECTORS = [
    '.bpx-player-ctrl-web',
    '.bilibili-player-video-btn-widescreen',
    '.squirtle-video-widescreen'
  ];
  var PREV_EPISODE_SELECTORS = [
    '.bpx-player-ctrl-prev',
    '.bilibili-player-video-btn-prev',
    '.squirtle-video-prev'
  ];
  var NEXT_EPISODE_SELECTORS = [
    '.bpx-player-ctrl-next',
    '.bilibili-player-video-btn-next',
    '.squirtle-video-next'
  ];

  var config = M.normalizeConfig(null);
  var engine = M.createEngine({ config: config });
  /** actionId -> { action, count, keyDef, prevRate } */
  var heldActions = new Map();
  var fakePad = null;
  var videoCache = { at: 0, video: null };
  var lastStatusKey = '';
  var lastPadConnected = false;
  var connectHintShown = false;
  var turboState = null;
  var rafId = 0;
  var pageHidden = false;
  /** 关闭状态下用于检测「开关按键」的边缘触发 */
  var disabledPrevSources = new Set();

  var hud = {
    root: null, shadow: null, wrapEl: null,
    statusEl: null, statusNameEl: null, toastEl: null, turboEl: null,
    toastTimer: 0, created: false
  };

  function debug() {
    try {
      if (window.__BGP_VERBOSE__) {
        console.debug.apply(console, ['[B站手柄助手]'].concat([].slice.call(arguments)));
      }
    } catch (e) { /* ignore */ }
  }

  /* ================================================================== *
   * 存储
   * ================================================================== */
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

  function storageSet(obj) {
    return new Promise(function (resolve) {
      try {
        var ret = chrome.storage.local.set(obj, function () { resolve(true); });
        if (ret && typeof ret.then === 'function') {
          ret.then(function () { resolve(true); }, function () { resolve(false); });
        }
      } catch (e) { resolve(false); }
    });
  }

  /* ================================================================== *
   * 视频元素
   * ================================================================== */
  function findMainVideo() {
    var list = document.querySelectorAll('video');
    if (!list.length) return null;

    var player = K.findPlayerContainer(document);
    if (player) {
      var inside = player.querySelector('video');
      if (inside) return inside;
    }

    var best = null;
    var bestArea = 0;
    for (var i = 0; i < list.length; i++) {
      var v = list[i];
      var w = v.offsetWidth || v.clientWidth || 0;
      var h = v.offsetHeight || v.clientHeight || 0;
      if (w <= 0 || h <= 0) continue;
      var area = w * h;
      if (area > bestArea) { bestArea = area; best = v; }
    }
    return best || list[0];
  }

  function pageHasVideoCached() {
    var now = performance.now();
    if (now - videoCache.at < VIDEO_CACHE_MS) return !!videoCache.video;
    videoCache.at = now;
    videoCache.video = findMainVideo();
    return !!videoCache.video;
  }

  /** 页面上是否存在可操作的播放器（非视频页不劫持方向键，避免翻页） */
  function hasPlayerTarget() {
    return !!(K.findPlayerContainer(document) || findMainVideo());
  }

  /* ================================================================== *
   * HUD（悬浮提示，Shadow DOM 隔离样式）
   * ================================================================== */
  var HUD_HTML = [
    '<style>',
    '  .bgp-wrap { position: fixed; z-index: 2147483647; display: flex; flex-direction: column; gap: 6px;',
    '    pointer-events: none; font: 12px/1.5 -apple-system, BlinkMacSystemFont, "Segoe UI", "Microsoft YaHei", sans-serif;',
    '    -webkit-font-smoothing: antialiased; transition: opacity .18s ease; }',
    '  .bgp-wrap.pos-bottom-right { right: 14px; bottom: 14px; align-items: flex-end; }',
    '  .bgp-wrap.pos-bottom-left  { left: 14px;  bottom: 14px; align-items: flex-start; }',
    '  .bgp-wrap.pos-top-right    { right: 14px; top: 14px;    align-items: flex-end; }',
    '  .bgp-wrap.pos-top-left     { left: 14px;  top: 14px;    align-items: flex-start; }',
    '  .bgp-status { display: flex; align-items: center; gap: 6px; padding: 5px 10px; border-radius: 999px;',
    '    color: #e8ebf2; background: rgba(17,20,26,.66); backdrop-filter: blur(8px);',
    '    box-shadow: 0 2px 12px rgba(0,0,0,.28); opacity: .5; transition: opacity .2s ease; }',
    '  .bgp-dot { width: 6px; height: 6px; border-radius: 50%; background: #9aa3b2; box-shadow: 0 0 0 2px rgba(255,255,255,.08); }',
    '  .bgp-status.on .bgp-dot { background: #3ddc84; }',
    '  .bgp-toast { padding: 6px 11px; border-radius: 8px; color: #fff; font-weight: 600;',
    '    background: rgba(0,161,214,.94); box-shadow: 0 4px 18px rgba(0,0,0,.3);',
    '    opacity: 0; transform: translateY(6px); transition: opacity .16s ease, transform .16s ease; max-width: 60vw; }',
    '  .bgp-toast.show { opacity: 1; transform: translateY(0); }',
    '  .bgp-turbo { display: none; align-items: center; gap: 6px; padding: 6px 12px; border-radius: 8px; color: #fff;',
    '    font-weight: 700; letter-spacing: .3px; background: linear-gradient(90deg, #fb7299, #ff9db4);',
    '    box-shadow: 0 4px 18px rgba(251,114,153,.42); }',
    '  .bgp-turbo.show { display: flex; animation: bgpPulse 1.1s ease-in-out infinite; }',
    '  @keyframes bgpPulse { 0%,100% { opacity: 1; } 50% { opacity: .72; } }',
    '</style>',
    '<div class="bgp-wrap pos-bottom-right">',
    '  <div class="bgp-turbo"></div>',
    '  <div class="bgp-toast"></div>',
    '  <div class="bgp-status"><span class="bgp-dot"></span><span class="bgp-status-name">未检测到手柄</span></div>',
    '</div>'
  ].join('\n');

  function ensureHudRoot() {
    if (!IS_TOP) return null;
    if (hud.created && hud.root && hud.root.isConnected) return hud;
    if (!document.body) return null;

    var root = document.createElement('div');
    root.id = '__bgp_hud__';
    root.setAttribute('aria-hidden', 'true');
    var shadow = root.attachShadow({ mode: 'closed' });
    shadow.innerHTML = HUD_HTML;
    document.body.appendChild(root);

    hud.root = root;
    hud.shadow = shadow;
    hud.wrapEl = shadow.querySelector('.bgp-wrap');
    hud.statusEl = shadow.querySelector('.bgp-status');
    hud.statusNameEl = shadow.querySelector('.bgp-status-name');
    hud.toastEl = shadow.querySelector('.bgp-toast');
    hud.turboEl = shadow.querySelector('.bgp-turbo');
    hud.created = true;
    applyHudPosition();
    return hud;
  }

  function applyHudPosition() {
    if (!hud.wrapEl) return;
    hud.wrapEl.className = 'bgp-wrap pos-' + (config.hud.position || 'bottom-right');
  }

  function ensureHudVisible() {
    var host = ensureHudRoot();
    if (!host) return null;
    var visible = config.hud.enabled && pageHasVideoCached();
    host.root.style.display = visible ? '' : 'none';
    return visible ? host : null;
  }

  function showToast(text) {
    if (!config.hud.enabled) return;
    var host = ensureHudVisible();
    if (!host) return;
    host.toastEl.textContent = text;
    host.toastEl.classList.add('show');
    clearTimeout(hud.toastTimer);
    hud.toastTimer = setTimeout(function () {
      if (hud.toastEl) hud.toastEl.classList.remove('show');
    }, TOAST_MS);
  }

  function showActionHint(action) {
    if (!action) return;
    var text = action.label;
    if (action.kind === 'key') {
      var def = D.resolveKey(action, config);
      var label = D.keyLabel(def);
      if (label && label !== '—') text += ' · ' + label;
    }
    showToast(text);
  }

  function setTurboBadge(active) {
    if (!IS_TOP) return;
    var host = ensureHudVisible();
    if (!host) return;
    if (active) {
      host.turboEl.textContent = '▶▶ ' + Number(config.turbo.speed).toFixed(1) + '× 加速中';
      host.turboEl.classList.add('show');
    } else {
      host.turboEl.classList.remove('show');
    }
  }

  function shortPadName(id) {
    if (!id) return '游戏手柄';
    var name = String(id).split('(')[0].trim();
    return name || '游戏手柄';
  }

  function updateHudStatus(pad) {
    if (!IS_TOP) return;
    var host = ensureHudVisible();
    if (!host) {
      lastStatusKey = '';
      return;
    }
    var key = (config.enabled ? '1' : '0') + '|' +
      (pad ? String(pad.id || 'pad') : 'none') + '|' +
      (config.hud.showStatus ? '1' : '0');
    if (key === lastStatusKey) return;
    lastStatusKey = key;

    host.statusEl.style.display = config.hud.showStatus ? '' : 'none';
    if (!config.enabled) {
      host.statusEl.classList.remove('on');
      host.statusNameEl.textContent = '手柄映射已关闭 · 按 ' + toggleSourceLabel() + ' 开启';
    } else if (pad) {
      host.statusEl.classList.add('on');
      host.statusNameEl.textContent = '已连接 · ' + shortPadName(pad.id);
    } else {
      host.statusEl.classList.remove('on');
      host.statusNameEl.textContent = '未检测到手柄';
    }
  }

  /** 手柄开关键的名称（用于 HUD 提示） */
  function toggleSourceLabel() {
    var mapping = config.mapping || {};
    var sources = Object.keys(mapping);
    for (var i = 0; i < sources.length; i++) {
      if (mapping[sources[i]] === 'toggleEnabled') return D.sourceLabel(sources[i]);
    }
    return '手柄开关键 / 快捷键';
  }

  /** 开 / 关手柄映射（写入 storage，所有页面与扩展界面通过 storage 同步） */
  var togglePendingAt = 0;

  function setEnabled(next, reason) {
    var target = !!next;
    if (config.enabled === target) return;
    var now = Date.now();
    if (now - togglePendingAt < 350) return; // 防抖，避免 storage 同步前的连点
    togglePendingAt = now;

    var payload = M.normalizeConfig(config);
    payload.enabled = target;
    storageSet({ [D.STORAGE_KEY]: payload });
    debug('set enabled:', target, reason || '');
  }

  /* ================================================================== *
   * 动作执行
   * ================================================================== */
  function dispatchOptions() {
    return { mode: config.dispatchTarget, doc: document };
  }

  function retainAction(action, source) {
    var entry = {
      action: action,
      actionId: action.id,
      count: 1,
      keyDef: null,
      prevRate: null,
      lastSource: source || ''
    };
    heldActions.set(action.id, entry);
    return entry;
  }

  function releaseAction(actionId) {
    var entry = heldActions.get(actionId);
    if (!entry) return null;
    entry.count -= 1;
    if (entry.count > 0) return null;
    heldActions.delete(actionId);
    return entry;
  }

  /** 中继：把动作事件广播给子框架（播放器在 iframe 里时由子框架执行） */
  function relayEvent(type, actionId, source) {
    if (!IS_TOP) return;
    var frames = document.querySelectorAll('iframe');
    if (!frames.length) return;
    var message = { __bgp: RELAY_TAG, type: type, actionId: actionId, source: source || '' };
    for (var i = 0; i < frames.length; i++) {
      try {
        if (frames[i].contentWindow) frames[i].contentWindow.postMessage(message, '*');
      } catch (e) { /* 跨域/已卸载，忽略 */ }
    }
  }

  function handleActionEvent(type, actionId, source) {
    var action = D.ACTION_MAP[actionId];
    if (!action || action.kind === 'none') return;

    if (type === 'start') {
      // UI 类动作（HUD 开关）只在顶层框架响应，避免被中继到子框架里重复执行
      if (action.kind === 'ui') {
        if (!IS_TOP) return;
        if (action.op === 'hud') {
          toggleHud();
          showActionHint(action);
        } else if (action.op === 'enabled') {
          // 提示由 applyConfig 在 storage 同步完成后统一弹出，避免重复
          setEnabled(!config.enabled, 'gamepad');
        }
        return;
      }
      // 非视频页不劫持方向键，避免页面被滚动
      if (!hasPlayerTarget()) return;

      var existing = heldActions.get(action.id);
      if (existing) {
        existing.count += 1;
        return;
      }
      var entry = retainAction(action, source);

      if (action.kind === 'key') {
        var def = D.resolveKey(action, config);
        if (!def) { heldActions.delete(action.id); return; }
        entry.keyDef = def;
        if (action.mode === 'tap') {
          heldActions.delete(action.id);
          K.tap(def, dispatchOptions());
        } else {
          K.keyDown(def, dispatchOptions());
          scheduleDirectFallback(entry);
        }
      } else if (action.kind === 'turbo') {
        entry.prevRate = startTurbo();
      } else if (action.kind === 'video') {
        runVideoAction(action, entry);
        if (action.mode === 'tap') heldActions.delete(action.id);
      }
      showActionHint(action);
      return;
    }

    if (type === 'repeat') {
      var held = heldActions.get(actionId);
      if (!held) return;
      if (held.action.kind === 'key' && held.action.mode === 'hold' && held.keyDef) {
        var opts = dispatchOptions();
        opts.repeat = true;
        K.keyDown(held.keyDef, opts);
      } else if (held.action.kind === 'video' && held.action.mode === 'hold') {
        runVideoAction(held.action, held);
      }
      return;
    }

    if (type === 'end') {
      var released = releaseAction(actionId);
      if (!released) return;
      cancelDirectFallback(released);
      if (released.action.kind === 'key' && released.action.mode === 'hold' && released.keyDef) {
        K.keyUp(released.keyDef, dispatchOptions());
      } else if (released.action.kind === 'turbo') {
        stopTurbo();
      }
    }
  }

  /** 释放所有按住状态（切后台 / 配置变更 / 手柄断开时防止按键卡住） */
  function releaseAllActions(reason) {
    try { engine.reset(); } catch (e) { /* ignore */ }
    heldActions.forEach(function (entry) {
      try {
        cancelDirectFallback(entry);
        if (entry.action.kind === 'key' && entry.action.mode === 'hold' && entry.keyDef) {
          K.keyUp(entry.keyDef, dispatchOptions());
        } else if (entry.action.kind === 'turbo') {
          stopTurbo();
        }
      } catch (e) { /* ignore */ }
    });
    heldActions.clear();
    if (reason) debug('release all:', reason);
  }

  /* ================================================================== *
   * 直接控制 <video>（兜底方案）
   * ================================================================== */
  function startTurbo() {
    var video = findMainVideo();
    if (!video) return null;
    var prev = video.playbackRate;
    try { video.playbackRate = Number(config.turbo.speed) || 3; } catch (e) { return null; }
    turboState = { video: video, prevRate: prev };
    setTurboBadge(true);
    return prev;
  }

  function stopTurbo() {
    if (!turboState) return;
    try {
      if (turboState.video) turboState.video.playbackRate = turboState.prevRate;
    } catch (e) { /* ignore */ }
    turboState = null;
    setTurboBadge(false);
  }

  /**
   * 自动兜底：长按「快进」类动作 700ms 后，如果播放速率没有变化，
   * 说明 B 站原生「长按 → 3.0×」没有生效（不同版本/页面可能不启用），
   * 这时直接把 playbackRate 拉到目标倍速，保证用户始终能加速；松开时恢复。
   */
  function scheduleDirectFallback(entry) {
    if (!entry || !entry.action || entry.action.directFallback !== 'turbo') return;
    if (!config.turbo.autoFallback) return;
    var video = findMainVideo();
    if (!video) return;

    entry.fallbackBaseRate = video.playbackRate;
    entry.fallbackTimer = setTimeout(function () {
      entry.fallbackTimer = 0;
      if (!heldActions.has(entry.actionId)) return;
      if (turboState) return;
      var current = findMainVideo();
      if (!current) return;
      if (Math.abs(current.playbackRate - entry.fallbackBaseRate) > 0.01) return;

      entry.fallbackRate = Number(config.turbo.speed) || 3;
      try {
        current.playbackRate = entry.fallbackRate;
      } catch (e) {
        return;
      }
      entry.fallbackActive = true;
      setTurboBadge(true);
      showToast('B 站原生加速未生效，已自动切换「直接加速」');
    }, AUTO_FALLBACK_DELAY);
  }

  function cancelDirectFallback(entry) {
    if (!entry) return;
    if (entry.fallbackTimer) {
      clearTimeout(entry.fallbackTimer);
      entry.fallbackTimer = 0;
    }
    if (!entry.fallbackActive) return;
    entry.fallbackActive = false;
    try {
      var video = findMainVideo();
      if (video && Math.abs(video.playbackRate - (entry.fallbackRate || 0)) < 0.01) {
        video.playbackRate = entry.fallbackBaseRate || 1;
      }
    } catch (e) { /* ignore */ }
    if (!turboState) setTurboBadge(false);
  }

  function seekBy(delta) {
    var video = findMainVideo();
    if (!video) return;
    var duration = isFinite(video.duration) && video.duration > 0 ? video.duration : Infinity;
    var next = video.currentTime + Number(delta || 0);
    video.currentTime = Math.max(0, Math.min(duration, next));
  }

  function adjustVolume(delta) {
    var video = findMainVideo();
    if (!video) return;
    if (video.muted) video.muted = false;
    video.volume = M.clamp((video.volume || 0) + Number(delta || 0), 0, 1);
  }

  function togglePlayPause() {
    var video = findMainVideo();
    if (!video) return;
    try {
      if (video.paused) {
        var p = video.play();
        if (p && typeof p.catch === 'function') p.catch(function () { /* 自动播放策略 */ });
      } else {
        video.pause();
      }
    } catch (e) { /* ignore */ }
  }

  function toggleMuteDirect() {
    var video = findMainVideo();
    if (!video) return;
    video.muted = !video.muted;
  }

  function clickFirst(selectors) {
    for (var i = 0; i < selectors.length; i++) {
      var el = document.querySelector(selectors[i]);
      if (el && typeof el.click === 'function') {
        el.click();
        return true;
      }
    }
    return false;
  }

  function webFullscreenButton() {
    return clickFirst(WEB_FULLSCREEN_SELECTORS);
  }

  function fallbackWebFullscreen(hint) {
    var ok = webFullscreenButton();
    if (!ok) {
      showToast('未找到播放器全屏按钮');
      return;
    }
    if (hint) showToast(hint);
  }

  function exitFullscreen() {
    if (document.fullscreenElement) {
      try {
        var p = document.exitFullscreen();
        if (p && typeof p.catch === 'function') p.catch(function () { /* ignore */ });
      } catch (e) { /* ignore */ }
      return;
    }
    // 网页全屏是播放器的 CSS 状态，再点一次按钮退出
    webFullscreenButton();
  }

  /**
   * 智能全屏：优先真全屏；手柄输入不属于浏览器「用户手势」，
   * requestFullscreen 大概率被拒绝，此时自动退化为播放器的网页全屏。
   */
  function smartFullscreen() {
    if (document.fullscreenElement) { exitFullscreen(); return; }

    var target = K.findPlayerContainer(document) || document.documentElement;
    var timer = 0;
    var fallback = function () {
      clearTimeout(timer);
      fallbackWebFullscreen('浏览器限制：手柄无法触发真全屏，已切换为网页全屏');
    };

    try {
      if (!target || typeof target.requestFullscreen !== 'function') { fallback(); return; }
      var promise = target.requestFullscreen();
      if (promise && typeof promise.then === 'function') {
        promise.then(null, fallback);
        // 某些环境不拒绝也不进入全屏，留一个兜底
        timer = setTimeout(function () {
          if (!document.fullscreenElement) fallback();
        }, 700);
      } else {
        fallback();
      }
    } catch (e) {
      fallback();
    }
  }

  function clickEpisode(dir) {
    var selectors = dir < 0 ? PREV_EPISODE_SELECTORS : NEXT_EPISODE_SELECTORS;
    if (!clickFirst(selectors)) {
      showToast(dir < 0 ? '未找到「上一集」按钮' : '未找到「下一集」按钮');
    }
  }

  function runVideoAction(action, entry) {
    switch (action.op) {
      case 'playPause': togglePlayPause(); break;
      case 'seek': seekBy(action.delta); break;
      case 'volume': adjustVolume(action.delta); break;
      case 'mute': toggleMuteDirect(); break;
      case 'fullscreen': smartFullscreen(); break;
      case 'exitFullscreen': exitFullscreen(); break;
      case 'webFullscreen': webFullscreenButton(); break;
      case 'episode': clickEpisode(action.dir); break;
      default: break;
    }
  }

  /* ================================================================== *
   * HUD 开关
   * ================================================================== */
  function toggleHud() {
    config.hud.enabled = !config.hud.enabled;
    lastStatusKey = '';
    if (!config.hud.enabled) {
      var host = ensureHudRoot();
      if (host) host.root.style.display = 'none';
      showToast('手柄提示已隐藏');
    } else {
      ensureHudVisible();
      showToast('手柄提示已显示');
    }
    storageSet({ [D.STORAGE_KEY]: config });
  }

  /* ================================================================== *
   * 手柄轮询
   * ================================================================== */
  function safeGamepads() {
    try {
      return navigator.getGamepads ? navigator.getGamepads() : null;
    } catch (e) {
      return null;
    }
  }

  function currentPad() {
    var now = performance.now();
    if (fakePad && now < fakePad.expiresAt) return fakePad.pad;
    return M.pickPad(safeGamepads(), config.gamepadIndex);
  }

  /**
   * 关闭状态下仍允许用「开关按键」重新开启，
   * 否则关掉之后就再也没法用手柄打开了（键盘快捷键仍可用）。
   */
  function detectToggleWhileDisabled(pad) {
    var sources = M.collectSources(pad, config.deadzone);
    if (sources.size) {
      sources.forEach(function (source) {
        if (disabledPrevSources.has(source)) return;
        if (config.mapping[source] === 'toggleEnabled') setEnabled(true, 'gamepad-while-disabled');
      });
    }
    disabledPrevSources = sources;
  }

  function frame(timestamp) {
    rafId = requestAnimationFrame(frame);
    if (!IS_TOP || pageHidden) return;

    var pad = currentPad();

    if (!config.enabled) {
      // 关闭期间只做两件事：显示「已关闭」状态，以及检测开关按键以便重新开启
      detectToggleWhileDisabled(pad);
      updateHudStatus(pad);
      return;
    }

    var events;
    try {
      events = engine.update(pad, timestamp);
    } catch (e) {
      debug('engine error', e);
      return;
    }

    for (var i = 0; i < events.length; i++) {
      var ev = events[i];
      if (ev.type === 'start' || ev.type === 'end') relayEvent(ev.type, ev.actionId, ev.source);
      else relayEvent('repeat', ev.actionId, ev.source);
      handleActionEvent(ev.type, ev.actionId, ev.source);
    }

    if (pad && !lastPadConnected) {
      lastPadConnected = true;
      if (!connectHintShown) {
        connectHintShown = true;
        showToast('🎮 已连接：' + shortPadName(pad.id) + ' · 长按 RB / D-Pad→ 可 3.0× 快进');
      }
    } else if (!pad) {
      lastPadConnected = false;
    }
    updateHudStatus(pad);
  }

  /* ================================================================== *
   * 配置
   * ================================================================== */
  function applyConfig(next, reason) {
    var previousEnabled = config ? config.enabled : true;
    releaseAllActions('config:' + (reason || 'update'));
    config = M.normalizeConfig(next);
    engine.setConfig(config);
    // 关闭时把「当前仍按住的按键」记为已触发，避免同一次按住立刻把开关又打开
    disabledPrevSources = config.enabled ? new Set() : M.collectSources(currentPad(), config.deadzone);
    lastStatusKey = '';
    applyHudPosition();
    ensureHudVisible();

    // 开关状态变化（手柄按键 / 键盘快捷键 / 弹窗开关都会走到这里）统一给 HUD 提示
    if (reason === 'storage' && previousEnabled !== config.enabled) {
      if (config.enabled) {
        showToast('手柄映射已开启 · ' + toggleSourceLabel() + ' 或快捷键可再次关闭');
      } else {
        showToast('手柄映射已关闭 · 按 ' + toggleSourceLabel() + ' 或快捷键重新开启');
      }
    }
    debug('config applied', config);
  }

  function loadConfig() {
    storageGet([D.STORAGE_KEY]).then(function (items) {
      var stored = items && items[D.STORAGE_KEY];
      var normalized = M.normalizeConfig(stored || null);
      applyConfig(normalized, 'load');
      // 首次使用 / 老版本配置迁移：把规整后的配置写回一次
      if (!stored || JSON.stringify(stored) !== JSON.stringify(normalized)) {
        storageSet({ [D.STORAGE_KEY]: normalized });
      }
    });
  }

  /* ================================================================== *
   * 消息：popup 查询状态 / 设置页虚拟手柄注入
   * ================================================================== */
  function buildStatus() {
    var pad = currentPad();
    return {
      ok: true,
      version: VERSION,
      top: IS_TOP,
      url: location.href,
      enabled: config.enabled,
      hasVideo: pageHasVideoCached(),
      turbo: !!turboState,
      held: Array.from(heldActions.keys()),
      pad: pad ? { index: pad.index, id: pad.id, mapping: pad.mapping || '' } : null
    };
  }

  function handleMessage(message, sender, sendResponse) {
    if (!message || !message.type) return;
    if (message.type === 'BGP_GET_STATUS') {
      sendResponse(buildStatus());
      return;
    }
    if (message.type === 'BGP_FAKE_STATE') {
      if (IS_TOP) {
        if (message.pad) fakePad = { pad: message.pad, expiresAt: performance.now() + FAKE_PAD_TTL_MS };
        else fakePad = null;
      }
      sendResponse({ ok: true, top: IS_TOP });
      return;
    }
    if (message.type === 'BGP_TOGGLE') {
      // 弹窗里的开关：写 storage，由 storage 变更统一触发释放按键 + HUD 提示
      var payload = M.normalizeConfig(config);
      payload.enabled = message.enabled !== false;
      storageSet({ [D.STORAGE_KEY]: payload });
      sendResponse({ ok: true, enabled: payload.enabled });
      return;
    }
  }

  /* ================================================================== *
   * 页面内「开 / 关」快捷键
   * ================================================================== */
  function matchesToggleKey(event) {
    var options = config.keyToggle;
    if (!options || !options.enabled || !options.def || !options.def.key) return false;
    var def = options.def;
    if (!!def.alt !== !!event.altKey) return false;
    if (!!def.shift !== !!event.shiftKey) return false;
    if (!!def.ctrl !== !!event.ctrlKey) return false;
    if (!!def.meta !== !!event.metaKey) return false;
    if (def.code && event.code && def.code === event.code) return true;
    return String(def.key).toLowerCase() === String(event.key || '').toLowerCase();
  }

  function bindKeyToggle() {
    if (!IS_TOP) return;
    document.addEventListener('keydown', function (event) {
      // 只响应真实键盘；扩展自己合成的按键（isTrusted=false）不参与
      if (event.isTrusted === false) return;
      if (!matchesToggleKey(event)) return;
      event.preventDefault();
      event.stopPropagation();
      try {
        chrome.runtime.sendMessage({ type: 'BGP_KEY_TOGGLE' }, function () {
          if (chrome.runtime.lastError) return;
        });
      } catch (e) { /* ignore */ }
    }, true);
  }

  /* ================================================================== *
   * 主世界键盘派发器
   * ================================================================== */
  var mainWorldAttempts = 0;

  /**
   * 请求 background 在本帧的「主世界」注入键盘派发器。
   * 只有主世界构造的事件才能携带 keyCode，B 站播放器依赖这个字段。
   */
  function ensureMainWorldDispatcher() {
    if (!chrome || !chrome.runtime || !chrome.runtime.sendMessage) return;
    if (window.__BGP_MAIN_READY__) return;
    if (mainWorldAttempts >= 8) return;
    mainWorldAttempts += 1;

    try {
      chrome.runtime.sendMessage({ type: 'BGP_INSTALL_MAIN_DISPATCHER' }, function (response) {
        if (chrome.runtime.lastError) {
          setTimeout(ensureMainWorldDispatcher, 800 * mainWorldAttempts);
          return;
        }
        if (response && response.ok) {
          window.__BGP_MAIN_READY__ = true;
          debug('main world dispatcher ready:', response.result);
        } else {
          setTimeout(ensureMainWorldDispatcher, 1200);
        }
      });
    } catch (e) {
      setTimeout(ensureMainWorldDispatcher, 1500);
    }
  }

  /* ================================================================== *
   * 生命周期
   * ================================================================== */
  function init() {
    ensureMainWorldDispatcher();
    bindKeyToggle();

    if (chrome && chrome.storage && chrome.storage.onChanged) {
      chrome.storage.onChanged.addListener(function (changes, area) {
        if (area !== 'local' || !changes[D.STORAGE_KEY]) return;
        applyConfig(changes[D.STORAGE_KEY].newValue, 'storage');
      });
    }
    if (chrome && chrome.runtime && chrome.runtime.onMessage) {
      chrome.runtime.onMessage.addListener(handleMessage);
    }

    document.addEventListener('visibilitychange', function () {
      pageHidden = document.hidden;
      if (pageHidden) releaseAllActions('hidden');
    });
    window.addEventListener('blur', function () { releaseAllActions('blur'); });
    window.addEventListener('pagehide', function () { releaseAllActions('pagehide'); });

    // 子框架只接收中继事件
    if (!IS_TOP) {
      window.addEventListener('message', function (event) {
        if (event.source !== window.parent) return;
        var data = event.data;
        if (!data || data.__bgp !== RELAY_TAG) return;
        handleActionEvent(data.type, data.actionId, data.source);
      });
      return;
    }

    loadConfig();
    rafId = requestAnimationFrame(frame);
    debug('content ready', location.href);
  }

  init();
})();
