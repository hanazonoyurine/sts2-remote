# STS2 Remote

面向《杀戮尖塔 2》（Slay the Spire 2）的开源本地遥控项目，采用单仓库（monorepo）结构，包含两部分：

- **`mod/`**：运行在游戏内的独立 Mod，监听 `127.0.0.1:8080`，提供状态、动作、数据、事件流、资源按需提取与窗口隐藏能力。
- **`web/`**：本地网页遥控台 + Node 网关，监听 `127.0.0.1:8787`，提供经典界面、纯文本伪装界面，并代理 Mod 接口。

当前版本 **v0.1.0**，适配游戏 **v0.115.0** / API **v1**；两个子项目继续保持版本同步发布，但代码和构建脚本各自独立。

> 仓库不包含从游戏提取的贴图、图标、本地化文本、游戏程序集或反编译源码。网页端首次打开默认是**文字模式**，无需游戏素材即可使用；图标与原画卡框由配套 Mod 从本机 `SlayTheSpire2.pck` 按需提取，干净仓库 + 游戏 + Mod 即可完整显示。详见 [`NOTICE`](NOTICE)。

## 仓库结构

| 路径 | 说明 |
| --- | --- |
| `mod/` | C# Mod 工程、内嵌静态数据与资源提取逻辑 |
| `web/` | Node 网关 `server.mjs`、经典界面、伪装界面、网页安装脚本 |
| `scripts/` | Mod 构建/打包/冒烟测试、下载或同步网页端、`安装网页端.cmd` |
| `tools/` | Mod 数据生成、PCK 打包与图标清单同步脚本 |
| `docs/API.md` | Mod HTTP / SSE 接口、动作、事件与错误说明 |
| `安装网页端.cmd` | 双击把 `web/` 源码安装/更新到本地独立目录 |

## 功能特性

### Mod

- **状态与动作**：`/health`、`/state`（含紧凑视图）、`/snapshot`、`/actions`、`POST /action`，覆盖主菜单、新开局/角色选择、地图、战斗、药水、商店、事件、休息、宝箱、奖励备选、选牌/遗物、时间线/解锁、水晶球、牌堆查看、卡牌预览、撤销结束回合、结局与返回主菜单。
- **快速 SL / 保存退出**：`quick_sl`、`save_and_quit`，仅单人进行中的对局可用；暂停菜单末尾也会注入「快速 SL」按钮，与网页端共用同一套原地重载流程。
- **暂停菜单接口**：`open_pause_menu` / `close_pause_menu` 打开/关闭游戏原版暂停菜单，`/state` 新增 `pause_menu` 字段（含 `open`、标题、当前页、`is_root`、各按钮可用性与 `buttons` 列表）；暂停菜单内可直接调用 `abandon_run`（弹出游戏内确认框）、`save_and_quit` 与 `quick_sl`。确认弹窗叠加时 `screen=MODAL` 但 `pause_menu.open=true`。
- **事件流**：`GET /events/stream` 支持 `Last-Event-ID` / `?since=` 回放最近 128 条事件，15 秒心跳。
- **网页数据接口**：`GET /data` 与 `GET /data/{collection}` 提供 `cards`、`relics`、`monsters`、`potions`、`events`、`powers`、`characters`、`localization`、`ancient-dialogues`、`relic-values`、`potion-values`、`hover-tips`、`assets`，支持 `ETag` / `304`。
- **资源按需提取**：`GET /resources/manifest` 与 `GET /resources/asset?key=...` 从 `SlayTheSpire2.pck` 按需提取并缓存到 `user://sts2-remote-cache/`；除原始贴图外，还按内嵌配方表即时生成 `icons/<name>`（1015 个图标，含 7 套原版鼠标光标）和 `card-native/<name>`（71 个原画卡框/横幅/名牌），仓库无需随附游戏图片。`GET /resources/spine/manifest` 与 `GET /resources/spine/bundle?key=...` 提供通用 Spine 骨架/图集/贴图页提取接口（覆盖 PCK 中全部 170 套骨架，供后续选角背景、Boss、怪物、场景等接入）。
- **字体随仓库分发**：网页端界面与卡面使用的 9 个 WOFF2 字体子集直接放在 `web/public/fonts/`（全部 SIL OFL 1.1，已去除保留字体名并附 `OFL.txt` / 归属说明），干净仓库无需解包游戏字体。
- **存档查询与游戏启停**：`/save?path=...`、`/game/status`、`/game/launch`、`/game/close`。
- **一键隐藏窗口**：`hide_game_window` / `show_game_window` / `toggle_game_window`，状态包 `window` 返回 `{ visible, hidden, hotkey, audio_muted }`；隐藏时静音 Master 总线，Windows 全局快捷键 `Ctrl+Alt+H`。

完整接口见 [`docs/API.md`](docs/API.md)。

### 网页端

- 经典界面与伪装界面，文字 / 图标 / 原画三种模式；设置面板内可快速读档、隐藏游戏窗口、切换伪装界面、启动/关闭游戏（按钮不加提示框）。
- **对局暂停菜单**：对局内点顶栏齿轮调用 `open_pause_menu`，网页端还原游戏暂停菜单（85% 黑遮罩、金色「已暂停」、继续/设置/百科大全/放弃/保存并退出/快速 SL 按钮与左下返回箭头）；「设置」叠开游戏风格设置弹窗，「放弃」显示游戏确认弹窗，「百科大全」用 `/data/cards`、`/data/relics`、`/data/potions` 提供网页图鉴与搜索，「快速 SL」复用同一套 `quick_sl` 读档流程。
- Node 网关 `server.mjs` 静态托管 `web/public`，把 `/api/*` 同源转发到 `127.0.0.1:8080`，去掉 `Origin` 并处理令牌 cookie。
- 网页端离线面板提供 **安装 / 更新 Mod** 按钮；仓库提供 **`安装网页端.cmd`**，支持互相一键安装/更新。
- 详见 [`web/README.md`](web/README.md)。

## 快速开始

环境要求：Windows 10/11、.NET SDK 9.x（仅构建 Mod 需要）、Python 3（仅构建/数据脚本需要）、Node.js 18+（网页端）、已安装《杀戮尖塔 2》。

### 1. 安装 Mod

**方式 A：使用发布包**

1. 关闭游戏。
2. 从 GitHub Releases（或本地 `build/release/`）取得 `STS2Remote-<version>.zip`。
3. 将压缩包内三个文件解压到 `<游戏安装目录>/mods/`：
   - `STS2Remote.dll`
   - `STS2Remote.pck`
   - `mod_id.json`
4. 通过 Steam 启动游戏（`steam://rungameid/2868840`）。

**方式 B：本地构建**

```powershell
./scripts/build-mod.ps1 -DataDir "D:/SteamLibrary/steamapps/common/Slay the Spire 2/data_sts2_windows_x86_64" -Install -GameDir "D:/SteamLibrary/steamapps/common/Slay the Spire 2"
```

安装后访问 <http://127.0.0.1:8080/health>，`status=ready` 表示 Mod 已加载。

> 若同目录仍启用监听 8080 的旧 `STS2AIAgent`，会绑定冲突；请先禁用/移走旧 Mod 的 manifest。本 Mod 不会修改旧 Mod 或存档结构。

### 2. 启动网页端

```powershell
cd web
./启动.cmd          # 或：node server.mjs
```

浏览器打开 <http://127.0.0.1:8787/>。默认端口被占用会自动 +1；网页端默认文字模式开箱即用。图标和原画模式在 Mod 运行时都直接走 Mod 的按需提取接口，不需要预先准备本地素材；`web/public/icons/` 与 `web/public/assets/` 仅作为离线回退可选保留（均被 `.gitignore` 排除）。

网页端配置见 [`web/README.md`](web/README.md)，环境变量包括 `HOST`、`PORT`、`TOKEN`、`NO_OPEN`、`STS2_GAME_URL`。

## 双向一键安装

### 网页端一键安装 / 更新 Mod

游戏关闭后，网页「游戏未启动」面板中点击 **安装 / 更新 Mod**（无提示框），调用链：`POST /api/mod/install` → `web/scripts/install-mod.ps1`。

来源解析顺序：

1. `web/config.json` 或环境变量显式配置的 `modZipPath` / `modZipUrl` / `modRepo`；
2. 未配置时自动查找 `build/release/STS2Remote-*.zip` 最新文件；
3. 仍找不到时读取仓库 `git remote origin` 的 GitHub `owner/repo`：优先取最新 Release 的 `STS2Remote-*.zip`，没有 Release 资产则下载源码并调用 `scripts/build-mod.ps1 -Install` 现场构建（需要 .NET SDK + Python）。

脚本会校验三个 Mod 文件、自动检测 Steam 游戏目录、拒绝在 `SlayTheSpire2.exe` 运行时覆盖，并把旧文件备份到 `web/data/backups/mod-<时间>/`。

### 从 Mod 仓库安装 / 更新网页端

网页端已经在 monorepo 的 `web/` 目录里；如果需要单独部署一份网页端（或用户只拿到 Mod 发布包/脚本），可用：

```powershell
./安装网页端.cmd
# 或
./scripts/install-web.ps1 -Dest D:\Workspace\sts2-web
./scripts/install-web.ps1 -ZipPath .\sts2-web.zip -Dest C:\Temp\sts2-web
./scripts/install-web.ps1 -Repo owner/sts2-remote -Dest D:\Workspace\sts2-web
```

- 默认目标是仓库旁边的 `..\sts2-web`。
- 未配置来源时优先复制本仓库 `web/` 的纯净源码（不复制本地 `config.json`、`token.txt`、`data/` 与游戏素材）；找不到本地 `web/` 时再读 git remote origin / `install-web.config.json`（见 `install-web.config.example.json`）。
- 只覆盖源码文件，目标目录已有的配置、令牌和素材会保留。

## 构建与发布

需要 .NET SDK（`net9.0`，x64）、Python 3 与《杀戮尖塔 2》游戏目录。

```powershell
# 构建
./scripts/build-mod.ps1 -DataDir "D:/SteamLibrary/steamapps/common/Slay the Spire 2/data_sts2_windows_x86_64"

# 构建并安装
./scripts/build-mod.ps1 -DataDir "..." -Install -GameDir "..."

# 打包发布（同时生成两个 ZIP 与 .sha256）
./scripts/package-release.ps1 -DataDir "..."
# 输出：
#   build/release/STS2Remote-0.1.0.zip
#   build/release/sts2-web-0.1.0.zip

# 游戏运行且 Mod 已加载后
./scripts/smoke-test.ps1
```

也可以在仓库根目录创建被 `.gitignore` 忽略的 `local.props`，之后直接运行 `./scripts/build-mod.ps1`：

```xml
<Project>
  <PropertyGroup>
    <Sts2DataDir>D:/SteamLibrary/steamapps/common/Slay the Spire 2/data_sts2_windows_x86_64</Sts2DataDir>
  </PropertyGroup>
</Project>
```

## 目录结构

```text
mod/                   C# Mod 工程
  ModEntry.cs          Mod 入口：捕获 Godot 主线程、启动本地 HTTP
  Core/                游戏主线程调度、Windows 窗口可见性
  Game/                状态读取、动作执行、数据导出、资源提取
  Http/ApiServer.cs    HttpListener、路由、本地请求校验、SSE
  Data/                内嵌静态数据与来源说明（见 mod/Data/README.md）
web/                   网页遥控台（详见 web/README.md）
  server.mjs           静态托管、/api 反代、/api/mod/install
  public/              经典界面与伪装界面源码（本地素材目录被忽略）
  scripts/             网页端 Mod 安装脚本
docs/API.md            接口、动作、事件与错误说明
scripts/               Mod 构建/打包/冒烟测试、网页端安装同步脚本
tools/                 Mod 数据生成、PCK 构建与图标清单同步脚本
安装网页端.cmd         双击安装/更新独立网页端目录
```

## 静态数据来源

`mod/Data/hover-tips.json`、`mod/Data/assets.json` 与 `mod/Data/resource-recipes.json` 随仓库提供以保证离线构建；它们只包含模型 ID、枚举引用、清单路径与派生规则，不含游戏源码、文案或图片二进制。

- `mod/Data/hover-tips.json` 由 `tools/gen_hover_tips.py` 从本地反编译模型定义生成。
- `mod/Data/assets.json` 由 `tools/sync_icons.py` 从网页端本地图标生成清单，保留静态路径作为离线回退；Mod 运行时 `/data/assets` 会额外输出 `resource_files`，把图标指向 `/resources/asset?key=icons/<name>`。
- `mod/Data/resource-recipes.json` 保存图标与卡框的 PCK 源图/图集位置、裁剪、缩放、着色等派生规则（不含图片本体），由 `web/tools/build_resource_recipes.py` 生成并内嵌进 Mod；默认路径已指向 monorepo 内对应目录：

```powershell
python tools/sync_icons.py
$env:STS2_GAME_DIR="D:/SteamLibrary/steamapps/common/Slay the Spire 2"; python web/tools/build_resource_recipes.py
```

详见 [`mod/Data/README.md`](mod/Data/README.md) 与 [`NOTICE`](NOTICE)。

## 接口约定

- 成功：`{"ok":true,"request_id":"...","data":{...}}`
- 失败：`{"ok":false,"request_id":"...","error":{"code":"...","message":"...","details":{},"retryable":false}}`
- `POST /action` 支持 `client_request_id` 幂等重放（最近 32 条）；同一时间只执行一个动作，冲突返回 `409 busy`（`retryable=true`）。
- 本地安全校验：`Host` 仅允许 `127.0.0.1:<port>` / `localhost:<port>` / `[::1]:<port>`；拒绝非空 `Origin`；`Sec-Fetch-Site` 仅允许空、`none`、`same-origin`。Mod 自身不做账号鉴权，外网访问请只暴露带鉴权的本地网页网关（`web/server.mjs`），不要把 8080 直接映射到公网。

## 兼容性与已知限制

- 目标游戏版本 v0.115.0；游戏更新后模型/本地化结构变化可能需要调整并重新生成 `mod/Data/hover-tips.json`。
- 多人/联机流程尚未实现，状态中的 `multiplayer` / `multiplayer_lobby` 当前为 `null`。
- 隐藏窗口与全局快捷键仅支持 Windows；隐藏窗口不会隐藏任务管理器进程。
- 资源提取依赖本机已安装的游戏 PCK；仓库不附带游戏图片与文本资源。图标、原画卡框与通用 Spine 骨架/图集/贴图页已纳入 Mod 按需提取接口；网页端界面字体已随仓库分发（OFL）。网页端选角背景暂时仍从本地 `public/assets/char_bg/` 读取，干净仓库下回退静态图/忽略背景。
- 网页端伪装界面仅桌面端可用；经典界面默认文字模式，图标/原画由运行中的 Mod 按需提供，Mod 不可用时才回退本地素材。

## 路线图

- [x] 独立 Mod 工程、构建安装脚本、PCK 打包
- [x] 只读 MVP：`/health`、`/state`、`/state?view=compact`
- [x] 操作 MVP：`POST /action`、`/snapshot`、`/actions`、完整状态与错误对象、幂等缓存
- [x] 快速 SL、事件流、资源 manifest 与按需提取缓存
- [x] 网页端经典界面、伪装界面、隐藏游戏窗口与双向一键安装
- [x] 合并为单仓库（`mod/` + `web/`）并整理开源发布

## 许可证与声明

- 代码以 [MIT License](LICENSE) 发布。
- 本项目为独立的非官方项目，与 Mega Crit 无关联；游戏资源不随仓库分发，详见 [NOTICE](NOTICE)。
- 参与方式见 [CONTRIBUTING.md](CONTRIBUTING.md)，版本变更见 [CHANGELOG.md](CHANGELOG.md)。