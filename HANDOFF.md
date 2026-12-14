# ZSign Studio 交付文档

> 面向接手开发的 AI / 工程师。目标：在不破坏现有功能与发布流程的前提下继续迭代。
>
> - 仓库：`https://github.com/WuBarlynn/zsign-studio`
> - 当前版本：`1.1.2`（tag `v1.1.2`，提交 `c1ec63e`）
> - 最新 Release：`https://github.com/WuBarlynn/zsign-studio/releases/tag/v1.1.2`
> - 当前主线：Tauri 2 桌面壳 + React 渲染层 + Rust 命令层 + 内置 zsign / pymobiledevice3
> - Electron 版本已从仓库删除，不要重新引入 Node 桌面运行时

---

## 1. 项目是什么

ZSign Studio 是一个跨平台 iOS IPA 重签名与设备安装工作台：

- 拖入 IPA，解析 Bundle ID、名称、版本、图标
- 使用 `.p12` + `.mobileprovision` 重签名，或 Ad-hoc 签名
- 证书库：多套证书、默认证书、系统钥匙串保存密码
- 设备管理：USB / Wi-Fi 设备发现、配对、开启无线连接、安装 IPA
- 配对文件库：经典配对记录与 iOS 26 RemotePairing 记录，导入 / 导出 / 备份
- 高级签名选项：Bundle ID、显示名、版本、dylib 注入、移除扩展 / Watch App 等
- 浅色 / 深色 / 跟随系统主题
- 三端发布：macOS DMG、Windows NSIS、Linux AppImage

核心约束（用户明确要求，不要改）：

1. **zsign 与 pymobiledevice3 必须完整随包携带**，不做按需下载。
2. 重构只替换桌面壳，功能行为保持不变。
3. 安装包尽量小；当前靠去掉 Electron 实现，macOS/Windows 约 65 MB。

---

## 2. 当前状态（接手先看）

### 2.1 已实现

- 五个页面：签名、设备、证书、配对文件、设置
- 原生拖拽：IPA / `.p12` / `.mobileprovision` / `.plist`
- zsign 签名、Ad-hoc、证书密码、钥匙串、日志、取消
- IPA 图标解析，支持 `iTunesArtwork`、普通 PNG/JPEG/WebP/GIF、Apple CgBI PNG
- 证书导入、解析、列表、重命名、删除、设为默认
- 配对文件经典 / RemotePairing 双格式导入、导出、备份、删除
- 设备列表：usbmux + Bonjour（Wi-Fi）兜底；USB / Wi-Fi 标识
- USB 配对、开启无线连接（幂等，已开启时直接返回）
- USB / Wi-Fi 安装，多通道自动重试
- 签名后自动安装、签名后打开输出目录
- 设置持久化、环境自检、窗口拖动 / 最小化 / 最大化 / 关闭
- GitHub Actions 三端构建与自动 Release

### 2.2 已实测

- macOS arm64：签名页、设置页、设备页、证书页、配对页、Wi-Fi 设备发现
- iPhone 17 / iOS 26.6.2 通过 Wi-Fi 出现在设备列表，配对文件状态正确
- macOS / Windows / Linux CI 构建均成功，`v1.1.1`、`v1.1.2` 已发布

### 2.3 未充分验证 / 已知缺口

按优先级排列，详见第 11 节：

1. macOS 与 Windows 安装包**未使用开发者证书签名**（macOS 也未公证）；macOS 需手动移除 quarantine，Windows 可能触发 SmartScreen。
2. Windows / Linux 真机流程未系统实测（CI 只证明能编译打包）。
3. macOS 把 IPA 拖到 Dock 图标 / Finder「打开方式」未实现；目前只处理命令行 `.ipa` 参数。
4. 任务日志只在内存中，`logFile` 路径虽展示但未落盘。
5. Linux AppImage 约 199 MB（内置后端 + WebKitGTK 依赖），明显大于 macOS/Windows。
6. 仅发布 macOS arm64；无 Intel Mac、Windows arm64 构建。
7. 环境自检的 usbmux 项只查 `usbmux list --simple`，纯 Bonjour 发现的 Wi-Fi 设备可能显示 0 台。
8. 前端无自动化测试；Rust 只有 4 个单元测试；CI 不跑测试。
9. CSP 为 `null`；本地内容风险低，但属于可加固项。
10. 无自动更新、无崩溃上报、无遥测。

---

## 3. 架构

```text
┌─────────────────────────────────────────────────────────────┐
│ React 19 + Vite 渲染层（out/renderer）                       │
│  pages / components / StudioContext                         │
│  唯一接口：window.studio（shared/api.ts 定义）               │
└──────────────────────────┬──────────────────────────────────┘
                           │ invoke / listen
┌──────────────────────────▼──────────────────────────────────┐
│ Tauri 2 命令层（src-tauri/src/main.rs，39 个 command）       │
│  settings / ipa / certs / pairing / devices / jobs / window │
└───────┬──────────────────────────────┬──────────────────────┘
        │                              │
┌───────▼──────────────┐   ┌───────────▼──────────────────────┐
│ Rust 业务模块         │   │ 外部进程                          │
│ backend / zsign / ipa │   │ resources/bin/<platform>-<arch>/ │
│ certs / profile / ... │   │   zsign                          │
│ jobs / operations     │   │   pymobiledevice3/（PyInstaller） │
└──────────────────────┘   └──────────────────────────────────┘
```

### 3.1 关键技术选择

- Tauri 2（CLI 2.13.x），macOS 用 WKWebView，Windows 用 WebView2，Linux 用 WebKitGTK
- 不引入 Node 运行时；前端构建产物由 Tauri 直接加载
- `frontendDist = "../out/renderer"`
- zsign 通过子进程调用；pymobiledevice3 为 PyInstaller `--onedir` 目录
- OpenSSL 使用 Rust `openssl` crate 的 vendored 构建
- 证书密码使用 `keyring`：macOS Apple Keychain、Windows Credential Manager、Linux Secret Service

### 3.2 事件

| 事件 | 方向 | 用途 |
| --- | --- | --- |
| `studio:job-event` | Rust → 前端 | 任务日志与状态 |
| `studio:window-state` | Rust → 前端 | 最大化 / 全屏状态 |
| `studio:open-file` | Rust → 前端 | 启动参数里的 IPA |
| `studio:drag-state` | Tauri shim → DOM 自定义事件 | 原生拖拽进入 / 离开 |
| `studio:paths-dropped` | Tauri shim → DOM 自定义事件 | 原生拖拽落点路径 |

### 3.3 窗口

- macOS：`titleBarStyle: "Overlay"`、`hiddenTitle: true`、红黄绿按钮位置 `{x:16,y:14}`
- Windows / Linux：运行时 `set_decorations(false)`，前端渲染自定义最小化 / 最大化 / 关闭按钮
- 拖动区域：`data-tauri-drag-region="deep"`，并授予 `core:window:allow-start-dragging`
- 窗口 `visible: false`，setup 完成后再 `show()`，避免白屏闪烁

---

## 4. 仓库地图

```text
.
├── README.md                 用户向说明
├── HANDOFF.md                本文档
├── package.json              前端与 Tauri CLI 脚本
├── vite.config.ts            React 构建与路径别名
├── shared/
│   ├── api.ts                window.studio 接口契约
│   └── types.ts              前后端共享数据类型
├── src/renderer/src/
│   ├── App.tsx               壳、拖拽、页面切换
│   ├── main.tsx              入口，注入 Tauri API shim
│   ├── tauri-api.ts          window.studio 的 Tauri 实现
│   ├── state/StudioContext.tsx  全局状态、设备轮询、任务事件
│   ├── pages/                Sign / Devices / Certs / Pairing / Settings
│   ├── components/           Layout、DropZone、JobProgress、LogConsole 等
│   └── styles/               app.css、theme.css
├── src-tauri/
│   ├── tauri.conf.json       窗口、bundle、资源、版本
│   ├── Cargo.toml            Rust 依赖
│   ├── capabilities/default.json  Tauri 权限
│   └── src/
│       ├── main.rs           命令注册、env check、窗口、外部打开
│       ├── backend.rs        pymobiledevice3 调用、设备、配对、无线、安装
│       ├── zsign.rs          zsign 参数拼装与签名
│       ├── ipa.rs            IPA plist / 图标解析与缓存
│       ├── certs.rs          证书库、钥匙串
│       ├── profile.rs        p12 / mobileprovision 解析
│       ├── pairing.rs        配对文件扫描、导入、导出、同步
│       ├── operations.rs     签名 / 安装 / 配对 / 无线任务编排
│       ├── jobs.rs           任务状态、日志、取消
│       ├── settings.rs       设置读写、内置二进制路径
│       ├── paths.rs          数据目录、平台资源路径
│       └── exec.rs           子进程、超时、取消、行回调
├── scripts/
│   ├── build-zsign.sh        构建 zsign
│   ├── build-backend.py      PyInstaller 构建 pymobiledevice3
│   ├── prepare-tauri-resources.mjs  复制 resources/bin 到 src-tauri
│   ├── sync-version.mjs      同步版本号
│   └── render-icons.mjs      从 SVG 生成图标
├── resources/bin/            构建产物，git 忽略
├── .github/workflows/build.yml  三端 CI + Release
└── src-tauri/resources/      Tauri 打包前的资源副本，git 忽略
```

---

## 5. 前后端契约（改动必看）

### 5.1 唯一入口

渲染层只通过 `window.studio` 访问原生能力：

- 契约：`shared/api.ts`
- 类型：`shared/types.ts`
- Tauri 实现：`src/renderer/src/tauri-api.ts`
- 注入条件：存在 `__TAURI_INTERNALS__` 且没有 `window.studio`

Electron 已删除，不要再加 preload / IPC；新增能力必须走 Tauri command。

### 5.2 新增一个能力的步骤

1. 在 `shared/types.ts` 定义请求 / 响应类型。
2. 在 `shared/api.ts` 的 `StudioApi` 增加方法。
3. 在 `src-tauri/src/main.rs` 实现 `#[tauri::command]`。
4. 把 command 名加入 `generate_handler![]`。
5. 在 `src/renderer/src/tauri-api.ts` 增加 `invoke('...')` 映射。
6. 在前端页面 / Context 调用，并处理错误与 loading。

注意：

- Rust 结构体统一 `#[serde(rename_all = "camelCase")]`，与 TS 对齐。
- Tauri command 参数名在前端 `invoke` 时使用 camelCase。
- 失败统一返回 `Result<T, String>`，前端把字符串作为错误消息展示。
- 长任务不要阻塞 command；用 `operations.rs` 启线程 + `JobManager`，立即返回 `JobState`。

### 5.3 命令清单

| 分组 | 命令 |
| --- | --- |
| app | `app_meta`、`window_state`、`window_minimize`、`window_toggle_maximize`、`window_close` |
| settings | `settings_get`、`settings_update` |
| env | `env_check` |
| dialog | `dialog_pick_directory`、`dialog_pick_file` |
| ipa | `ipa_pick`、`ipa_inspect`、`ipa_suggest_output`、`ipa_reveal` |
| shell | `shell_open_external` |
| certs | `certs_list`、`certs_pick_files`、`certs_import`、`certs_delete`、`certs_set_active`、`certs_rename`、`certs_reveal` |
| pairing | `pairing_list`、`pairing_pick_file`、`pairing_import_file`、`pairing_export_record`、`pairing_remove`、`pairing_backup`、`pairing_open_folder`、`pairing_reveal` |
| devices | `devices_list`、`devices_pair`、`devices_enable_wifi`、`devices_install` |
| sign | `sign_start`、`sign_pick_dylibs`、`sign_pick_output` |
| jobs | `jobs_cancel`、`jobs_get` |

### 5.4 拖拽

Tauri WebView 的 HTML5 `File` 对象没有真实路径，`getPathForFile` 在 Tauri 下返回空字符串。实际链路是：

1. `tauri-api.ts` 用 `getCurrentWebview().onDragDropEvent` 接收原生拖拽。
2. 派发 DOM 自定义事件 `studio:drag-state`、`studio:paths-dropped`。
3. `App.tsx` 监听并分派：IPA 打开、p12/mobileprovision 进入证书导入、plist 导入配对文件。

不要只改 HTML5 `drop` 分支而忽略原生桥接。

---

## 6. 内置后端与资源

### 6.1 目录布局

```text
resources/bin/
└── darwin-arm64/            # win32-x64 / linux-x64
    ├── zsign
    └── pymobiledevice3/
        ├── pymobiledevice3
        └── _internal/...
```

打包时 `scripts/prepare-tauri-resources.mjs` 只复制当前平台目录到
`src-tauri/resources/bin/<platform>-<arch>`，`tauri.conf.json` 用
`bundle.resources: ["resources/bin/**/*"]` 打进安装包。

运行时路径：

- 打包后：`resource_dir()/resources/bin/<platform>-<arch>`
- 开发态：回退到仓库 `resources/bin/<platform>-<arch>`

`resources/bin` 与 `src-tauri/resources` 都被 git 忽略，CI 每次重新构建。

### 6.2 zsign

- 上游：`https://github.com/zhlynn/zsign`
- CI 固定 tag：`v1.1.3`
- 本地脚本：`scripts/build-zsign.sh`
- 默认源码目录：`../zsign`，可用 `ZSIGN_REPO` 指定
- 当前机器实际 zsign 源码在 `/Users/a5580/zsign`，本地构建示例：

```bash
ZSIGN_REPO=/Users/a5580/zsign bash scripts/build-zsign.sh
```

macOS 链接 Homebrew `openssl@3` 静态库；Linux 优先系统静态 OpenSSL；Windows 用
zsign 自带 VS2022 解决方案，CI 通过 `msbuild` 构建。

### 6.3 pymobiledevice3

- 版本：`11.65.0`（`scripts/build-backend.py` 中的 `PMD_VERSION`）
- PyInstaller：`6.22.3`
- 构建：`python3 scripts/build-backend.py`
- 产物：`resources/bin/<platform>-<arch>/pymobiledevice3/`

**关键坑**：PyInstaller 冻结后，`importlib.metadata.version()` 仍会被
`pymobiledevice3` 依赖调用（如 `apple_compress`、`pyimg4`）。脚本会枚举 venv
中所有 distribution 并追加 `--copy-metadata`。不要删除这段逻辑，否则运行时会报：

```text
PackageNotFoundError: No package metadata was found for apple_compress
```

### 6.4 体积

`v1.1.2` 实际 Release 大小：

| 产物 | 大小 |
| --- | ---: |
| macOS `ZSign.Studio_1.1.2_aarch64.dmg` | 65.8 MB |
| Windows `ZSign.Studio_1.1.2_x64-setup.exe` | 65.4 MB |
| Linux `ZSign.Studio_1.1.2_amd64.AppImage` | 198.7 MB |

Linux 更大主要来自 AppImage 打包的 GUI 运行库与压缩方式；后端本身三端相近。
在“后端必须全带”的约束下，继续压缩空间有限，优先考虑签名 / 稳定性，而不是删后端。

---

## 7. 数据与存储

### 7.1 应用数据目录

为兼容旧 Electron 版本，路径保持不变：

| 平台 | 路径 |
| --- | --- |
| macOS | `~/Library/Application Support/ZSign Studio` |
| Windows | `%APPDATA%\ZSign Studio` |
| Linux | `$XDG_CONFIG_HOME/ZSign Studio` 或 `~/.config/ZSign Studio` |

子目录：

```text
certificates/   证书元数据、p12、mobileprovision
pairing/        配对文件库
output/         默认签名输出
logs/           logFile 路径（当前未实际写入）
temp/           签名临时目录
settings.json   设置
```

### 7.2 pymobiledevice3 配对目录

- Windows：`%USERPROFILE%\.pymobiledevice3`
- macOS / Linux：若 `~/.pymobiledevice3` 已存在则用它；否则用
  `$XDG_DATA_HOME/pymobiledevice3` 或 `~/.local/share/pymobiledevice3`

启动时 `pairing::sync_library_to_home` 会把配对库里的 `.plist` 复制到该目录
（只在目标不存在时复制，不覆盖新记录）。这是 macOS Wi-Fi 设备能被发现的关键之一。

### 7.3 配对文件格式

**经典记录（classic）**

- 文件名：`<UDID>.plist`
- 关键字段：`HostID`、`HostPrivateKey`、`HostCertificate`、`DeviceCertificate`
- 用于 USB lockdown / 传统 Wi-Fi 连接
- 导入校验接受 plist 的 `<string>` 与 `<data>` 类型（曾经只接受字符串，导致
  macOS Wi-Fi 配对文件被误判“格式不对”）

**iOS 26 RemotePairing（remote）**

- 文件名：`remote_<key>.plist`
- 关键字段：`identifier`、`public_key`、`private_key`、`alt_irk`
- `identifier` 必须是 UUID 形式
- 用于 iOS 26 的 RemotePairing / Wi-Fi 安装
- 文件库中会显示“iOS 26 配对文件”徽标

导入时 UDID / key 的推断顺序：

1. 调用方传入的 `udid` 提示
2. 文件名（去掉 `remote_` 前缀）本身是合法 UDID
3. 当前只连接一台设备时，自动用该设备 UDID
4. 经典记录再尝试 plist 内的 `UDID` / `UniqueDeviceID` / `Identifier`

无法判断时会报错，提示用户连接设备或把文件重命名为 `<UDID>.plist`。

### 7.4 许可证

- 本项目：MIT
- zsign：MIT
- pymobiledevice3：GPL-3.0

当前以独立可执行文件方式调用 `pymobiledevice3`，但其二进制随安装包分发。发布前需确认
GPL-3.0 的合规要求（源码提供方式、许可证声明等），不要把它当成 MIT 依赖处理。

---

## 8. 核心流程与实现位置

### 8.1 设备发现

`backend.rs::list_devices`

1. `pymobiledevice3 usbmux list`，解析完整设备信息
2. 失败时回退 `usbmux list --simple`
3. 如果结果中没有 `Network` 设备，再跑
   `pymobiledevice3 bonjour mobdev2 --timeout 2`
4. 按 UDID 去重合并；USB 排前，Network 其次
5. 返回 `DeviceListResult { devices, error? }`

为什么需要 Bonjour：macOS 的 usbmuxd 在部分场景下不列出 Wi-Fi 设备，但
`bonjour mobdev2` 可以发现。配对库同步到 `~/.pymobiledevice3` 后，usbmuxd 通常
也会列出该设备。

已知限制：mDNS 依赖同一子网；VPN、AP 隔离、防火墙会阻断；iOS 26 可能需要
RemotePairing 文件才能完成安装，而不仅是发现。

### 8.2 配对

`backend.rs::pair_device`

- 只允许 USB
- 先用 `lockdown save-pair-record` 探测已有记录；有则直接成功
- 否则 `lockdown pair --udid ...`，180 秒超时
- 失败后再探测一次记录，兼容“命令报错但记录已生成”
- 成功后由 `operations.rs` 调用 `pairing::backup_pair_record` 自动保存

### 8.3 开启无线

`backend.rs::enable_wifi_connections`

- 只允许 USB
- 必须先有配对记录
- 先 `lockdown wifi-connections --udid ...` 读取
  `EnableWifiConnections`
- 已开启：直接成功，不重复设置（用户反馈过“本来就是开启，执行后反而搜不到”）
- 未开启：`wifi-connections on`，60 秒超时，再读一次校验

### 8.4 安装

`backend.rs::install_package`

按连接类型生成尝试列表：

- Network：
  1. 默认无线通道
  2. `--mobdev2`
  3. `--native`（仅 macOS）
  4. `--mobdev2 --streaming`
- USB：
  1. 默认 USB
  2. `--streaming`
  3. `--native`（仅 macOS）

每次 20 分钟超时，失败继续下一次；全部失败返回最后一次错误 + iOS 17+ 无线安装提示。
任务支持取消，取消标志传给子进程。

### 8.5 签名

`zsign.rs::sign_ipa` 拼装参数：

| 选项 | zsign 参数 |
| --- | --- |
| Ad-hoc | `-a` |
| 证书 | `-k <p12> -m <mobileprovision> [-p <password>]` |
| Bundle ID | `-b` |
| 显示名 | `-n` |
| 版本 | `-r` |
| 压缩等级 | `-z` |
| 开启 Documents | `-S` |
| 移除扩展 | `-E` |
| 移除 Watch | `-W` |
| 移除 UISupportedDevices | `-U` |
| 强制 | `-f` |
| weak inject | `-w` |
| 注入扩展 | `-P` |
| dylib | `-l <path>` |
| 临时目录 | `-t` |
| 输出 | `-o` |

- 输出必须是 `.ipa`，不能覆盖原文件
- 30 分钟超时，支持取消
- 临时目录：`data/temp/sign-<jobId>`
- 签名成功后可按设置自动安装

### 8.6 证书

`certs.rs`

- 导入时复制 p12 / mobileprovision 到 `certificates/<id>/`
- `profile.rs` 用 OpenSSL 解析 p12，用 CMS + plist 解析 mobileprovision
- 密码优先写入系统钥匙串；失败时只标记 `requiresPassword`，签名时让用户输入
- `get_signing_material` 统一取证书路径与密码

### 8.7 IPA 解析与图标

`ipa.rs`

- 解析 `Payload/*.app/Info.plist`
- 图标候选：`CFBundleIcons`、`CFBundleIcons~ipad`、`CFBundleIconFiles`、
  `CFBundleIconName`、`iTunesArtwork`、应用目录 / 根目录松散图片
- 支持 PNG / JPEG / WebP / GIF
- CgBI PNG：解 PNG filter、BGRA→RGBA、反预乘 alpha，再重新编码
- 结果缓存 key 为路径，校验 mtime + size

### 8.8 任务

`jobs.rs` + `operations.rs`

- `JobManager` 内存保存任务，同一时间只允许一个活跃任务
- 日志上限 4000 行；前端展示上限 1500 行
- `studio:job-event` 同时推送 `log` 与 `state`
- 取消通过 `AtomicBool`，子进程会被杀掉
- 注意：任务日志**没有写入** `data/logs/zsign-studio.log`，环境页只展示路径

---

## 9. 本地开发

### 9.1 前置

- Node.js 22+
- Rust stable
- Python 3.12
- macOS：Xcode CLT、`pkg-config`、`openssl@3`
- Windows：VS2022 Build Tools、NASM、Perl（构建 OpenSSL）
- Linux：`build-essential`、`pkg-config`、`libssl-dev`、
  `libwebkit2gtk-4.1-dev`、`libgtk-3-dev`、`libayatana-appindicator3-dev`、
  `librsvg2-dev`、`libdbus-1-dev`、`patchelf`、`libfuse2`

```bash
npm ci
```

### 9.2 先构建两个后端

```bash
# zsign（本机源码在 /Users/a5580/zsign）
ZSIGN_REPO=/Users/a5580/zsign bash scripts/build-zsign.sh

# pymobiledevice3
python3 scripts/build-backend.py
```

确认产物：

```bash
resources/bin/$(node -e "console.log(process.platform+'-'+(process.arch==='arm64'?'arm64':'x64'))")/zsign -v
```

### 9.3 开发运行

```bash
npm run tauri:dev
```

`beforeDevCommand` 只构建前端，不会自动构建后端；后端缺失时界面能开，但环境检查会红。
开发态 Rust 会回退读取仓库根的 `resources/bin`。

### 9.4 检查

```bash
npm run typecheck
cd src-tauri && cargo test && cargo check
```

Rust 当前只有 4 个单元测试：`profile.rs` 2 个、`pairing.rs` 2 个。前端没有测试框架。

### 9.5 打包

```bash
npm run tauri:build
```

会自动执行：

1. `scripts/prepare-tauri-resources.mjs` 复制当前平台后端
2. `npm run build` 构建 `out/renderer`
3. `tauri build` 打包

产物：

- macOS：`src-tauri/target/release/bundle/dmg/*.dmg`
- Windows：`src-tauri/target/release/bundle/nsis/*.exe`
- Linux：`src-tauri/target/release/bundle/appimage/*.AppImage`

只打指定格式：`npx tauri build --bundles dmg|nsis|appimage`。

### 9.6 调试建议

- 设备问题先用内置后端手动复现：

```bash
BIN=resources/bin/darwin-arm64/pymobiledevice3/pymobiledevice3
"$BIN" --no-color usbmux list
"$BIN" --no-color bonjour mobdev2 --timeout 2
"$BIN" --no-color lockdown wifi-connections --udid <UDID>
```

- 签名失败看应用内任务日志；zsign 的参数与完整输出都会打印（密码已排除）。
- 启动崩溃可用 `RUST_BACKTRACE=1` 运行 `src-tauri/target/debug/zsign-studio`。
- 不要打印配对私钥、证书密码；日志和 Issue 里也不要贴。

---

## 10. CI / 发布

`.github/workflows/build.yml`：

- 触发：`push` tag `v*`、`workflow_dispatch`
- macOS：`macos-15`，arm64，DMG
- Windows：`windows-2022`，x64，NSIS
- Linux：`ubuntu-22.04`，x64，AppImage
- 三端都先 checkout `zhlynn/zsign v1.1.3`，构建 zsign，再
  `python scripts/build-backend.py`，最后 `npx tauri build --bundles ...`
- `release` job 仅在 tag 上运行，下载三端 artifact，用
  `softprops/action-gh-release` 发布

### 10.1 发版标准流程

```bash
# 1. 同步版本（package.json / package-lock / tauri.conf / Cargo.toml / Cargo.lock）
node scripts/sync-version.mjs 1.1.3

# 2. 提交
git add -A
git commit -m "release: v1.1.3"

# 3. 打 tag
git tag -a v1.1.3 -m "ZSign Studio v1.1.3"

# 4. 推送 main 与 tag
git push origin main
git push origin v1.1.3
```

tag 推送后 CI 会自动构建并发布 Release。`workflow_dispatch` 只构建 artifact，不发布。

### 10.2 发版踩坑记录

- **Windows CRLF**：`Cargo.lock` 在 Windows runner 上是 CRLF。`sync-version.mjs`
  必须使用 `\r?\n`，不要改回只匹配 `\n`。
- **macos-14 已退役**：必须用 `macos-15` 或更新 runner。
- **后端元数据**：见 6.3，保留所有 `--copy-metadata`。
- **tag 移动**：如果 tag 已推送但构建脚本有问题，可以修复后强制移动 tag：

```bash
git tag -fa v1.1.2 -m "ZSign Studio v1.1.2"
git push origin v1.1.2 --force
```

  仅在尚未发布 Release 时这样做；已发布后应发新版本，不要覆盖旧 tag。
- **网络重置**：曾出现 `Recv failure: Connection reset by peer`，重试或
  `git -c http.version=HTTP/1.1 push` 可解决。
- **Node 20 弃用警告**：Actions 会提示 `actions/checkout@v4` 等仍声明 Node 20；
  目前不影响构建，后续可统一升级 action 版本。
- **Linux AppImage**：CI 需要 `libfuse2`；用户运行 AppImage 也可能需要 FUSE。

### 10.3 当前发布记录

- `v1.1.0`：Tauri 重构首个发布
- `v1.1.1`：窗口拖动、配对文件 `<data>` 导入、单设备自动关联、UDID 大小写、CI CRLF
- `v1.1.2`：Wi-Fi 设备发现（配对库同步 + Bonjour 兜底）

---

## 11. 建议的后续工作

### P0：发布质量

1. **代码签名与公证**
   - macOS：Developer ID + hardened runtime + notarization，去掉 README 的
     `xattr` 手工步骤。
   - Windows：Authenticode 证书，减少 SmartScreen 拦截。
   - 在 CI 中通过 secrets 注入证书；没有证书时保持当前未签名产物。

2. **真机回归矩阵**
   - Windows 10/11 + Apple Devices；Linux + usbmuxd；iOS 17 / 18 / 26。
   - 至少覆盖：USB 配对、开启无线、拔线后发现、安装、RemotePairing 导入。

### P1：功能缺口

3. **macOS「打开方式」/ Dock 拖入**
   - 当前只解析命令行 `.ipa` 参数。
   - 需要处理 Tauri `RunEvent::Opened`（macOS），并在 bundle 中声明 `.ipa`
     文件关联；Windows 可注册文件关联。
4. **日志落盘**
   - 把任务日志写入 `data/logs/zsign-studio.log`，做大小轮转；环境页已有路径。
5. **Wi-Fi 稳定性**
   - 环境自检的 usbmux 项纳入 Bonjour 计数。
   - 研究 iOS 26 RemotePairing 对安装通道的要求，减少“能发现但装不上”。
6. **Linux 体积**
   - 评估 `.deb` 或更激进的 AppImage 裁剪；不要移除后端。

### P2：工程质量

7. 前端测试（React Testing Library / Playwright）与 CI
8. Rust 集成测试：IPA 解析、配对文件导入、任务取消
9. CI 增加 `npm run typecheck`、`cargo test`、打包后启动 smoke test
10. 自动更新（Tauri updater + 签名）
11. CSP 收紧、外部链接白名单、日志脱敏审计
12. macOS Intel / Windows arm64 构建（如确有用户）

### P3：体验

13. 中英文 i18n
14. 更完整的错误码与用户提示
15. 证书 / 配对文件的批量导入导出
16. 签名预设（常用 Bundle ID、dylib 组合）

---

## 12. 接手注意事项（务必遵守）

1. **不要恢复 Electron**，也不要引入 Node sidecar；当前体积优势来自 Tauri。
2. **不要移除内置后端**或改成下载；用户明确要求全量随包。
3. **不要破坏 `window.studio` 契约**；前端只依赖它。
4. **不要覆盖用户数据目录**；路径要兼容旧 Electron 版本。
5. **不要提交 `resources/bin`、`src-tauri/resources`、`out`、`target`**。
6. **不要在日志、Issue、提交里出现证书密码、配对私钥、完整 pairing plist**。
7. 改设备 / 配对逻辑后，至少手动验证：
   - USB 设备出现
   - 配对成功并生成 `<UDID>.plist`
   - 开启无线后拔线，Wi-Fi 设备仍出现
   - 导入 / 导出配对文件
   - 签名一个测试 IPA 并安装
8. 改发布流程后，先 `workflow_dispatch` 验证三端编译，再打 tag 发布。
9. macOS 未签名前，保留 README 的 quarantine 说明，不要删除。
10. 版本号以 `sync-version.mjs` 为准；不要只改 `package.json`。

---

## 13. 快速排障表

| 现象 | 优先检查 |
| --- | --- |
| 设备页为空 | `usbmux list`、`bonjour mobdev2`、配对记录是否在 `~/.pymobiledevice3` |
| Wi-Fi 设备消失 | 是否同一子网 / VPN / AP 隔离；是否已开启无线；配对记录是否被删 |
| 导入配对文件报格式错误 | 是否经典记录含 `<data>`；RemotePairing 是否有 `identifier/public_key/private_key` |
| 开启无线报错 | 是否 USB；是否已配对；`lockdown wifi-connections` 是否可读 |
| 安装失败 | 先 USB 安装验证 IPA 签名；再看任务日志的每次通道错误 |
| 签名失败 | zsign 路径、证书密码、描述文件是否匹配 Bundle ID、输出是否覆盖原文件 |
| 图标不显示 | IPA 内图标名 / CgBI；`ipa_inspect` 返回的 `iconDataUrl` 是否为空 |
| 打包缺少后端 | 是否先跑 `build-zsign.sh` 与 `build-backend.py`；`resources/bin/<key>` 是否存在 |
| CI Windows 版本同步失败 | `sync-version.mjs` 的 Cargo.lock 正则是否仍支持 CRLF |
| macOS 打不开 | `sudo xattr -rd com.apple.quarantine "/Applications/ZSign Studio.app"` |

---

## 14. 关键文件速查

| 需求 | 文件 |
| --- | --- |
| 前端入口 / 拖拽 | `src/renderer/src/App.tsx` |
| 全局状态 / 设备轮询 | `src/renderer/src/state/StudioContext.tsx` |
| Tauri API 适配 | `src/renderer/src/tauri-api.ts` |
| 接口契约 | `shared/api.ts`、`shared/types.ts` |
| 命令注册 / 环境检查 / 窗口 | `src-tauri/src/main.rs` |
| 设备 / 配对 / 无线 / 安装 | `src-tauri/src/backend.rs` |
| 签名参数 | `src-tauri/src/zsign.rs` |
| IPA / 图标 | `src-tauri/src/ipa.rs` |
| 证书 / 钥匙串 | `src-tauri/src/certs.rs`、`profile.rs` |
| 配对文件 | `src-tauri/src/pairing.rs` |
| 任务编排 / 日志 | `src-tauri/src/operations.rs`、`jobs.rs` |
| 数据路径 | `src-tauri/src/paths.rs` |
| 窗口 / 打包配置 | `src-tauri/tauri.conf.json` |
| CI / Release | `.github/workflows/build.yml` |
| 版本同步 | `scripts/sync-version.mjs` |
| 后端构建 | `scripts/build-zsign.sh`、`scripts/build-backend.py` |

---

## 15. 交付检查清单

- [x] Electron 代码已移除
- [x] Tauri 2 三端可编译
- [x] 后端全量随包
- [x] 签名 / 证书 / 配对 / 设备 / 安装主流程实现
- [x] macOS Wi-Fi 发现修复并真机验证
- [x] `v1.1.2` 三端 Release 发布
- [ ] macOS / Windows 代码签名
- [ ] Windows / Linux 真机回归
- [ ] 文件关联 / macOS Open With
- [ ] 日志落盘
- [ ] 自动化测试与 CI 检查

---

如有冲突，以代码与 `shared/api.ts` 为准；本文档描述的是 `v1.1.2` 时点的实现。
