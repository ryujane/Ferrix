# Ferrix

[English](README.md)

Ferrix 是一个原生 Redis 桌面客户端，面向 macOS、Windows 和 Linux。它使用 nsh 混合模式，在同一个仓库中维护 Rust 核心和 TSX 界面。 [nsh 文档](https://nsh.dev)

Ferrix 支持 Redis 单机、集群和 Sentinel 连接。工作区可以调整大小，提供深色和浅色主题、键搜索、多标签页、可折叠的 JSON 编辑器和 Redis 控制台。

## 下载

[GitHub Releases](https://github.com/ryujane/Ferrix/releases) 提供 macOS（DMG）、Windows（安装程序或 ZIP）和 Linux（DEB、RPM、AppImage 或 tar.gz）版本，均支持 x86_64 和 ARM64（`aarch64`）。Linux 的 AppImage 依赖系统安装的 GTK 4.14 或更高版本和 WebKitGTK 6.0。首次运行前，执行 `chmod +x Ferrix-*.AppImage` 添加执行权限。

## 截图

### 连接中心

![连接中心中按分组和标签组织的 Redis 连接](docs/imgs/image.png)

### 键浏览器

![键浏览器在 JSON 编辑器中显示 Redis 字符串](docs/imgs/keybroswer.png)

### 服务器监控

![服务器监控页面显示 Redis 运行指标和内存构成](docs/imgs/monitor.png)

## 开发

使用对应平台的官方安装脚本安装稳定版 NSH CLI。

**macOS 和 Linux**

```sh
curl -fsSL https://nsh.dev/install.sh | sh
```

**Windows（PowerShell）**

```powershell
irm https://nsh.dev/install.ps1 | iex
```

Windows 安装完成后，请重新打开终端。各平台所需的开发工具见 [NSH 安装指南](https://nsh.dev/zh-CN/docs/installation)。

在仓库根目录运行以下开发命令。

```sh
nsh run --target macos       # 启动 macOS 原生应用，支持热重载
nsh run --target windows     # 启动 Windows 原生应用，支持热重载
nsh check                   # 检查 Rust，并根据生成的原生接口声明检查 TSX
nsh test                    # 运行 Rust 测试并自动查找无头 UI 测试
nsh test --target macos      # 在 macOS 原生环境中运行 UI 测试
cargo fmt -- --check        # 检查 Rust 代码格式
nsh package --target macos   # 打包桌面应用，也支持 linux 和 windows
```

`nsh check` 负责代码和类型检查。修改 TSX 会热更新运行中的应用，修改 Rust 会触发重新编译并重启应用。

侧栏的「帮助」页显示应用信息。NSH 的 `appInfo()` 从 `nsh.json` 和打包时的覆盖参数获取版本和构建信息。内置版本亮点定义在 `src/pages/help/help-content.ts`，中英文文案放在 `locales/`。项目和反馈链接在系统浏览器中打开。

创建发布标签前，先在 `docs/release/{version}/changes.md` 写好更新说明。目录名使用 `nsh.json` 中的版本号，省略标签的 `v` 前缀。例如，标签 `v0.1.4` 对应 [`docs/release/0.1.4/changes.md`](docs/release/0.1.4/changes.md)。发布流程会用同一份文件生成应用内更新说明和 GitHub Release 正文。
