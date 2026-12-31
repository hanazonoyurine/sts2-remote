# STS2 Remote API

默认监听 `http://127.0.0.1:8080`。所有 JSON 响应使用统一信封：

```json
{ "ok": true, "request_id": "...", "data": {} }
```

```json
{
  "ok": false,
  "request_id": "...",
  "error": {
    "code": "invalid_target",
    "message": "...",
    "details": {},
    "retryable": false
  }
}
```

## 本地安全校验

- 仅监听 `127.0.0.1`（默认端口 8080）。
- `Host` 必须是 `127.0.0.1:<port>`、`localhost:<port>` 或 `[::1]:<port>`。
- 拒绝非空 `Origin` 请求头。
- `Sec-Fetch-Site` 只允许为空、`none` 或 `same-origin`。
- 本接口**没有**内置账号鉴权；跨设备访问请通过本地反向代理/网关（例如 `sts2-web/server.mjs`）增加令牌校验，不要直接把 8080 暴露到公网。

## 只读接口

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| GET | `/health` | 服务状态、Mod/游戏/API 版本、监听地址与 `capabilities`。`status=ready` 表示 API 可用。 |
| GET | `/state` | 完整状态包，顶层含 `screen`、`fade_in_seq`、`session`、`in_combat`、`turn`、`actions`、`combat`、`run`、`map`、`shop`、`selection`、`relic_selection`、`character_select`、`timeline`、`singleplayer_menu`、`saved_run`、`unlock`、`chest`、`event`、`crystal_sphere`、`rest`、`reward`、`bundles`、`capstone`、`pause_menu`、`modal`、`game_over`、`window` 等；多人字段当前为 `null`。`saved_run` 仅在主菜单存在可继续存档时为 `{ "character_id": "..." }`（来自主菜单缓存的读档结果，主菜单下 `run` 为 `null`），其余情况为 `null`。`fade_in_seq` 是单调递增的整数，每次游戏开始 `NTransition.FadeIn`（包括 `continue_run` / `quick_sl` 在 `LoadRun` 完成后开始淡入）时递增，供网页端在画面就绪时立即揭幕、不等待动作接口的稳定判定。 |
| GET | `/state?view=compact` | 紧凑状态视图，省略重型预览字段，适合轮询。战斗中 `combat` 含本地玩家牌堆 `draw` / `discard` / `exhaust` / `play`，每项为完整卡牌对象数组（字段同 `combat.hand[]` 的基础卡牌字段，不含手牌操作字段；`draw` 按原版牌堆界面顺序以稀有度优先排序，其余保持牌堆顺序）。`combat.hand[]` 每张牌带 `vs`：可确定伤害时可打出的目标牌返回逐敌人数组 `{enemy, per_hit, hits, damage, after_block, kills}`（`after_block` 为扣除该敌人格挡后的掉血，`kills` 表示单靠这张牌能否击杀），无伤害/不满足确定条件时为 `null`；同时带 `glow_gold` / `glow_red` 布尔字段，分别对应游戏 `CardModel.ShouldGlowGold` / `ShouldGlowRed` 手牌高亮条件（供网页端还原金色/红色提示）。战斗内触发手牌选牌（如「熵」的回合开始变化手牌）时，`combat.hand_selection` 非空，含 `kind="hand_card_select"`、`mode`、`prompt`、`min_select`、`max_select`、`selected_count`、`selected_indices`、`selectable_indices`、`can_confirm` 等；同时 `combat.hand[]` 每张牌带 `selected` / `selectable`，动作列表只暴露 `select_hand_card` 与可用时的 `confirm_selection`，`action_readiness.reason="hand_selection"`。`combat.player` 对愚者（FOOL）额外输出 `arrows`（每支箭 `{status:"retrieved"|"away", available}`，分别对应游戏 `PlayerCombatState.Arrows[].Status` 与 `IsAvailable`）和 `melody`（`{wah_played, cho_played, ki_played}`，由游戏 `MelodyCmd.HasMelody` 读取本回合已获得的旋律）；非愚者角色 `arrows` 为空数组、`melody` 均为 `false`，供网页端顶部战斗状态栏渲染弓、箭矢槽与旋律图标。 |
| GET | `/snapshot` | 同一调用返回 `{ state, actions }`；`state` 为紧凑视图，`actions` 为当前动作描述符数组（不另发 `/actions` 也可立即收到状态与可用动作）。 |
| GET | `/actions` | 当前屏幕的动作清单：`{ screen, actions, descriptors, available }`；`actions` 与 `descriptors` 相同，`available` 为动作名数组。 |
| GET | `/game/status` | 供本地网关查询：在 `/health` 基础上附加 `running=true`、`api_ready=true`、`status="running"`。 |
| GET | `/save?path=<json.path>` | 读取当前 `current_run.save` 的指定路径；`path` 可重复。支持 `user://` 路径转换。 |
| GET | `/events/stream` | SSE 事件流，见下文。 |

地图对象 `map` 除 `nodes`/`available_nodes`/坐标外，还包含 `traveled_color`、`untraveled_color`、`bg_color`（当前幕 `ActModel` 的地图配色）与 `visited_path`（已走节点坐标序列），供网页端按游戏原版 `map_dot` 点阵绘制连线并区分已走/未走路径；`is_traveling` 对应 `NMapScreen.IsTraveling`，点击节点开始前往下一层后为 `true`，进入新房间完成前保持 `true`。

`run.relics[]` 每项包含 `index`、`relic_id`、`name`、`description`、`stack`、`is_melted`、`is_used_up` 与 `status`（`normal` / `active` / `disabled`）；`status=disabled` 对应原版 `RelicStatus.Disabled`（失效遗物，如已消费过的巨口储蓄罐、已用完的带翼靴等），`is_used_up` 对应原版 `RelicModel.IsUsedUp`，网页端据此显示原版灰度压暗视觉与「这件遗物已经用完。」提示。

动作描述符字段：`name`、`requires_target`、`requires_index`、`requires_coordinates`、`requires_tool`。调用 `POST /action` 前应读取 `/actions` 或 `/snapshot` 的 `actions`，只执行当前屏幕声明为可用的动作。

## 动作接口

```http
POST /action
Content-Type: application/json
```

请求体（snake_case；除 `action` 外按动作需要填写）：

| 字段 | 类型 | 说明 |
| --- | --- | --- |
| `action` | string | 动作名（必填） |
| `client_request_id` | string | 可选幂等键；同键同动作会重放缓存结果（最近 32 条），同键不同动作返回 `409 idempotency_conflict` |
| `option_index` | int | 选项下标（事件选项、奖励、商店条目、选牌等） |
| `target_index` | int | 目标下标（战斗目标、休息选项目标等） |
| `card_index` | int | 手牌下标（`play_card`） |
| `card_cid` | int | 卡牌运行时 ID（部分预览/选择操作） |
| `tool` | string | 水晶球工具名（配合 `crystal_set_tool`） |
| `mode` | string | 单人模式选择（`choose_singleplayer_mode`） |
| `x` / `y` | int | 坐标参数（保留字段） |
| `wait_settled` | bool | 可选，默认 `true`；`continue_run` / `quick_sl` / `choose_map_node` 传 `false` 时不等待后续转场、发牌和战斗稳定判定（`continue_run` 与 `choose_map_node` 点击后返回 `pending`，`quick_sl` 完成读档后直接返回），由调用方自行等待状态就绪。 |

成功响应 `data` 包含 `action`、`status`（`completed` 或 `pending`）、`stable`、`message`、`client_request_id` 与执行后的最新 `state`。

常见错误码：`invalid_request`（400）、`invalid_action` / `invalid_target` / `invalid_index` / `not_available`（409 等）、`busy`（409，`retryable=true`，同一时间仅允许一个动作）。

### 动作清单

按屏幕/流程分组，实际可用性以 `/actions` 返回为准：

- 全局/窗口：`hide_game_window`、`show_game_window`、`toggle_game_window`、`save_and_quit`、`quick_sl`
- 暂停菜单：`open_pause_menu`、`close_pause_menu`、`abandon_run`、`save_and_quit`、`quick_sl`（在暂停菜单根页时可用）
- 弹窗：`confirm_modal`、`dismiss_modal`
- 主菜单：`continue_run`、`abandon_run`、`open_singleplayer_menu`、`choose_singleplayer_mode`、`open_character_select`、`close_main_menu_submenu`、`switch_profile`
- 开局/角色选择：`select_character`、`embark`、`unready`、`increase_ascension`、`decrease_ascension`
- 时间线/解锁/奖励包：`open_timeline`、`choose_timeline_epoch`、`confirm_timeline_overlay`、`confirm_unlock`、`choose_bundle`、`confirm_bundle`、`choose_capstone_option`
- 水晶球：`crystal_set_tool`、`crystal_clear_cell`
- 地图：`choose_map_node`
- 战斗：`play_card`、`use_potion`、`discard_potion`、`undo_end_turn`、`end_turn`；战斗内手牌选牌时改为 `select_hand_card`（`option_index` 为 `combat.hand[].index`，可切换选中/取消选中）与 `confirm_selection`（确认选牌）
- 商店：`open_shop_inventory`、`close_shop_inventory`、`buy_card`、`buy_relic`、`buy_potion`、`buy_blitz_entry`、`remove_card_at_shop`
- 事件/休息/宝箱/前进：`choose_event_option`、`choose_rest_option`、`open_chest`、`choose_treasure_relic`、`proceed`
- 奖励：`claim_reward`、`resolve_rewards`、`skip_rewards`、`collect_rewards_and_proceed`、`choose_reward_card`、`choose_reward_alternative`、`skip_reward_cards`
- 选牌/遗物/查看：`select_deck_card`、`select_hand_card`、`confirm_selection`、`skip_selection`、`cancel_selection`、`choose_relic_option`、`close_cards_view`、`cancel_preview`
- 结局：`continue_game_over`、`dismiss_game_over_wait`、`return_to_main_menu`

说明：

- `end_turn` 在确认结束回合操作已被游戏接收（本地玩家动作已禁用/本地已准备结束/回合已切换）后立即返回 `pending`（`message="Turn ending."`），不等待整段敌方行动和下一回合发牌稳定；调用方应轮询 `/state` 的 `turn` 与 `combat.action_readiness`，并可在等待期间继续刷新敌方血量、格挡、意图等状态。
- `quick_sl` 仅在单人进行中的对局可用：等待自动存档落盘后原地重载，不回到主菜单；与暂停菜单末尾的「快速 SL」按钮共用同一套流程。
- `save_and_quit` 仅单人进行中的对局可用：停止音乐并返回主菜单；在暂停菜单打开时同样可用。
- `open_pause_menu` 在单人进行中的对局内可用：打开游戏原版暂停菜单，`screen` 变为 `PAUSE_MENU`；`close_pause_menu` 关闭暂停菜单返回原界面。`state.pause_menu` 结构为 `{ open, title, page, page_type, is_root, can_resume, can_settings, can_compendium, can_give_up, can_save_and_quit, can_quick_sl, can_back, buttons }`，`buttons[]` 每项含 `{ id, node_name, label, enabled, danger }`，`id` 为 `resume` / `settings` / `compendium` / `give_up` / `save_and_quit` / `quick_sl`；多人客户端的 `disconnect` 按钮被排除。
- 暂停菜单根页可执行 `abandon_run`（打开 `NAbandonRunConfirmPopup`，用 `confirm_modal` / `dismiss_modal` 处理）、`save_and_quit`、`quick_sl`；确认弹窗叠加时 `screen=MODAL`、`pause_menu.open=true`，`state.modal` 含 `title`、`body`、`confirm_label`、`dismiss_label`、`can_confirm`、`can_dismiss`。
- 隐藏窗口动作仅 Windows 生效；`state.window` 返回 `{ visible, hidden, hotkey, audio_muted }`，全局快捷键默认 `Ctrl+Alt+H`。只隐藏窗口，不会隐藏任务管理器中的进程。

## 事件流 `/events/stream`

- 标准 Server-Sent Events（`text/event-stream`），15 秒心跳 `: heartbeat`。
- 支持 `Last-Event-ID` 请求头或 `?since=<id>` 回放最近 128 条事件，随后发送 `stream_ready`。
- 事件类型：`session_started`（含 `run_id`、`screen`、`session_phase`）、`stream_ready`、`screen_changed`、`combat_started`、`combat_ended`、`combat_turn_changed`、`player_action_window_opened`、`player_action_window_closed`、`route_decision_required`、`reward_decision_required`、`event_state_changed`、`actions_changed`、`state_changed`。
- 当前无订阅者时不轮询游戏状态。

## 数据接口

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| GET | `/data` | 返回 `{ collections: [...] }`。 |
| GET | `/data/{collection}` | 导出静态/运行时元数据；返回 `ETag`，支持 `If-None-Match` → `304`。响应带 `Cache-Control: private, max-age=300`。 |

可用集合：

`cards`、`relics`、`monsters`、`potions`、`events`、`powers`、`characters`、`localization`、`ancient-dialogues`、`relic-values`、`potion-values`、`hover-tips`、`assets`。

- `cards` 含本地化描述、`description_raw`、动态变量、关键词/标签与升级前后预览（已满级为 `null`）。
- `localization` 导出 `{ language, tables }`（覆盖游戏内 46 张本地化表）；`ancient-dialogues` 从 `ancients` 表按台词 key 汇总。两者随当前语言实时导出，不永久缓存。
- `relic-values` 含遗物描述变量规则（含 9 个遗物的 `dynamic_vars`）；`potion-values` 含药水数值。
- `hover-tips` 返回 `{ models, dynamic_models, dynamic_rules }`，来自内嵌的 `mod/Data/hover-tips.json`。
- `assets` 返回内嵌的 `mod/Data/assets.json` 图标清单（只含逻辑 key 与静态路径，不含图片二进制），并附加 `resource_files`：把每个逻辑图标 key 映射到 `/resources/asset?key=icons%2F<name>`，供网页端优先走 Mod 按需提取。

## 资源接口

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| GET | `/resources/manifest` | 从 `SlayTheSpire2.pck` 生成/读取贴图清单：`format`、`version`、`generated_at`、`count`、`asset_url`、`entries`。条目分两类：源贴图（key 为源路径去扩展名，value 含 `width`/`height`/`size`）与派生素材（`icons/<name>` 1015 个图标（含 7 套原版鼠标光标）、`card-native/<name>` 71 个原画卡框/横幅/边框/名牌，由内嵌 `resource-recipes.json` 从 PCK 源图/图集裁剪、缩放、着色、合成，响应附带 `transform`）。 |
| GET | `/resources/asset?key=<key>` | 按 key 返回 `image/webp`；带 `X-Sts2-Cache: miss|hit` 与长期 `Cache-Control`。首次请求按需提取/转码（派生 key 按配方即时生成）并缓存。 |
| GET | `/resources/spine/manifest` | 从 PCK 解析全部 Spine 骨架（170 套）并返回 `format`、`version`、`generated_at`、`count`、`bundle_url`（`/resources/spine/bundle?key={key}`）、`asset_url`（`/resources/asset?key={key}`）与 `entries`。key 为源 `.skel` 路径去扩展名（如 `animations/character_select/ironclad/characterselect_ironclad`）；每个条目含 `skel_path`、`atlas_path`、`skel_size` 和 `textures` 数组（`page` 为 atlas 原始页面名，`key` 为 `/resources/asset` 可用的贴图 key，另含 `width`/`height`/`size`）。 |
| GET | `/resources/spine/bundle?key=<key>` | 返回指定骨架的完整提取包：`atlas` 原始 atlas 文本、`bin`（base64 编码的原始 Spine 4.2 二进制骨架）、`bin_encoding: "base64"`、`skel_path`、`atlas_path`、`skel_size`、`textures`（与 manifest 条目一致）。贴图页仍按 `textures[].key` 请求 `/resources/asset` 获取解码后的 WebP；`atlas` 中的页面文件名与 `textures[].page` 一一对应。骨架与图集索引在内存中按 PCK 构建，无需落盘缓存。 |

缓存位置：清单 `user://sts2-remote-cache/resources-manifest.json`，贴图
`user://sts2-remote-cache/resources/<manifest-version>/<key>.webp`。缓存版本由清单格式版本、
内嵌配方表哈希、PCK 大小与修改时间组成；升级游戏、修改配方或清空缓存后会自动重建。

## 游戏启停接口

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| GET | `/game/status` | 见只读接口。 |
| POST | `/game/launch` | Mod 已运行时返回 `already_running`；启动游戏由本地网关/启动脚本负责。 |
| POST | `/game/close` | 通过 Godot `SceneTree.Quit()` 正常关闭游戏。 |

## 与本地网关配合

配套网页端通过 Node 网关（`sts2-web/server.mjs`，默认 8787）访问本 Mod：

- 网关负责令牌/cookie 鉴权，并将浏览器请求转发到 `http://127.0.0.1:8080`。
- 网关在 Mod 未运行时自行响应 `/api/game/status` 与 `/api/game/launch`（通过 Steam 启动），
  游戏运行时把 `/api/game/close` 转发给 Mod，并透传 `Cache-Control` 与 `X-Sts2-Cache`。
- 远程访问时不要把 8080 直接映射到公网；只暴露带鉴权的网关，并自行评估账号与网络安全。