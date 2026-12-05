# 🎮 Bilibili Gamepad Controller

[![License: PolyForm Noncommercial 1.0.0](https://img.shields.io/badge/license-PolyForm%20Noncommercial%201.0.0-blue.svg)](LICENSE)
[![Version](https://img.shields.io/badge/version-1.0.2-00a1d6.svg)](CHANGELOG.md)
[![Platform](https://img.shields.io/badge/platform-Edge%20%7C%20Chrome-5b8def.svg)](#-install)

[简体中文](README.md) | English

Turn a gamepad into **keyboard shortcuts for the Bilibili web player**. The headline feature: **hold `RB` (or D-Pad `→`) to fast-forward at 3.0×; release to go back to normal** — plus play/pause, seek, volume, fullscreen, danmaku, playback rate, and a one-button on/off switch.

- Works in Microsoft Edge and other Chromium browsers (>= 116)
- Injects only on `bilibili.com`
- No runtime dependencies, no build step

> ## ⚠️ Source-available, **noncommercial use only**
>
> - ✅ Allowed: reading, learning, research, modification, personal use, **noncommercial** distribution (keep [LICENSE](LICENSE))
> - ❌ Not allowed: **any commercial use** (selling, paid services, commercial product integration, for-profit deployment)
> - Commercial use requires a separate license from the author
> - Licensed under [PolyForm Noncommercial License 1.0.0](LICENSE) — a **source-available** license, **not** an OSI-approved open-source license.

![Options page](docs/screenshots/options.png)

| Popup | In-player HUD |
| --- | --- |
| ![popup](docs/screenshots/popup.png) | ![hud](docs/screenshots/hud.png) |

---

## ✨ Features

- ⭐ **Hold `RB` / `D-Pad →` = native Bilibili 3.0× fast-forward** (release to restore)
- ⭐ **Automatic fallback**: if Bilibili does not react within 700 ms, the extension throttles `video.playbackRate` directly
- ⭐ **Hold `RT`** = direct 3.0× boost, independent of Bilibili's own shortcut implementation
- 🎮 Full mapping: play/pause, seek, volume, mute, danmaku, web fullscreen, prev/next episode, speed ±
- 🕹️ Analog stick support with deadzone
- 💡 HUD: shows the action you triggered and a "3.0× fast-forwarding" badge
- ⚙️ Options page: live gamepad monitor, 17 buttons + 8 stick directions fully remappable
- ⌨️ Key recorder: re-record a key if Bilibili changes its shortcuts
- 🔘 **One-button on/off**: gamepad `View` or `Alt+Shift+B`, with an `OFF` badge on the extension icon
- 🧩 Works when the player is inside an iframe; releases all keys on blur/tab switch/gamepad disconnect

---

## 📦 Install (Edge)

1. Clone / download this repository (or grab the zip from **Releases** and extract it)
2. Open `edge://extensions/`
3. Enable "Developer mode"
4. Click "Load unpacked" and select the repository root (the folder that directly contains `manifest.json`)
5. Open any Bilibili video page, **press any gamepad button once** to wake the gamepad

> The selected folder must **directly contain `manifest.json`**.
> If loading reports "Could not load JavaScript 'src/lib/defaults.js'", your unzip tool flattened the archive — load the repository root instead, or unzip with 7-Zip / Explorer.

Build a release zip locally:

```bash
powershell -ExecutionPolicy Bypass -File tools/package.ps1
# dist/bilibili-gamepad-controller-vX.Y.Z/      <- load this folder
# dist/bilibili-gamepad-controller-vX.Y.Z.zip   <- share this archive
```

---

## 🎮 Default mapping (Xbox layout)

| Input | Action | Key sent |
| --- | --- | --- |
| `A` | Play / pause | `Space` |
| `B` | Fullscreen (falls back to web fullscreen) | auto fallback |
| `X` | Danmaku toggle | `D` |
| `Y` | Mute | `M` |
| `LB` | Rewind (hold) | `←` |
| **`RB`** | **Fast-forward / hold for 3.0×** | **`→`** |
| `LT` | Playback rate − | `[` |
| **`RT`** | **Direct 3.0× boost** | sets `video.playbackRate` |
| `View` | **On / off switch** | — |
| `Menu` | Web fullscreen | `W` |
| `L3` / `R3` | Previous / next episode | clicks player buttons |
| `D-Pad ↑ / ↓` | Volume + / − | `↑` / `↓` |
| `D-Pad ← / →` | Rewind / fast-forward (hold = 3.0×) | `←` / `→` |
| Left stick ↔ / ↕ | Seek / volume | `←` `→` / `↑` `↓` |

All bindings are configurable on the options page. PS layout: `A`=✕, `B`=○, `X`=□, `Y`=△, `LB/RB`=L1/R1, `LT/RT`=L2/R2.

---

## 🔘 Quick on/off

| Method | Key | Notes |
| --- | --- | --- |
| Gamepad | `View` (default) | Any button can be remapped to "On/off switch" |
| Keyboard (in-page) | `Alt+Shift+B` (default) | Works out of the box on Bilibili pages; record a new combo in Options |
| Keyboard (browser-wide, optional) | Bind manually | `edge://extensions/shortcuts` → "On/off Bilibili gamepad mapping" |
| Extension UI | Popup toggle / Options "Toggle once" | — |

When disabled: gamepad input is ignored, the icon shows **OFF**, and the HUD says the mapping is off. The same gamepad button or shortcut turns it back on.

---

## 🔬 How it works (short version)

- Polls `navigator.getGamepads()` every animation frame in the top frame
- A pure mapping engine turns input sources into `start`/`repeat`/`end` events (unit-tested)
- Long-press is emulated with real keyboard auto-repeat timing, so Bilibili's own "hold → 3.0×" logic triggers
- **Key finding**: Bilibili reads legacy `e.keyCode`; events created in the content-script isolated world arrive with `keyCode = 0`. The extension injects a small dispatcher into the **page's main world** via `chrome.scripting.executeScript({ world: 'MAIN' })` and posts key commands to it, so `keyCode` is correct. Bilibili does not check `isTrusted`.
- Direct actions (turbo, seek, volume, player buttons) do not rely on the site's shortcuts at all

---

## 🧪 Development

```bash
node test/unit/mapping.test.js   # 33 unit tests, no browser needed
node test/e2e/run.js             # 77 end-to-end assertions with a real Edge + mocked gamepad
node test/e2e/real-site.js       # verify against a real Bilibili video page (needs network)
```

CI runs syntax checks, manifest validation and unit tests on every push/PR.

---

## 📄 License & commercial use

Licensed under the **[PolyForm Noncommercial License 1.0.0](LICENSE)**.

| Use case | Allowed |
| --- | --- |
| Personal study, research, hobby use | ✅ |
| Modify / fork for noncommercial purposes | ✅ (keep `LICENSE`) |
| Noncommercial sharing, teaching | ✅ |
| Charities, educational institutions, public research, government | ✅ |
| Selling, paid services, commercial products, for-profit deployment | ❌ (separate commercial license required) |

Commercial licensing: open an issue titled **"Commercial license request"** in this repository (preferred), or use the contact information on the author's GitHub profile ([@QianxueShuimin](https://github.com/QianxueShuimin)). No personal email is published in this repository to avoid spam.

---

## ⚠️ Disclaimer

Not affiliated with, endorsed by, or authorized by Bilibili, Microsoft or Xbox. "Bilibili" and related marks belong to their owners and are used descriptively only. Use at your own risk; do not use this project to bypass paid content, crack DRM, or violate Bilibili's terms of service.

---

## 🤝 Contributing

Issues and PRs are welcome. Please read [CONTRIBUTING.md](CONTRIBUTING.md) first — contributions are accepted under the same license.
