# Changelog

本项目遵循语义化版本号；API 版本在 `GET /health` 的 `api_version` 中单独表示。

## [Unreleased]

### 新增

- `scripts/install-web.ps1` 与根目录 `安装网页端.cmd`：从 GitHub 仓库 / URL / 本地 ZIP 下载并更新配套网页端 `sts2-web` 源码到指定目录（默认同级 `..\sts2-web`），保留本地 `config.json`、`token.txt`、`data/` 与游戏素材目录。
- `install-web.config.example.json` 配置模板；支持环境变量 `STS2_WEB_REPO`、`STS2_WEB_URL`、`STS2_WEB_ZIP_PATH`、`STS2_WEB_DEST`。

## [0.1.0] - 2026-12-23

首个可独立构建、安装和开源发布的版本，面向《杀戮尖塔 2》v0.115.0。

### 新增

- 独立 Mod 工程与构建/安装脚本：`STS2Remote.dll` + `STS2Remote.pck` + `mod_id.json`。
- 只读接口：`/health`、`/state`（含 `?view=compact`）、`/snapshot`、`/actions`。
- 动作接口：`POST /action`，覆盖主菜单、新开局与角色选择、地图、战斗、药水、商店、
  事件、休息、宝箱、奖励备选、选牌/遗物、时间线/解锁、水晶球、牌堆查看与卡牌预览、
  撤销结束回合、结局与返回主菜单。
- 快速 SL（`quick_sl`）和保存退出（`save_and_quit`）。
- 事件流 `GET /events/stream`：支持 `Last-Event-ID` / `?since=` 回放最近 128 条事件，
  新增 `player_action_window_opened/closed`、`route_decision_required`、
  `reward_decision_required`、`actions_changed` 等事件。
- 数据接口 `GET /data` 与 `GET /data/{collection}`：`cards`、`relics`、`monsters`、
  `potions`、`events`、`powers`、`characters`、`localization`、`ancient-dialogues`、
  `relic-values`、`potion-values`、`hover-tips`、`assets`，支持 `ETag` / `304`。
- 资源接口 `GET /resources/manifest` 与 `GET /resources/asset?key=...`：按需从
  `SlayTheSpire2.pck` 提取/转码贴图并缓存到 `user://sts2-remote-cache`。
- 存档查询 `GET /save?path=...` 与游戏启停接口 `/game/status`、`/game/launch`、
  `/game/close`。
- 一键隐藏/恢复游戏窗口：`hide_game_window`、`show_game_window`、
  `toggle_game_window`，状态包新增 `window` 字段，隐藏时静音 Master 总线，
  支持全局快捷键 `Ctrl+Alt+H`（仅 Windows）。

### 安全与兼容

- 仅监听 `127.0.0.1:8080`，校验 `Host`、拒绝跨站 `Origin` / `Sec-Fetch-Site` 请求，
  供本地 Node 网关转发。
- 与网页端 `sts2-web` 的经典界面和伪装界面完成联调；资源支持按需加载与本地回退。
- 未实现多人/联机流程，相关接口字段返回 `null`。

### 开源发布

- 添加 MIT `LICENSE`、`NOTICE`、本变更记录、API 文档与贡献说明。
- 补充静态数据来源说明与可复现生成脚本。
- 添加发布打包脚本 `scripts/package-release.ps1` 与冒烟测试脚本
  `scripts/smoke-test.ps1`。