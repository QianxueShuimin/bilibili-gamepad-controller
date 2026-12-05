'use strict';

/**
 * 极简 CDP 客户端 + Edge 启动器（无第三方依赖，使用 Node 内置 WebSocket）。
 * 之所以自己写：本环境限制子进程管道（stdio 必须 ignore），因此不能依赖 Playwright/Puppeteer。
 */

const http = require('node:http');
const { spawn } = require('node:child_process');

const DEFAULT_EDGE = 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** 给任意 Promise 加超时，避免 CDP 某个调用卡死整条测试 */
function withTimeout(promise, ms, label) {
  let timer = null;
  const timeout = new Promise((resolve, reject) => {
    timer = setTimeout(() => reject(new Error('超时: ' + (label || 'operation'))), ms);
  });
  return Promise.race([promise, timeout]).finally(() => {
    if (timer) clearTimeout(timer);
  });
}

function httpJson(port, pathName) {
  return new Promise((resolve, reject) => {
    const req = http.get({ host: '127.0.0.1', port, path: pathName, timeout: 3000 }, (res) => {
      let body = '';
      res.setEncoding('utf8');
      res.on('data', (chunk) => { body += chunk; });
      res.on('end', () => {
        try {
          resolve(JSON.parse(body));
        } catch (e) {
          reject(new Error('响应不是 JSON: ' + body.slice(0, 200)));
        }
      });
    });
    req.on('error', reject);
    req.on('timeout', () => { req.destroy(new Error('请求超时')); });
  });
}

async function waitFor(fn, options) {
  const opts = options || {};
  const timeout = opts.timeout || 15000;
  const interval = opts.interval || 150;
  const label = opts.label || 'condition';
  const start = Date.now();
  let lastError = null;

  while (Date.now() - start < timeout) {
    try {
      const value = await fn();
      if (value) return value;
    } catch (e) {
      lastError = e;
    }
    await sleep(interval);
  }
  throw new Error('等待超时：' + label + (lastError ? '（' + lastError.message + '）' : ''));
}

class CDP {
  constructor(wsUrl) {
    this.wsUrl = wsUrl;
    this.ws = null;
    this.nextId = 1;
    this.pending = new Map();
    this.listeners = [];
  }

  connect() {
    return new Promise((resolve, reject) => {
      this.ws = new WebSocket(this.wsUrl);
      this.ws.addEventListener('open', () => resolve());
      this.ws.addEventListener('error', () => reject(new Error('CDP WebSocket 连接失败')));
      this.ws.addEventListener('message', (event) => {
        const raw = typeof event.data === 'string' ? event.data : Buffer.from(event.data).toString('utf8');
        let message;
        try { message = JSON.parse(raw); } catch (e) { return; }

        if (message.id && this.pending.has(message.id)) {
          const pending = this.pending.get(message.id);
          this.pending.delete(message.id);
          if (message.error) pending.reject(new Error(message.error.message || 'CDP 错误'));
          else pending.resolve(message.result);
          return;
        }
        for (const listener of this.listeners) {
          try { listener(message); } catch (e) { /* ignore */ }
        }
      });
    });
  }

  send(method, params, sessionId) {
    const id = this.nextId += 1;
    const payload = { id, method, params: params || {} };
    if (sessionId) payload.sessionId = sessionId;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.ws.send(JSON.stringify(payload));
    });
  }

  on(listener) {
    this.listeners.push(listener);
  }

  close() {
    try { this.ws.close(); } catch (e) { /* ignore */ }
  }
}

async function launchEdge(options) {
  const opts = options || {};
  const edgePath = opts.edgePath || DEFAULT_EDGE;
  const args = [
    '--remote-debugging-port=' + opts.debugPort,
    '--user-data-dir=' + opts.userDataDir,
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-background-networking',
    '--disable-sync',
    '--disable-gpu',
    '--window-size=1280,900'
  ];

  if (opts.extensionDir) {
    args.push('--disable-extensions-except=' + opts.extensionDir);
    args.push('--load-extension=' + opts.extensionDir);
  }
  if (opts.headless) args.push('--headless=new');
  if (opts.extraArgs) args.push.apply(args, opts.extraArgs);
  args.push('about:blank');

  const child = spawn(edgePath, args, { stdio: 'ignore', windowsHide: true });
  let exited = false;
  child.on('exit', () => { exited = true; });

  const wsUrl = await waitFor(async () => {
    if (exited) throw new Error('Edge 进程已退出');
    const info = await httpJson(opts.debugPort, '/json/version');
    return info && info.webSocketDebuggerUrl;
  }, { timeout: 25000, label: 'CDP 端点就绪' });

  return { child, wsUrl };
}

function killProcess(child) {
  if (!child) return;
  try { child.kill(); } catch (e) { /* ignore */ }
  setTimeout(() => {
    try { child.kill('SIGKILL'); } catch (e) { /* ignore */ }
  }, 1500).unref();
}

module.exports = { CDP, sleep, waitFor, httpJson, launchEdge, killProcess, withTimeout, DEFAULT_EDGE };
