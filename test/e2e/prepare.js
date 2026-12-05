'use strict';

/**
 * 生成一份用于 E2E 测试的扩展副本：
 * 除了把 http://127.0.0.1:8321/* 加入注入范围外，manifest / 源码与正式版完全一致。
 */

const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..', '..');
const OUT = path.join(ROOT, '.e2e-ext');
const TEST_ORIGIN = 'http://127.0.0.1:8321/*';

function copyDir(source, dest) {
  fs.mkdirSync(dest, { recursive: true });
  for (const entry of fs.readdirSync(source, { withFileTypes: true })) {
    if (entry.name === 'node_modules' || entry.name === '.git') continue;
    const from = path.join(source, entry.name);
    const to = path.join(dest, entry.name);
    if (entry.isDirectory()) copyDir(from, to);
    else fs.copyFileSync(from, to);
  }
}

function prepare() {
  fs.rmSync(OUT, { recursive: true, force: true });
  copyDir(path.join(ROOT, 'src'), path.join(OUT, 'src'));
  copyDir(path.join(ROOT, 'icons'), path.join(OUT, 'icons'));

  const manifest = JSON.parse(fs.readFileSync(path.join(ROOT, 'manifest.json'), 'utf8'));
  manifest.name = 'B站手柄助手（E2E 测试副本）';
  manifest.content_scripts[0].matches.push(TEST_ORIGIN);
  manifest.host_permissions.push(TEST_ORIGIN);
  fs.writeFileSync(path.join(OUT, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n');

  return OUT;
}

module.exports = { prepare, OUT, ROOT, TEST_ORIGIN };

if (require.main === module) {
  console.log(prepare());
}
