'use strict';

/**
 * 真实 B 站页面验证：扩展合成的键盘事件，B 站播放器到底认不认？
 *
 * 这是本插件最关键的「真实性」验证：
 *   在真实的 https://www.bilibili.com/video/xxx 页面上，
 *   用模拟手柄按住 RB，观察 B 站播放器的 video.playbackRate 是否变成 3.0。
 *
 * 运行：先启动带扩展的 Edge（test/e2e/launch-edge.ps1），再：
 *   node test/e2e/real-site.js
 */

const { CDP, sleep, waitFor, httpJson } = require('./cdp');
const { findExtensionId } = require('./extension');

const DEBUG_PORT = Number(process.env.BGP_DEBUG_PORT || 9335);
const VIDEO_URL = process.env.BGP_VIDEO_URL || 'https://www.bilibili.com/video/BV1GJ411x7h7';

let cdp = null;

async function attach(url) {
  const { targetId } = await cdp.send('Target.createTarget', { url });
  const { sessionId } = await cdp.send('Target.attachToTarget', { targetId, flatten: true });
  const page = { cdp, targetId, sessionId, contexts: [], exceptions: [] };
  cdp.on((message) => {
    if (message.sessionId !== sessionId) return;
    if (message.method === 'Runtime.executionContextCreated') page.contexts.push(message.params.context);
    if (message.method === 'Runtime.exceptionThrown') page.exceptions.push(message.params.exceptionDetails);
  });
  await cdp.send('Runtime.enable', {}, sessionId);
  await cdp.send('Page.enable', {}, sessionId);
  return page;
}

async function evaluate(page, expression, contextId, awaitPromise) {
  const params = { expression, returnByValue: true };
  if (awaitPromise) params.awaitPromise = true;
  if (contextId) params.contextId = contextId;
  const response = await cdp.send('Runtime.evaluate', params, page.sessionId);
  if (response.exceptionDetails) throw new Error('执行异常: ' + JSON.stringify(response.exceptionDetails).slice(0, 300));
  return response.result ? response.result.value : undefined;
}

const evalMain = (page, expression, awaitPromise) => evaluate(page, expression, undefined, awaitPromise);

async function getIsoContext(page) {
  return waitFor(async () => {
    for (const context of page.contexts) {
      if (!context.auxData || context.auxData.type !== 'isolated') continue;
      try {
        const type = await evaluate(page, 'typeof window.BiliGamepadDefaults', context.id);
        if (type === 'object') return context.id;
      } catch (e) { /* ignore */ }
    }
    return null;
  }, { timeout: 40000, interval: 500, label: 'content script（真实 B 站页面）' });
}

async function main() {
  const info = await httpJson(DEBUG_PORT, '/json/version');
  cdp = new CDP(info.webSocketDebuggerUrl);
  await cdp.connect();

  const extId = await findExtensionId(cdp);
  console.log('扩展 ID:', extId);

  console.log('打开真实 B 站视频页:', VIDEO_URL);
  const page = await attach(VIDEO_URL);

  await waitFor(async () => {
    try { return (await evalMain(page, 'document.readyState')) === 'complete'; } catch (e) { return false; }
  }, { timeout: 60000, interval: 500, label: '页面加载' });

  // 必须置于前台：后台标签页的 requestAnimationFrame 会被浏览器节流，
  // 扩展的手柄轮询就会变慢，长按节奏不真实（真实使用场景下手柄操作时标签页必然在前台）。
  await cdp.send('Page.bringToFront', {}, page.sessionId);
  await sleep(1500);

  const title = await evalMain(page, 'document.title');
  console.log('页面标题:', title);

  const isoCtx = await getIsoContext(page);
  console.log('content script 已注入（隔离世界）');

  // 主世界监听键盘事件，验证事件是否到达
  await evalMain(page, `(function () {
    window.__BGP_TEST = { keys: [], rates: [] };
    document.addEventListener('keydown', function (event) {
      window.__BGP_TEST.keys.push({ type: 'keydown', key: event.key, keyCode: event.keyCode, trusted: event.isTrusted, target: (event.target && (event.target.className || event.target.tagName)) + '' });
    }, true);
    document.addEventListener('keyup', function (event) {
      window.__BGP_TEST.keys.push({ type: 'keyup', key: event.key, keyCode: event.keyCode, trusted: event.isTrusted });
    }, true);
    window.__BGP_SAMPLE = setInterval(function () {
      var video = document.querySelector('video');
      if (video) window.__BGP_TEST.rates.push({ rate: video.playbackRate, paused: video.paused, t: video.currentTime });
      if (window.__BGP_TEST.rates.length > 400) window.__BGP_TEST.rates.shift();
    }, 50);
    return 'ok';
  })()`);

  console.log('hasFocus:', await evalMain(page, 'document.hasFocus()'),
    ' visibility:', await evalMain(page, 'document.visibilityState'));

  // 注入模拟手柄
  const patch = await evaluate(page, `(function () {
    window.__fakePad = {
      index: 0, id: 'E2E Mock Pad', mapping: 'standard', connected: true,
      buttons: Array.from({ length: 17 }, function () { return { pressed: false, value: 0 }; }),
      axes: [0, 0, 0, 0]
    };
    window.__setBtn = function (index, pressed) {
      window.__fakePad.buttons[index] = { pressed: !!pressed, value: pressed ? 1 : 0 };
    };
    var getter = function () { return [window.__fakePad]; };
    try {
      Object.defineProperty(navigator, 'getGamepads', { configurable: true, writable: true, value: getter });
    } catch (error) { navigator.getGamepads = getter; }
    return navigator.getGamepads()[0] === window.__fakePad ? 'ok' : 'failed';
  })()`, isoCtx);
  console.log('模拟手柄注入:', patch);

  const videoInfo = await evalMain(page, `(function () {
    var video = document.querySelector('video');
    if (!video) return null;
    var rect = video.getBoundingClientRect();
    return { paused: video.paused, width: rect.width, height: rect.height, x: rect.x, y: rect.y, src: (video.currentSrc || '').slice(0, 60) };
  })()`);
  console.log('video 元素:', JSON.stringify(videoInfo));

  // 用真实（可信）鼠标点击播放，满足自动播放策略
  if (videoInfo && videoInfo.paused) {
    const x = Math.round(videoInfo.x + videoInfo.width / 2);
    const y = Math.round(videoInfo.y + videoInfo.height / 2);
    console.log('尝试真实点击播放，坐标:', x, y);
    await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', clickCount: 1 }, page.sessionId);
    await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', clickCount: 1 }, page.sessionId);
    await sleep(2500);
  }

  const afterClick = await evalMain(page, `(function () {
    var video = document.querySelector('video');
    return video ? { paused: video.paused, currentTime: video.currentTime, rate: video.playbackRate } : null;
  })()`);
  console.log('点击后状态:', JSON.stringify(afterClick));

  // 核心 1：长按 RB 1.6 秒
  console.log('\n--- 核心 1：长按 RB（B 站原生 3.0×）---');
  await cdp.send('Page.bringToFront', {}, page.sessionId);
  await sleep(300);
  console.log('按住前 hasFocus:', await evalMain(page, 'document.hasFocus()'));
  await evalMain(page, 'window.__BGP_TEST.keys = []; window.__BGP_TEST.rates = []; "ok"');
  await evaluate(page, 'window.__setBtn(5, true); "ok"', isoCtx);
  await sleep(2200);
  const during = await evalMain(page, 'JSON.parse(JSON.stringify(window.__BGP_TEST))');
  await evaluate(page, 'window.__setBtn(5, false); "ok"', isoCtx);
  await sleep(600);
  const after = await evalMain(page, 'JSON.parse(JSON.stringify(window.__BGP_TEST))');

  const rate3During = during.rates.filter((item) => item.rate >= 2.9);
  console.log('按住期间采样数:', during.rates.length, '  出现 3.0× 的采样数:', rate3During.length);
  console.log('按住期间最高速率:', Math.max.apply(null, during.rates.map((item) => item.rate).concat([0])));
  console.log('松开后最后 5 个采样:', JSON.stringify(after.rates.slice(-5)));
  console.log('B 站收到的键盘事件（前 6 条）:', JSON.stringify(during.keys.slice(0, 6), null, 2));
  console.log('keydown 总数:', during.keys.filter((item) => item.type === 'keydown').length,
    '  其中 repeat:', during.keys.filter((item) => item.type === 'keydown' && item.key === 'ArrowRight').length);

  // 核心 2：RT 直接加速
  console.log('\n--- 核心 2：按住 RT（扩展直接改 playbackRate）---');
  await evalMain(page, 'window.__BGP_TEST.rates = []; "ok"');
  await evaluate(page, 'window.__setBtn(7, true); "ok"', isoCtx);
  await sleep(700);
  const turboDuring = await evalMain(page, 'JSON.parse(JSON.stringify(window.__BGP_TEST.rates))');
  await evaluate(page, 'window.__setBtn(7, false); "ok"', isoCtx);
  await sleep(500);
  const turboAfter = await evalMain(page, 'JSON.parse(JSON.stringify(window.__BGP_TEST.rates))');
  console.log('按住 RT 期间速率:', JSON.stringify(Array.from(new Set(turboDuring.map((item) => item.rate)))));
  console.log('松开 RT 后速率:', JSON.stringify(Array.from(new Set(turboAfter.map((item) => item.rate)))));

  console.log('\n页面异常:', page.exceptions.length);

  cdp.close();
}

main().then(() => process.exit(0)).catch((e) => {
  console.error('REAL-SITE FAILED:', e && e.stack ? e.stack : e);
  if (cdp) cdp.close();
  process.exit(1);
});
