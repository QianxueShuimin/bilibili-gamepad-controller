'use strict';

/**
 * 发现「本扩展」的 ID。
 * 注意：Edge 自带的组件扩展也会以 chrome-extension:// 出现，因此不能随便取第一个，
 * 必须按 background.js 路径 / 扩展名称 / 扩展目录来匹配。
 */

const { sleep, waitFor, withTimeout } = require('./cdp');

const EXTENSION_NAME_HINTS = ['B站手柄助手', 'Bilibili Gamepad', 'bilibili-gamepad'];
const EXTENSION_PATH_HINTS = ['bilibili-gamepad-controller', '.e2e-ext', 'BiliGamepadController'];

function idFromUrl(url) {
  try { return new URL(url).host || null; } catch (e) { return null; }
}

async function idFromTargets(cdp) {
  const { targetInfos } = await withTimeout(cdp.send('Target.getTargets'), 5000, 'Target.getTargets');

  const isOurs = (url) => {
    if (!/^chrome-extension:\/\//.test(url || '')) return false;
    return /\/src\/background\.js(\?|$)/.test(url) || /\/src\/pages\//.test(url);
  };

  const ours = targetInfos.filter((item) => isOurs(item.url));
  const worker = ours.find((item) => item.type === 'service_worker');
  const target = worker || ours[0];
  return target ? idFromUrl(target.url) : null;
}

async function idFromExtensionsPage(cdp) {
  let targetId = null;
  try {
    const created = await withTimeout(cdp.send('Target.createTarget', { url: 'chrome://extensions/' }), 5000, '创建扩展页');
    targetId = created.targetId;
    const { sessionId } = await withTimeout(cdp.send('Target.attachToTarget', { targetId, flatten: true }), 5000, '附加扩展页');
    await withTimeout(cdp.send('Runtime.enable', {}, sessionId), 5000, 'Runtime.enable');
    await sleep(1500);

    const expression = `new Promise(function (resolve) {
      try {
        if (!chrome || !chrome.developerPrivate) { resolve(null); return; }
        chrome.developerPrivate.getExtensionsInfo({ includeDisabled: true, includeTerminated: true }, function (infos) {
          resolve((infos || []).map(function (item) {
            return { id: item.id, name: item.name || '', path: item.path || '', location: item.location || '' };
          }));
        });
      } catch (error) { resolve(null); }
    })`;

    const response = await withTimeout(cdp.send('Runtime.evaluate', {
      expression,
      returnByValue: true,
      awaitPromise: true
    }, sessionId), 8000, '读取扩展列表');

    const list = (response.result && response.result.value) || [];
    const match = list.find((item) => EXTENSION_NAME_HINTS.some((hint) => String(item.name).indexOf(hint) >= 0))
      || list.find((item) => EXTENSION_PATH_HINTS.some((hint) => String(item.path).indexOf(hint) >= 0));

    return match ? match.id : null;
  } catch (e) {
    return null;
  } finally {
    if (targetId) {
      try { await withTimeout(cdp.send('Target.closeTarget', { targetId }), 3000, 'closeTarget'); } catch (e) { /* ignore */ }
    }
  }
}

async function findExtensionId(cdp) {
  if (process.env.BGP_EXT_ID) return process.env.BGP_EXT_ID;

  // 1) 先走 CDP targets（快速，正常加载扩展后 service worker 一定在）
  try {
    const fromTargets = await waitFor(async () => {
      const id = await idFromTargets(cdp);
      if (id) return id;
      return null;
    }, { timeout: 8000, interval: 300, label: '扩展 service worker / 页面' });
    if (fromTargets) return fromTargets;
  } catch (e) { /* 继续 */ }

  // 2) 再走 chrome://extensions 的 developerPrivate（按名称 / 路径匹配，最可靠但有超时保护）
  const fromPage = await idFromExtensionsPage(cdp);
  if (fromPage) return fromPage;

  throw new Error('无法定位扩展 ID（可用 BGP_EXT_ID 环境变量指定）');
}

module.exports = { findExtensionId };
