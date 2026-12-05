'use strict';

/**
 * B站手柄助手 · 端到端测试
 *
 * 在真实 Edge 中加载扩展，向内容脚本注入「模拟手柄」，验证完整链路：
 *   模拟手柄 → 映射引擎 → 合成键盘事件 → 页面播放器 → 3.0× 倍速
 *
 * 运行方式：
 *   node test/e2e/run.js            # 自动启动 Edge（headless）
 *   BGP_HEADFUL=1 node test/e2e/run.js
 *   node test/e2e/run.js --attach   # 附加到已启动的 Edge（读取 BGP_DEBUG_PORT）
 */

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { CDP, sleep, waitFor, httpJson, launchEdge, killProcess, DEFAULT_EDGE } = require('./cdp');
const { startServer } = require('./serve');
const { prepare, OUT: E2E_EXT_DIR } = require('./prepare');

const HTTP_PORT = Number(process.env.BGP_HTTP_PORT || 8321);
const DEBUG_PORT = Number(process.env.BGP_DEBUG_PORT || 9335);
const EDGE = process.env.BGP_EDGE || DEFAULT_EDGE;
const ATTACH_ONLY = process.argv.indexOf('--attach') >= 0;

const results = [];

function section(title) {
  console.log('\n■ ' + title);
}

function check(name, ok, detail) {
  const item = { name, ok: !!ok, detail };
  results.push(item);
  const suffix = detail === undefined ? '' : '  ' + JSON.stringify(detail);
  console.log((item.ok ? '  ✔ ' : '  ✘ ') + name + suffix);
  return item.ok;
}

function describeException(details) {
  if (!details) return 'unknown';
  if (details.exception && details.exception.description) return String(details.exception.description).split('\n')[0];
  return details.text || 'exception';
}

let cdp = null;
let server = null;
let launchedBrowser = null;

/* ================================================================== *
 * CDP 辅助
 * ================================================================== */
async function evaluate(page, expression, options) {
  const opts = options || {};
  const params = { expression: expression, returnByValue: true };
  if (opts.awaitPromise) params.awaitPromise = true;
  if (opts.contextId !== undefined) params.contextId = opts.contextId;

  const response = await page.cdp.send('Runtime.evaluate', params, page.sessionId);
  if (response.exceptionDetails) throw new Error('执行异常: ' + describeException(response.exceptionDetails));
  return response.result ? response.result.value : undefined;
}

function evalMain(page, expression, awaitPromise) {
  return evaluate(page, expression, { awaitPromise: !!awaitPromise });
}

function evalIso(page, expression, awaitPromise) {
  return getIsoContext(page).then((contextId) => evaluate(page, expression, { contextId, awaitPromise: !!awaitPromise }));
}

async function getIsoContext(page) {
  if (page.isoCtx) {
    try {
      await evaluate(page, '1', { contextId: page.isoCtx });
      return page.isoCtx;
    } catch (e) {
      page.isoCtx = null;
    }
  }

  await waitFor(async () => {
    for (const context of page.contexts) {
      if (!context.auxData || context.auxData.type !== 'isolated') continue;
      try {
        const type = await evaluate(page, 'typeof window.BiliGamepadDefaults', { contextId: context.id });
        if (type === 'object') {
          page.isoCtx = context.id;
          return true;
        }
      } catch (e) { /* context 已失效 */ }
    }
    return false;
  }, { timeout: 20000, interval: 200, label: 'content script 隔离环境' });

  return page.isoCtx;
}

function waitForEval(page, expression, label, timeout) {
  return waitFor(async () => {
    try { return await evalMain(page, expression); } catch (e) { return false; }
  }, { timeout: timeout || 15000, label: label || expression });
}

async function attachPage(targetId) {
  const attached = await cdp.send('Target.attachToTarget', { targetId, flatten: true });
  const page = {
    cdp,
    targetId,
    sessionId: attached.sessionId,
    contexts: [],
    exceptions: []
  };

  cdp.on((message) => {
    if (message.sessionId !== page.sessionId) return;
    if (message.method === 'Runtime.executionContextCreated') page.contexts.push(message.params.context);
    else if (message.method === 'Runtime.exceptionThrown') page.exceptions.push(message.params.exceptionDetails);
  });

  await cdp.send('Runtime.enable', {}, page.sessionId);
  await cdp.send('Page.enable', {}, page.sessionId);
  return page;
}

async function createPage(url) {
  const { targetId } = await cdp.send('Target.createTarget', { url });
  return attachPage(targetId);
}

async function waitPageReady(page) {
  await waitFor(async () => {
    try { return (await evalMain(page, 'document.readyState')) === 'complete'; } catch (e) { return false; }
  }, { timeout: 25000, label: '页面加载完成' });
}

async function bringToFront(page) {
  try {
    await cdp.send('Page.bringToFront', {}, page.sessionId);
  } catch (e) { /* ignore */ }
  await sleep(250);
}

async function findExtensionId() {
  const { findExtensionId: resolveExtensionId } = require('./extension');
  return resolveExtensionId(cdp);
}

/* ================================================================== *
 * 模拟手柄
 * ================================================================== */
async function installFakePad(page) {
  return evalIso(page, `(function () {
    window.__fakePad = {
      index: 0,
      id: 'E2E Mock Pad',
      mapping: 'standard',
      connected: true,
      buttons: Array.from({ length: 17 }, function () { return { pressed: false, value: 0 }; }),
      axes: [0, 0, 0, 0]
    };
    window.__setBtn = function (index, pressed) {
      window.__fakePad.buttons[index] = { pressed: !!pressed, value: pressed ? 1 : 0 };
    };
    window.__setAxis = function (index, value) { window.__fakePad.axes[index] = value; };
    window.__clearPad = function () {
      for (var i = 0; i < 17; i += 1) window.__fakePad.buttons[i] = { pressed: false, value: 0 };
      window.__fakePad.axes = [0, 0, 0, 0];
    };
    var getter = function () { return [window.__fakePad]; };
    try {
      Object.defineProperty(navigator, 'getGamepads', { configurable: true, writable: true, value: getter });
    } catch (error) {
      navigator.getGamepads = getter;
    }
    var pads = navigator.getGamepads && navigator.getGamepads();
    return pads && pads[0] === window.__fakePad ? 'ok' : 'patch-failed';
  })()`);
}

function setButton(page, index, pressed) {
  return evalIso(page, 'window.__setBtn(' + index + ', ' + (pressed ? 'true' : 'false') + '); "ok"');
}

function setAxis(page, index, value) {
  return evalIso(page, 'window.__setAxis(' + index + ', ' + Number(value) + '); "ok"');
}

function clearPad(page) {
  return evalIso(page, 'window.__clearPad(); "ok"');
}

function resetLog(page) {
  return evalMain(page, 'window.__resetLog ? window.__resetLog() : (window.__LOG.length = 0); "ok"');
}

function readLog(page) {
  return evalMain(page, 'JSON.parse(JSON.stringify(window.__LOG || []))');
}

function readState(page) {
  return evalMain(page, 'JSON.parse(JSON.stringify(window.__STATE || {}))');
}

function readStoredConfig(page) {
  return evalIso(page, `new Promise(function (resolve) {
    chrome.storage.local.get('bgp.config').then(function (items) {
      var config = items['bgp.config'] || {};
      var mapping = config.mapping || {};
      var toggleSource = null;
      Object.keys(mapping).forEach(function (source) {
        if (!toggleSource && mapping[source] === 'toggleEnabled') toggleSource = source;
      });
      resolve({
        enabled: config.enabled !== false,
        version: config.version || 0,
        toggleSource: toggleSource
      });
    });
  })`, true);
}

async function tapButton(page, index, before, after) {
  await sleep(before === undefined ? 80 : before);
  await setButton(page, index, true);
  await sleep(120);
  await setButton(page, index, false);
  await sleep(after === undefined ? 160 : after);
}

/* ================================================================== *
 * 测试用例
 * ================================================================== */
async function testInjection(fake) {
  section('1. 注入与初始化');

  await waitPageReady(fake);
  check('页面加载完成', true);

  const libs = await evalIso(fake, 'typeof window.BiliGamepadDefaults + "/" + typeof window.BiliGamepadMapping + "/" + typeof window.BiliGamepadKeys');
  check('content script 已注入（3 个库就绪）', libs === 'object/object/object', libs);

  const patch = await installFakePad(fake);
  check('模拟手柄可注入到隔离环境', patch === 'ok', patch);

  const configState = await evalIso(fake, `new Promise(function (resolve) {
    chrome.storage.local.get('bgp.config').then(function (items) {
      resolve(items['bgp.config'] ? 'saved' : 'missing');
    });
  })`, true);
  check('默认配置已写入 storage', configState === 'saved', configState);

  await waitForEval(fake, '!!document.querySelector("#__bgp_hud__")', 'HUD 宿主元素', 8000);
  check('HUD 宿主元素已创建', true);

  await waitFor(async () => {
    try { return await evalIso(fake, 'window.__BGP_MAIN_READY__ === true'); } catch (e) { return false; }
  }, { timeout: 10000, interval: 250, label: '主世界键盘派发器' });
  check('主世界键盘派发器已就绪（keyCode 才有效）', true);

  check('测试页无 JS 异常', fake.exceptions.length === 0, fake.exceptions.map(describeException));
}

async function testNativeLongPress(fake) {
  section('2. 核心需求：长按 RB → B 站原生 3.0× 倍速快进');

  await clearPad(fake);
  await resetLog(fake);
  await sleep(120);

  await setButton(fake, 5, true); // RB -> seekForward -> ArrowRight（hold）
  await sleep(180);

  let log = await readLog(fake);
  const downs = log.filter((item) => item.type === 'keydown' && item.key === 'ArrowRight');
  check('按下 RB 后播放器收到 ArrowRight keydown', downs.length === 1, { count: downs.length });

  if (downs[0]) {
    check('事件字段完整（keyCode=39 / which=39 / code=ArrowRight）',
      downs[0].keyCode === 39 && downs[0].which === 39 && downs[0].code === 'ArrowRight',
      { keyCode: downs[0].keyCode, which: downs[0].which, code: downs[0].code });
    check('派发到播放器容器（target=player）', downs[0].target === 'player', downs[0].target);
    check('首次 keydown 的 repeat=false', downs[0].repeat === false);
    // isTrusted 无法伪造（浏览器限制），实测 B 站不校验该字段
    check('isTrusted 保持 false（B 站不校验，实测无影响）', downs[0].trusted === false, downs[0].trusted);
  }

  await sleep(200); // 累计约 380ms，未到 450ms 重复延迟
  log = await readLog(fake);
  check('长按延迟内不重复（<450ms）',
    log.filter((item) => item.type === 'keydown' && item.key === 'ArrowRight' && item.repeat).length === 0);

  await sleep(320); // 累计约 700ms
  log = await readLog(fake);
  const repeats = log.filter((item) => item.type === 'keydown' && item.key === 'ArrowRight' && item.repeat);
  check('长按开始重复发送 keydown（>450ms）', repeats.length >= 1, { repeats: repeats.length });

  let state = await readState(fake);
  check('播放器进入 3.0× 快进（模拟 B 站长按逻辑）', state.longPress === true && state.rate === 3, { rate: state.rate, longPress: state.longPress });

  const videoRate = await evalMain(fake, 'document.querySelector("video").playbackRate');
  check('video.playbackRate === 3', videoRate === 3, videoRate);

  await setButton(fake, 5, false);
  await sleep(200);
  log = await readLog(fake);
  check('松开 RB 后收到 keyup', log.filter((item) => item.type === 'keyup' && item.key === 'ArrowRight').length === 1);

  state = await readState(fake);
  check('松开后速率恢复 1.0', state.rate === 1 && state.longPress === false, state.rate);

  const restored = await evalMain(fake, 'document.querySelector("video").playbackRate');
  check('video.playbackRate 恢复 1', restored === 1, restored);
}

async function testRefCount(fake) {
  section('3. 同一动作被两个输入源按住（引用计数）');

  await clearPad(fake);
  await resetLog(fake);
  await sleep(120);

  await setButton(fake, 5, true); // RB
  await sleep(60);
  await setButton(fake, 15, true); // D-Pad →
  await sleep(140);

  let log = await readLog(fake);
  check('两个源（RB + D-Pad→）只触发一次 keydown',
    log.filter((item) => item.type === 'keydown' && item.key === 'ArrowRight').length === 1,
    { count: log.filter((item) => item.type === 'keydown' && item.key === 'ArrowRight').length });

  await setButton(fake, 5, false);
  await sleep(120);
  log = await readLog(fake);
  check('松开其中一个源不会提前 keyup',
    log.filter((item) => item.type === 'keyup' && item.key === 'ArrowRight').length === 0);

  await setButton(fake, 15, false);
  await sleep(140);
  log = await readLog(fake);
  check('全部松开后才 keyup',
    log.filter((item) => item.type === 'keyup' && item.key === 'ArrowRight').length === 1);
}

async function testTap(fake) {
  section('4. 点按类动作（A → 空格：播放 / 暂停）');

  await clearPad(fake);
  await resetLog(fake);
  await sleep(120);

  const before = await readState(fake);
  await tapButton(fake, 0, 60, 180);

  const log = await readLog(fake);
  check('A 键触发空格 keydown', log.filter((item) => item.type === 'keydown' && item.key === ' ').length === 1);
  check('A 键触发空格 keyup', log.filter((item) => item.type === 'keyup' && item.key === ' ').length === 1);

  const after = await readState(fake);
  check('播放状态被切换', after.paused === !before.paused, { before: before.paused, after: after.paused });
}

async function testTurbo(fake) {
  section('5. RT 直接 3.0×（不依赖网站快捷键）');

  await clearPad(fake);
  await resetLog(fake);
  await sleep(120);
  await evalMain(fake, 'document.querySelector("video").playbackRate = 1; "ok"');

  await setButton(fake, 7, true); // RT -> turbo
  await sleep(180);

  const turboRate = await evalMain(fake, 'document.querySelector("video").playbackRate');
  check('按住 RT 后 playbackRate === 3', turboRate === 3, turboRate);

  const log = await readLog(fake);
  check('直接加速模式不发送键盘事件', log.length === 0, { events: log.length });

  await setButton(fake, 7, false);
  await sleep(180);
  const restored = await evalMain(fake, 'document.querySelector("video").playbackRate');
  check('松开 RT 后 playbackRate 恢复 1', restored === 1, restored);
}

async function testAutoFallback(origin) {
  section('5b. 原生加速失效时的自动兜底（核心需求的保障）');

  const page = await createPage(origin + '/fake-player.html?nolongpress=1');
  await waitPageReady(page);
  await bringToFront(page);

  const patch = await installFakePad(page);
  check('兜底测试页就绪（模拟 B 站原生加速不生效）', patch === 'ok', patch);

  await waitFor(async () => {
    try { return await evalIso(page, 'window.__BGP_MAIN_READY__ === true'); } catch (e) { return false; }
  }, { timeout: 10000, interval: 250, label: '主世界派发器' });

  await sleep(400);
  await evalMain(page, 'document.querySelector("video").playbackRate = 1; "ok"');
  await setButton(page, 5, true);
  await sleep(1300);

  const rate = await evalMain(page, 'document.querySelector("video").playbackRate');
  check('长按 700ms 后自动切换直接加速（playbackRate=3）', rate === 3, rate);

  await setButton(page, 5, false);
  await sleep(400);
  const restored = await evalMain(page, 'document.querySelector("video").playbackRate');
  check('松开后恢复原速率', restored === 1, restored);

  try { await cdp.send('Target.closeTarget', { targetId: page.targetId }); } catch (e) { /* ignore */ }
}

async function testHoldRepeat(fake) {
  section('6. 长按连发（D-Pad ↑ → 音量 +）');

  await clearPad(fake);
  await resetLog(fake);
  await sleep(120);
  await evalMain(fake, 'window.__STATE.volume = 0.5; document.querySelector("video").volume = 0.5; "ok"');

  await setButton(fake, 12, true);
  await sleep(850);

  const log = await readLog(fake);
  const ups = log.filter((item) => item.type === 'keydown' && item.key === 'ArrowUp');
  check('按住 D-Pad ↑ 产生重复 keydown', ups.length >= 2, { count: ups.length });

  const volume = await evalMain(fake, 'window.__STATE.volume');
  check('音量随连发上升', volume > 0.55, volume);

  await setButton(fake, 12, false);
  await sleep(160);
  check('松开后收到 keyup',
    (await readLog(fake)).filter((item) => item.type === 'keyup' && item.key === 'ArrowUp').length === 1);
}

async function testAxes(fake) {
  section('7. 摇杆映射与死区');

  await clearPad(fake);
  await resetLog(fake);
  await sleep(120);

  await setAxis(fake, 0, 0.9); // 左摇杆向右 -> seekForward
  await sleep(180);
  let log = await readLog(fake);
  check('左摇杆推满触发 ArrowRight',
    log.filter((item) => item.type === 'keydown' && item.key === 'ArrowRight').length === 1);

  await setAxis(fake, 0, 0);
  await sleep(160);
  log = await readLog(fake);
  check('摇杆回中触发 keyup',
    log.filter((item) => item.type === 'keyup' && item.key === 'ArrowRight').length === 1);

  await resetLog(fake);
  await setAxis(fake, 0, 0.2); // 死区 0.35 内
  await sleep(260);
  check('死区内摇杆不触发按键', (await readLog(fake)).length === 0);
  await setAxis(fake, 0, 0);
  await sleep(120);
}

async function testVisualActions(fake) {
  section('8. 画面与播放器按钮类动作');

  await clearPad(fake);
  await sleep(120);
  await evalMain(fake, 'window.__STATE.webFullscreen = false; if (document.fullscreenElement) { document.exitFullscreen(); } "ok"');

  await tapButton(fake, 9, 60, 180); // Menu -> W 网页全屏
  check('Menu → W 打开网页全屏', (await readState(fake)).webFullscreen === true);

  await tapButton(fake, 9, 60, 180);
  check('再按 Menu → W 关闭网页全屏', (await readState(fake)).webFullscreen === false);

  await evalMain(fake, 'window.__STATE.episode = 0; "ok"');
  await tapButton(fake, 10, 60, 200); // L3 -> 点击「上一集」
  check('L3 → 点击播放器「上一集」按钮', (await readState(fake)).episode === -1, (await readState(fake)).episode);

  // B -> 全屏：真全屏需要用户手势，手柄不满足，应自动退化为网页全屏
  await evalMain(fake, 'window.__STATE.webFullscreen = false; "ok"');
  await tapButton(fake, 1, 60, 1100);
  const fullscreenState = await evalMain(fake, '({ real: !!document.fullscreenElement, web: window.__STATE.webFullscreen, failed: !!window.__STATE.fullscreenFailed })');
  check('B → 进入全屏（真全屏或网页全屏兜底）', fullscreenState.real === true || fullscreenState.web === true, fullscreenState);

  await tapButton(fake, 1, 60, 900);
  const exitedState = await evalMain(fake, '({ real: !!document.fullscreenElement, web: window.__STATE.webFullscreen })');
  check('再按 B → 退出全屏', exitedState.real === false && exitedState.web === false, exitedState);
}

async function testNonVideoPage(origin) {
  section('9. 非视频页面不劫持按键');

  const plain = await createPage(origin + '/plain.html');
  await waitPageReady(plain);
  await bringToFront(plain);
  const patch = await installFakePad(plain);
  check('非视频页内容脚本已注入', patch === 'ok', patch);

  await sleep(700);
  const hud = await evalMain(plain, 'var node = document.querySelector("#__bgp_hud__"); node ? (node.style.display || "visible") : "no-host"');
  check('非视频页隐藏 HUD', hud === 'none', hud);

  await resetLog(plain);
  await setButton(plain, 5, true);
  await sleep(280);
  await setButton(plain, 5, false);
  await sleep(140);

  const log = await readLog(plain);
  check('非视频页不发送键盘事件', log.length === 0, log);
}

async function testDisableSwitch(fake) {
  section('10. 停用开关');

  const setEnabled = (enabled) => evalIso(fake, `new Promise(function (resolve) {
    chrome.storage.local.get('bgp.config').then(function (items) {
      var config = items['bgp.config'] || {};
      config.enabled = ${enabled ? 'true' : 'false'};
      chrome.storage.local.set({ 'bgp.config': config }, function () { resolve('ok'); });
    });
  })`, true);

  await clearPad(fake);
  await setEnabled(false);
  await sleep(400);

  await resetLog(fake);
  await setButton(fake, 5, true);
  await sleep(320);
  await setButton(fake, 5, false);
  await sleep(160);
  check('停用后不再发送键盘事件', (await readLog(fake)).length === 0);

  await setEnabled(true);
  await sleep(400);
  await resetLog(fake);
  await setButton(fake, 5, true);
  await sleep(180);
  await setButton(fake, 5, false);
  await sleep(200);
  const log = await readLog(fake);
  check('重新启用后恢复工作',
    log.filter((item) => item.type === 'keydown' && item.key === 'ArrowRight').length === 1,
    { count: log.filter((item) => item.type === 'keydown' && item.key === 'ArrowRight').length });
}

async function testToggle(fake) {
  section('10b. 手柄开关键（View）开 / 关手柄映射');

  await clearPad(fake);
  await bringToFront(fake);
  await sleep(300);

  let state = await readStoredConfig(fake);
  check('View 键默认绑定「开 / 关手柄映射」', state.toggleSource === 'button:8', state.toggleSource);
  check('配置已迁移到 v2', state.version === 2, state.version);

  await setButton(fake, 8, true);
  await sleep(140);
  await setButton(fake, 8, false);
  await sleep(700);
  state = await readStoredConfig(fake);
  check('按 View 关闭手柄映射', state.enabled === false, state.enabled);

  await resetLog(fake);
  await setButton(fake, 5, true);
  await sleep(300);
  await setButton(fake, 5, false);
  await sleep(250);
  const disabledLog = await readLog(fake);
  check('关闭后手柄按键不再触发键盘事件', disabledLog.length === 0, disabledLog.length);

  await setButton(fake, 8, true);
  await sleep(140);
  await setButton(fake, 8, false);
  await sleep(700);
  state = await readStoredConfig(fake);
  check('关闭状态下按同一个 View 键可重新开启', state.enabled === true, state.enabled);

  await resetLog(fake);
  await setButton(fake, 5, true);
  await sleep(220);
  await setButton(fake, 5, false);
  await sleep(250);
  const enabledLog = await readLog(fake);
  check('重新开启后按键恢复正常',
    enabledLog.filter((item) => item.type === 'keydown' && item.key === 'ArrowRight').length === 1,
    enabledLog.length);

  /* ---- 页面内快捷键（真实键盘事件） ---- */
  const pressToggleKey = async () => {
    const keyParams = {
      key: 'B', code: 'KeyB',
      windowsVirtualKeyCode: 66, nativeVirtualKeyCode: 66,
      modifiers: 1 | 8 // Alt + Shift
    };
    await cdp.send('Input.dispatchKeyEvent', Object.assign({ type: 'rawKeyDown' }, keyParams), fake.sessionId);
    await cdp.send('Input.dispatchKeyEvent', Object.assign({ type: 'keyUp' }, keyParams), fake.sessionId);
  };

  await sleep(300);
  const beforeKey = await readStoredConfig(fake);
  await pressToggleKey();
  await sleep(800);
  const afterKey = await readStoredConfig(fake);
  check('页面内快捷键 Alt+Shift+B 可切换开关',
    afterKey.enabled !== beforeKey.enabled,
    { before: beforeKey.enabled, after: afterKey.enabled });

  if (!afterKey.enabled) {
    await pressToggleKey();
    await sleep(800);
  }
  check('页面内快捷键可再次切换（恢复开启）', (await readStoredConfig(fake)).enabled === true);
}

async function testExtensionPages(extId, fake) {
  section('11. 设置页 / popup 健康检查');

  const options = await createPage('chrome-extension://' + extId + '/src/pages/options.html');
  await waitPageReady(options);
  await waitForEval(options, 'document.querySelectorAll(".map-row").length === 25', '设置页映射表渲染', 12000);

  check('设置页无 JS 异常', options.exceptions.length === 0, options.exceptions.map(describeException));
  check('设置页渲染 25 行映射', (await evalMain(options, 'document.querySelectorAll(".map-row").length')) === 25);
  check('设置页手柄图形 17 键', (await evalMain(options, 'document.querySelectorAll("#padGraphic .pad-key").length')) === 17);
  check('设置页虚拟手柄 17 键', (await evalMain(options, 'document.querySelectorAll("#virtualPad .pad-key").length')) === 17);
  check('设置页键位录制列表 11 行', (await evalMain(options, 'document.querySelectorAll("#keyBindings .keybind-row").length')) === 11);
  check('设置页「自动兜底」开关默认开启', (await evalMain(options, 'document.getElementById("autoFallback").checked === true')) === true);

  // 回归：按手柄键时设置页不应自动滚动（否则会看不到「实时手柄监视」）
  await evalMain(options, `(function () {
    window.scrollTo(0, 0);
    window.__optFakePad = {
      index: 0, id: 'Options Test Pad', mapping: 'standard', connected: true,
      buttons: Array.from({ length: 17 }, function () { return { pressed: false, value: 0 }; }),
      axes: [0, 0, 0, 0]
    };
    try {
      Object.defineProperty(navigator, 'getGamepads', { configurable: true, value: function () { return [window.__optFakePad]; } });
    } catch (e) { /* ignore */ }
    return 'ok';
  })()`);
  await sleep(600);
  await evalMain(options, 'window.__optFakePad.buttons[5] = { pressed: true, value: 1 }; "ok"');
  await sleep(800);
  const scrollAfterPress = await evalMain(options, 'Math.round(window.scrollY)');
  check('按手柄键时设置页不会自动滚动（实时监视保持可见）', scrollAfterPress === 0, scrollAfterPress);
  const monitorLit = await evalMain(options, `document.querySelector('#padGraphic .pad-key[data-source="button:5"]').classList.contains('on')`);
  check('实时手柄监视能点亮对应按键', monitorLit === true, monitorLit);
  check('「按键时自动滚动」开关默认关闭', (await evalMain(options, 'document.getElementById("autoScrollMapping").checked === false')) === true);
  await evalMain(options, 'window.__optFakePad.buttons[5] = { pressed: false, value: 0 }; "ok"');

  // 设置页 → 内容脚本：模拟虚拟手柄
  const sendPad = (pressedButton) => evalMain(options, `new Promise(function (resolve) {
    chrome.tabs.query({}, function (tabs) {
      var tab = (tabs || []).filter(function (item) {
        var url = item.url || '';
        return url.indexOf('fake-player.html') >= 0 && url.indexOf('nolongpress') < 0;
      })[0];
      if (!tab) { resolve({ ok: false, reason: 'no-tab' }); return; }
      var pad = { index: 0, id: '设置页虚拟手柄', mapping: 'standard', connected: true, buttons: [], axes: [0, 0, 0, 0] };
      for (var i = 0; i < 17; i += 1) pad.buttons.push({ pressed: i === ${pressedButton}, value: i === ${pressedButton} ? 1 : 0 });
      chrome.tabs.sendMessage(tab.id, { type: 'BGP_FAKE_STATE', pad: pad }, { frameId: 0 }, function (response) {
        resolve({ ok: !chrome.runtime.lastError, response: response || null });
      });
    });
  })`, true);

  await bringToFront(fake);
  await clearPad(fake);
  await resetLog(fake);
  await sleep(150);

  const sendResult = await sendPad(5);
  check('设置页可向内容脚本发送虚拟手柄状态', !!(sendResult && sendResult.ok), sendResult);

  await waitFor(async () => {
    const log = await readLog(fake);
    return log.some((item) => item.type === 'keydown' && item.key === 'ArrowRight');
  }, { timeout: 5000, label: '虚拟手柄触发按键' });
  check('虚拟手柄 → 内容脚本 → 键盘事件链路可用', true);

  await sendPad(-1); // 全部松开
  await waitFor(async () => {
    const log = await readLog(fake);
    return log.some((item) => item.type === 'keyup' && item.key === 'ArrowRight');
  }, { timeout: 4000, label: '虚拟手柄释放' });
  check('虚拟手柄释放 → keyup', true);

  const popup = await createPage('chrome-extension://' + extId + '/src/pages/popup.html');
  await waitPageReady(popup);
  await waitForEval(popup, 'document.querySelectorAll("#quickList .item").length > 0', 'popup 渲染', 12000);
  check('popup 渲染 8 项快捷映射', (await evalMain(popup, 'document.querySelectorAll("#quickList .item").length')) === 8);
  check('popup 无 JS 异常', popup.exceptions.length === 0, popup.exceptions.map(describeException));
  check('popup 显示快捷开关提示',
    String(await evalMain(popup, 'document.getElementById("shortcutTip").textContent')).indexOf('快捷开关') === 0);

  /* ---- 快捷开关：命令注册 + 快捷键同款切换逻辑 ---- */
  const commands = await evalMain(options, `new Promise(function (resolve) {
    chrome.commands.getAll().then(function (list) {
      resolve((list || []).map(function (command) { return { name: command.name, shortcut: command.shortcut }; }));
    }, function () { resolve([]); });
  })`, true);
  check('扩展已注册「开 / 关」快捷键命令',
    commands.some(function (command) { return command.name === 'toggle-bili-gamepad'; }), commands);
  check('设置页展示当前快捷键',
    String(await evalMain(options, 'document.getElementById("toggleShortcut").textContent')).length > 0);
  check('设置页提供「立即切换」按钮',
    (await evalMain(options, '!!document.getElementById("toggleNow")')) === true);
  check('设置页展示页面内开关快捷键',
    String(await evalMain(options, 'document.getElementById("pageShortcut").textContent')) === 'Alt+Shift+B');
  check('设置页提供快捷键录制与启用开关',
    (await evalMain(options, '!!document.getElementById("recordPageShortcut") && !!document.getElementById("keyToggleEnabled")')) === true);

  const beforeToggle = await readStoredConfig(fake);
  await evalMain(options, `new Promise(function (resolve) {
    chrome.runtime.sendMessage({ type: 'BGP_TOGGLE' }, function (response) { resolve(response || null); });
  })`, true);
  await sleep(600);
  const afterToggle = await readStoredConfig(fake);
  check('命令开关（键盘快捷键同款逻辑）可切换状态',
    beforeToggle.enabled !== afterToggle.enabled,
    { before: beforeToggle.enabled, after: afterToggle.enabled });

  if (!afterToggle.enabled) {
    await evalMain(options, `new Promise(function (resolve) {
      chrome.runtime.sendMessage({ type: 'BGP_TOGGLE' }, function (response) { resolve(response || null); });
    })`, true);
    await sleep(600);
  }
  check('开关状态恢复为开启', (await readStoredConfig(fake)).enabled === true);
}

/* ================================================================== *
 * 入口
 * ================================================================== */
async function main() {
  console.log('B站手柄助手 · E2E 测试');
  console.log('Edge:', EDGE);

  let extensionDir = E2E_EXT_DIR;
  if (!ATTACH_ONLY || !fs.existsSync(path.join(E2E_EXT_DIR, 'manifest.json'))) {
    extensionDir = prepare();
  }
  console.log('测试扩展目录:', extensionDir);

  server = await startServer(HTTP_PORT);
  const origin = 'http://127.0.0.1:' + HTTP_PORT;
  console.log('测试服务器:', origin);

  let wsUrl = null;
  try {
    const info = await httpJson(DEBUG_PORT, '/json/version');
    wsUrl = info && info.webSocketDebuggerUrl;
  } catch (e) {
    wsUrl = null;
  }

  if (!wsUrl) {
    if (ATTACH_ONLY) throw new Error('--attach 模式需要先启动 Edge（端口 ' + DEBUG_PORT + '）');
    const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'bgp-profile-'));
    const launched = await launchEdge({
      edgePath: EDGE,
      userDataDir: profile,
      extensionDir,
      debugPort: DEBUG_PORT,
      headless: process.env.BGP_HEADFUL !== '1'
    });
    launchedBrowser = launched.child;
    wsUrl = launched.wsUrl;
  }

  cdp = new CDP(wsUrl);
  await cdp.connect();
  console.log('CDP 已连接');

  const extId = await findExtensionId();
  console.log('扩展 ID:', extId);

  const fake = await createPage(origin + '/fake-player.html');

  await testInjection(fake);
  await bringToFront(fake);

  for (const test of [
    testNativeLongPress,
    testRefCount,
    testTap,
    testTurbo
  ]) {
    await bringToFront(fake);
    await test(fake);
  }

  await bringToFront(fake);
  await testAutoFallback(origin);

  for (const test of [
    testHoldRepeat,
    testAxes,
    testVisualActions
  ]) {
    await bringToFront(fake);
    await test(fake);
  }

  await bringToFront(fake);
  await testNonVideoPage(origin);

  await bringToFront(fake);
  await testDisableSwitch(fake);

  await bringToFront(fake);
  await testToggle(fake);

  await bringToFront(fake);
  await testExtensionPages(extId, fake);

  const failed = results.filter((item) => !item.ok);
  console.log('\n========================================');
  console.log(failed.length === 0
    ? '✔ 全部通过（' + results.length + ' 项）'
    : '✘ 失败 ' + failed.length + ' / ' + results.length + ' 项');
  failed.forEach((item) => console.log('  ✘ ' + item.name + '  ' + JSON.stringify(item.detail)));

  return failed.length === 0;
}

async function cleanup() {
  try { if (cdp) cdp.close(); } catch (e) { /* ignore */ }
  try { if (server) server.close(); } catch (e) { /* ignore */ }
  if (launchedBrowser) killProcess(launchedBrowser);
}

main().then(async (ok) => {
  await cleanup();
  setTimeout(() => process.exit(ok ? 0 : 1), 800);
}).catch(async (error) => {
  console.error('\nE2E 执行失败:', error && error.stack ? error.stack : error);
  await cleanup();
  setTimeout(() => process.exit(1), 500);
});
