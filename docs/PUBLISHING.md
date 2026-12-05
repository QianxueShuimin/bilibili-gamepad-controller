# 发布到 GitHub 指南

本文记录「源码公开 + 禁止商用」的发布流程。项目使用 **PolyForm Noncommercial License 1.0.0**。

- GitHub 仓库：`https://github.com/QianxueShuimin/bilibili-gamepad-controller`
- 版本：`v1.0.2`

> 说明：带「禁止商用」条款的许可证不属于 OSI 定义的开源许可证，准确说法是 **source-available（源码可见）**。
> GitHub 仓库可以公开托管，但不要宣传为「OSI 开源」。

---

## 0. 隐私与密钥检查（发布前必做）

仓库中**不应出现**：个人邮箱、真实姓名、本机绝对路径、访问令牌 / Cookie / 密码、浏览器登录态等。

```bash
# 1) 扫描常见隐私与密钥关键词（把占位符换成你关心的内容）
git grep -n -I -E "YOUR_EMAIL|YOUR_REAL_NAME|C:\\\\Users|SESSDATA|bili_jct|ghp_|github_pat_|AKIA|password|passwd|secret|api[_-]?key|cookie" -- .

# 2) 确认构建产物没有被提交
git status --short
git check-ignore -v dist .e2e-ext

# 3) 确认提交作者没有暴露个人邮箱
git log --format="%an <%ae>"
```

当前仓库已完成的隐私处理：

- 个人邮箱已从所有文件移除，商用联系改为 **提交 Issue**（标题「商业授权咨询」）
- 真实姓名已替换为 GitHub 公开身份 `QianxueShuimin`
- git 提交作者使用 GitHub noreply 邮箱：`217296525+QianxueShuimin@users.noreply.github.com`
- `dist/`、`.e2e-ext/` 已加入 `.gitignore`，不会提交构建产物
- 截图已确认不含浏览器标签页标题、账号等个人信息

---

## 1. 本地提交与标签

```bash
cd bilibili-gamepad-controller

# 设置本仓库专用身份（不影响全局 git 配置）
git config user.name "QianxueShuimin"
git config user.email "217296525+QianxueShuimin@users.noreply.github.com"

git add -A
git commit -m "feat: B站手柄助手 v1.0.2 首发（PolyForm Noncommercial 1.0.0）"
git tag -a v1.0.2 -m "v1.0.2: 一键开 / 关手柄映射"
```

---

## 2. 在 GitHub 创建仓库并推送

仓库名建议：`bilibili-gamepad-controller`，**Public**，不要勾选初始化 README / .gitignore / license。

```bash
git remote add origin https://github.com/QianxueShuimin/bilibili-gamepad-controller.git
git push -u origin main
git push origin v1.0.2
```

> 推送需要你的 GitHub 登录态（浏览器授权或 Personal Access Token）。
> 若本机没有凭据，`git push` 会提示登录，按提示授权即可。

---

## 3. 发布 Release（附带可安装 zip）

```bash
# 生成发布包（zip 内已包含 LICENSE）
powershell -ExecutionPolicy Bypass -File tools/package.ps1
# 产物：dist/bilibili-gamepad-controller-v1.0.2.zip
```

网页方式：仓库 → **Releases** → **Draft a new release** → 选择 tag `v1.0.2`
→ 标题 `v1.0.2 · 一键开 / 关手柄映射` → 描述复制 [`RELEASE_NOTES_v1.0.2.md`](RELEASE_NOTES_v1.0.2.md)
→ 上传 `dist/bilibili-gamepad-controller-v1.0.2.zip` → 发布。

gh 方式：

```bash
gh release create v1.0.2 dist/bilibili-gamepad-controller-v1.0.2.zip \
  --title "v1.0.2 · 一键开 / 关手柄映射" \
  --notes-file docs/RELEASE_NOTES_v1.0.2.md
```

---

## 4. 仓库设置建议

- **Description**：`把 Xbox/PS 手柄映射成哔哩哔哩网页版快捷键：长按 RB 3.0× 倍速快进、一键开关、可视化映射（Edge/Chrome 扩展）`
- **Topics**：`bilibili` `gamepad` `edge-extension` `chrome-extension` `manifest-v3` `video-player` `controller` `noncommercial`
- **About → License**：GitHub 可能识别为 `PolyForm Noncommercial 1.0.0`；若未识别可忽略，README 与 LICENSE 已明确说明
- **Features**：保留 Issues；Discussions 可选
- 建议开启 **Require a pull request before merging**；本项目无运行时依赖，可不配 Dependabot

---

## 5. 版本迭代流程

```bash
# 1) 改代码并自测
node test/unit/mapping.test.js

# 2) 更新 manifest.json / package.json 版本号 + CHANGELOG.md
# 3) 打包并本地验证
powershell -ExecutionPolicy Bypass -File tools/package.ps1

# 4) 提交、打标签、推送
git add -A
git commit -m "fix: ..."
git tag -a v1.0.3 -m "v1.0.3"
git push origin main --tags

# 5) 发布 Release（上传新 zip）
gh release create v1.0.3 dist/bilibili-gamepad-controller-v1.0.3.zip \
  --title "v1.0.3" --notes "更新说明…"
```

---

## 6. 许可证相关提醒

- **分发时必须附带 LICENSE**：PolyForm 要求保留许可证与 `Required Notice`；打包脚本已自动把 `LICENSE` 放进 zip。
- **商用违规需要你自行维权**：GitHub 只提供托管，不会主动检查商用行为；发现后可先发函要求停止，必要时走 DMCA / 法律途径。
- **不要引入不兼容代码**：本项目代码、图标均为原创 / 脚本生成；贡献者 PR 在 `CONTRIBUTING.md` 中已约定以同一许可证授权。
- **商标**：仓库名与 README 中可使用「哔哩哔哩 / Bilibili」作描述性说明，但不要暗示官方关联，也不要把 B 站或 Xbox 官方 Logo 用作项目图标。
- 如果将来想允许商用，可改 **双许可**（个人非商用 + 商业授权），或换用其他许可证；已发布的旧版本无法追溯变更授权。

---

## 7. 发布检查清单

- [ ] 隐私扫描无个人邮箱 / 真实姓名 / 绝对路径 / 密钥（见第 0 节）
- [ ] `LICENSE` 存在，`Required Notice` 署名正确
- [ ] README 明确说明「source-available，非 OSI 开源」与商用授权方式
- [ ] `node test/unit/mapping.test.js` 通过
- [ ] `tools/package.ps1` 产物可被 Edge 正常加载（zip 内含 LICENSE）
- [ ] Release 附上 zip 与更新说明
- [ ] About 填写 Description / Topics / License
