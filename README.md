# Ferrix

[简体中文](README.zh-CN.md)

Ferrix is a native Redis desktop client built with [nsh](https://nsh.dev) mixed mode:
a Rust core and a TSX interface in one repository. The target platforms are macOS,
Windows and Linux.

Ferrix connects to standalone Redis servers, clusters, and Sentinel deployments.
The resizable workspace offers dark and light themes, key search, tabs, a
folding JSON editor, and a Redis console.

## Downloads

[GitHub Releases](https://github.com/ryujane/Ferrix/releases) provides builds for x86_64 and ARM64 (`aarch64`) on macOS (DMG), Windows (installer or ZIP), and Linux (DEB, RPM, AppImage, or tar.gz). On Linux, the AppImage needs GTK 4.14 or later and WebKitGTK 6.0 installed. Make the downloaded AppImage executable with `chmod +x Ferrix-*.AppImage` before running it.

## Screenshots

### Connections

![Connections page showing saved Redis connections grouped and tagged](docs/imgs/image.png)

### Key explorer

![Key explorer showing a Redis string in the JSON editor](docs/imgs/keybroswer.png)

### Server monitoring

![Redis monitoring dashboard showing server metrics and memory composition](docs/imgs/monitor.png)

## Development

Install the stable NSH CLI with the official installer for your platform.

**macOS and Linux**

```sh
curl -fsSL https://nsh.dev/install.sh | sh
```

**Windows (PowerShell)**

```powershell
irm https://nsh.dev/install.ps1 | iex
```

On Windows, open a new terminal after installation. For platform prerequisites, see the [NSH installation guide](https://nsh.dev/docs/installation).

Run the development commands from the repository root.

```sh
nsh run --target macos       # run the native macOS app with hot reload
nsh run --target windows     # run the native Windows app with hot reload
nsh check                    # check Rust and TSX against generated native declarations
nsh test                     # run Rust tests and discover headless UI tests
nsh test --target macos      # run UI tests in the native macOS host
cargo fmt -- --check         # check Rust formatting
nsh package --target macos   # desktop package; also supports linux and windows
```

`nsh check` is the lint/type gate. TSX changes hot-update the running app;
Rust changes rebuild and restart it.

The sidebar's Help page shows application identity from NSH's `appInfo()`, so
version and build follow `nsh.json` and package-time overrides. Project URLs and
the included build notes live in `src/pages/help/help-content.ts`, with English and Chinese
copy in `locales/`. Project and feedback links open in the system browser.

Before tagging a release, write its notes in `docs/release/{version}/changes.md`.
Use the version from `nsh.json` without the `v` prefix. For example, the `v0.1.4`
tag uses [`docs/release/0.1.4/changes.md`](docs/release/0.1.4/changes.md).
The release workflow uses the same file for in-app update notes and the GitHub
Release description.
