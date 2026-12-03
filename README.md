# ZSign Studio

[![Build ZSign Studio](https://github.com/WuBarlynn/zsign-studio/actions/workflows/build.yml/badge.svg)](https://github.com/WuBarlynn/zsign-studio/actions/workflows/build.yml)

跨平台的 iOS IPA 签名与设备安装工作台。基于 [zsign](https://github.com/zhlynn/zsign) 与
[pymobiledevice3](https://github.com/doronz88/pymobiledevice3)，桌面外壳使用 Tauri 2，
提供小而简洁的原生窗口体验。

## 功能

- 拖入 IPA 自动解析名称、Bundle ID、版本和图标
- 使用 `.p12` + `.mobileprovision` 重签名，或 Ad-hoc 签名
- 证书库：保存多套签名身份，密码通过系统安全存储加密
- 设备管理：USB / Wi-Fi 设备列表、配对、开启无线连接、直接安装 IPA
- 配对文件库：自动备份、导入 / 导出 `<设备UDID>.plist`，支持 iOS 26 RemotePairing 配对文件
- Bundle ID、显示名称、版本、dylib 注入、移除扩展 / Watch App 等高级选项
- 浅色 / 深色 / 跟随系统主题，默认浅色
- 三端构建：macOS DMG、Windows NSIS、Linux AppImage

## 技术栈

- 桌面外壳：Tauri 2（macOS WKWebView / Windows WebView2 / Linux WebKitGTK）
- 界面：React 19 + Vite
- 后端：Rust 命令层，内置完整的 `zsign` 与 `pymobiledevice3`，无需用户单独安装
- 安装包内含完整后端；macOS DMG 约 60 MB，相比旧 Electron 版本显著缩小

## 平台要求

| 平台 | 设备通道依赖 |
| --- | --- |
| macOS | 系统自带 usbmuxd，无需额外安装 |
| Windows | 安装 Apple Devices（Microsoft Store）或 iTunes，提供 usbmuxd 与驱动 |
| Linux | 安装 `usbmuxd`（例如 `sudo apt install usbmuxd`） |

iOS 17+ 无线安装：先用 USB 完成配对，在设备卡片点击「开启无线」，然后断开数据线，
确保设备和电脑在同一 Wi-Fi。应用会读取当前无线连接状态，已开启时不会重复设置。
安装时应用会自动尝试 Wi-Fi 直连、macOS 原生隧道和流式安装等通道。

## 开发

### 前置要求

- Node.js 22+
- Rust stable（`rustup default stable`）
- Python 3.12
- macOS：Xcode Command Line Tools、Homebrew `pkg-config` 与 `openssl@3`
- Windows：Visual Studio 2022 Build Tools、NASM 与 Perl（用于构建内置 OpenSSL）
- Linux：`build-essential`、`pkg-config`、`libssl-dev`、`libwebkit2gtk-4.1-dev`、
  `libgtk-3-dev`、`libayatana-appindicator3-dev`、`librsvg2-dev`、`libdbus-1-dev`、
  `patchelf`、`libfuse2`

```bash
npm ci
```

### 1. 构建 zsign

需要准备 zsign 源码目录（默认 `../zsign`，可用 `ZSIGN_REPO` 指定）：

```bash
ZSIGN_REPO=/path/to/zsign bash scripts/build-zsign.sh
```

macOS 会链接 Homebrew OpenSSL 的静态库；Linux 优先链接系统静态 OpenSSL。
Windows 使用 zsign 自带的 Visual Studio 2022 解决方案：

```powershell
msbuild zsign-src\build\windows\vs2022\zsign.sln /p:Configuration=Release /p:Platform=x64
New-Item -ItemType Directory -Force resources\bin\win32-x64
Copy-Item zsign-src\build\windows\vs2022\x64\Release\zsign.exe resources\bin\win32-x64\zsign.exe
```

### 2. 构建设备后端

脚本会创建独立 venv，安装固定版本的 pymobiledevice3，并用 PyInstaller 打成
`resources/bin/<platform>-<arch>/pymobiledevice3/`：

```bash
python3 scripts/build-backend.py
```

### 3. 开发运行

```bash
npm run tauri:dev
```

### 4. 打包

```bash
npm run tauri:build
```

构建前会自动把 `resources/bin` 复制到 `src-tauri/resources` 并编译前端。产物位于：

- macOS：`src-tauri/target/release/bundle/dmg/*.dmg`
- Windows：`src-tauri/target/release/bundle/nsis/*.exe`
- Linux：`src-tauri/target/release/bundle/appimage/*.AppImage`

也可以按需指定 bundle：`npx tauri build --bundles dmg|nsis|appimage`。

`resources/bin` 不纳入版本库，打包前必须先完成上面两步。GitHub Actions
（`.github/workflows/build.yml`）已配置三端 Tauri 构建与 tag 发布。

旧版 Electron 外壳源码保留在 `electron/` 与 `electron.vite.config.ts`，仅用于回退参考；
正式发布构建统一使用 `src-tauri/`。

## 发布

三端安装包统一由 GitHub Actions 构建，本地不需要再出正式包：

1. 同步版本号（会同时更新 `package.json`、`package-lock.json`、`src-tauri/tauri.conf.json`
   与 `src-tauri/Cargo.toml`）：

```bash
node scripts/sync-version.mjs 1.1.0
```

2. 提交代码并推送 tag：

```bash
git add .
git commit -m "release: v1.1.0"
git tag v1.1.0
git push origin main
git push origin v1.1.0
```

Actions 会自动在 macOS / Windows / Linux 上构建 zsign、pymobiledevice3 后端和 Tauri 安装包，
完成后创建 GitHub Release，并附上：

- macOS：`ZSign Studio_<version>_aarch64.dmg`
- Windows：`ZSign Studio_<version>_x64-setup.exe`
- Linux：`ZSign Studio_<version>_amd64.AppImage`

也可以在 Actions 页面手动触发 `Build ZSign Studio` 做一次不发布 Release 的验证构建。

macOS 包未签名，也未做 Apple notarization。首次打开如被 Gatekeeper 拦截，
请右键选择「打开」。如果要面向普通用户分发，建议配置 Apple Developer ID 与 notarization。

## 使用流程

1. **证书**：导入 `.p12` 和 `.mobileprovision`，可设置默认证书。
2. **签名**：把 IPA 拖进窗口（或启动应用时直接拖到应用图标上），选择证书或 Ad-hoc，
   按需修改 Bundle ID / 显示名称 / 版本，点击「开始签名」。
3. **设备**：USB 连接并解锁设备，点击「配对」；配对文件会自动保存。
4. **无线安装**：在设备卡片点击「开启无线」，拔线后设备会以 Wi-Fi 形式出现，
   在「安装 IPA」中选择已签名包即可。
5. **跨电脑复用**：在「配对文件」页导出 `<设备UDID>.plist`，在另一台电脑导入。

## 数据位置

- macOS：`~/Library/Application Support/ZSign Studio`
- Windows：`%APPDATA%\ZSign Studio`
- Linux：`~/.config/ZSign Studio`

其中包括 `certificates/`、`pairing/`、`output/`、`logs/`。
pymobiledevice3 的配对记录目录为 `~/.pymobiledevice3`（POSIX 下若不存在则使用
`$XDG_DATA_HOME/pymobiledevice3`）。

## 安全说明

- 配对文件包含主机私钥，等同于设备访问凭证，请勿上传网盘或公开仓库。
- 证书密码优先使用系统安全存储加密；系统不支持时会提示签名时手动输入。
- 本工具只应用于自有设备、越狱设备与合法测试场景。

## 许可

- 本项目：MIT
- [zsign](https://github.com/zhlynn/zsign)：MIT
- [pymobiledevice3](https://github.com/doronz88/pymobiledevice3)：GPL-3.0。应用以独立可执行文件方式调用，
  发布二进制时请遵守其许可证要求。
