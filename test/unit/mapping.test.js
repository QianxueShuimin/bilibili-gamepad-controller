'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const D = require('../../src/lib/defaults.js');
const M = require('../../src/lib/mapping.js');
const K = require('../../src/lib/keys.js');

/* ------------------------------------------------------------------ *
 * 工具
 * ------------------------------------------------------------------ */
function makePad(buttonIndexes = [], axes = [0, 0, 0, 0], overrides = {}) {
  const buttons = [];
  for (let i = 0; i < 17; i += 1) {
    const on = buttonIndexes.indexOf(i) >= 0;
    buttons.push({ pressed: on, value: on ? 1 : 0 });
  }
  return Object.assign({
    index: 0,
    id: 'Mock Pad (STANDARD GAMEPAD Vendor: 045e Product: 02ea)',
    mapping: 'standard',
    connected: true,
    buttons,
    axes
  }, overrides);
}

function newEngine(configPatch) {
  const config = M.normalizeConfig(Object.assign({ mapping: D.DEFAULT_MAPPING }, configPatch || {}));
  const engine = M.createEngine({ config });
  return { engine, config };
}

/* ------------------------------------------------------------------ *
 * 配置规整
 * ------------------------------------------------------------------ */
test('normalizeConfig 缺省值正确', () => {
  const cfg = M.normalizeConfig(null);
  assert.equal(cfg.enabled, true);
  assert.equal(cfg.gamepadIndex, 'any');
  assert.equal(cfg.deadzone, 0.35);
  assert.equal(cfg.turbo.speed, 3);
  assert.equal(cfg.turbo.autoFallback, true);
  assert.equal(cfg.holdRepeat.enabled, true);
  assert.equal(cfg.mapping['button:5'], 'seekForward');
  assert.equal(D.allSourceIds().every((id) => typeof cfg.mapping[id] === 'string'), true);
});

test('normalizeConfig 钳制非法数值', () => {
  const cfg = M.normalizeConfig({
    deadzone: 5,
    gamepadIndex: 'bad',
    holdRepeat: { delay: 1, interval: 99999 },
    turbo: { speed: -2 },
    hud: { position: 'nope' }
  });
  assert.equal(cfg.deadzone, 0.95);
  assert.equal(cfg.gamepadIndex, 'any');
  assert.equal(cfg.holdRepeat.delay, 40);
  assert.equal(cfg.holdRepeat.interval, 500);
  assert.equal(cfg.turbo.speed, 1.05);
  assert.equal(cfg.hud.position, 'bottom-right');
});

test('normalizeConfig 保留合法 gamepadIndex 与自定义键位', () => {
  const cfg = M.normalizeConfig({
    gamepadIndex: 2,
    keys: { playPause: { key: 'k', code: 'KeyK', keyCode: 75, label: 'K' } },
    mapping: { 'button:0': 'playPause' }
  });
  assert.equal(cfg.gamepadIndex, 2);
  assert.equal(cfg.keys.playPause.key, 'k');
  assert.equal(cfg.mapping['button:0'], 'playPause');
  // 未提供的源回落 none（因为提供了 mapping）
  assert.equal(cfg.mapping['button:1'], 'none');
});

test('normalizeConfig 丢弃非法动作 id', () => {
  const cfg = M.normalizeConfig({ mapping: { 'button:0': 'not-an-action', 'button:1': 'none' } });
  assert.equal(cfg.mapping['button:0'], 'none');
  assert.equal(cfg.mapping['button:1'], 'none');
});

/* ------------------------------------------------------------------ *
 * 输入源采集
 * ------------------------------------------------------------------ */
test('collectSources 识别按钮与摇杆', () => {
  const pad = makePad([0, 5], [0.8, -0.6, 0.1, 0]);
  const sources = M.collectSources(pad, 0.35);
  assert.equal(sources.has('button:0'), true);
  assert.equal(sources.has('button:5'), true);
  assert.equal(sources.has('axis:0+'), true);
  assert.equal(sources.has('axis:1-'), true);
  assert.equal(sources.has('axis:2+'), false);
  assert.equal(sources.has('axis:3-'), false);
});

test('collectSources 使用模拟量阈值（扳机 0.6 视为按下）', () => {
  const pad = makePad([], [0, 0, 0, 0]);
  pad.buttons[7] = { pressed: false, value: 0.6 };
  pad.buttons[6] = { pressed: false, value: 0.2 };
  const sources = M.collectSources(pad, 0.35);
  assert.equal(sources.has('button:7'), true);
  assert.equal(sources.has('button:6'), false);
});

test('pickPad 优先 standard 映射，支持指定索引', () => {
  const pads = [
    makePad([], [0, 0, 0, 0], { id: 'pad-a', mapping: '' }),
    makePad([], [0, 0, 0, 0], { id: 'pad-b', mapping: 'standard' })
  ];
  assert.equal(M.pickPad(pads, 'any').id, 'pad-b');
  assert.equal(M.pickPad(pads, 0).id, 'pad-a');
  assert.equal(M.pickPad(pads, 3), null);
  assert.equal(M.pickPad([], 'any'), null);
  assert.equal(M.pickPad(null, 'any'), null);
});

/* ------------------------------------------------------------------ *
 * 引擎：基本按下 / 松开
 * ------------------------------------------------------------------ */
test('按下产生 start，松开产生 end', () => {
  const { engine } = newEngine();
  let events = engine.update(makePad([0]), 1000);
  assert.equal(events.length, 1);
  assert.equal(events[0].type, 'start');
  assert.equal(events[0].actionId, 'playPause');

  events = engine.update(makePad([]), 1100);
  assert.equal(events.length, 1);
  assert.equal(events[0].type, 'end');
  assert.equal(events[0].actionId, 'playPause');
});

test('tap 动作按住不产生 repeat（只有 hold 动作才重复）', () => {
  const { engine } = newEngine();
  engine.update(makePad([0]), 1000); // playPause: tap
  let events = [];
  for (let t = 1100; t < 3000; t += 50) events = events.concat(engine.update(makePad([0]), t));
  assert.equal(events.filter((e) => e.type === 'repeat').length, 0);
});

test('同一个源持续按住只 start 一次', () => {
  const { engine } = newEngine();
  const first = engine.update(makePad([5]), 1000);
  const second = engine.update(makePad([5]), 1016);
  const third = engine.update(makePad([5]), 1032);
  assert.equal(first.filter((e) => e.type === 'start').length, 1);
  assert.equal(second.filter((e) => e.type === 'start').length, 0);
  assert.equal(third.filter((e) => e.type === 'start').length, 0);
});

/* ------------------------------------------------------------------ *
 * 引擎：长按重复（3.0x 的关键）
 * ------------------------------------------------------------------ */
test('长按 →：延迟前不重复，之后按间隔重复', () => {
  const { engine, config } = newEngine();
  const delay = config.holdRepeat.delay;
  const interval = config.holdRepeat.interval;

  engine.update(makePad([5]), 1000);

  // 延迟内：没有 repeat
  let events = engine.update(makePad([5]), 1000 + delay - 1);
  assert.equal(events.filter((e) => e.type === 'repeat').length, 0);

  // 到了延迟点：第一次 repeat
  events = engine.update(makePad([5]), 1000 + delay);
  assert.equal(events.filter((e) => e.type === 'repeat').length, 1);

  // 过一个间隔：再一次
  events = engine.update(makePad([5]), 1000 + delay + interval);
  assert.equal(events.filter((e) => e.type === 'repeat').length, 1);

  // 时间跳跃但最多补发 5 次，避免疯狂重复
  events = engine.update(makePad([5]), 1000 + delay + interval * 100);
  assert.ok(events.filter((e) => e.type === 'repeat').length <= 5);
});

test('关闭模拟重复后不产生 repeat', () => {
  const { engine } = newEngine({ holdRepeat: { enabled: false } });
  engine.update(makePad([5]), 1000);
  const events = engine.update(makePad([5]), 5000);
  assert.equal(events.filter((e) => e.type === 'repeat').length, 0);
});

test('turbo 动作按住不重复（由运行时直接改速率）', () => {
  const { engine } = newEngine();
  engine.update(makePad([7]), 1000); // RT -> turbo
  let events = [];
  for (let t = 1100; t < 4000; t += 50) events = events.concat(engine.update(makePad([7]), t));
  assert.equal(events.filter((e) => e.type === 'repeat').length, 0);
});

test('摇杆方向也有长按重复（摇杆推住 = 按住 → 键）', () => {
  const { engine, config } = newEngine();
  engine.update(makePad([], [0.9, 0, 0, 0]), 1000);
  const events = engine.update(makePad([], [0.9, 0, 0, 0]), 1000 + config.holdRepeat.delay);
  assert.equal(events.filter((e) => e.type === 'repeat').length, 1);
  assert.equal(events[0].actionId, 'seekForward');
});

test('turbo.autoFallback 可关闭，默认开启', () => {
  assert.equal(M.normalizeConfig(null).turbo.autoFallback, true);
  assert.equal(M.normalizeConfig({ turbo: { autoFallback: false } }).turbo.autoFallback, false);
});

test('快进动作带 automatic turbo 兜底标记', () => {
  assert.equal(D.ACTION_MAP.seekForward.directFallback, 'turbo');
  assert.equal(D.ACTION_MAP.seekBack.directFallback, undefined);
});

test('View 键默认映射为「开 / 关手柄映射（总开关）」', () => {
  const cfg = M.normalizeConfig(null);
  assert.equal(cfg.mapping['button:8'], 'toggleEnabled');
  assert.equal(cfg.version, 2);
  assert.equal(D.ACTION_MAP.toggleEnabled.kind, 'ui');
  assert.equal(D.ACTION_MAP.toggleEnabled.op, 'enabled');
});

test('v1 老配置迁移：View 键由 hudToggle 改为 toggleEnabled', () => {
  const old = M.normalizeConfig(null);
  old.version = 1;
  old.mapping['button:8'] = 'hudToggle';
  const migrated = M.normalizeConfig(old);
  assert.equal(migrated.version, 2);
  assert.equal(migrated.mapping['button:8'], 'toggleEnabled');
});

test('v2 配置不会覆盖用户自定义的 View 键映射', () => {
  const input = {
    version: 2,
    mapping: Object.assign({}, D.DEFAULT_MAPPING, { 'button:8': 'hudToggle' })
  };
  const cfg = M.normalizeConfig(input);
  assert.equal(cfg.mapping['button:8'], 'hudToggle');
});

test('页面内开关快捷键默认 Alt+Shift+B', () => {
  const cfg = M.normalizeConfig(null);
  assert.equal(cfg.keyToggle.enabled, true);
  assert.equal(cfg.keyToggle.def.label, 'Alt+Shift+B');
  assert.equal(cfg.keyToggle.def.code, 'KeyB');
  assert.equal(cfg.keyToggle.def.alt, true);
  assert.equal(cfg.keyToggle.def.shift, true);
  assert.equal(cfg.keyToggle.def.ctrl, false);
});

test('页面内开关快捷键：缺少修饰键的定义会回落默认', () => {
  const cfg = M.normalizeConfig({
    keyToggle: { def: { key: 'x', code: 'KeyX', keyCode: 88, alt: false, ctrl: false, meta: false, shift: true } }
  });
  assert.equal(cfg.keyToggle.def.label, 'Alt+Shift+B');
});

test('页面内开关快捷键支持自定义组合键', () => {
  const cfg = M.normalizeConfig({
    keyToggle: {
      enabled: false,
      def: { key: 'g', code: 'KeyG', keyCode: 71, alt: false, ctrl: true, shift: true, meta: false, label: 'Ctrl+Shift+G' }
    }
  });
  assert.equal(cfg.keyToggle.enabled, false);
  assert.equal(cfg.keyToggle.def.label, 'Ctrl+Shift+G');
  assert.equal(cfg.keyToggle.def.ctrl, true);
});

/* ------------------------------------------------------------------ *
 * 引擎：异常与生命周期
 * ------------------------------------------------------------------ */
test('死区内摇杆不触发', () => {
  const { engine } = newEngine();
  const events = engine.update(makePad([], [0.2, -0.3, 0, 0]), 1000);
  assert.equal(events.length, 0);
});

test('手柄拔出（pad=null）会释放所有按住的动作', () => {
  const { engine } = newEngine();
  engine.update(makePad([5, 12]), 1000);
  const events = engine.update(null, 1050);
  assert.equal(events.filter((e) => e.type === 'end').length, 2);
  assert.equal(events.every((e) => e.type === 'end'), true);
});

test('停用配置时不产生 start，并且释放按住状态', () => {
  const { engine, config } = newEngine();
  engine.update(makePad([5]), 1000);
  engine.setConfig(Object.assign({}, config, { enabled: false }));
  const events = engine.update(makePad([5]), 1100);
  assert.equal(events.filter((e) => e.type === 'start').length, 0);
  assert.equal(engine.getHeld().length, 0);
});

test('同一个动作被两个源按住时各产生一次 start（运行时做引用计数）', () => {
  const { engine } = newEngine();
  const events = engine.update(makePad([4, 14]), 1000); // LB 与 D-Pad ← 都是 seekBack
  const starts = events.filter((e) => e.type === 'start');
  assert.equal(starts.length, 2);
  assert.deepEqual(starts.map((e) => e.actionId), ['seekBack', 'seekBack']);

  engine.update(makePad([4]), 1016); // 松开一个
  assert.equal(engine.getHeld().length, 1);
});

test('映射被修改后引擎状态清空', () => {
  const { engine, config } = newEngine();
  engine.update(makePad([5]), 1000);
  engine.setConfig(Object.assign({}, config, {
    mapping: Object.assign({}, config.mapping, { 'button:5': 'playPause' })
  }));
  assert.equal(engine.getHeld().length, 0);
  const events = engine.update(makePad([5]), 1100);
  assert.equal(events[0].actionId, 'playPause');
});

test('releaseAll 返回所有 end 事件', () => {
  const { engine } = newEngine();
  engine.update(makePad([0, 5]), 1000);
  const events = engine.releaseAll(1200);
  assert.equal(events.length, 2);
  assert.equal(engine.getHeld().length, 0);
});

/* ------------------------------------------------------------------ *
 * 默认数据一致性
 * ------------------------------------------------------------------ */
test('默认映射中的动作都真实存在', () => {
  Object.keys(D.DEFAULT_MAPPING).forEach((source) => {
    const actionId = D.DEFAULT_MAPPING[source];
    assert.ok(D.ACTION_MAP[actionId], `${source} -> ${actionId} 不存在`);
    assert.ok(D.allSourceIds().indexOf(source) >= 0, `${source} 不是合法输入源`);
  });
});

test('所有 key 类动作都能解析出键位定义', () => {
  D.ACTIONS.filter((a) => a.kind === 'key').forEach((action) => {
    const def = D.resolveKey(action, M.normalizeConfig(null));
    assert.ok(def && def.key, `${action.id} 缺少键位`);
    assert.equal(typeof def.keyCode, 'number');
    assert.ok(def.keyCode > 0, `${action.id} 缺少 keyCode`);
  });
});

test('自定义键位会覆盖默认键位', () => {
  const config = M.normalizeConfig({ keys: { playPause: { key: 'k', code: 'KeyK', keyCode: 75, label: 'K' } } });
  const def = D.resolveKey(D.ACTION_MAP.playPause, config);
  assert.equal(def.key, 'k');
  assert.equal(def.keyCode, 75);
});

test('核心需求：RB / D-Pad → 默认映射到「快进（长按 3.0× 加速）」', () => {
  const config = M.normalizeConfig(null);
  assert.equal(config.mapping['button:5'], 'seekForward');
  assert.equal(config.mapping['button:15'], 'seekForward');
  assert.equal(config.mapping['button:7'], 'turbo');

  const seekForward = D.ACTION_MAP[config.mapping['button:5']];
  assert.equal(seekForward.kind, 'key');
  assert.equal(seekForward.mode, 'hold');
  assert.equal(D.resolveKey(seekForward, config).key, 'ArrowRight');
  assert.equal(D.resolveKey(seekForward, config).keyCode, 39);

  assert.equal(D.ACTION_MAP[config.mapping['button:7']].kind, 'turbo');
});

/* ------------------------------------------------------------------ *
 * 键位工具
 * ------------------------------------------------------------------ */
test('keyDefFromEvent 生成可回放的键位结构', () => {
  assert.deepEqual(K.keyDefFromEvent({ key: ' ', code: 'Space', keyCode: 32 }), {
    key: ' ', code: 'Space', keyCode: 32, label: '空格'
  });
  assert.equal(K.keyDefFromEvent({ key: 'a', code: 'KeyA', keyCode: 65 }).label, 'A');
  assert.equal(K.keyDefFromEvent({ key: 'ArrowLeft', code: 'ArrowLeft', keyCode: 37 }).label, 'ArrowLeft');
  assert.equal(K.keyDefFromEvent({ key: 'Unidentified', code: '', keyCode: 0 }), null);
  assert.equal(K.keyDefFromEvent(null), null);
});
