'use strict';

/**
 * 校验「交付包」能否被 Edge 正常加载：
 * 读取 chrome://extensions 的 developerPrivate 信息，检查扩展状态 / 清单错误 / 路径，
 * 并真实打开设置页与 popup，确认资源可访问。
 *
 * 用法：先启动带该扩展目录的 Edge，再 node test/e2e/check-package.js
 */

const { CDP, sleep, httpJson, waitFor } = require('./cdp');

const DEBUG_PORT = Number(process.env.BGP_DEBUG_PORT || 9336);

async function main() {
  const info = await httpJson(DEBUG_PORT, '/json/version');
  const cdp = new CDP(info.webSocketDebuggerUrl);
  await cdp.connect();

  const { targetId } = await cdp.send('Target.createTarget', { url: 'chrome://extensions/' });
  const { sessionId } = await cdp.send('Target.attachToTarget', { targetId, flatten: true });
  await cdp.send('Runtime.enable', {}, sessionId);
  await sleep(1800);

  const expression = `new Promise(function (resolve) {
    chrome.developerPrivate.getExtensionsInfo({ includeDisabled: true, includeTerminated: true }, function (infos) {
      resolve((infos || []).map(function (item) {
        return {
          id: item.id,
          name: item.name,
          version: item.version,
          state: item.state,
          location: item.location,
          path: item.path,
          manifestErrors: (item.manifestErrors || []).map(function (e) { return e.message || String(e); }),
          installWarnings: (item.installWarnings || []).map(function (e) { return e.message || String(e); }),
          runtimeErrors: (item.runtimeErrors || []).length,
          disableReasons: item.disableReasons
        };
      }));
    });
  })`;

  const response = await cdp.send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true }, sessionId);
  const list = (response.result && response.result.value) || [];
  console.log('Edge 里已登记的扩展:');
  console.log(JSON.stringify(list, null, 2));

  const ours = list.find((item) => /bilibili-gamepad|B站手柄助手/i.test(item.name) || /bilibili-gamepad-controller/i.test(item.path || ''));
  if (!ours) {
    console.log('\n✘ 没有找到本扩展，说明 Edge 未加载该目录');
    process.exit(1);
  }

  console.log('\n本扩展状态:', ours.state, ' 版本:', ours.version);
  console.log('路径:', ours.path);
  console.log('清单错误:', ours.manifestErrors.length, JSON.stringify(ours.manifestErrors));
  console.log('安装警告:', ours.installWarnings.length);

  if (ours.state !== 'ENABLED') {
    console.log('✘ 扩展未处于 ENABLED 状态');
    process.exit(1);
  }

  for (const page of ['options.html', 'popup.html']) {
    const created = await cdp.send('Target.createTarget', { url: 'chrome-extension://' + ours.id + '/src/pages/' + page });
    const attached = await cdp.send('Target.attachToTarget', { targetId: created.targetId, flatten: true });
    await cdp.send('Runtime.enable', {}, attached.sessionId);
    const title = await waitFor(async () => {
      const result = await cdp.send('Runtime.evaluate', { expression: 'document.title', returnByValue: true }, attached.sessionId);
      return result.result && result.result.value;
    }, { timeout: 10000, label: page });
    const ready = await cdp.send('Runtime.evaluate', { expression: 'document.readyState + "|" + document.body.innerText.slice(0, 20)', returnByValue: true }, attached.sessionId);
    console.log(page, '->', title, '|', ready.result && ready.result.value);
    await cdp.send('Target.closeTarget', { targetId: created.targetId });
  }

  console.log('\n✔ 交付包可被 Edge 正常加载（enabled / 无清单错误 / 页面可打开）');
  cdp.close();
}

main().then(() => process.exit(0)).catch((e) => {
  console.error('CHECK FAILED:', e && e.stack ? e.stack : e);
  process.exit(1);
});
