# NightPort

NightPort 是面向 macOS、Windows、iOS 和 Android 的 SSH 客户端。各平台使用同一套主机管理界面和 xterm.js 终端，各设备独立保存配置。桌面版通过本机 OpenSSH 建立连接，iOS 和 Android 版使用内置 SSH 客户端。主机资料、服务器指纹和终端界面资源都保存在本机。

## 使用

macOS 可以直接打开构建好的 `NightPort.app`。Windows 便携版请完整解压 ZIP，再运行其中的 `NightPort.exe`，将同目录下的两个 DLL 与程序放在一起。

1. 打开 NightPort，添加主机名称、地址、端口和登录用户。地址支持域名、IPv4 和 IPv6。桌面端使用指定私钥时填写本机绝对路径。移动端可点「选择文件」导入私钥，或留空以使用服务器提供的密码、交互式认证。
2. 轻点主机名称连接。首次连接会显示服务器公钥指纹。通过可信渠道向管理员核对 SHA256 指纹。确认一致后，移动端点「信任并连接」，桌面端在终端提示中输入 `yes`。
3. 移动端通过登录弹窗提交密码、私钥口令或交互式认证答案。桌面端按终端提示登录，也可使用本机 SSH agent。

### 管理主机与终端

- 首次使用时点「从 SSH 命令导入」，已有主机时点加号旁的 `>_`。粘贴 `ssh -p 2222 dev@build.example` 或 `dev@build.example:2222` 即可填入地址、用户名和端口。IPv6 地址请加方括号。只解析单行连接信息，不执行命令。核对后点「保存主机」，再点名称发起连接。
- 点首页调色盘或在「设置 → 外观」选择松湖、暮霞、星野。外观保存在本机，同时影响主机库、按钮和终端背景、光标、选区。
- 在主机资料中选择或输入分组，例如「开发」或「生产」。从六种图标中选择一个来标识主机。点主机右侧的「…」可以收藏、编辑或删除主机。「收藏」、分组和搜索可以一起使用。在某个分组内新增主机会自动带入该组。已有主机可以直接编辑归组。
- 点终端标签栏右侧的放大镜查找当前会话的输出。macOS 可按 `⌘F`，Windows 可按 `Ctrl+Shift+F`。用 `Enter` 和 `Shift+Enter` 跳到下一处和上一处，或点搜索框旁的箭头。连接结束后仍可查找已保留的输出。点「重新连接」会在原标签开始新的终端缓冲区。
- 在「终端」或「设置」页打开「终端设置」，可预览字号、光标形状和闪烁，也能设置回滚行数。设置保存在本机，对已开和新建的终端生效。默认每个会话保留 3,000 行历史输出，可选范围为 1,000 至 20,000 行。
- 向终端粘贴带换行的文本时，可以先核对目标主机并展开预览，再确认发送。末尾单独一个换行也会触发确认，因为它可能立即提交命令。

macOS 构建面向 macOS 14 及以上，通用版本包含 Apple 芯片和 Intel 两种架构。Windows 版面向 Windows 10/11 x64，运行需要 WebView2 Runtime 和系统 OpenSSH 客户端。缺少 `ssh.exe` 时，在 Windows「可选功能」中安装 **OpenSSH 客户端**。[微软 OpenSSH 说明](https://learn.microsoft.com/en-us/windows-server/administration/openssh/openssh_install_firstuse) · [WebView2 安装说明](https://v2.tauri.app/start/prerequisites/#webview2)

iOS 版支持 iOS 17 或 iPadOS 17 及以上。可从「文件」导入私钥，在终端使用屏幕键盘和快捷按键。连接同一网络中的主机时，按系统提示允许 NightPort 访问本地网络。可在「设置」中查看连接指南和隐私政策。切到后台时，NightPort 会遮挡应用切换器预览中的敏感信息。

Android 版的最低安装版本为 Android 7.0（API 24），需要可用的 Android System WebView。安装与手机架构匹配且已签名的 APK 后即可使用。点击终端即可输入，在屏幕按键栏可发送 Esc、Tab、Ctrl+C 和方向键。Android 17 及以上访问局域网主机需要「附近设备」权限，首次拒绝后可在系统设置的 NightPort 权限页开启。[Android 局域网权限说明](https://developer.android.com/privacy-and-security/local-network-permission)

## 本地数据与连接策略

各平台的应用标识统一为 `com.shengsheng.nightport`。使用其他标识安装的测试版有独立的数据目录，安装新版不会自动迁移其中的主机、信任记录或偏好设置。

| 系统 | 应用数据目录 |
| --- | --- |
| macOS | `~/Library/Application Support/com.shengsheng.nightport/` |
| Windows | `%LOCALAPPDATA%\com.shengsheng.nightport\` |
| iOS / iPadOS | 应用沙盒内的 `Library/Application Support/com.shengsheng.nightport/`（已排除系统备份） |
| Android | 应用内部存储中的 `no_backup/nightport/` |

- `hosts.json` 保存主机名、地址、端口、用户名、图标、分组、收藏状态和可选的私钥路径，采用文件锁和原子替换更新。元数据为明文。macOS 目录权限为 `0700`，新配置文件为 `0600`。Windows 使用当前用户应用数据目录继承的访问控制。
- 应用打开主机配置、终端设置、指纹库和锁文件时会核验文件类型。若手动迁移配置，请将文件本身复制到应用数据目录，符号链接和多重硬链接会被拒绝。
- `terminal-settings.json` 保存本机的字号、回滚行数和光标设置。应用写入完成后显示「终端设置已保存」。
- `known_hosts` 单独保存 NightPort 已确认的服务器公钥。删除主机配置会保留信任记录。主机密钥变更会中止连接。如果管理员确认已轮换密钥，桌面端可以在应用数据目录中使用 `ssh-keygen -R hostname -f known_hosts` 移除该主机的旧记录，自定义端口用 `"[hostname]:port"`，随后重新核对指纹。移动端可在「编辑主机」中移除该地址和端口的已保存指纹，下次连接时重新核对。[OpenSSH 主机密钥检查](https://man.openbsd.org/ssh_config#StrictHostKeyChecking)
- 移动端导入的私钥保存在应用私有的 `keys/` 目录。认证前会按导入时记录的 SHA-256 摘要核对文件内容。如果校验失败，请从可信副本重新导入。导入会保留原文件的加密状态，建议选择带口令的私钥。修改或删除主机后，无配置引用的私钥副本会被清理。
- 使用 RSA 时，客户端对主机验证和公钥登录禁用旧的 RSA/SHA-1 签名。已有 RSA 密钥可以继续配合支持 RSA/SHA-2 的服务器使用。只提供旧签名的服务器需要升级或配置其他受支持的密钥算法。[OpenSSH 签名算法说明](https://www.openssh.org/releasenotes.html#8.8)
- 桌面客户端直接启动固定路径的系统 OpenSSH，主机参数逐项传入。连接使用独立配置，关闭本地命令、端口转发、X11 和 agent 转发。加密协议和算法由系统 OpenSSH 提供。
- 每个会话以最多 16 KiB 的块传输终端输出。未完成渲染确认的输出上限为 128 KiB，达到上限后暂停继续交付输出。最多同时运行 16 个 SSH 会话。应用退出时关闭会话。

## 从源码运行

准备 Rust stable（至少 1.92）、Node.js 22.12 及以上，以及 npm。macOS 需要 Xcode Command Line Tools，Windows 需要 MSVC Rust 工具链、Visual Studio C++ 桌面开发工具和 WebView2。[Tauri 构建环境说明](https://v2.tauri.app/start/prerequisites/)

```sh
npm ci
npm run tauri -- dev
```

### 在 iPhone 和 iPad 上运行或归档

使用 macOS、Xcode 26 或更高版本和 iOS SDK 26 或更高版本，安装 CocoaPods、XcodeGen 和 libimobiledevice。仓库包含 iOS 工程。在 Xcode 中启动要使用的 iOS 模拟器并等待主屏幕出现。Apple 芯片 Mac 可在仓库根目录运行以下命令，设备名与模拟器保持一致。[Apple 提交要求](https://developer.apple.com/support/upcoming-requirements/) · [Tauri iOS 构建环境](https://v2.tauri.app/start/prerequisites/#ios)

```sh
rustup target add aarch64-apple-ios aarch64-apple-ios-sim
npm ci
npm run ios:dev -- "iPhone 17 Pro Max"
```

连接真机调试时，让设备与 Mac 接入同一局域网，在 Xcode 中配置开发者团队后运行 `npm run ios:dev -- --host <Mac 的局域网 IP> <设备名>`。

在 macOS 上运行以下命令可以先检查项目配置、商店截图、隐私清单，并在没有签名证书时验证真机架构的 Release 归档。未签名归档仅作本地验证。

```sh
npm run ios:check
npm run ios:archive -- --ci --no-sign
npm run ios:preflight -- src-tauri/gen/apple/build/nightport_iOS.xcarchive
```

正式包使用 Bundle ID `com.shengsheng.nightport`。在开发者后台注册标识、配置签名并创建对应的 App Store Connect 应用记录。将环境变量 `APPLE_DEVELOPMENT_TEAM` 设为该开发者团队的 Team ID，再从仓库根目录归档或导出 IPA。[Tauri iOS 签名说明](https://v2.tauri.app/distribute/sign/ios/)

```sh
npm run ios:archive
# 如需导出商店分发 IPA
npm run ios:build
```

产物位于 `src-tauri/gen/apple/build/` 下。在 Xcode Organizer 打开真机归档，选择「Distribute App → App Store Connect」。用 `npm run ios:preflight -- --distribution <导出的 IPA 路径>` 检查本地签名、描述文件和调试权限。版本沿用项目版本，再次上传同一版本前，递增 `src-tauri/tauri.ios.conf.json` 的 `bundle.iOS.bundleVersion`。

在装有 Chrome 的 Mac 上运行 `npm run ios:materials`，在 `target/packages/` 生成本地填写页、商店截图和资料 ZIP。商店文案、隐私政策、审核员连接流程和发布前检查见[提审材料](docs/ios/README.md)。

### 在 Android 上运行

使用 Android Studio 安装 Android SDK 37、Platform-Tools、NDK，并配置 `JAVA_HOME`、`ANDROID_HOME`、`NDK_HOME`。打开手机的 USB 调试或启动模拟器，在仓库根目录执行下列命令。Android 工程已包含在源码中。[Tauri Android 环境配置](https://v2.tauri.app/start/prerequisites/#android)

```sh
rustup target add aarch64-linux-android
npm ci
npm run android:dev
```

生成可安装的 ARM64 调试 APK。APK 位于 `src-tauri/gen/android/app/build/outputs/apk/` 下，使用本机 Android 调试证书签名。

```sh
npm run android:build -- --debug --target aarch64
```

发布用 ARM64 APK 可运行 `npm run android:build -- --target aarch64`，上架用 AAB 可运行 `npm run tauri -- android build --aab --target aarch64`。发布产物需使用自己的发布密钥签名。[Android 签名说明](https://v2.tauri.app/distribute/sign/android/)

[Android 构建工作流](.github/workflows/android.yml) 打包包含 ARM64、ARMv7、x86 和 x86_64 的调试 APK，可从工作流产物下载。

### 生成桌面安装包

macOS 上生成通用 DMG，产物位于 `target/universal-apple-darwin/release/bundle/dmg/`。

```sh
rustup target add aarch64-apple-darwin x86_64-apple-darwin
npm run tauri -- build --target universal-apple-darwin --bundles dmg -- --locked
```

Windows x64 的 MSVC 环境下生成当前用户安装包，产物位于 `target/release/bundle/nsis/`。

```powershell
npm run tauri -- build --bundles nsis -- --locked
```

[桌面构建工作流](.github/workflows/desktop.yml) 在两种系统上分别进行原生测试和打包，并将安装包附在对应的工作流运行中。

## 验证

GitHub Actions 会在推送和拉取请求中检查两个依赖锁文件。本机安装 `cargo-audit` 后，可以用 `cargo audit` 检查 Rust 依赖，用 `npm audit --package-lock-only --registry=https://registry.npmjs.org` 检查前端依赖。

```sh
npm run build
cargo fmt --all -- --check
cargo clippy --locked --all-targets -- -D warnings
cargo test --locked
```

界面回归测试使用 Chromium 打开生产构建，在桌面和移动视口验证命令导入、外观切换、收藏与筛选、终端查找、设置持久化和原标签重连。测试以模拟 IPC 提供主机和会话，并覆盖移动端的独立认证答复、取消和断线处理。首次运行请先安装测试浏览器，也可用 `NIGHTPORT_TEST_CHROMIUM` 指定本机 Chromium 或 Chrome 可执行文件。

```sh
npx playwright-core install chromium
npm run test:ui
```

在测试用 Python 环境中安装 `asyncssh==2.24.2` 后，可以复现真实 SSH 回环测试。它用随机端口和临时密钥在 `127.0.0.1` 启动测试服务，验证指纹、登录、调整窗口、连续输出、重连，以及服务器更换密钥后的拒绝行为。需要指定 Python 解释器时设置 `NIGHTPORT_TEST_PYTHON`。

```sh
cargo test --locked loopback_test::openssh_roundtrip -- --ignored
cargo test --locked --features mobile-ssh-test --lib -- --include-ignored
```

<details>
<summary>主视觉素材与创作说明</summary>

首页的[松湖](public/art/fjord.png)、[暮霞](public/art/ember.png)和[星野](public/art/iris.png)是同一幅像素山景的三套配色。[主机图标](src/host-art.ts)按 24 × 24 网格绘制。NightPort 的[应用图标](public/art/nightport-icon.png)以像素月亮、港口灯塔和终端提示符为主题。

在 Mac 上更新 1024 × 1024 的不透明 RGB 原图后，运行 `npm run icons` 同步 iOS、Android、macOS 和 Windows 资源，再用 `npm run ios:check` 检查图标、配置和隐私清单。

</details>
