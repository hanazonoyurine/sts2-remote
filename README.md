# STS2 Remote

为 `sts2-web` 提供独立实现的轻量本地遥控 Mod。目标是把「游戏内数据/动作接口」做成可单独开源、可独立构建安装的组件，不依赖也没有复用旧 `STS2AIAgent` 分支的源码。

当前处于 **阶段二：操作 MVP 与完整房间状态**。

## 当前能力

- `GET /health`：Mod 版本、游戏版本、API 版本、监听信息
- `GET /state` / `GET /state?view=compact`：完整状态包与紧凑视图（战斗、商店、地图、事件、休息、奖励、选择、宝箱等）
- `GET /snapshot`：同一帧返回 `{ state, actions }`
- `GET /actions`：当前屏幕可执行动作清单（`screen` / `actions` / `descriptors` / `available`）
- `POST /action`：执行动作（主菜单继续、地图选点、商店开关货架/购买/移除、战斗出牌/结束回合/药水、事件/休息/宝箱/奖励/选牌等），支持 `client_request_id` 幂等重放与错误对象
- 仅监听 `127.0.0.1:8080`，拒绝带 `Origin` 或跨站 `Sec-Fetch-Site` 的浏览器请求；供本地 Node 网关（`sts2-web/server.mjs`）转发

状态包中 `run` 提供角色、楼层、生命、金币、牌组、遗物、药水（含 `can_use` / `can_discard` / 目标信息）、玩家摘要；`map` 提供节点与连接关系；`combat` 提供手牌（含 `combat_card_id`、目标与可打性）、敌人意图、行动可用性；商店、事件、休息、奖励、选择与宝箱均返回实时结构。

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
4. 快速 SL、事件流 `/events/stream`、资源 manifest 与按需提取缓存
5. 替换现有 Mod，与 `sts2-web` 联调并整理开源发布

## 许可证

待选择（尚未添加 `LICENSE`）。