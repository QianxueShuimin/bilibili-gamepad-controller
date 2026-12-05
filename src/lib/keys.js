/*!
 * B站手柄助手 · 键盘事件合成器
 *
 * 浏览器里用脚本制造的 KeyboardEvent 带有 isTrusted=false。绝大多数播放器
 * （包括 B 站 bpx-player）的快捷键监听并不检查 isTrusted，只要事件本身的
 * key / code / keyCode 正确、并且冒泡到 document / window 就能生效。
 *
 * 本模块负责：
 *   1. 生成尽量「像真的」键盘事件（补齐 keyCode / which / repeat / composed）
 *   2. 选择合适的派发目标（播放器容器 / body / document）
 *   3. 提供 tap（点按）和 down / up（长按）两种发送方式
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory(require('./defaults.js'));
  } else {
    root.BiliGamepadKeys = factory(root.BiliGamepadDefaults);
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function (D) {
  'use strict';

  /** 播放器容器选择器（新老版本 + 番剧 + 直播 + 嵌入播放器） */
  var PLAYER_SELECTORS = [
    '.bpx-player-container',
    '.bpx-player-primary-area',
    '.bilibili-player',
    '#bilibili-player',
    '.mplayer',
    '.live-player-container',
    '.bilibili-live-player'
  ];

  var TAP_KEYUP_DELAY = 30;

  /**
   * 主世界派发通道。
   * 隔离世界创建的 KeyboardEvent 交给主世界读取时 keyCode/which 恒为 0，
   * 而 B 站播放器用旧版 keyCode 判断快捷键，所以优先交给主世界派发器（background 注入）。
   */
  var MAIN_WORLD_CHANNEL = '__BGP_MAIN_KEY_V1__';

  function isMainWorldReady() {
    return typeof window !== 'undefined' && window.__BGP_MAIN_READY__ === true;
  }

  function relayToMainWorld(events, mode) {
    if (!isMainWorldReady()) return false;
    try {
      window.postMessage({
        __bgpKey: MAIN_WORLD_CHANNEL,
        events: events,
        target: mode || 'auto'
      }, '*');
      return true;
    } catch (e) {
      return false;
    }
  }

  function findPlayerContainer(doc) {
    var d = doc || (typeof document !== 'undefined' ? document : null);
    if (!d) return null;
    for (var i = 0; i < PLAYER_SELECTORS.length; i++) {
      var el = d.querySelector(PLAYER_SELECTORS[i]);
      if (el) return el;
    }
    return null;
  }

  /**
   * 决定把键盘事件派发到哪个节点。
   * 派发到播放器容器时，事件会继续冒泡到 document 与 window，
   * 因此同时覆盖「播放器自身监听」和「全局快捷键监听」两种实现。
   */
  function resolveTarget(mode, doc) {
    var d = doc || (typeof document !== 'undefined' ? document : null);
    if (!d) return null;

    var bodyOrRoot = function () { return d.body || d.documentElement; };
    var player = findPlayerContainer(d);

    switch (mode) {
      case 'document':
        return d;
      case 'body':
        return bodyOrRoot();
      case 'player':
        return player || bodyOrRoot();
      case 'auto':
      default: {
        if (player) return player;
        var active = d.activeElement;
        if (active && active !== d.body && active !== d.documentElement) return active;
        return bodyOrRoot();
      }
    }
  }

  /**
   * 构造一个键盘事件。
   * KeyboardEvent 构造函数无法写入 keyCode / which / isTrusted，
   * 这里用 defineProperty 在实例上覆写（Chrome/Edge 可用）。
   */
  function createKeyboardEvent(type, definition, repeat, doc) {
    var view = (doc && doc.defaultView) || (typeof window !== 'undefined' ? window : null);
    var def = definition || {};
    var keyCode = Number(def.keyCode) || 0;

    var init = {
      key: def.key || '',
      code: def.code || '',
      bubbles: true,
      cancelable: true,
      composed: true,
      repeat: !!repeat,
      isComposing: false
    };
    if (view) init.view = view;

    var event = new KeyboardEvent(type, init);

    // 旧版播放器依赖 keyCode / which，构造函数里写不进去，只能实例覆写
    try { Object.defineProperty(event, 'keyCode', { get: function () { return keyCode; } }); } catch (e) { /* ignore */ }
    try { Object.defineProperty(event, 'which', { get: function () { return keyCode; } }); } catch (e) { /* ignore */ }
    try {
      Object.defineProperty(event, 'charCode', {
        get: function () { return type === 'keypress' ? keyCode : 0; }
      });
    } catch (e) { /* ignore */ }
    // 少数播放器会检查 isTrusted；能改就改，改不了也不影响主流程
    try { Object.defineProperty(event, 'isTrusted', { get: function () { return true; } }); } catch (e) { /* ignore */ }

    return event;
  }

  function dispatchKey(type, definition, options) {
    var opts = options || {};
    var doc = opts.doc || (typeof document !== 'undefined' ? document : null);
    if (!doc) throw new Error('dispatchKey: 缺少 document');
    if (!definition || !definition.key) return false;

    // 优先走主世界派发器：只有在那里补的 keyCode 才会被页面（B 站播放器）读到
    if (opts.preferMain !== false && isMainWorldReady()) {
      var relayed = relayToMainWorld([{
        type: type,
        key: definition.key,
        code: definition.code || '',
        keyCode: Number(definition.keyCode) || 0,
        repeat: !!opts.repeat
      }], opts.mode);
      if (relayed) return true;
    }

    var target = opts.target || resolveTarget(opts.mode, doc);
    if (!target) return false;

    var event = createKeyboardEvent(type, definition, opts.repeat, doc);
    target.dispatchEvent(event);
    return true;
  }

  function keyDown(definition, options) {
    return dispatchKey('keydown', definition, options);
  }

  function keyUp(definition, options) {
    return dispatchKey('keyup', definition, options);
  }

  /** 点按：keydown + keyup，中间留一点间隔，更接近真实按键 */
  function tap(definition, options) {
    var opts = options || {};
    if (!keyDown(definition, opts)) return false;
    setTimeout(function () {
      try { keyUp(definition, opts); } catch (e) { /* ignore */ }
    }, typeof opts.holdMs === 'number' ? opts.holdMs : TAP_KEYUP_DELAY);
    return true;
  }

  /** 把真实 KeyboardEvent 转成配置里保存的键位结构（设置页「录制按键」用） */
  function keyDefFromEvent(event) {
    if (!event) return null;
    var key = typeof event.key === 'string' ? event.key : '';
    if (!key || key === 'Unidentified') return null;

    var label;
    if (key === ' ') label = '空格';
    else if (key.length === 1) label = key.toUpperCase();
    else label = key;

    return {
      key: key,
      code: event.code || '',
      keyCode: Number(event.keyCode) || 0,
      label: label
    };
  }

  return {
    PLAYER_SELECTORS: PLAYER_SELECTORS,
    TAP_KEYUP_DELAY: TAP_KEYUP_DELAY,
    MAIN_WORLD_CHANNEL: MAIN_WORLD_CHANNEL,
    isMainWorldReady: isMainWorldReady,
    relayToMainWorld: relayToMainWorld,
    findPlayerContainer: findPlayerContainer,
    resolveTarget: resolveTarget,
    createKeyboardEvent: createKeyboardEvent,
    dispatchKey: dispatchKey,
    keyDown: keyDown,
    keyUp: keyUp,
    tap: tap,
    keyDefFromEvent: keyDefFromEvent
  };
});
