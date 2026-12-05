'use strict';

/**
 * 截图脚本：用于生成 README / 交付说明中的界面截图。
 * 运行：先启动带扩展的 Edge（test/e2e/launch-edge.ps1），再 node test/e2e/screenshot.js
 */

const fs = require('node:fs');
const path = require('node:path');
const { CDP, sleep, waitFor, httpJson } = require('./cdp');
const { findExtensionId } = require('./extension');
const { startServer } = require('./serve');

const DEBUG_PORT = Number(process.env.BGP_DEBUG_PORT || 9335);
const HTTP_PORT = Number(process.env.BGP_HTTP_PORT || 8321);
const OUT_DIR = path.resolve(__dirname, '..', '..', 'docs', 'screenshots');

let cdp = null;
let server = null;

async function attach(url) {
  const { targetId } = await cdp.send('Target.createTarget', { url });
  const { sessionId } = await cdp.send('Target.attachToTarget', { targetId, flatten: true });
  const page = { sessionId, contexts: [] };
  cdp.on((message) => {
    if (message.sessionId === sessionId && message.method === 'Runtime.executionContextCreated') {
      page.contexts.push(message.params.context);
    }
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
  if (response.exceptionDetails) throw new Error(JSON.stringify(response.exceptionDetails).slice(0, 300));
  return response.result ? response.result.value : undefined;
}

async function screenshot(page, filePath, options) {
  const opts = options || {};
  const metrics = await cdp.send('Page.getLayoutMetrics', {}, page.sessionId);
  const size = opts.fullPage ? (metrics.cssContentSize || metrics.contentSize) : null;
  const params = { format: 'png', captureBeyondViewport: !!opts.fullPage };
  if (size) {
    params.clip = {
      x: 0,
      y: 0,
      width: Math.min(size.width, 1600),
      height: Math.min(size.height, 6000),
      scale: 1
    };
  }
  const result = await cdp.send('Page.captureScreenshot', params, page.sessionId);
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, Buffer.from(result.data, 'base64'));
  console.log('截图:', filePath);
}

async function captureOptions(extId, width, height) {
  const page = await attach('chrome-extension://' + extId + '/src/pages/options.html');
  await waitFor(async () => {
    const value = await evaluate(page, 'document.querySelectorAll(".map-row").length').catch(() => 0);
    return value === 25;
  }, { timeout: 15000, interval: 250, label: '设置页加载' });

  await cdp.send('Emulation.setDeviceMetricsOverride', {
    width, height, deviceScaleFactor: 1, mobile: false
  }, page.sessionId);
  await cdp.send('Page.bringToFront', {}, page.sessionId);
  await sleep(1200);

  // 制造一些交互状态：让手柄图形高亮、显示已保存标记
  await evaluate(page, `(function () {
    var keys = ['button:5', 'button:7', 'button:0', 'button:12'];
    keys.forEach(function (source) {
      var node = document.querySelector('#padGraphic .pad-key[data-source="' + source + '"]');
      if (node) node.classList.add('on');
    });
    var rows = ['button:5', 'button:7'];
    rows.forEach(function (source) {
      var row = document.querySelector('.map-row[data-source="' + source + '"]');
      if (row) row.classList.add('active');
    });
    var saveState = document.getElementById('saveState');
    if (saveState) { saveState.textContent = '已保存'; saveState.classList.add('show'); }
    return 'ok';
  })()`);
  await sleep(400);
  await screenshot(page, path.join(OUT_DIR, 'options.png'), { fullPage: true });
}

async function capturePopup(extId) {
  const page = await attach('chrome-extension://' + extId + '/src/pages/popup.html');
  await waitFor(async () => {
    const value = await evaluate(page, 'document.querySelectorAll("#quickList .item").length').catch(() => 0);
    return value > 0;
  }, { timeout: 12000, interval: 250, label: 'popup 加载' });

  await cdp.send('Emulation.setDeviceMetricsOverride', {
    width: 360, height: 520, deviceScaleFactor: 2, mobile: false
  }, page.sessionId);
  await cdp.send('Page.bringToFront', {}, page.sessionId);
  await sleep(900);
  await screenshot(page, path.join(OUT_DIR, 'popup.png'), { fullPage: true });
}

async function captureHud() {
  const page = await attach('http://127.0.0.1:' + HTTP_PORT + '/fake-player.html');
  await waitFor(async () => (await evaluate(page, 'document.readyState')) === 'complete', { timeout: 15000, label: '测试页加载' });

  await waitFor(async () => {
    for (const context of page.contexts) {
      if (!context.auxData || context.auxData.type !== 'isolated') continue;
      try {
        if (await evaluate(page, 'typeof window.BiliGamepadDefaults', context.id) === 'object') return context.id;
      } catch (e) { /* ignore */ }
    }
    return null;
  }, { timeout: 15000, interval: 300, label: 'content script' }).then((contextId) => { page.isoCtx = contextId; });

  await evaluate(page, `(function () {
    window.__fakePad = { index: 0, id: 'Xbox 无线控制器', mapping: 'standard', connected: true,
      buttons: Array.from({ length: 17 }, function () { return { pressed: false, value: 0 }; }),
      axes: [0, 0, 0, 0] };
    window.__setBtn = function (index, pressed) { window.__fakePad.buttons[index] = { pressed: !!pressed, value: pressed ? 1 : 0 }; };
    try { Object.defineProperty(navigator, 'getGamepads', { configurable: true, value: function () { return [window.__fakePad]; } }); }
    catch (error) { navigator.getGamepads = function () { return [window.__fakePad]; }; }
    var pad = document.createElement('div');
    pad.id = 'fake-caption';
    pad.style.cssText = 'position:fixed;left:16px;top:16px;padding:8px 12px;border-radius:8px;background:#1b1b1b;color:#eee;font:13px/1.5 system-ui;z-index:10';
    pad.textContent = '模拟：按住 RT = 3.0× 加速中';
    document.body.appendChild(pad);
    return 'ok';
  })()`, page.isoCtx);

  await cdp.send('Emulation.setDeviceMetricsOverride', { width: 820, height: 620, deviceScaleFactor: 2, mobile: false }, page.sessionId);
  await cdp.send('Page.bringToFront', {}, page.sessionId);

  // 触发一次动作提示 + turbo 常驻提示
  await sleep(600);
  await evaluate(page, 'window.__setBtn(7, true); "ok"', page.isoCtx);
  await sleep(600);
  await evaluate(page, 'window.__setBtn(0, true); "ok"', page.isoCtx);
  await sleep(120);
  await evaluate(page, 'window.__setBtn(0, false); "ok"', page.isoCtx);
  await sleep(180);

  const hudState = await evaluate(page, `(function () {
    var host = document.querySelector('#__bgp_hud__');
    return host ? { display: host.style.display || 'visible', closedShadow: host.shadowRoot === null } : null;
  })()`);
  console.log('HUD 状态:', JSON.stringify(hudState));

  await screenshot(page, path.join(OUT_DIR, 'hud.png'), {});
  await evaluate(page, 'window.__setBtn(7, false); "ok"', page.isoCtx);
}

async function main() {
  const info = await httpJson(DEBUG_PORT, '/json/version');
  cdp = new CDP(info.webSocketDebuggerUrl);
  await cdp.connect();

  const extId = await findExtensionId(cdp);
  console.log('扩展 ID:', extId);

  server = await startServer(HTTP_PORT);

  await captureOptions(extId, 1100, 900);
  await capturePopup(extId);
  await captureHud();

  cdp.close();
  server.close();
}

main().then(() => process.exit(0)).catch((e) => {
  console.error('SCREENSHOT FAILED:', e && e.stack ? e.stack : e);
  process.exit(1);
});
