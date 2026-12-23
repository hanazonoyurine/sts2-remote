# 贡献指南

## 开发环境

- Windows 10/11（隐藏窗口能力仅支持 Windows；其余接口为跨平台 C# 实现）
- .NET SDK 9.x（x64）
- Python 3（构建 PCK、数据脚本、测试脚本）
- Node.js 18+（运行 `web/` 网页端与网关）
- 已安装《杀戮尖塔 2》v0.115.0 或兼容版本

本仓库为 monorepo：`mod/` 是游戏内 C# Mod，`web/` 是本地网页遥控台与 Node 网关。
构建 Mod 需要引用游戏目录下的 `sts2.dll` 和 `GodotSharp.dll`。不要把游戏目录、
`local.props`、存档、`web/config.json`、`web/token.txt`、采集到的图标/贴图/本地化
文本、`web/data/` 或旧调试截图提交到仓库。

## 本地构建与验证

```powershell
# 构建 Mod（不需要安装）
./scripts/build-mod.ps1 -DataDir "D:/SteamLibrary/steamapps/common/Slay the Spire 2/data_sts2_windows_x86_64"

# 构建并安装到游戏 mods 目录；如果游戏正在运行请先退出
./scripts/build-mod.ps1 -DataDir "..." -Install -GameDir "D:/SteamLibrary/steamapps/common/Slay the Spire 2"

# 打包发布（同时生成 Mod 与网页端源码 ZIP）
./scripts/package-release.ps1 -DataDir "..."

# 启动游戏后运行接口冒烟测试
./scripts/smoke-test.ps1

# 启动网页端
cd web; node server.mjs
```

改动接口或状态结构时，请同步更新根目录 `README.md`、`docs/API.md` 与 `CHANGELOG.md`。
改动 `mod/Data/*.json` 时请说明生成来源并按 `mod/Data/README.md` 重新生成。
改动网页端时请同步检查 `web/README.md` 与安装脚本（`scripts/install-web.ps1`、`web/scripts/install-mod.ps1`）。

## 代码约定

- 保持与现有文件一致的风格：C# `net9.0`、`Nullable=enable`，状态/动作读取放在
  游戏主线程，HTTP 层只做校验与转发。
- 游戏对象访问要防御空引用；新增动作必须在动作清单和 `ActionService.DispatchAsync`
  中同时注册，并返回一致的错误对象。
- 网页端 `web/server.mjs` 只做静态托管与同源 `/api/*` 代理；Mod 安装只能通过本地脚本执行并校验来源。
- 不要把本机绝对路径、账号信息、token、存档或游戏二进制写入源码和文档。
- 提交前至少运行一次构建和 `scripts/smoke-test.ps1`，并在游戏内验证受影响流程。

## 提交 Pull Request

- 一个 PR 聚焦一项功能或修复，说明测试环境（游戏版本、Mod 版本）与实际验证结果。
- 涉及界面/交互变化时附上截图或接口响应摘要。
- 提交即表示同意以 MIT 许可证贡献代码。