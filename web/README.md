# sts2-web（网页遥控台子目录）

本目录是 `sts2-remote` monorepo 的网页端：本地 Node 网关 + 经典界面 + 伪装界面，默认监听 `127.0.0.1:8787`，把 Mod 的 `127.0.0.1:8080` 接口包装成同源页面。

完整项目说明、Mod 构建与许可证见上层 [`../README.md`](../README.md)。本目录只包含网页源码与本地网关；游戏图标、原画、本地化文本等衍生资源都在本地由 `.gitignore` 排除，首次打开默认是**文字模式**，无需游戏素材即可使用；图标和原画由运行中的 Mod 按需提取。

## 启动

环境要求：Node.js 18+（只使用内置模块，不需要 `npm install`）。

```powershell
cd web
node server.mjs                 # 前台，默认自动打开浏览器
$env:NO_OPEN=1; node server.mjs # 不自动开浏览器
```

也可以双击本目录的 `启动.cmd`，或用 `后台启动.ps1` / `停止.ps1` / `外网启动.ps1`。端口默认 `8787`，被占用会自动 +1；实际端口以终端输出或 `server.log` 为准。

## 一键安装 / 更新 Mod

游戏关闭后，网页「游戏未启动」面板里有 **安装 / 更新 Mod** 按钮（无提示框），点击后调用 `scripts/install-mod.ps1`，校验并安装 `STS2Remote.dll`、`STS2Remote.pck`、`mod_id.json` 到游戏 `mods/` 目录。

来源解析顺序：

1. `web/config.json` 或环境变量显式配置的 `modZipPath` / `modZipUrl` / `modRepo`；
2. 未配置时自动查找 monorepo 的 `../build/release/STS2Remote-*.zip` 最新文件；
3. 仍找不到时读取仓库 `git remote origin` 的 GitHub `owner/repo`，取最新 Release 资产；没有 Release 资产则下载源码并调用 `scripts/build-mod.ps1 -Install` 构建（需要 .NET SDK 与 Python）。

配置模板为 `config.example.json`，复制为 `config.json`（已忽略）后填写：

```json
{
  "modRepo": "",
  "modZipUrl": "",
  "modZipPath": "",
  "gameDir": ""
}
```

- `modRepo`：GitHub `owner/repo`；留空时按上面的自动顺序解析。
- `modZipUrl` / `modZipPath`：直接指定发布 ZIP，优先级高于 `modRepo`。
- `gameDir`：留空自动检测 Steam 库里的《杀戮尖塔 2》目录。
- 对应环境变量：`STS2_MOD_REPO`、`STS2_MOD_ZIP_URL`、`STS2_MOD_ZIP_PATH`、`STS2_GAME_DIR`、`STS2_MODS_DIR`；命令行参数优先于环境变量。

安装前会检测 `SlayTheSpire2.exe` 是否运行；旧版本备份到本目录的 `data/backups/mod-<时间>/`。

## 启动游戏与作业对象隔离

网页端「启动游戏」在 Windows 下走 `scripts/launch-game.ps1`：

1. 若 `SlayTheSpire2.exe` 已在运行，直接返回 `already_running`，不会动 Steam；
2. 若现有 `steam.exe` 位于 Windows Job Object 中（例如之前由豆包/GSS 的 Kill-on-close 作业启动），先调用 `steam.exe -shutdown` 优雅退出空闲 Steam，再继续下一步；
3. 通过 WMI `Win32_Process.Create` 由系统服务代启 `steam.exe`（Steam 未运行时带 `-silent -applaunch <appid>`），使 Steam 与游戏都不继承调用方的 Job，关闭或重启豆包/终端/网关不会连带结束游戏。

找不到 `scripts/launch-game.ps1` 时回退旧的直接 `execFile(steam.exe -applaunch)`；找不到 Steam 或使用非默认 `STS2_GAME_URL` 时回退 URL 协议启动。

## 配置与环境变量

| 变量 | 默认 | 说明 |
| --- | --- | --- |
| `PORT` | `8787` | 起始端口，被占用自动 +1 |
| `HOST` | `127.0.0.1` | 监听地址；对外监听必须配置令牌 |
| `TOKEN` | 读取 `token.txt` | 访问令牌；对外监听且无令牌时拒绝启动 |
| `NO_OPEN` | 空 | 设为 `1` 不自动打开浏览器 |
| `STS2_GAME_URL` | `steam://rungameid/2868840` | 启动游戏的 Steam URL；默认会解析 appid 后调用 `scripts/launch-game.ps1`（经 WMI 静默启动 `steam.exe -applaunch`），仅非 Steam URL 或找不到 Steam 时退回 URL 协议启动 |
| `STS2_STEAM_EXE` | 读取注册表 `HKCU\Software\Valve\Steam\SteamExe` / 默认安装路径 | 手动指定 `steam.exe` 路径（静默启动时使用） |
| `STS2_MOD_REPO` / `STS2_MOD_ZIP_URL` / `STS2_MOD_ZIP_PATH` | 空 | Mod 一键安装来源 |
| `STS2_GAME_DIR` / `STS2_MODS_DIR` | 自动检测 | 游戏 / Mods 目录 |

`web/config.json`、`token.txt`、`server.log`、`data/` 都被忽略，不会进入仓库。

## 界面与模式

- **经典界面**：`public/index.html` + `app.js`，按 Mod 的 `available_actions` 渲染主菜单、选角、地图、战斗、药水、商店、事件、休息、宝箱、奖励、选牌、时间线等。
- **伪装界面**：`public/agent.html` + `agent.js`，纯文本控制台外观、保留高亮；设置里的「伪装界面」入口可切换，伪装界面左下角可切回经典界面或隐藏游戏窗口。
- **文字 / 图标 / 原画**：默认文字模式；图标与原画卡框优先走 Mod `/resources/manifest`、`/resources/asset` 按需加载（图标 1015 个（含 7 套原版鼠标光标）、卡框 71 个），干净源码仓库即可显示；Mod 不可用时才回退本地 `public/assets/` 静态素材。界面字体已随仓库放在 `public/fonts/`（OFL 1.1 子集，无需本地生成）；对局内顶栏和移动端底栏背景经 `/resources/asset` 加载游戏顶栏底图（移动端上下翻转），角色头像与药水栏叠加 `top_bar_char_backdrop` 底框；未加载时保留面板底色；Spine 角色背景暂未切到 Mod 接口（`/resources/spine/manifest` 与 `/resources/spine/bundle` 已可用），缺失时忽略背景。
- 设置面板按钮不加提示框；出牌交互与快捷键 `Esc` / `E` 与游戏一致。
- **对局暂停菜单**：对局内点顶栏齿轮调用 Mod `open_pause_menu`，界面还原游戏暂停菜单（85% 黑遮罩、金色「已暂停」、继续/设置/百科大全/放弃/保存并退出/快速 SL 按钮及左下返回箭头，`Esc` 可退出或返回上一级）。「设置」叠开游戏风格设置弹窗；「放弃」弹出游戏确认弹窗（`abandon_run` + `confirm_modal`/`dismiss_modal`）；「百科大全」基于 `/data/{cards,relics,potions}` 提供分类图鉴与本地搜索；「快速 SL」/「保存并退出」复用现有 `quick_sl`、`save_and_quit` 流程。

### 本地游戏素材（可选，不提交）

```text
public/icons/        图标源 PNG（仅离线回退/生成清单用）
public/assets/       图标 WebP、原画离线回退等生成物
public/locales/      旧的本地化静态备份
```

联网运行 Mod 时不需要这些目录：图标与卡框由 Mod 从游戏 PCK 按需生成。只有需要离线回退时，才从自己合法的游戏副本提取/整理图标到 `public/icons/`，并运行 `python tools/sync_icons.py` 生成 `public/assets/icons/`。贴图通道解码问题见 [`纹理解码注意事项.md`](纹理解码注意事项.md)。

网页站点图标（`public/favicon.ico` 与 `public/apple-touch-icon.png`）同样属于本地生成素材、不提交仓库：直接运行 `server.mjs` 时会在请求 `/favicon.ico`、`/apple-touch-icon.png` 时从本机 `SlayTheSpire2.exe` 按需提取；若由外层网关直接托管 `public/`（例如 GSS），可先运行 `node tools/make_favicon.mjs` 把图标生成到 `public/`（同样按 `STS2_GAME_DIR`、`config.json` 的 `gameDir`、Steam 库顺序查找 exe，也可传入游戏目录）。

## 外网访问

默认只监听 `127.0.0.1`。需要外网访问时可用 `外网启动.ps1` 启动双栈监听并生成 `token.txt`，或放到带 HTTPS 与鉴权的反向代理后面。**不要把 Mod 的 8080 直接映射到公网。** `POST /api/mod/install` 会校验同源 `Origin`，拒绝跨站请求。

## 目录结构

```text
server.mjs                 静态托管 + /api 反代 + /api/mod/install
exe-icon.mjs               从 SlayTheSpire2.exe 提取图标与查找游戏路径（纯 Node，无第三方依赖）
public/                    经典界面与伪装界面源码
scripts/install-mod.ps1    下载/校验/安装 Mod
scripts/launch-game.ps1    通过 WMI 静默启动 Steam（隔离 Job Object，自动重启位于 Job 中的空闲 Steam）
config.example.json        网页端配置模板
tools/                     本机素材生成与数据辅助脚本
启动.cmd / 后台启动.ps1 / 停止.ps1 / 外网启动.ps1
纹理解码注意事项.md        贴图通道问题排查记录
```

## 常见问题

1. **提示「游戏接口没有在运行」**：确认游戏已带 Mod 启动，访问 <http://127.0.0.1:8080/health> 返回 `ready`；再看 `server.log` 里的实际端口。
2. **安装 Mod 提示找不到游戏**：在 `web/config.json` 填写 `gameDir` 或设置 `STS2_GAME_DIR`。
3. **安装提示游戏正在运行**：先关闭游戏（退出 `SlayTheSpire2.exe`）再点安装。
4. **没有 Release 资产**：默认自动回退源码构建，需要 .NET SDK 与 Python；也可以在 GitHub 发布带 `STS2Remote-<版本>.zip` 的 Release。
5. **图标模式缺图 / 原画卡框缺失**：确认游戏已带 Mod 启动且 `/resources/manifest` 可访问；Mod 正常时会自动通过 `/resources/asset` 按需提取。离线使用才需要准备本地素材目录。

许可证与声明见仓库根目录 [`../LICENSE`](../LICENSE) 与 [`../NOTICE`](../NOTICE)。