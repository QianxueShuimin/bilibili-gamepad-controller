# Changelog

本项目所有值得注意的变更都记录在此文件。
格式参考 [Keep a Changelog](https://keepachangelog.com/zh-CN/1.1.0/)，版本号遵循 [语义化版本](https://semver.org/lang/zh-CN/)。

## [1.0.2] - 2026-11-22

### Added
- **一键开 / 关手柄映射**：
  - 手柄：默认 `View` 键（可在映射表改成任意按键）
  - 键盘：页面内快捷键 `Alt+Shift+B`（装好即生效，设置页可「录制」修改）
  - 键盘（可选）：浏览器级命令 `toggle-bili-gamepad`，可在 `edge://extensions/shortcuts` 绑定
- 关闭后扩展图标显示 `OFF`、HUD 提示「手柄映射已关闭」；关闭状态下仍可用同一手柄键或快捷键重新开启
- 设置页新增「快捷开关」卡片：页面内快捷键与启用开关、录制、立即切换、打开扩展快捷键页
- 弹窗新增快捷开关提示与「已关闭」状态显示
- 两条快捷键路径共用 450ms 去抖，避免一次按键切换两次

### Changed
- 默认映射：`View` 键由「显示 / 隐藏 HUD」改为「开 / 关手柄映射（总开关）」；旧配置自动迁移，HUD 开关仍可在映射下拉中选择
- 配置版本升级到 v2（读取旧配置时自动迁移并写回）

### Tests
- 单元测试 33 项、端到端断言 77 项全部通过（含新增的开关与快捷键用例）

## [1.0.1] - 2026-11-22

### Fixed
- 设置页「实时手柄监视」时页面自动滚动，导致看不到监视区域（改为默认不滚动，可手动开启；点击手柄图形可定位映射行）
- 打包 zip 使用反斜杠路径分隔符，部分解压工具会把目录压平，导致安装时报「无法为脚本加载 JavaScript 'src/lib/defaults.js'」

### Added
- 设置页「按键时自动滚动到映射行」开关（默认关闭）

## [1.0.0] - 2026-11-22

### Added
- 首个可用版本
- 长按 `RB` / `D-Pad →` 触发 B 站原生 3.0× 倍速快进
- 原生加速失效时 700ms 自动兜底为直接加速；按住 `RT` 随时直接加速
- 完整默认映射：播放暂停、快退、音量、静音、弹幕、网页全屏、上一集/下一集、倍速±
- 摇杆映射（带死区）、实时手柄监视、按键映射自定义、键位录制
- HUD 提示、虚拟手柄测试、配置导入导出、iframe 内播放器中继、防卡键
- 主世界键盘派发器（解决 B 站依赖 `keyCode` 的兼容问题）

[1.0.2]: https://github.com/QianxueShuimin/bilibili-gamepad-controller/compare/v1.0.1...v1.0.2
[1.0.1]: https://github.com/QianxueShuimin/bilibili-gamepad-controller/compare/v1.0.0...v1.0.1
[1.0.0]: https://github.com/QianxueShuimin/bilibili-gamepad-controller/releases/tag/v1.0.0
