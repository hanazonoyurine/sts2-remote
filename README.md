# STS2 Remote

为 `sts2-web` 提供独立实现的轻量本地遥控 Mod。目标是把「游戏内数据/动作接口」做成可单独开源、可独立构建安装的组件，不依赖也没有复用旧 `STS2AIAgent` 分支的源码。

当前处于 **阶段四：与 `sts2-web` 联调并替换旧 Mod 依赖**（联调已完成，下一步整理独立开源发布）。

## 当前能力

- `GET /health`：Mod 版本、游戏版本、API 版本、监听信息
- `GET /state` / `GET /state?view=compact`：完整状态包与紧凑视图（战斗、商店、地图、事件、休息、奖励、选择、宝箱等）
- `GET /snapshot`：同一帧返回 `{ state, actions }`
- `GET /actions`：当前屏幕可执行动作清单（`screen` / `actions` / `descriptors` / `available`）
- `POST /action`：执行动作（主菜单继续、地图选点、商店开关货架/购买/移除、战斗出牌/结束回合/药水、事件/休息/宝箱/奖励/选牌、`save_and_quit` / `quick_sl` / `hide_game_window` 等），支持 `client_request_id` 幂等重放与错误对象
- `GET /events/stream`：SSE 事件流（`session_started` → `stream_ready`、`screen_changed`、`combat_started` / `combat_ended`、`combat_turn_changed`、`player_action_window_opened` / `player_action_window_closed`、`route_decision_required`、`reward_decision_required`、`event_state_changed`、`actions_changed`、`state_changed`；支持 `Last-Event-ID` 头或 `?since=` 回放最近 128 条事件后再补发 `stream_ready`；15 秒心跳 `: heartbeat`；无订阅者时不轮询）
- `GET /resources/manifest`：从 `SlayTheSpire2.pck` 生成/读取资源清单（`format=webp`，共 2888 项，key 为源路径去扩展名，条目含 `width` / `height` / `size`）
- `GET /resources/asset?key=<key>`：按需提取贴图并返回 `image/webp`（磁盘缓存，二次请求命中；`X-Sts2-Cache: miss|hit`）
- `GET /data`：返回可用静态数据集合列表
- `GET /data/{collection}`：从运行时 `ModelDb` / 本地化表导出网页所需元数据，支持 `cards`、`relics`、`monsters`、`potions`、`events`、`powers`、`characters`、`localization`、`ancient-dialogues`、`relic-values`、`potion-values`、`hover-tips`、`assets`；支持 `ETag` / `If-None-Match` → `304`，静态集合按集合缓存，`localization` / `ancient-dialogues` 随当前语言实时导出
  - `cards` 含本地化描述、`description_raw`、动态变量、关键词/标签，以及升级前后预览（已满级为 `null`）
  - `relic-values` 含 9 个遗物的 `dynamic_vars` 描述变量规则；`hover-tips` / `assets` 使用随 Mod 嵌入的静态数据
  - `localization` 导出 `{ language, tables }`，覆盖游戏内 46 张本地化表；`ancient-dialogues` 从 `ancients` 表按台词 key 汇总
- `GET /save?path=<json.path>`：按路径查询当前 `current_run.save`（支持重复 `path` 参数，已处理 Godot `user://` 到系统路径的转换），供网页读取先古图标、地图历史等字段
- `GET /game/status`：向前端提供 `running` / `api_ready` 状态；`POST /game/launch` 返回 `already_running`；`POST /game/close` 通过 Godot `SceneTree.Quit()` 正常关闭游戏
- 仅监听 `127.0.0.1:8080`，拒绝带 `Origin` 或跨站 `Sec-Fetch-Site` 的浏览器请求；供本地 Node 网关（`sts2-web/server.mjs`）转发

状态包中 `run` 提供角色、楼层、生命、金币、牌组、遗物、药水（含 `can_use` / `can_discard` / 目标信息）、玩家摘要；`map` 提供节点与连接关系；`combat` 提供手牌（含 `combat_card_id`、目标与可打性）、敌人意图、行动可用性；商店、事件、休息、奖励、选择与宝箱均返回实时结构。

### 快速 SL / 保存退出

- `quick_sl`：仅单人进行中的对局可用；等待最新自动存档落盘，读取 `current_run.save` 并在原地重载（淡出 → 清理运行状态 → 恢复存档 → 淡入），不回到主菜单。实测结束回合后的 `turn=2, hp=63` 可恢复到 `turn=1, hp=74`。
- `save_and_quit`：仅单人进行中的对局可用；停止音乐并返回主菜单，与暂停菜单的保存退出走同一套清理流程。

### 隐藏游戏窗口

- `hide_game_window` / `show_game_window` / `toggle_game_window`：通过 Win32 `ShowWindow` 隐藏或恢复 Godot 主窗口；隐藏后进程与 HTTP/SSE 接口继续运行，任务栏和 Alt+Tab 中不再显示窗口。
- 状态包 `window` 返回 `{ visible, hidden, hotkey, audio_muted }`，动作清单会按当前状态给出 `hide_game_window` 或 `show_game_window`。
- 隐藏时自动静音 Master 音频总线（恢复时只撤销本次静音）；全局快捷键 `Ctrl+Alt+H` 可随时切换显示/隐藏。
- 经典界面设置面板与伪装界面侧边栏设置均提供“隐藏游戏窗口 / 显示游戏窗口”按钮。
- 注意：此功能只隐藏窗口，不会从任务管理器隐藏进程本体。

### 网页端联调

- `sts2-web` 的经典界面、伪装界面（`agent.html`）均已切换到本 Mod 的接口，不再依赖旧 `STS2AIAgent` 的静态数据服务。
- 原画模式优先读取 `GET /resources/manifest` 并通过 `GET /resources/asset?key=...` 按需加载；Mod 不可用时回退到 `sts2-web` 本地静态清单。
- Node 网关 `server.mjs` 在 Mod 未运行时自行响应 `/api/game/status` 与 `/api/game/launch`（通过 Steam 启动），游戏运行时把 `/api/game/close` 转发给 Mod；代理会透传 `Cache-Control` 与 `X-Sts2-Cache`。

### 资源提取

- 清单缓存在 `user://sts2-remote-cache/resources-manifest.json`，缓存版本包含格式版本（当前 `v7`）以及 PCK 大小与修改时间，变化时自动失效重建。
- WebP 缓存在 `user://sts2-remote-cache/resources/<manifest-version>/<key>.webp`；清单版本变化时旧缓存自动不命中，可手动清空该目录。
- 内嵌 WebP 的 `.ctex` 直接原样返回 WebP 字节；BC1/BC3/BC7 压缩贴图直接从 PCK 读取基础 mip 并用 Godot `Image` 解码为 RGBA8（避开 `Texture2D.GetImage()` 在部分带 mipmap 的 BC7 贴图上产生的 alpha 行损坏），随后按原规则编码（最长边 ≤128 无损，其余有损 q82）。

## 目录结构

```text
mod/                 C# Mod 工程（net9.0，引用游戏目录的 sts2.dll / GodotSharp.dll）
  ModEntry.cs        Mod 入口：捕获 Godot 主线程、启动本地 HTTP
  Core/GameThread.cs HTTP 工作线程回到游戏主线程读取状态
  Game/              状态读取与 Mod 信息
  Http/ApiServer.cs  HttpListener、路由、本地请求校验
scripts/build-mod.ps1  构建、打包并可选安装到游戏 mods 目录
tools/build_pck.py     生成单文件 mod_manifest.json 的 Godot 4.5 PCK
```

## 构建

需要 .NET SDK（net9.0 目标）与 Python 3。

```powershell
# 使用 local.props 里的 Sts2DataDir，或显式传 -DataDir
./scripts/build-mod.ps1 -DataDir "D:/SteamLibrary/steamapps/common/Slay the Spire 2/data_sts2_windows_x86_64"

# 构建并安装到游戏 mods 目录
./scripts/build-mod.ps1 -DataDir "..." -Install -GameDir "D:/SteamLibrary/steamapps/common/Slay the Spire 2"
```

`local.props` 已在 `.gitignore` 中忽略，示例：

```xml
<Project>
  <PropertyGroup>
    <Sts2DataDir>D:/SteamLibrary/steamapps/common/Slay the Spire 2/data_sts2_windows_x86_64</Sts2DataDir>
  </PropertyGroup>
</Project>
```

产物输出到 `build/mods/STS2Remote/`：

- `STS2Remote.dll`
- `STS2Remote.pck`
- `mod_id.json`

安装到游戏 `mods/` 目录后，通过 Steam 启动游戏（`steam://rungameid/2868840`）。直接运行 `SlayTheSpire2.exe` 可能因 Steamworks 初始化失败卡住。

## 与旧 Mod 并存

新 Mod 使用 `STS2Remote` 作为 Mod ID。如果同一游戏目录或 Steam Workshop 仍启用了旧的 `STS2AIAgent`，两者都会尝试监听 `127.0.0.1:8080`，后加载者会绑定失败。开发验证期间需要先禁用/移走旧 Mod 的 manifest（不要删除，保留备份即可）。

## API 响应格式

成功：

```json
{ "ok": true, "request_id": "...", "data": { } }
```

失败：

```json
{ "ok": false, "request_id": "...", "error": { "code": "invalid_target", "message": "...", "details": { }, "retryable": false } }
```

本地校验规则（与 `sts2-web/server.mjs` 网关配套）：

- `Host` 必须为 `127.0.0.1:<port>` / `localhost:<port>` / `[::1]:<port>`
- 不接受非空 `Origin` 头
- `Sec-Fetch-Site` 只允许为空、`none`、`same-origin`

## 路线图

1. ✅ 独立 Mod 工程、构建安装脚本、PCK 打包
2. ✅ 只读 MVP：`/health`、`/state`、`/state?view=compact`
3. ✅ 操作 MVP：`POST /action`、`/snapshot`、`/actions` 真实动作清单、完整商店/战斗/房间状态与错误对象、幂等缓存
4. ✅ 快速 SL、事件流 `/events/stream`、资源 manifest 与按需提取缓存
5. ✅ 替换现有 Mod，与 `sts2-web` 联调（数据导出、存档查询、游戏启停接口、原画按需加载）
6. 整理独立开源发布（许可证、发布文件与说明）

## 许可证

待选择（尚未添加 `LICENSE`）。