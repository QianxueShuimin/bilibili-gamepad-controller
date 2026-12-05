/*!
 * B站手柄助手 · 手柄映射引擎（纯逻辑，无 DOM 依赖，便于单元测试）
 *
 * 职责：
 *   1. 把手柄快照（Gamepad 对象）翻译成「虚拟输入源」集合
 *      - button:N       按钮 N 被按下
 *      - axis:A+ / A-   摇杆 A 越过死区
 *   2. 根据配置把输入源映射到动作
 *   3. 输出 start / repeat / end 事件流，交给运行时去执行
 *
 * 设计要点：
 *   - 长按重复（repeat）由引擎按「系统键盘重复」节奏产生，用来模拟真实按住按键；
 *     这样播放器的长按判定（例如 B 站长按 → 进 3.0× 倍速）才能被触发。
 *   - 不做任何 I/O，时间由外部传入（now），因此完全可测。
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory(require('./defaults.js'));
  } else {
    root.BiliGamepadMapping = factory(root.BiliGamepadDefaults);
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function (D) {
  'use strict';

  var DISPATCH_TARGETS = ['auto', 'player', 'body', 'document'];
  var HUD_POSITIONS = ['bottom-right', 'bottom-left', 'top-right', 'top-left'];

  function clamp(value, min, max) {
    var n = Number(value);
    if (!isFinite(n)) n = min;
    return Math.min(max, Math.max(min, n));
  }

  function isPlainObject(value) {
    return !!value && typeof value === 'object' && !Array.isArray(value);
  }

  var DEFAULT_TOGGLE_KEY = {
    key: 'b', code: 'KeyB', keyCode: 66,
    alt: true, shift: true, ctrl: false, meta: false,
    label: 'Alt+Shift+B'
  };

  /** 规整「页面内开关快捷键」的定义；非法时回落默认 Alt+Shift+B */
  function normalizeToggleKey(input) {
    if (!isPlainObject(input) || typeof input.key !== 'string' || !input.key.length) {
      return Object.assign({}, DEFAULT_TOGGLE_KEY);
    }

    var key = input.key;
    var def = {
      key: key,
      code: typeof input.code === 'string' ? input.code : '',
      keyCode: parseInt(input.keyCode, 10) || 0,
      alt: input.alt === true,
      shift: input.shift === true,
      ctrl: input.ctrl === true,
      meta: input.meta === true,
      label: typeof input.label === 'string' && input.label ? input.label : key
    };

    // 至少带一个 Alt/Ctrl/Meta，避免把正常打字的按键吃掉
    if (!def.alt && !def.ctrl && !def.meta) return Object.assign({}, DEFAULT_TOGGLE_KEY);
    return def;
  }

  /**
   * 把任意来源（storage / 导入 JSON）的配置规整成合法配置。
   * - 缺字段用默认值补齐
   * - 非法值回落默认值
   * - 新增输入源自动补默认映射（升级兼容）
   */
  function normalizeConfig(input) {
    var def = D.DEFAULT_CONFIG;
    var src = isPlainObject(input) ? input : {};

    var out = {
      version: 2,
      enabled: src.enabled !== false,
      gamepadIndex: (src.gamepadIndex === undefined || src.gamepadIndex === null) ? def.gamepadIndex : src.gamepadIndex,
      deadzone: clamp(src.deadzone === undefined ? def.deadzone : src.deadzone, 0, 0.95),
      dispatchTarget: DISPATCH_TARGETS.indexOf(src.dispatchTarget) >= 0 ? src.dispatchTarget : def.dispatchTarget,
      holdRepeat: {
        enabled: !(src.holdRepeat && src.holdRepeat.enabled === false),
        delay: clamp(src.holdRepeat && src.holdRepeat.delay !== undefined ? src.holdRepeat.delay : def.holdRepeat.delay, 40, 3000),
        interval: clamp(src.holdRepeat && src.holdRepeat.interval !== undefined ? src.holdRepeat.interval : def.holdRepeat.interval, 10, 500)
      },
      turbo: {
        speed: clamp(src.turbo && src.turbo.speed !== undefined ? src.turbo.speed : def.turbo.speed, 1.05, 16),
        autoFallback: !(src.turbo && src.turbo.autoFallback === false)
      },
      hud: {
        enabled: !(src.hud && src.hud.enabled === false),
        showStatus: !(src.hud && src.hud.showStatus === false),
        position: HUD_POSITIONS.indexOf(src.hud && src.hud.position) >= 0 ? src.hud.position : def.hud.position
      },
      keys: {},
      mapping: {},
      keyToggle: {
        enabled: !(src.keyToggle && src.keyToggle.enabled === false),
        def: normalizeToggleKey(src.keyToggle && src.keyToggle.def)
      }
    };

    // 手柄索引：'any' 或 0~15 的整数
    if (out.gamepadIndex !== 'any') {
      var idx = parseInt(out.gamepadIndex, 10);
      out.gamepadIndex = (isFinite(idx) && idx >= 0 && idx < 16) ? idx : 'any';
    }

    // 自定义键位
    if (isPlainObject(src.keys)) {
      Object.keys(src.keys).forEach(function (actionId) {
        if (!D.ACTION_MAP[actionId]) return;
        var k = src.keys[actionId];
        if (isPlainObject(k) && typeof k.key === 'string' && k.key.length) {
          out.keys[actionId] = {
            key: k.key,
            code: typeof k.code === 'string' ? k.code : '',
            keyCode: parseInt(k.keyCode, 10) || 0,
            label: typeof k.label === 'string' && k.label ? k.label : k.key
          };
        }
      });
    }

    // 映射表
    var mappingSrc = isPlainObject(src.mapping) ? src.mapping : {};
    var hasMapping = Object.keys(mappingSrc).length > 0;

    D.allSourceIds().forEach(function (sourceId) {
      var stored = Object.prototype.hasOwnProperty.call(mappingSrc, sourceId) ? mappingSrc[sourceId] : undefined;
      var fallback = hasMapping ? 'none' : def.mapping[sourceId];

      if (typeof stored === 'string' && (D.ACTION_MAP[stored] || stored === 'none')) {
        out.mapping[sourceId] = D.ACTION_MAP[stored] ? stored : 'none';
      } else if (stored === null) {
        out.mapping[sourceId] = 'none';
      } else {
        out.mapping[sourceId] = fallback || 'none';
      }
    });

    // v2 迁移：View 键默认行为由「显示/隐藏 HUD」改为「开 / 关手柄映射（总开关）」
    var inputVersion = parseInt(src.version, 10) || 1;
    if (inputVersion < 2 && out.mapping['button:8'] === 'hudToggle') {
      out.mapping['button:8'] = 'toggleEnabled';
    }

    return out;
  }

  /** 是否需要在按住期间产生 repeat 事件 */
  function shouldRepeat(action, config) {
    if (!action || action.mode !== 'hold') return false;
    if (action.kind === 'key') return !!config.holdRepeat.enabled;
    if (action.kind === 'video') return !!config.holdRepeat.enabled;
    return false;
  }

  /** 从手柄快照中收集所有被触发的输入源 */
  function collectSources(pad, deadzone) {
    var set = new Set();
    if (!pad) return set;

    var buttons = pad.buttons || [];
    for (var i = 0; i < buttons.length; i++) {
      var btn = buttons[i];
      if (!btn) continue;
      var pressed = (btn.pressed === true) || (Number(btn.value) > 0.5);
      if (pressed) set.add('button:' + i);
    }

    var axes = pad.axes || [];
    for (var a = 0; a < axes.length; a++) {
      var v = Number(axes[a]) || 0;
      if (v > deadzone) set.add('axis:' + a + '+');
      else if (v < -deadzone) set.add('axis:' + a + '-');
    }

    return set;
  }

  /** 按配置挑选一个手柄：优先 standard 映射，其次第一个已连接的手柄 */
  function pickPad(pads, gamepadIndex) {
    if (!pads || !pads.length) return null;

    if (gamepadIndex !== 'any' && gamepadIndex !== undefined && gamepadIndex !== null) {
      var picked = pads[gamepadIndex];
      if (picked && picked.connected !== false) return picked;
      return null;
    }

    var fallback = null;
    for (var i = 0; i < pads.length; i++) {
      var pad = pads[i];
      if (!pad || pad.connected === false) continue;
      if (!fallback) fallback = pad;
      if (pad.mapping === 'standard') return pad;
    }
    return fallback;
  }

  /**
   * 创建映射引擎实例。
   * @param {object} options { config }
   */
  function createEngine(options) {
    var config = normalizeConfig(options && options.config);
    /** @type {Map<string, {actionId:string, action:object, pressedAt:number, repeats:number, nextRepeatAt:number, source:string}>} */
    var held = new Map();
    var currentPad = null;

    function reset() {
      held.clear();
      currentPad = null;
    }

    function setConfig(next) {
      config = normalizeConfig(next);
      // 配置变化后，按住状态可能失效，清空并由运行时释放按键
      reset();
    }

    function getConfig() {
      return config;
    }

    /**
     * 推进一帧。
     * @param {Gamepad|null} pad 当前手柄快照（null 表示没有手柄）
     * @param {number} now 时间戳（ms）
     * @returns {Array<{type:'start'|'repeat'|'end', source:string, actionId:string, action:object, ts:number}>}
     */
    function update(pad, now) {
      var events = [];
      if (!config.enabled) {
        return releaseAll(events, now);
      }

      if (!pad) {
        currentPad = null;
        return releaseAll(events, now);
      }

      currentPad = pad;
      var pressed = collectSources(pad, config.deadzone);

      // 1) 松开：先处理释放，保证「按住 A 同时按 B」时顺序合理
      held.forEach(function (state, source) {
        if (!pressed.has(source)) {
          events.push({ type: 'end', source: source, actionId: state.actionId, action: state.action, ts: now });
          held.delete(source);
        }
      });

      // 2) 按下：同帧只触发一次
      pressed.forEach(function (source) {
        if (held.has(source)) return;
        var actionId = config.mapping[source];
        if (!actionId || actionId === 'none') return;
        var action = D.ACTION_MAP[actionId];
        if (!action || action.kind === 'none') return;

        var state = {
          actionId: actionId,
          action: action,
          source: source,
          pressedAt: now,
          repeats: 0,
          nextRepeatAt: now + config.holdRepeat.delay
        };
        held.set(source, state);
        events.push({ type: 'start', source: source, actionId: actionId, action: action, ts: now });
      });

      // 3) 长按重复
      held.forEach(function (state) {
        if (!shouldRepeat(state.action, config)) return;
        var guard = 0;
        while (now >= state.nextRepeatAt && guard < 5) {
          state.repeats += 1;
          state.nextRepeatAt += config.holdRepeat.interval;
          events.push({ type: 'repeat', source: state.source, actionId: state.actionId, action: state.action, ts: now });
          guard += 1;
        }
        // 时间跳跃过大时避免疯狂补发
        if (guard >= 5) state.nextRepeatAt = now + config.holdRepeat.interval;
      });

      return events;
    }

    function releaseAll(events, now) {
      held.forEach(function (state, source) {
        events.push({ type: 'end', source: source, actionId: state.actionId, action: state.action, ts: now });
      });
      held.clear();
      return events;
    }

    /** 当前按住的动作（调试 / HUD 用） */
    function getHeld() {
      var list = [];
      held.forEach(function (state) { list.push({ source: state.source, actionId: state.actionId }); });
      return list;
    }

    return {
      update: update,
      reset: reset,
      setConfig: setConfig,
      getConfig: getConfig,
      getHeld: getHeld,
      releaseAll: function (now) { return releaseAll([], now); }
    };
  }

  return {
    createEngine: createEngine,
    normalizeConfig: normalizeConfig,
    collectSources: collectSources,
    pickPad: pickPad,
    shouldRepeat: shouldRepeat,
    clamp: clamp,
    DISPATCH_TARGETS: DISPATCH_TARGETS,
    HUD_POSITIONS: HUD_POSITIONS
  };
});
