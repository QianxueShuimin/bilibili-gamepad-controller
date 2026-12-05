# 贡献指南

感谢你愿意改进「B站手柄助手」！提交任何内容前，请先阅读以下约定。

## 许可证约定（重要）

本项目使用 **PolyForm Noncommercial License 1.0.0**（见 [LICENSE](LICENSE)）：

- 允许：个人学习、研究、修改、非商业分发（需保留许可证与版权声明）
- 禁止：任何商业用途（包括出售、付费服务、商业产品集成等）
- **提交 Pull Request / Issue 中的代码或文档，即表示你同意**：你的贡献以同样的 PolyForm Noncommercial License 1.0.0 授权给本项目及其他使用者
- 请确保你提交的内容是你自己原创的，或来自与本许可证兼容的来源；不要引入 GPL/AGPL 等不兼容代码

## 开发环境

- Node.js ≥ 20（仅用于测试与打包）
- Edge / Chrome（Chromium ≥ 116，用于手工验证）
- Windows PowerShell（打包脚本，macOS/Linux 可用等价命令）

```bash
# 单元测试（无需浏览器）
node test/unit/mapping.test.js

# 端到端测试（需要本机 Edge，Windows）
node test/e2e/run.js

# 打包 zip（生成 dist/）
powershell -ExecutionPolicy Bypass -File tools/package.ps1
```

## 提交前自检

1. `node --check` 检查所有改动的 JS 文件
2. `node test/unit/mapping.test.js` 全部通过
3. 若改了操作逻辑，尽量补一条单元测试或 E2E 断言
4. 在 B 站真实页面手工验证：长按 `RB` 3.0×、`A` 播放暂停、开关快捷键
5. 不要提交 `dist/`、`.e2e-ext/` 等构建产物

## 代码风格

- 保持现有风格：ES5 兼容写法 + 中文注释，不引入构建步骤和第三方运行时依赖
- 新增行为优先做成「配置项 + 设置页 UI」，而不是写死
- 修改 `manifest` 权限时需要说明原因

## 报告问题

请附上：

- Edge 版本、操作系统版本、手柄型号
- 复现步骤、期望结果、实际结果
- 设置页截图（尤其是「实时手柄监视」是否亮起）
- 控制台报错（如有）

## 关于商用

如需商业使用，请不要通过 PR 讨论，直接联系仓库作者获取**商业授权**（联系方式见 README）。
