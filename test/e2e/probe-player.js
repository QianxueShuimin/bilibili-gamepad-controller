'use strict';

/**
 * 判定实验：B 站播放器为什么没响应合成键盘事件？
 *   A. 焦点问题（headless 页面没有焦点）
 *   B. isTrusted 校验
 *   C. keyCode 缺失
 *
 * 对比三组输入：
 *   1) CDP Input.dispatchKeyEvent —— 浏览器级「可信」按键
 *   2) 主世界合成事件 + 伪造 isTrusted/keyCode
 *   3) 主世界合成事件（不伪造）
 */

const { CDP, sleep, waitFor, httpJson } = require('./cdp');
const { findExtensionId } = require('./extension');

const DEBUG_PORT = Number(process.env.BGP_DEBUG_PORT || 9335);
const VIDEO_URL = process.env.BGP_VIDEO_URL || 'https://www.bilibili.com/video/BV1GJ411x7h7';

async function main() {
  const info = await httpJson(DEBUG_PORT, '/json/version');
  const cdp = new CDP(info.webSocketDebuggerUrl);
  await cdp.connect();

  const extId = await findExtensionId(cdp);
  console.log('扩展 ID:', extId);

  const { targetId } = await cdp.send('Target.createTarget', { url: VIDEO_URL });
  const { sessionId } = await cdp.send('Target.attachToTarget', { targetId, flatten: true });
  const page = { sessionId, contexts: [] };
  cdp.on((message) => {
    if (message.sessionId !== sessionId) return;
    if (message.method === 'Runtime.executionContextCreated') page.contexts.push(message.params.context);
  });
  await cdp.send('Runtime.enable', {}, sessionId);
  await cdp.send('Page.enable', {}, sessionId);

  const evaluate = async (expression, awaitPromise) => {
    const params = { expression, returnByValue: true };
    if (awaitPromise) params.awaitPromise = true;
    const response = await cdp.send('Runtime.evaluate', params, sessionId);
    if (response.exceptionDetails) throw new Error(JSON.stringify(response.exceptionDetails).slice(0, 300));
    return response.result ? response.result.value : undefined;
  };

  await waitFor(async () => (await evaluate('document.readyState')) === 'complete', { timeout: 60000, label: '页面加载' });
  await cdp.send('Page.bringToFront', {}, sessionId);
  await sleep(2000);

  console.log('页面:', await evaluate('document.title'));
  console.log('hasFocus:', await evaluate('document.hasFocus()'));
  console.log('visibilityState:', await evaluate('document.visibilityState'));

  // 点击播放（可信鼠标事件）
  const rect = await evaluate(`(function () {
    var video = document.querySelector('video');
    if (!video) return null;
    var r = video.getBoundingClientRect();
    return { x: r.x, y: r.y, w: r.width, h: r.height, paused: video.paused };
  })()`);
  console.log('video:', JSON.stringify(rect));
  if (rect && rect.paused) {
    const x = Math.round(rect.x + rect.w / 2);
    const y = Math.round(rect.y + rect.h / 2);
    await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', clickCount: 1 }, sessionId);
    await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', clickCount: 1 }, sessionId);
    await sleep(2000);
  }

  // 采样器
  await evaluate(`(function () {
    window.__P = { samples: [] };
    window.__P.timer = setInterval(function () {
      var video = document.querySelector('video');
      if (!video) return;
      window.__P.samples.push({ rate: video.playbackRate, t: Math.round(video.currentTime * 100) / 100, paused: video.paused });
      if (window.__P.samples.length > 200) window.__P.samples.shift();
    }, 100);
    return 'ok';
  })()`);

  const readSamples = () => evaluate('JSON.parse(JSON.stringify(window.__P.samples))');
  const resetSamples = () => evaluate('window.__P.samples = []; "ok"');

  async function report(label, action) {
    console.log('\n=== ' + label + ' ===');
    await resetSamples();
    await action();
    const samples = await readSamples();
    const rates = Array.from(new Set(samples.map((item) => item.rate)));
    const times = samples.map((item) => item.t);
    const jumped = times.length > 1 ? Math.max.apply(null, times) - Math.min.apply(null, times) : 0;
    console.log('速率集合:', JSON.stringify(rates), ' 播放进度跨度:', jumped.toFixed(2) + 's', ' 采样:', samples.length);
    return { rates, jumped, samples };
  }

  /* ---------- 1) 可信按键（CDP） ---------- */
  await evaluate('document.querySelector("video").currentTime = 20; "ok"').catch(() => {});
  const trusted = await report('1) CDP 可信 ArrowRight 长按 1.2s', async () => {
    await cdp.send('Input.dispatchKeyEvent', {
      type: 'rawKeyDown', key: 'ArrowRight', code: 'ArrowRight',
      windowsVirtualKeyCode: 39, nativeVirtualKeyCode: 39
    }, sessionId);
    await sleep(1200);
    await cdp.send('Input.dispatchKeyEvent', {
      type: 'keyUp', key: 'ArrowRight', code: 'ArrowRight',
      windowsVirtualKeyCode: 39, nativeVirtualKeyCode: 39
    }, sessionId);
    await sleep(300);
  });

  /* ---------- 2) 主世界合成 + 伪造 isTrusted/keyCode ---------- */
  const spoofInfo = await evaluate(`(function () {
    var event = new KeyboardEvent('keydown', { key: 'ArrowRight', code: 'ArrowRight', bubbles: true, cancelable: true, composed: true });
    var result = { spoofKeyCode: false, spoofTrusted: false, readKeyCode: null, readTrusted: null, error: '' };
    try {
      Object.defineProperty(event, 'keyCode', { get: function () { return 39; } });
      Object.defineProperty(event, 'which', { get: function () { return 39; } });
      result.spoofKeyCode = true;
      result.readKeyCode = event.keyCode;
    } catch (error) { result.error += ' keyCode:' + (error && error.message); }
    try {
      Object.defineProperty(event, 'isTrusted', { get: function () { return true; } });
      result.spoofTrusted = true;
      result.readTrusted = event.isTrusted;
    } catch (error) { result.error += ' isTrusted:' + (error && error.message); }
    return result;
  })()`);
  console.log('\n主世界伪造能力:', JSON.stringify(spoofInfo));

  const dispatchMain = (options) => evaluate(`(function () {
    var event = new KeyboardEvent(${JSON.stringify(options.type)}, {
      key: 'ArrowRight', code: 'ArrowRight', bubbles: true, cancelable: true, composed: true,
      repeat: ${options.repeat ? 'true' : 'false'}
    });
    ${options.spoof ? `try {
      Object.defineProperty(event, 'keyCode', { get: function () { return 39; } });
      Object.defineProperty(event, 'which', { get: function () { return 39; } });
      Object.defineProperty(event, 'isTrusted', { get: function () { return true; } });
    } catch (error) {}` : ''}
    var target = document.querySelector('.bpx-player-container') || document.body;
    target.dispatchEvent(event);
    return 'ok';
  })()`);

  await evaluate('document.querySelector("video").currentTime = 20; "ok"').catch(() => {});
  const spoofed = await report('2) 主世界合成 + 伪造 isTrusted/keyCode，长按 1.2s', async () => {
    await dispatchMain({ type: 'keydown', repeat: false, spoof: true });
    for (let i = 0; i < 24; i += 1) {
      await sleep(45);
      await dispatchMain({ type: 'keydown', repeat: true, spoof: true });
    }
    await dispatchMain({ type: 'keyup', repeat: false, spoof: true });
    await sleep(300);
  });

  /* ---------- 3) 主世界合成（不伪造） ---------- */
  await evaluate('document.querySelector("video").currentTime = 20; "ok"').catch(() => {});
  const plain = await report('3) 主世界合成（不伪造），长按 1.2s', async () => {
    await dispatchMain({ type: 'keydown', repeat: false, spoof: false });
    for (let i = 0; i < 24; i += 1) {
      await sleep(45);
      await dispatchMain({ type: 'keydown', repeat: true, spoof: false });
    }
    await dispatchMain({ type: 'keyup', repeat: false, spoof: false });
    await sleep(300);
  });

  await evaluate('clearInterval(window.__P.timer); "ok"');

  console.log('\n==============================');
  console.log('可信按键是否触发 B 站长按 3.0×:', trusted.rates.some((r) => r >= 2.9));
  console.log('伪造合成事件是否触发 3.0×   :', spoofed.rates.some((r) => r >= 2.9));
  console.log('普通合成事件是否触发 3.0×   :', plain.rates.some((r) => r >= 2.9));

  cdp.close();
}

main().then(() => process.exit(0)).catch((e) => { console.error('PROBE FAILED:', e && e.stack || e); process.exit(1); });
