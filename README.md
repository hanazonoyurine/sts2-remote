# STS2 Remote

面向《杀戮尖塔 2》（Slay the Spire 2）的独立本地遥控 Mod：通过本机 HTTP / SSE 接口读取游戏状态、执行游戏操作、导出网页所需数据，并可按需从游戏 PCK 提取贴图。它最初为本地网页遥控台 `sts2-web` 而写，但接口与构建均独立，不依赖旧 `STS2AIAgent` 源码。

当前版本 **v0.1.0**，适配游戏 **v0.115.0** / API **v1**，已完成独立构建、安装、联调与开源发布整理。

> 本仓库只包含 Mod 及配套数据生成/发布脚本。网页端 `sts2-web`（经典界面、伪装界面、Node 网关）单独开源维护，不包含在本仓库内；可通过本仓库的 `安装网页端.cmd` 一键下载，或在网页端的「安装 / 更新 Mod」按钮反向安装本 Mod。隐藏窗口等桌面能力与游戏运行在 Windows 上相关。

## 功能特性

- **状态与动作**：`/health`、`/state`（含紧凑视图）、`/snapshot`、`/actions`、`POST /action`，覆盖主菜单、新开局/角色选择、地图、战斗、药水、商店、事件、休息、宝箱、奖励备选、选牌/遗物、时间线/解锁、水晶球、牌堆查看、卡牌预览、撤销结束回合、结局与返回主菜单。
- **快速 SL / 保存退出**：`quick_sl` 等待自动存档后原地重载；`save_and_quit` 停止音乐并回到主菜单。仅单人进行中的对局可用。
- **事件流**：`GET /events/stream` 支持 `Last-Event-ID` / `?since=` 回放最近 128 条事件，15 秒心跳；事件包括 `session_started`、`stream_ready`、`screen_changed`、`combat_started` / `combat_ended`、`actions_changed`、`player_action_window_opened` / `closed`、`route_decision_required`、`reward_decision_required` 等。
- **网页数据接口**：`GET /data` 与 `GET /data/{collection}` 提供 `cards`、`relics`、`monsters`、`potions`、`events`、`powers`、`characters`、`localization`、`ancient-dialogues`、`relic-values`、`potion-values`、`hover-tips`、`assets`，支持 `ETag` / `If-None-Match` → `304`。
- **资源按需提取**：`GET /resources/manifest` 与 `GET /resources/asset?key=...` 从 `SlayTheSpire2.pck` 按需提取贴图并转码为 WebP，缓存到 `user://sts2-remote-cache/`；内嵌 WebP 直接返回，BC1/BC3/BC7 贴图解码后重新编码。
- **存档查询与游戏启停**：`GET /save?path=...` 查询当前 `current_run.save`；`/game/status`、`/game/launch`、`/game/close` 供本地网关调用。
- **一键隐藏窗口**：`hide_game_window` / `show_game_window` / `toggle_game_window`，状态包 `window` 返回 `{ visible, hidden, hotkey, audio_muted }`；隐藏时静音 Master 总线，全局快捷键 `Ctrl+Alt+H`（仅 Windows）。只隐藏窗口，不会从任务管理器隐藏进程。

完整接口、字段与错误码见 [`docs/API.md`](docs/API.md)。

## 安装

### 使用发布包

1. 关闭游戏。
2. 从 Releases（或本地 `build/release/`）下载 `STS2Remote-<version>.zip`。
3. 将压缩包内的三个文件解压到 `<游戏安装目录>/mods/`：
   - `STS2Remote.dll`
   - `STS2Remote.pck`
   - `mod_id.json`
4. 通过 Steam 启动游戏（`steam://rungameid/2868840`）。直接运行 `SlayTheSpire2.exe` 可能因 Steamworks 初始化失败卡住。

安装后可访问 `http://127.0.0.1:8080/health`，`status=ready` 表示 Mod 已加载。

### 与旧 Mod 并存

本 Mod 使用 `STS2Remote` 作为 Mod ID。如果同一游戏目录或 Steam Workshop 仍启用了监听 `127.0.0.1:8080` 的旧 `STS2AIAgent`，两者后加载者会绑定失败；请先禁用/移走旧 Mod 的 manifest（保留备份即可）。本 Mod 不会修改旧 Mod 或游戏存档结构。

## 安装配套网页端（可选）

网页端 `sts2-web` 是独立仓库。在 Mod 仓库根目录可以一键下载/更新它：

1. 复制 `install-web.config.example.json` 为 `install-web.config.json`（已忽略，不会提交），填写 `webRepo`（例如 `"your-name/sts2-web"`）；也可以在命令行直接传 `-Repo`。
2. 双击 `安装网页端.cmd`，或运行：

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File scripts\install-web.ps1
powershell -NoProfile -ExecutionPolicy Bypass -File scripts\install-web.ps1 -Repo owner/sts2-web -Dest D:\Workspace\sts2-web
powershell -NoProfile -ExecutionPolicy Bypass -File scripts\install-web.ps1 -ZipPath .\sts2-web.zip -Dest C:\Temp\sts2-web
```

脚本只覆盖源码文件，会保留目标目录原有的 `config.json`、`token.txt`、`data/` 与 `public/assets` 等本地文件。下载完成后进入目标目录运行 `启动.cmd`，浏览器打开 `http://127.0.0.1:8787/`。

反向流程：网页端显示「游戏未启动」时有 **安装 / 更新 Mod** 按钮，由网页端 `config.json` 的 `modRepo` / `modZipUrl` / `modZipPath` 决定来源；若 GitHub 仓库没有 Release 资产，会回退下载本仓库源码并调用 `scripts/build-mod.ps1 -Install` 现场构建。详见 `sts2-web` 仓库的 README。

## 构建

需要：

- .NET SDK（`net9.0`，x64）
- Python 3
- 《杀戮尖塔 2》游戏目录（提供 `sts2.dll`、`GodotSharp.dll`）

```powershell
# 显式传 -DataDir 构建
./scripts/build-mod.ps1 -DataDir "D:/SteamLibrary/steamapps/common/Slay the Spire 2/data_sts2_windows_x86_64"

# 构建并安装到游戏 mods 目录；需要先退出游戏
./scripts/build-mod.ps1 -DataDir "..." -Install -GameDir "D:/SteamLibrary/steamapps/common/Slay the Spire 2"
```

也可以在仓库根目录创建被 `.gitignore` 忽略的 `local.props`，之后直接运行 `./scripts/build-mod.ps1`：

```xml
<Project>
  <PropertyGroup>
    <Sts2DataDir>D:/SteamLibrary/steamapps/common/Slay the Spire 2/data_sts2_windows_x86_64</Sts2DataDir>
  </PropertyGroup>
</Project>
```

构建产物输出到 `build/mods/STS2Remote/`：`STS2Remote.dll`、`STS2Remote.pck`、`mod_id.json`。

### 打包发布

```powershell
./scripts/package-release.ps1 -DataDir "..."
# 输出：
#   build/release/STS2Remote-0.1.0.zip
#   build/release/STS2Remote-0.1.0.zip.sha256
```

### 冒烟测试

游戏运行且 Mod 已加载后：

```powershell
./scripts/smoke-test.ps1
# 可指定地址：./scripts/smoke-test.ps1 -BaseUrl http://127.0.0.1:8080
```

脚本会检查 `/health`、`/state?view=compact`、`/actions`、`/data`、`/data/relics`、`/resources/manifest`，失败时返回非零退出码。

## 目录结构

```text
mod/                   C# Mod 工程
  ModEntry.cs          Mod 入口：捕获 Godot 主线程、启动本地 HTTP
  Core/                游戏主线程调度、Windows 窗口可见性
  Game/                状态读取、动作执行、数据导出、资源提取
  Http/ApiServer.cs    HttpListener、路由、本地请求校验、SSE
  Data/                内嵌静态数据与来源说明（见 mod/Data/README.md）
docs/API.md            接口、动作、事件与错误说明
scripts/               构建安装、发布打包、冒烟测试、下载网页端
安装网页端.cmd         双击下载 / 更新配套 sts2-web
install-web.config.example.json  网页端下载配置模板
tools/                 PCK 构建与静态数据生成脚本
```

## 静态数据来源

`mod/Data/hover-tips.json` 与 `mod/Data/assets.json` 随仓库提供以保证离线构建；它们只包含模型 ID、枚举引用与清单路径，不含游戏源码、文案或图片二进制。两者分别由 `tools/gen_hover_tips.py`（从本地反编译模型定义）和 `tools/sync_icons.py`（从配套网页端图标集）生成，详见 [`mod/Data/README.md`](mod/Data/README.md) 与 [`NOTICE`](NOTICE)。

## 接口约定

- 成功：`{"ok":true,"request_id":"...","data":{...}}`
- 失败：`{"ok":false,"request_id":"...","error":{"code":"...","message":"...","details":{},"retryable":false}}`
- `POST /action` 支持 `client_request_id` 幂等重放（最近 32 条）；同一时间只执行一个动作，冲突返回 `409 busy`（`retryable=true`）。
- 本地安全校验：`Host` 仅允许 `127.0.0.1:<port>` / `localhost:<port>` / `[::1]:<port>`；拒绝非空 `Origin`；`Sec-Fetch-Site` 仅允许空、`none`、`same-origin`。Mod 自身不做账号鉴权，外网访问请只暴露带鉴权的本地网关（如 `sts2-web/server.mjs`），不要把 8080 直接映射到公网。

## 兼容性与已知限制

- 目标游戏版本 v0.115.0；游戏更新后模型/本地化结构变化可能需要调整并重新生成 `mod/Data/hover-tips.json`。
- 多人/联机流程尚未实现，状态中的 `multiplayer` / `multiplayer_lobby` 当前为 `null`。
- 隐藏窗口与全局快捷键仅支持 Windows；隐藏窗口不会隐藏任务管理器进程。
- 资源提取依赖本机已安装的游戏 PCK；本仓库不附带游戏资源。
- `sts2-web` 网页端不在本仓库内，可用本仓库根目录 `安装网页端.cmd` 下载到本地（也可另行实现客户端）。

## 路线图

- [x] 独立 Mod 工程、构建安装脚本、PCK 打包
- [x] 只读 MVP：`/health`、`/state`、`/state?view=compact`
- [x] 操作 MVP：`POST /action`、`/snapshot`、`/actions`、完整状态与错误对象、幂等缓存
- [x] 快速 SL、事件流、资源 manifest 与按需提取缓存
- [x] 与 `sts2-web` 联调（数据导出、存档查询、游戏启停、原画按需加载）
- [x] 整理独立开源发布（许可证、发布文件与说明）

## 许可证与声明

- 代码以 [MIT License](LICENSE) 发布。
- 项目为独立的非官方 Mod，与 Mega Crit 无关联；详见 [NOTICE](NOTICE)。
- 使用者需自行拥有合法的《杀戮尖塔 2》游戏副本，并遵守游戏服务条款与当地法律。