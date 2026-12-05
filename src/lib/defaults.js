/*!
 * B站手柄助手 · 默认配置 / 动作定义 / 输入源定义
 *
 * 该文件设计为「三端通用」：
 *   - content script / 扩展页面：挂载到 window.BiliGamepadDefaults
 *   - Node 单元测试：CommonJS module.exports
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    root.BiliGamepadDefaults = factory();
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  /* ------------------------------------------------------------------ *
   * 键位定义
   *   key     -> KeyboardEvent.key    （新版播放器常用）
   *   code    -> KeyboardEvent.code   （用于区分物理键）
   *   keyCode -> 旧版 keyCode/which   （旧版播放器常用）
   * ------------------------------------------------------------------ */
  var KEY_DEFS = {
    Space:        { key: ' ',          code: 'Space',        keyCode: 32,  label: '空格' },
    ArrowLeft:    { key: 'ArrowLeft',  code: 'ArrowLeft',    keyCode: 37,  label: '←' },
    ArrowUp:      { key: 'ArrowUp',    code: 'ArrowUp',      keyCode: 38,  label: '↑' },
    ArrowRight:   { key: 'ArrowRight', code: 'ArrowRight',   keyCode: 39,  label: '→' },
    ArrowDown:    { key: 'ArrowDown',  code: 'ArrowDown',    keyCode: 40,  label: '↓' },
    KeyF:         { key: 'f',          code: 'KeyF',         keyCode: 70,  label: 'F' },
    KeyW:         { key: 'w',          code: 'KeyW',         keyCode: 87,  label: 'W' },
    KeyD:         { key: 'd',          code: 'KeyD',         keyCode: 68,  label: 'D' },
    KeyM:         { key: 'm',          code: 'KeyM',         keyCode: 77,  label: 'M' },
    KeyV:         { key: 'v',          code: 'KeyV',         keyCode: 86,  label: 'V' },
    KeyK:         { key: 'k',          code: 'KeyK',         keyCode: 75,  label: 'K' },
    KeyL:         { key: 'l',          code: 'KeyL',         keyCode: 76,  label: 'L' },
    BracketLeft:  { key: '[',          code: 'BracketLeft',  keyCode: 219, label: '[' },
    BracketRight: { key: ']',          code: 'BracketRight', keyCode: 221, label: ']' },
    Comma:        { key: ',',          code: 'Comma',        keyCode: 188, label: ',' },
    Period:       { key: '.',          code: 'Period',       keyCode: 190, label: '.' },
    Escape:       { key: 'Escape',     code: 'Escape',       keyCode: 27,  label: 'Esc' }
  };

  var ACTION_GROUPS = ['播放控制', '进度', '音量', '倍速', '画面', '弹幕', '其他', '直接控制（不依赖快捷键）'];

  /** chrome.storage.local 中保存配置的键名（各页面共用） */
  var STORAGE_KEY = 'bgp.config';

  /* ------------------------------------------------------------------ *
   * 动作定义
   *   kind: 'key'   —— 合成键盘事件（与真实按键完全一致，首选）
   *         'turbo' —— 按住期间直接把 <video> 拉到指定倍速
   *         'video' —— 直接操作 <video> / 点击播放器按钮（兜底，播放器不响应合成按键时使用）
   *         'ui'    —— 扩展自身的界面行为
   *         'none'  —— 未绑定
   *   mode: 'tap'  —— 按一下触发一次
   *         'hold' —— 按住持续（松开发送 keyup；期间按系统键盘节奏重复）
   * ------------------------------------------------------------------ */
  var ACTIONS = [
    // ── 播放控制 ──
    { id: 'playPause',      group: '播放控制', label: '播放 / 暂停',           kind: 'key',   key: 'Space', mode: 'tap',
      hint: 'B 站：空格' },
    { id: 'playPauseDirect', group: '播放控制', label: '播放 / 暂停（直接控制）', kind: 'video', op: 'playPause', mode: 'tap',
      hint: '直接调用 video.play()/pause()，播放器不响应按键时使用' },

    // ── 进度 ──
    { id: 'seekForward',    group: '进度', label: '快进（长按 3.0× 加速）',      kind: 'key',   key: 'ArrowRight', mode: 'hold', directFallback: 'turbo',
      hint: '⭐ B 站：→ 快进 5 秒；长按 → 进入 3.0 倍速快进。若 B 站没反应会自动切换直接加速' },
    { id: 'seekBack',       group: '进度', label: '快退（长按持续快退）',        kind: 'key',   key: 'ArrowLeft',  mode: 'hold',
      hint: 'B 站：← 快退 5 秒' },
    { id: 'seekForwardDirect',  group: '进度', label: '快进 5 秒（直接控制）',   kind: 'video', op: 'seek', delta: 5,  mode: 'tap',
      hint: '直接把 currentTime +5s' },
    { id: 'seekBackDirect',     group: '进度', label: '快退 5 秒（直接控制）',   kind: 'video', op: 'seek', delta: -5, mode: 'tap',
      hint: '直接把 currentTime -5s' },
    { id: 'seekForwardDirect30', group: '进度', label: '快进 30 秒（直接控制）', kind: 'video', op: 'seek', delta: 30, mode: 'tap' },
    { id: 'seekBackDirect30',    group: '进度', label: '快退 30 秒（直接控制）', kind: 'video', op: 'seek', delta: -30, mode: 'tap' },
    { id: 'prevEpisode',    group: '进度', label: '上一集 / 上一个视频',        kind: 'video', op: 'episode', dir: -1, mode: 'tap',
      hint: '点击播放器自带的「上一集」按钮，番剧页可用' },
    { id: 'nextEpisode',    group: '进度', label: '下一集 / 下一个视频',        kind: 'video', op: 'episode', dir: 1,  mode: 'tap',
      hint: '点击播放器自带的「下一集」按钮，番剧页可用' },

    // ── 音量 ──
    { id: 'volumeUp',       group: '音量', label: '音量 +',                   kind: 'key',   key: 'ArrowUp',   mode: 'hold',
      hint: 'B 站：↑（按住持续加音量）' },
    { id: 'volumeDown',     group: '音量', label: '音量 −',                   kind: 'key',   key: 'ArrowDown', mode: 'hold',
      hint: 'B 站：↓（按住持续减音量）' },
    { id: 'toggleMute',     group: '音量', label: '静音开关',                  kind: 'key',   key: 'KeyM', mode: 'tap',
      hint: 'B 站：M' },
    { id: 'volumeUpDirect', group: '音量', label: '音量 +（直接控制）',        kind: 'video', op: 'volume', delta: 0.05,  mode: 'hold',
      hint: '直接调整 video.volume' },
    { id: 'volumeDownDirect', group: '音量', label: '音量 −（直接控制）',      kind: 'video', op: 'volume', delta: -0.05, mode: 'hold',
      hint: '直接调整 video.volume' },

    // ── 倍速 ──
    { id: 'speedUp',        group: '倍速', label: '倍速 +',                    kind: 'key',   key: 'BracketRight', mode: 'tap',
      hint: 'B 站：]' },
    { id: 'speedDown',      group: '倍速', label: '倍速 −',                    kind: 'key',   key: 'BracketLeft',  mode: 'tap',
      hint: 'B 站：[' },
    { id: 'turbo',          group: '倍速', label: '⭐ 按住 3.0× 加速（直接控制）', kind: 'turbo', mode: 'hold',
      hint: '按住期间直接把播放速率拉到 3.0×，松开恢复。不依赖 B 站长按逻辑，100% 生效' },

    // ── 画面 ──
    { id: 'smartFullscreen', group: '画面', label: '全屏（手柄受限时自动转网页全屏）', kind: 'video', op: 'fullscreen', mode: 'tap',
      hint: '浏览器要求「用户手势」才允许真全屏，手柄不算；失败时自动点击播放器的网页全屏' },
    { id: 'webFullscreen',  group: '画面', label: '网页全屏',                  kind: 'key',   key: 'KeyW', mode: 'tap',
      hint: 'B 站：W' },
    { id: 'browserFullscreen', group: '画面', label: '真·全屏（按 F，可能被浏览器拦截）', kind: 'key', key: 'KeyF', mode: 'tap',
      hint: 'B 站：F。浏览器可能会因缺少用户手势而拒绝' },
    { id: 'exitFullscreen', group: '画面', label: '退出全屏',                  kind: 'video', op: 'exitFullscreen', mode: 'tap' },

    // ── 弹幕 ──
    { id: 'toggleDanmaku',  group: '弹幕', label: '弹幕开关',                  kind: 'key',   key: 'KeyD', mode: 'tap',
      hint: 'B 站：D' },

    // ── 其他 ──
    { id: 'toggleEnabled',  group: '其他', label: '开 / 关手柄映射（总开关）',  kind: 'ui', op: 'enabled', mode: 'tap',
      hint: '按下后关闭/开启手柄映射；关闭期间仍可用同一个按键重新开启，键盘快捷键同理' },
    { id: 'hudToggle',      group: '其他', label: '显示 / 隐藏手柄提示（HUD）',  kind: 'ui', op: 'hud', mode: 'tap' },
    { id: 'none',           group: '其他', label: '（未绑定）',                 kind: 'none' }
  ];

  var ACTION_MAP = {};
  for (var i = 0; i < ACTIONS.length; i++) ACTION_MAP[ACTIONS[i].id] = ACTIONS[i];

  /* ------------------------------------------------------------------ *
   * 输入源定义（Xbox 布局，对应 W3C Standard Gamepad 映射）
   * ------------------------------------------------------------------ */
  var BUTTON_DEFS = [
    { index: 0,  label: 'A',        note: 'A / ✕（PS）' },
    { index: 1,  label: 'B',        note: 'B / ○（PS）' },
    { index: 2,  label: 'X',        note: 'X / □（PS）' },
    { index: 3,  label: 'Y',        note: 'Y / △（PS）' },
    { index: 4,  label: 'LB',       note: 'L1' },
    { index: 5,  label: 'RB',       note: 'R1' },
    { index: 6,  label: 'LT',       note: 'L2（扳机）' },
    { index: 7,  label: 'RT',       note: 'R2（扳机）' },
    { index: 8,  label: 'View',     note: 'Back / Share' },
    { index: 9,  label: 'Menu',     note: 'Start / Options' },
    { index: 10, label: 'L3',       note: '左摇杆按下' },
    { index: 11, label: 'R3',       note: '右摇杆按下' },
    { index: 12, label: 'D-Pad ↑',  note: '十字键上' },
    { index: 13, label: 'D-Pad ↓',  note: '十字键下' },
    { index: 14, label: 'D-Pad ←',  note: '十字键左' },
    { index: 15, label: 'D-Pad →',  note: '十字键右' },
    { index: 16, label: 'Guide',    note: 'Xbox 键 / PS 键' }
  ];

  var AXIS_DEFS = [
    { index: 0, label: '左摇杆 ↔' },
    { index: 1, label: '左摇杆 ↕' },
    { index: 2, label: '右摇杆 ↔' },
    { index: 3, label: '右摇杆 ↕' }
  ];

  var SOURCE_LABELS = {};
  BUTTON_DEFS.forEach(function (b) { SOURCE_LABELS['button:' + b.index] = b.label; });
  AXIS_DEFS.forEach(function (a) {
    SOURCE_LABELS['axis:' + a.index + '-'] = a.label + ' 负向';
    SOURCE_LABELS['axis:' + a.index + '+'] = a.label + ' 正向';
  });

  /** 全部可选输入源 id（按钮在前，摇杆在后） */
  function allSourceIds() {
    var ids = BUTTON_DEFS.map(function (b) { return 'button:' + b.index; });
    AXIS_DEFS.forEach(function (a) {
      ids.push('axis:' + a.index + '-');
      ids.push('axis:' + a.index + '+');
    });
    return ids;
  }

  function sourceLabel(sourceId) {
    return SOURCE_LABELS[sourceId] || String(sourceId);
  }

  /* ------------------------------------------------------------------ *
   * 默认映射：Xbox 手柄 → B 站快捷键
   * ------------------------------------------------------------------ */
  var DEFAULT_MAPPING = {
    'button:0':  'playPause',        // A      播放 / 暂停
    'button:1':  'smartFullscreen',  // B      全屏（失败自动网页全屏）
    'button:2':  'toggleDanmaku',    // X      弹幕开关
    'button:3':  'toggleMute',       // Y      静音
    'button:4':  'seekBack',         // LB     快退（长按持续）
    'button:5':  'seekForward',      // RB     快进（长按 3.0× 加速）★ 核心
    'button:6':  'speedDown',        // LT     倍速 −
    'button:7':  'turbo',            // RT     按住 3.0× 加速（直接控制）★ 核心
    'button:8':  'toggleEnabled',    // View   开 / 关手柄映射（总开关）
    'button:9':  'webFullscreen',    // Menu   网页全屏
    'button:10': 'prevEpisode',      // L3     上一集
    'button:11': 'nextEpisode',      // R3     下一集
    'button:12': 'volumeUp',         // D-Pad ↑
    'button:13': 'volumeDown',       // D-Pad ↓
    'button:14': 'seekBack',         // D-Pad ←
    'button:15': 'seekForward',      // D-Pad →
    'button:16': 'none',             // Guide
    'axis:0-':   'seekBack',         // 左摇杆 ←
    'axis:0+':   'seekForward',      // 左摇杆 →
    'axis:1-':   'volumeDown',       // 左摇杆 ↓
    'axis:1+':   'volumeUp',         // 左摇杆 ↑
    'axis:2-':   'none',
    'axis:2+':   'none',
    'axis:3-':   'none',
    'axis:3+':   'none'
  };

  var DEFAULT_CONFIG = {
    version: 2,
    enabled: true,
    gamepadIndex: 'any',     // 'any' 或手柄索引数字
    deadzone: 0.35,          // 摇杆死区
    dispatchTarget: 'auto',  // 'auto' | 'player' | 'body' | 'document'
    holdRepeat: {            // 模拟系统键盘「长按重复」，让播放器认为按键被真实按住
      enabled: true,
      delay: 450,            // 第一次重复延迟（ms）
      interval: 40           // 重复间隔（ms，约 25 次/秒）
    },
    turbo: {
      speed: 3.0,            // 按住 turbo 时的倍速
      autoFallback: true     // 原生长按加速未生效时，自动切换为直接加速
    },
    hud: {
      enabled: true,
      showStatus: true,
      position: 'bottom-right' // bottom-right | bottom-left | top-right | top-left
    },
    keys: {},                // 动作 id -> 自定义键位 {key, code, keyCode, label}
    mapping: DEFAULT_MAPPING,
    /**
     * 页面内「开 / 关」快捷键：在 B 站页面聚焦时按下即可切换。
     * 这条路径不需要浏览器分配快捷键，装好即生效。
     */
    keyToggle: {
      enabled: true,
      def: { key: 'b', code: 'KeyB', keyCode: 66, alt: true, shift: true, ctrl: false, meta: false, label: 'Alt+Shift+B' }
    }
  };

  function clone(obj) {
    return JSON.parse(JSON.stringify(obj));
  }

  function cloneDefaultConfig() {
    return clone(DEFAULT_CONFIG);
  }

  /**
   * 解析某个动作最终要发送的键位定义。
   * 优先使用用户在设置页录制的自定义键位。
   */
  function resolveKey(action, config) {
    if (!action) return null;
    var custom = config && config.keys && config.keys[action.id];
    if (custom && typeof custom === 'object' && custom.key) {
      return {
        key: String(custom.key),
        code: custom.code || '',
        keyCode: Number(custom.keyCode) || 0,
        label: custom.label || custom.key
      };
    }
    if (action.key && KEY_DEFS[action.key]) return KEY_DEFS[action.key];
    return null;
  }

  function keyLabel(definition) {
    if (!definition) return '—';
    return definition.label || definition.key || '—';
  }

  return {
    STORAGE_KEY: STORAGE_KEY,
    KEY_DEFS: KEY_DEFS,
    ACTIONS: ACTIONS,
    ACTION_MAP: ACTION_MAP,
    ACTION_GROUPS: ACTION_GROUPS,
    BUTTON_DEFS: BUTTON_DEFS,
    AXIS_DEFS: AXIS_DEFS,
    SOURCE_LABELS: SOURCE_LABELS,
    DEFAULT_MAPPING: DEFAULT_MAPPING,
    DEFAULT_CONFIG: DEFAULT_CONFIG,
    allSourceIds: allSourceIds,
    sourceLabel: sourceLabel,
    resolveKey: resolveKey,
    keyLabel: keyLabel,
    cloneDefaultConfig: cloneDefaultConfig,
    clone: clone
  };
});
