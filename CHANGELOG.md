# Changelog

本项目遵循语义化版本号；API 版本在 `GET /health` 的 `api_version` 中单独表示。

## [Unreleased]

### 新增

- 顶栏数字描边按游戏原版视觉粗细调细：`-webkit-text-stroke` 由 3px 调整为 2.4px（外沿约 1.2px CSS），血量、金币、楼层保持一致。头像右下角进阶数字同步对齐游戏运行时配置：普通单人描边改用 `NTopBar.ApplyAscensionIconConfig` 的 `AscensionIconConfig.FontOutlineColor` `#593400`（覆盖场景默认 `#872918`），同时由 3px 收细为 2.4px；Blitz 闪电徽章描边色保持 `#054f22`、宽度也改为 2.4px；中文下按 `MegaLabel` 的 Noto Sans Mono CJK SC 0.95 缩放将字号由 10px 调为 9.5px；进阶数字在火焰徽章内再左移 0.5px、上移 1px，使中心与游戏内相对火焰的位置一致。

- 顶栏数字字体与药水栏底框进一步对齐游戏：按游戏 `MegaLabel.RefreshFont` / `FontControlUtils` 的语言字体替换逻辑，中文（`zhs`）下血量、金币、楼层数字改用 `Noto Sans Mono CJK SC Regular`（对应 `FontVariation` 缩放 0.95，网页 15.2px、无额外字距、常规字重），英文等未替换语言保持 Kreon Bold + 1px 字距，并修正血量上限/分隔符被强制 Regular 的问题；药水栏底框按原版 `top_bar_char_backdrop` 还原 9px 切角、外框色 `#375664`、内描边 `#0c1317` 与底色 `#141f25`，继续用多边形绘制避免快速模式缩放接缝。

- 顶栏图标与文字布局对齐游戏 `top_bar.tscn`：顶栏左右内边距按 `LeftAlignedStuff` / `RightAlignedStuff` 改为左 4、右 8px；生命图标框缩为 26.5×20.4px、标签最小宽 40px，金币项按 `TopBarGold` 结构增加 15px 占位（Spacer）并改 2px 间距、图标框 27×22.5px、标签最小宽 40px，药水容器最小宽 70px；楼层与 Boss 合入同一个 `RoomIcons` 组（组间距 3px，楼层与 Boss 间不再套顶栏项 12px 间距），还原房间图标左右边距 2.5/1.5px、楼层图标 -0.8px 负边距与 -0.75px 上移、Boss 上移 1px 与右侧 2px 边距、角色头像上移 1px；生命、金币、楼层数字改用原版 Kreon Bold 字体并加 1px 字距。

- 还原进阶 10 第三幕双 Boss 的顶栏显示：Mod 的 `run` 状态新增 `second_boss_id`（本幕第二 Boss 遭遇战 ID）与 `boss_ids`（本幕 Boss 顺序列表）；网页端按游戏 `NTopBarBossIcon` 实现：双 Boss 时主头像显示第一 Boss，第二 Boss 按原版 `second_boss_icon.tscn` 叠加并位于主头像下层（主图标 `Icon` 在容器中被纵向拉高为 44×84、纹理居中占 44×44，第二头像在其内部 `Position=(30,22)`，因此相对主头像框向右 30、向下 2 游戏像素，网页按 0.5 倍为 +15,+1），按原版 `boss_map_point_placeholder` 着色器把第二头像染成当前幕已走/未走地图颜色的半透明灰度剪影；悬停或点按显示 `DOUBLE_BOSS` 组合提示（如「实验体 & 永世沙漏」及「在这个阶段的终点，将会和……战斗。」）。到达第一 Boss 节点后改为只显示第二 Boss 的完整彩色头像与单 Boss 提示；Boss 房间内顶栏图标隐藏，第二 Boss 房的房间图标改用第二 Boss 头像，地图上的两个 Boss 节点也分别显示对应 Boss 图标。

- 还原顶栏各图标的游戏内提示框：角色头像按 `AscensionHelper.GetPortraitHoverTip` 显示「游戏模式」行、进阶标题与 1~N 级进阶名列表（恐惧模式改列规则，每日/自定义追加成就锁定提示，极速模式按原版映射进阶名），头像右下角进阶徽章不再单独弹「进阶 10」；生命、金币、楼层、药水空槽分别使用 `static_hover_tips` 的 `HIT_POINTS`、`MONEY_POUCH`、`FLOOR`、`POTION_SLOT` 原文；移除药水栏整体多余的「药水」提示；当前房间图标按 `NTopBarRoomIcon` 按地图节点类型显示 `ROOM_*` 提示，`?` 节点进入后按实际房间显示 `ROOM_UNKNOWN_*`（未知-精英/敌人/财宝/商人/事件）；地图、牌组、设置按钮改用 `MAP`、`DECK`、`SETTINGS` 的标题与说明（地图/牌组不显示快捷键后缀）。

- 顶栏提示框布局对齐游戏 `NHoverTipSet` / `hover_tip.tscn`：按 0.5 倍还原原版 `hover_tip` 九宫格底板（文字容器边距 22/16/45/28→11/8/22.5/14px）、固定 360→180px 宽度、标题与描述 22→11px 字号、原版金色标题/米白描述与阴影、紧贴标题下方无额外间距、多个后续提示竖排间距 5→2.5px；定位按各顶栏控件 `OnFocus` 规则，角色头像对齐可见底框左缘、其余左侧图标/房间/楼层/Boss/药水左对齐，地图/牌组/设置按钮右对齐，头像/Boss/其余控件分别距顶栏顶 46/48/50px（移动端底栏改为贴目标上方并避免越界）。

### 修复

- 顶栏牌组按钮右下角的卡牌数量上移 5px（`bottom: 0` → `5px`），按游戏截图与牌组图标相对位置对齐，数字中心落在图标中心下方约 9px，不再贴到顶栏底边；描边由 3px 调细为 1.8px，与游戏截图中的描边粗细一致。

- 修复战斗界面部分能力描述与实际数值不符的问题（如 Boss 仪式兽的「横冲直撞」层数为 160 时描述仍写死 150）：Mod 实时状态的能力 `description` 此前取 `PowerModel.Description` 静态通用文案，现改为与游戏内 `PowerModel.HoverTips` 一致，使用 `smartDescription` 并填入实时 `Amount`、`OwnerName` 等变量；网页端同时兼容旧版 Mod，识别出仍是静态通用文案且存在 `smartDescription` 时按实时状态还原智能描述。这样「横冲直撞」会正确显示「仪式兽的生命值第一次下降到 160 或更低时，将其击晕并使其失去所有力量」，力量、瞄准、歌之道等能力也显示各自的实际数值。

- 修复快速模式（Blitz）窄屏顶栏整体等比缩放时药水栏底框出现网格接缝的问题：药水栏底框此前用 `border-image` 九宫格切片绘制，父级 `#topInner` 的 `transform: scale()` 会让切片边界露出横竖细线；现改为双层 `clip-path` 切角多边形（外层边线 + 内层深色面板）绘制，桌面顶栏与移动端底栏在任意缩放下都无接缝。

- 修复网页端设置弹窗按钮悬停放大时出现「分割线」的问题：按钮底图此前用 `border-image` 九宫格切片绘制，悬停 `scale(1.04)` 时切片边界接缝会显露为横/竖细线；现与暂停菜单按钮一致改为整图 `background: ... center / 100% 100% no-repeat` 绘制，保留悬停放大、提亮与文字变金效果，不再出现接缝。

- 修复地图滚动条滑块滚到底部时被轨道下端的小三角（`gscroll-track::after` 端帽贴图）遮住的问题：给 `.gscroll-handle` 增加 `z-index: 2`，确保滑块始终绘制在轨道端帽上方。

- 修复移动端地图起点先古之民图标特别小的问题：先古图标在网格单元格的 flex 布局中会被允许收缩（`flex-shrink: 1`），内联的 102×83 尺寸被压到约 30×83，实际图案缩成很小一块；现设置 `flex: 0 0 auto`，桌面和移动端都按原图 50% 的正常尺寸显示。

- 修复愚者（FOOL）战斗顶栏只显示弓、箭矢图标和旋律图标不显示的问题：Mod 的 `combat.player` 新增 `arrows`（每支箭的 `status` / `available`）与 `melody`（`wah_played` / `cho_played` / `ki_played`）字段，分别读取游戏 `PlayerCombatState.Arrows` 的 `ArrowSlot.Status` / `IsAvailable` 与 `MelodyCmd.HasMelody`；网页端既有箭矢/旋律 UI 拿到数据后恢复显示箭矢槽和已获得旋律。文本模式按设计仍不显示图标。

- 改善点击地图可选节点后没有任何反馈、要等新房间完全加载才变化的问题：网页端点击节点后立即定住并放大该节点、播放扩散光环并压暗其他可选节点（不显示文字提示和转圈），同时启动与快速读档一致的角色专用渐黑过场；不再等待 `choose_map_node` 稳定返回，而是并行轮询 `/state`，新房间（战斗等）一就绪就在黑幕下先渲染再淡入，战斗仍等第一张手牌出现后揭幕。Mod 的 `choose_map_node` 支持 `wait_settled:false`（点击后立即返回 `pending`，不再占住动作队列等房间稳定），`map.is_traveling` 改为读取游戏真实的 `NMapScreen.IsTraveling`。

- 宝箱房拿走遗物后不再显示「里面有什么？」标题和内容面板，只保留前进/跳过按钮（原画与非原画模式一致）。

- 修复宝箱房未打开宝箱时就提前显示标题「里面有什么？」和遗物的问题：`NTreasureRoom` 的 `CurrentRelics` 在进入房间时就已生成，网页端此前直接按 `relic_options` 渲染；现未打开（`is_opened=false`）时只显示「打开宝箱」选项，打开后才显示标题和遗物选项（未打开时也不渲染前进/跳过按钮）。

- 修复休息处选择选项后无法推进的问题：`choose_rest_option` 之前直接调用 `RestSiteSynchronizer.ChooseLocalOption`，绕过了游戏 `NRestSiteButton.SelectOption` 在成功后调用的 `NRestSiteRoom.AfterSelectingOption`，导致选项按钮未隐藏、休息特效不播放、继续按钮一直处于禁用状态且没有 `proceed` 动作；现改为通过休息选项按钮自身的 `ForceClick()` 走游戏原生流程。实测选择「休息」后动作 80ms 返回，约 1.7 秒后 `proceed` 动作出现，点击后正常进入地图。

- 修复奖励「搜刮！」界面领取奖励需要等待约 6 秒的问题：领取奖励后按钮从界面移除、后面的奖励索引整体前移，Mod 仍用原 `option_index` 检查新列表同位置的按钮，把下一项可领奖励误判为“尚未生效”并空等到 6 秒超时；现改为按原按钮对象是否已从奖励列表中移除或禁用判断，实测 `claim_reward` 返回时间从 6150ms 降到 83ms / 26ms，可连续快速领取。

- 修复网页端战斗出牌排队失效、打出一张牌后必须等动画结束才能继续点牌的问题：上一张牌动画播放期间 `combat.action_readiness.can_play_card` 会因 `game_action_running` 变成 `false`，此前渲染逻辑据此把剩余手牌全部禁用并移除点击入口；现仅在 `game_action_running` 且战斗仍允许排队（未暂停/未选牌/未结束回合/未禁用操作）时继续允许可打出的手牌入队，同时保留其他状态的禁用逻辑。

### 变更

- 移除网页端「文字模式」，界面模式精简为「图标（默认）/ 原画」两档：删除顶栏、工具栏、敌人意图/格挡、战斗状态栏、能力 chip、主菜单存档、Blitz 商店等处的文字/图标双分支和旧 `sts2.showIcons` 兼容；已保存的 `text` 模式自动迁移为 `icons`，原画模式保持不变。文字模式专属 CSS（`.hud .mini`、`.enemy-block-text`、`.intent-ico-txt`、`.tool:not(.icononly)` 等）与设置三列模式按钮改为两列一并清理；README 同步更新默认模式说明。

### 新增

- 非原画模式（文字/图标）统一改用普通界面元素：所有界面横幅（`gameBannerHtml`，如宝箱「里面有什么？」、奖励选牌「选择一张牌」、遗物选择、卡包选择、选牌提示、解锁、结算等）不再加载原版横幅贴图，改为普通 `<h3>` 标题；所有前进/跳过/继续箭头按钮（`gameProceedButtonHtml`，奖励、事件、休息、宝箱、水晶球、商店）改为单独的普通选项面板；所有返回/取消与确认箭头按钮（`gameBackButtonHtml`/`gameConfirmButtonHtml`，选牌、手牌选牌、卡包确认、升级预览、药水选目标、角色选择、时间线、货架关闭、主菜单子页等）改为普通文字按钮（确认用主按钮）。原画模式保持原版横幅与箭头不变；移动端原有奖励/休息普通选项与暂停菜单保持不变。

- 网页端战斗手牌还原游戏 `NCardHighlight` 高亮提示：普通可打出的手牌对应青色，满足特殊条件的牌对应金色（`CardModel.ShouldGlowGold`），受限或警告牌对应红色（`CardModel.ShouldGlowRed`，红色优先于金色）；红色高亮在牌不可打出时仍会显示。非原画模式（文字/图标）不画边框和光效，直接把颜色显示在卡牌名称上（红色提示牌为禁用态时略提高牌面透明度以便看清）；原画模式保留 0.5 秒渐显与呼吸流光描边（`prefers-reduced-motion` 下关闭呼吸）。Mod `combat.hand[]` 新增 `glow_gold`、`glow_red` 字段；网页端高亮画在手牌外层，不遮挡牌面、不影响禁用/选中样式。

- 移动端奖励主界面把「跳过/前进」统一改为普通选项：在奖励选项面板下方单独用一个面板边框显示与其他选项一致的「跳过」按钮（剩余奖励时触发 `skip_rewards`，无该动作时回退 `resolve_rewards`）或「前进」按钮（全部领完后触发 `collect_rewards_and_proceed`），与奖励选项分成两个边框，不再显示右下角 `NProceedButton` 箭头；桌面端表现保持不变。

- 移动端休息处的「继续前进」也改为普通选项：可继续时在选项面板下方单独用一个面板边框显示普通选项样式的「继续前进」按钮（触发 `proceed`），不再显示右下角前进箭头；可继续时同时不再显示「我该做什么呢？」标题（桌面端也只保留前进按钮），桌面端按钮样式保持原样。

- 网页端补齐站点图标，使用与游戏 `SlayTheSpire2.exe` 相同的像素图标：从 exe 的 `RT_GROUP_ICON` 提取 `16/32/48/64/128/256` 多尺寸 `favicon.ico` 与内嵌 `256×256` PNG `apple-touch-icon.png`，`index.html` 增加 `<link rel="icon">` 与 `<link rel="apple-touch-icon">`；`web/exe-icon.mjs` 纯 Node 解析 PE 资源并按 `STS2_GAME_DIR`、`config.json` 的 `gameDir`、Steam 库顺序定位 exe，`server.mjs` 提供 `/favicon.ico`、`/apple-touch-icon.png` 按需提取路由，`web/tools/make_favicon.mjs` 可为静态托管生成到 `public/`（产物被 `.gitignore` 排除，不随仓库分发游戏素材）。同时消除浏览器请求 `/favicon.ico` 的 404。

- 桌面端网页还原游戏原版鼠标指针：从 `ui_atlas` 接入 `cursor_default`（44×58，热点 14,5）、`cursor_tilted`（按下任意鼠标键时切换）与 `cursor_inspect`（63×62，热点 12,12）三套光标；去掉网页原有的手型/准星/禁用光标，按钮统一使用游戏箭头，遗物栏、遗物弹窗图标、百科大全条目使用查看光标；仅对 `(hover: hover) and (pointer: fine)` 的鼠标设备生效，输入框保留文本光标，移动端触摸无影响。Mod 资源配方与图标清单同步新增 `icons/cursors/*`（共 7 套光标贴图，含地图绘制用 quill/eraser）。

- 网页端快速读档/继续当前局改为还原游戏角色专用纹理过场：按 `state.run.character_id`（主菜单取 `/state` 新增的 `saved_run.character_id`）映射 `ironclad` / `silent` / `necrobinder` 过渡贴图，用 WebGL 还原 `texture_transition` 的 0.8 秒线性渐黑，竖屏与宽屏按等比铺满居中裁切避免过渡图变形；渐黑结束后切回纯黑 CSS 遮罩，淡出仍按 `FadeIn` 的 0.8 秒 Cubic Ease In；角色/贴图/WebGL 不可用时自动回退原纯黑淡入淡出。渲染时预加载当前角色过渡图，Mod `quick_sl` 也改为传 `CharacterSelectTransitionPath` 的角色专用过渡（与主菜单 Continue 一致）。
- Mod `/state` 新增 `saved_run` 字段（主菜单下为 `{ "character_id": ... }`，从主菜单缓存的存档读取结果得到），供网页端在继续当前局时选用角色过渡图；无存档或旧 Mod 未提供时为 `null`。
- Mod 新增暂停菜单动作 `open_pause_menu`、`close_pause_menu`，`/state` 新增 `pause_menu` 字段（`open`、`title`、`page`、`page_type`、`is_root`、各按钮 `can_*` 可用性与 `buttons` 列表）；暂停菜单打开时 `screen=PAUSE_MENU`，确认弹窗叠加时 `screen=MODAL` 且 `pause_menu.open=true`，并支持在暂停菜单内执行 `abandon_run`、`save_and_quit`、`quick_sl`。
- 网页端还原游戏暂停菜单：对局内顶栏齿轮改为调用 `open_pause_menu`，显示 85% 黑遮罩、金色「已暂停」标题、`reward_item_button` 按钮（继续/设置/百科大全/放弃/保存并退出/快速 SL，放弃按钮偏红）与左下角返回箭头；暂停期间底层保留暂停前的游戏界面，顶栏/遗物栏/底栏按原版 `TopBar.AnimHide`、`RelicInventory.AnimHide` 的 0.25 秒收出动画滑出（移动端底栏对应向下滑出），关闭暂停菜单时滑回。
- 暂停菜单「设置」叠开现有游戏风格设置弹窗；「放弃」显示游戏 `popup_vertical` 风格的确认弹窗（读取 `modal` 的标题、正文与按钮文本）；「百科大全」基于 `/data/cards`、`/data/relics`、`/data/potions` 提供网页版分类图鉴与实时搜索。
- 修复确认弹窗按钮标签显示为节点名（`YesButton`/`NoButton`）的问题：`BuildModalPayload` 增加 `title`、`body`，按钮标签回退读取子 `Label` 文本。
- 网页端把游戏返回键（`NBackButton`）与确认键（`NConfirmButton`）抽成通用组件，使用游戏原版底图、描边与图标贴图：悬停放大 1.05 并淡入 `#F0B400` 金边，移出 0.5 秒回缩，按下压暗到 75%（返回键缩回 1.0、确认键缩至 0.95）；暂停菜单与百科大全、单人模式菜单、角色选择、卡牌/卡包选择、升级预览弹窗、商店货架、时间线等界面的返回/确认操作统一改用这两个组件。
- 返回/确认键补齐原版 `Shadow` 层与出现动画：按游戏场景在按钮内增加独立硬阴影层（同一底图染黑、`opacity .25098`，相对底图右下偏移 12 逻辑像素即 `8.02×--gbu`，无模糊，层级位于描边/底图之后，替换原先近似的模糊 `drop-shadow`）；`OnEnable` 出现时按原版 0.35 秒 `Ease Out + Back` 从屏幕外侧滑入（返回键自左侧 `-180` 逻辑像素、确认键自右侧 `+180` 逻辑像素），在界面切换、弹层打开或节点复用后重新触发，启动遮罩淡出时补播，并遵循 `prefers-reduced-motion`。
- 通用游戏贴图按钮抽成 `.game-btn` 基类（返回/确认/前进共用出现检测与拖出移回状态机），并按游戏 `NProceedButton` 新增右下角「前进/跳过/继续」组件 `gameProceedButtonHtml()`：使用原版 `proceed_button` / `proceed_button_outline` 贴图与硬阴影；出现时 0.5 秒 `Expo Out` 从右侧滑入且底图/文字由 Gray 恢复，默认描边 0.25↔0.75 呼吸，悬停/聚焦放大 1.05、提亮并拉满描边，按下缩至 0.95、压暗并停掉呼吸，支持按住拖出移回与 `prefers-reduced-motion`。奖励（全部跳过/前进）、事件、休息点、宝箱、水晶球、商人房间的前进/跳过按钮全部改用该组件；移动端带前进键的界面给贴底面板预留 148px 底部间距避免遮挡。
- 网页端新增通用弹层/遮罩栈（对齐游戏 `NOverlayStack` / `NModalContainer`）：地图/牌组弹层、日志、药水、存档切换、遗物详情、升级预览、暂停菜单与设置弹窗统一登记到同一栈中，按打开顺序动态分配层级（后开的永远在上层）；所有弹层共用单一 `#overlayBackstop` 遮罩，打开时 0.3 秒淡入到 85% 黑、全部关闭后 0.3 秒淡出；仅栈顶弹层可交互，下层弹层自动加 `inert` / `aria-hidden`，关闭栈顶后恢复；Esc 统一关闭当前最上层弹层（暂停菜单的百科子页与 `MODAL` 确认弹窗仍按原逻辑处理），不再手写固定优先级。同时抽出 `.game-dialog` 公共居中弹窗面板样式，去掉各弹层重复的遮罩、层级与面板底色定义。
- 网页端新增通用滚动容器与表单控件（对齐游戏 `NScrollableContainer` / `NScrollbar` / `NTickbox` / `NSearchBar` / `NGoldArrowButton`）：桌面端为设置、暂停确认、百科大全、主区域、地图、日志、药水/存档/遗物弹层与升级预览统一绘制原版深青轨道 + 琥珀滑块（可点击轨道跳转、拖动、随滚动同步，内容未溢出或宿主隐藏时自动隐藏），移动端与粗指针设备沿用原生触控滑动；「精简卡牌描述」改用原版 33×33 勾选框并还原悬停/按下缩放提亮动画；百科大全搜索框改用原版 X 清空键（始终显示、悬停放大、空白归一化与清空后聚焦输入框）；角色选择进阶左右箭头改用原版金色箭头按钮并还原悬停/按下/失焦回落动画。
- 网页端新增通用动画生命周期与屏幕横幅、卡牌布局容器（对齐游戏 `NCommonBanner` / `NCardPreviewContainer`）：同一元素的同名动画自动取消上一次并尊重 `prefers-reduced-motion`；奖励选牌、宝箱、遗物选择、卡包选择、解锁与结算界面统一使用原版 `reward_banner` 横幅及入场/换字/离场动画（换屏时重新播放入场，同屏换文案 0.25 秒淡入）；奖励选牌、卡包、选牌与牌堆查看的卡牌行改为按可用宽度自适应居中排列（桌面端优先原版间距 34px，放不下时收敛到最小 10px，移动端保持网格布局）。

### 修复

- 修复点击结束回合后游戏卡住、回合循环终止的问题：Mod 的异步动作处理在 `DispatchAsync` 之后使用了 `ConfigureAwait(false)`，导致动作返回时在 `ThreadPool` 上执行 `GameStateReader.BuildState(false)`，与游戏主线程并发调用非线程安全的 `LocManager.SmartFormat` 和卡牌预览，造成本地化格式化器状态损坏、敌人回合清手牌时抛出 `ArgumentOutOfRangeException` 并终止战斗回合循环；现保留 Godot 同步上下文，并通过 `GameThread.RunAsync` 强制在主线程构建动作返回的状态。
- 优化战斗结束回合的即时反馈与敌方行动期间的状态刷新：网页端点击「结束回合」后立即进入本地「敌方行动中」状态（按钮禁用并改为「敌方行动中…」、手牌区淡化并禁用点击、显示状态提示，移动端提示位于敌人区上方），该状态不占用全局 `busy`，敌方行动期间仍持续通过 SSE 和短轮询刷新 `/state`，可实时看到血量、格挡、意图等变化，直到 `state.turn` 变化进入新回合或离开战斗后自动恢复；Mod `end_turn` 在确认结束回合操作已被游戏接收（玩家动作已禁用/本地已准备结束/回合已切换）后即返回 `pending`（`Turn ending.`），不再等待 `RoundNumber` 变化和整段敌方动画及战斗稳定判定，避免长时间占用 `ActionService` 动作锁。
- 修复精简卡牌描述中染色标点仍然单独换行的问题：当句号位于染色范围（如「获得3层污染。」整句紫色）时，标点被 `<span class="rc-purple">` 包裹，原先的防拆行正则只识别紧跟图标的裸标点，导致「图标 + 数值」留在上一行而句号独占一行（手牌变窄时「防御」即触发）；现 `cardDescHtml` 把裸标点和染色 span 内的标点统一收进 `.ci-keep`，`rich-ico` 的 `.rich-keep` 也同步支持染色标点。
- 修复普通卡牌描述中单个标点独占一行的问题：卡牌文字里内嵌的能量/星标等 `rich-ico` 小图标后紧跟标点时，普通视图（`.card .text-in`）原先未做防拆行处理，图标排到行尾后句号会被挤到下一行；现统一在 `cardDescHtml` 把「连续内联资源图标 + 紧随标点」包进 `.rich-keep`（`white-space: nowrap`），精简/非精简与原画模式共用同一逻辑，并移除原画模式重复的 `.nc-keep` 包裹。
- 精简卡牌描述支持「污染」：接入原版 `tainted_power` 能力图标，「获得/给予 N 层污染」显示为污染图标 + 数值，重复次数显示为 `N×M`，异常追加文本的紫色染色保留；普通说明文本（如「拥有污染2」）保持原文。
- 修复战斗中抽牌堆/弃牌堆/消耗堆显示为空：Mod `/state` 的 `combat` 新增 `draw`、`discard`、`exhaust`（以及 `play`）完整卡牌对象数组，直接读取本地玩家 `PlayerCombatState` 对应 `CardPile.Cards`（抽牌堆按原版牌堆界面顺序以稀有度优先排序），此前这些字段从未实现、网页端计数恒为 0；网页端 `pileCardData` 优先直接消费完整卡牌对象，保留升级、X 费、原画与精简描述等字段，牌堆按钮计数与弹层恢复正常显示。
- 精简卡牌描述的重复效果统一改为图标 + `X×Y`：`造成6点伤害3次` → 攻击意图图标 + `6×3`，`获得5点格挡两次` → 格挡图标 + `5×2`，`获得8点瞄准X次` → 瞄准图标 + `8×X`，`随机给予敌人3层中毒3次` → 中毒图标 + `3×3`；中文次数 `两次/一次` 自动转成 `2/1`，重复的 `X次` 保留 `×X`，两处数值各自的红/绿染色不变；`攻击两次`、`额外命中一次`、`将其打出3次`、`激发充能球两次` 等动作或条件描述保持原文，单次效果仍为图标 + 数值。
- 修复暂停菜单选项按钮悬停出现方形底框和分割线的问题：全局 `button:hover` 会把 `.pause-btn` 背景改成 `#2b313d` 并改边框色，导致圆角贴图四周露出方形底框，现对 `.pause-btn` 的 hover/active/focus-visible 显式恢复透明背景和透明边框；同时暂停主选项按钮（固定 186×40，与 910×196 贴图同比例）改为整图 `background-size: 100% 100%` 绘制，避免 `border-image` 在 `scale(1.04)` 时切片边界出现接缝（分割线），百科页签与确认弹窗按钮不做缩放只保留提亮。
- 修复暂停菜单「放弃」按钮字体颜色与原版不一致：网页全局 `button.danger` 的红色文字覆盖了 `.pause-btn` 的米色文字，现为 `.pause-btn.danger` 显式恢复原版 `StsColors.cream`（悬停仍按原版变金色），红底仍由按钮贴图滤色保留。
- 还原暂停菜单打开/关闭时顶部 UI 的收出动画：原版 `NCapstoneSubmenuStack.AfterCapstoneOpened/Closed` 会调用 `TopBar.AnimHide/AnimShow` 与 `RelicInventory.AnimHide/AnimShow`，以 0.25 秒 `easeOutCubic` 滑出/滑回顶栏与遗物栏；网页端此前在暂停时直接 `hidden` 瞬间消失、恢复时瞬间出现，现改为保持布局并用 `transform` 过渡（桌面顶栏与遗物栏上滑，移动端顶栏上滑、底栏下滑），关闭暂停菜单后滑回，并遵循 `prefers-reduced-motion`。
- 适配战斗内的手牌选牌流程（如「熵」回合开始「变化手牌中的 1 张牌」）：该流程在游戏内是 `NPlayerHand` 进入 `SimpleSelect` / `UpgradeSelect` 模式，`screen` 仍为 `COMBAT`；Mod `/state` 新增 `combat.hand_selection`（`kind="hand_card_select"`、`mode`、`prompt`、`min_select`、`max_select`、`selected_count`、`selected_indices`、`selectable_indices`、`can_confirm` 等），每张手牌补充 `selected` / `selectable`，`action_readiness.reason` 标记为 `hand_selection`，动作列表改为暴露 `select_hand_card`（`option_index` 为手牌索引，可切换选中/取消选中）与 `confirm_selection`；网页端战斗界面手牌上方显示原版横幅提示，选牌时按单张手牌展示并高亮选中牌，底部显示确认键（满足数量后才启用），不再误显示「动画未结束」。已用实际「熵」触发流程验证选中/取消/确认与随机变化结果。
- 网页端返回/确认键还原游戏 `NBackButton` 的「按住拖出再移回」逻辑：按下后拖出按钮恢复未按下外观但保留按住标记，按住移回时屏蔽悬停放大/金边并重新进入按下视觉（返回键回 1.0、确认键到 0.95，压暗 75%、隐藏描边），在按钮内松开正常触发一次点击；在按钮外松开则清理状态，再移回按普通悬停处理；同时处理 `pointercancel`、窗口失焦、页面隐藏和鼠标按键状态兜底清理，加入 `.is-armed` / `.is-pressed` 状态样式。
- 所有确认按钮（原画选角出发、卡包确认、选牌确认、升级预览确定）也改为贴视口右下角，与返回按钮左右对称：固定 `right: -26.52px; bottom: 122px`、默认 `1px` 缩放、右侧约 1/5 裁切，缩放轴 `calc(100% - 15.52px) 18px` 对称；移除了原画选角对确认键的 1.5u 放大/单独坐标与移动端 0.92px 缩放。
- 所有返回按钮统一为暂停菜单返回键的样式与位置：`game-back` 固定贴视口左下角（`left: -26.52px; bottom: 122px`，默认 `1px` 缩放与 `15.52px 18px` 缩放轴，左侧约 1/5 被裁切），单人模式、角色选择（含原画全屏选角）、时间线、商店货架、卡包/选牌/升级预览及药水目标选择的返回键全部一致；移除了原画选角对返回键的 1.5u 放大/单独坐标以及移动端对返回键的 0.92px 缩放。
- 主菜单首页去掉重复的「单人模式」入口：隐藏直通选角的 `open_character_select` API 快捷动作（经典网页台与纯文本 Agent 视图同步处理），只保留进入标准/每日/极速/恐惧/自定模式子菜单的 `open_singleplayer_menu`；API 仍可继续直接调用 `open_character_select`。
- 非原画模式（图标/文字模式）下的角色选择界面不再铺满全屏：原版 1920×1080 全屏舞台布局与 `charsel-screen` 根样式现在只在原画模式且宽屏横屏时生效，图标/文字模式保持普通居中面板布局；原画模式选角界面及其角色 Spine 背景不变。
- 精简卡牌描述中「失去N点生命」改为「生命图标 + `-N`」（保留动态数值红/绿变色）；「回复N点生命」仍显示治疗图标 + 数值。
- 修复网页端鼠标按下倾斜态位置与旋转中心不对：原版光标画布是 64×64，图集裁出的 `default`/`tilted`/`inspect` 去掉了透明边（裁切偏移分别为 `10,3`、`3,5`、`1,2`），继续套用原版热点会让倾斜态相对默认态错位；现按裁切偏移换算 CSS 热点为默认 `4,2`、倾斜 `11,0`、查看 `11,10`，与游戏原版 64×64 画布的指针锚点完全一致。
- 补上失效遗物效果（如已花过钱的「巨口储蓄罐」）：Mod `/state` 的 `run.relics[]` 新增 `status` 与 `is_used_up`；网页端顶栏遗物栏对 `status=disabled` 的图标应用原版 `relic.gdshader` 灰度化并乘 `#808080` 压暗（弹窗图标同步），`is_used_up` 时悬停提示与遗物弹窗按原版 `gameplay_ui.RELIC_USED_UP` 在描述前显示红字「这件遗物已经用完。」，弹窗元信息补上「已失效」。

- 网页端 `[jitter]` 文字抖动还原原版 `RichTextJitter`：从固定 ±2px 圆形 CSS 关键帧改为逐字按原版参数采样 Perlin 8 层 fBm 噪声（gain 0.8，X/Y 种子分别为 `(index+1)*131`、`(index+1)*737`，时间 `elapsed*600` 对应默认 `frequency=0.01` 即 `t*6`），位移幅度按原版事件描述字号换算为 `3/26em`（随事件/卡牌/提示框实际字号缩放），由 `requestAnimationFrame` 写入 `transform: translate(...em)`；`prefers-reduced-motion` 下停用并清除位移，无抖动字符时自动停止循环，修复「废旧武器」等抖动幅度偏大、所有字沿同一关键帧摆动的问题。
- 网页端顶栏当前 Boss 图标还原原版 `NTopBarBossIcon` 双层结构：使用游戏原版 85×85 的 `run_history/<boss_id>_boss.png` 头像与 `_outline.png` 轮廓图，统一放进 22×22（原版 44×44 的 0.5 倍）`KeepAspectCentered` 框；轮廓层在头像下层，按原版 `modulate = Color(0, 0, 0, 0.176471)` 染黑并保持 17.65% 透明度，补齐 Boss 图标周围一圈淡黑描边/阴影；资源缺失时回退原裁剪版 `boss_*.png`。
- 地图连线还原游戏原版点阵：网页地图改用 `NMapScreen.CreatePath` 同款 `map_dot` 贴图沿节点连线等距盖点（按 50% 缩放，位置/角度/翻转确定性抖动），不再画规整 SVG 虚线，也移除了绿色可选路径高亮（只保留可选节点呼吸）；Mod `map` 新增 `traveled_color`、`untraveled_color`、`bg_color`、`visited_path`，已走路径在深色网页界面用同幕 `bg_color` 提亮区分，未走路径沿用 `untraveled_color`。
- 恢复选目标手牌的实际伤害预览：`/state` 与 `/state?view=compact` 的 `combat.hand[].vs` 重新返回逐敌人预览（`{enemy, per_hit, hits, damage, after_block, kills}`），数值由游戏 `UpdateDynamicVarPreview` 计算并计入力量、虚弱、目标易伤、格挡与击杀判断；网页端 `agentHandCardFor` 兼容 `index`/`combat_card_id` 与旧 `i`/`cid` 两种手牌键，选中需要目标的手牌后敌人血条右侧重新显示 `-实际掉血`。
- 修复网页端主菜单点击「继续游戏 / 继续当前局」绕过快速读档流程、不触发任何过场的问题：`act()` 收到 `continue_run` 时改走 `quickLoad()`，与设置里的「快速读档」和暂停菜单「快速 SL」一致，都会先按角色专用过渡图渐黑再淡出。
- 网页端启动遮罩与读档转场改为游戏风格的黑屏淡入淡出：启动遮罩改为纯黑无文案，揭幕时以 0.8 秒 `cubic-bezier(.32,0,.67,0)` 淡出（`theme-color` 与首屏底色同步改黑）；新增通用全屏黑幕 `#screenFade`，快速读档/继续当前局先 0.8 秒线性渐黑并禁止点击，黑幕下执行读档、等待新状态并完成画面与首屏图片加载，再按游戏 `FadeIn` 节奏 0.8 秒淡出，失败时自动淡出恢复界面。
- 修复启动遮罩关闭时顶栏「先古之民」图标先显示成小点、随后变成图标并闪烁的问题：`loadAncientIcon()` 返回可等待的 Promise，启动阶段在移除遮罩前等待先古头像信息与首屏可见图片（顶栏/遗物栏/底栏/主区）加载并 decode 完成（最多 1.6 秒），超时则跳过；先古头像信息请求期间快速模式顶栏节点不再渲染 `nodeIcon('Ancient')` 的兜底小点，避免小点闪现。
- 优化手机端刚打开页面时布局逐步加载导致的闪烁：新增内联底色的启动遮罩「正在加载…」，首次启动等本地化、静态数据、图标清单、卡牌/能力元数据与游戏状态全部就绪后一次性渲染并揭示页面；顶栏初始隐藏，避免空顶栏出现后消失、主区上下跳动、无本地化内容先渲染再替换以及图标晚到等中间态；弱网首开 500ms 内字体未就绪时整页切换系统字体兜底，避免字体晚到后重排闪烁；卡牌颜色改为复用卡牌元数据的 `/data/cards` 请求，不再重复拉取。
- 本地网页网关支持 gzip 压缩（静态 JS/CSS/HTML 与反代 JSON，长连接事件流不压缩），并为带 `?v=` 版本的 JS/CSS 设置一年 immutable 缓存、字体与图片缓存一天；首开传输量显著减少，后续打开更快。
- 修复手机端刚打开页面时所有图标先显示成白色块的问题：`BLANK_ICON` 占位图原本是不透明的纯白 1×1 GIF，改成真正的透明 GIF；同时把图标清单 `/data/assets` 提前与游戏状态、本地化并行请求，并把清单缓存到 `localStorage`，再次打开可直接用缓存清单渲染图标，不再等清单回来。
- 静态数据请求（`/data/*`）从 `no-store` 改为按 ETag 重验证（`cache: 'no-cache'`），本地网关反代透传 `If-None-Match` 与 `ETag`；重复打开页面命中 304 可省去重复下载本地化（约 660KB）、资源清单等数据。
- 修复 iOS Safari 移动端「精简卡牌描述」下宽卡牌文字被系统自动放大（Text Autosizing）的问题：全局设置 `-webkit-text-size-adjust: 100%` 与 `text-size-adjust: 100%`，关闭自动字号调整，手牌字号统一按 CSS 设定渲染。
- 修复游戏 `NBackButton.OnUnfocus` 的缩放目标 bug：原实现把悬停结束后的 scale 补间目标写成了 `_hoverScale`(1.05)，导致返回键首次悬停放大后不会缩回；Mod 通过 Harmony transpiler 将该处字段加载改为 `_downScale`(1.0)，保留原 0.5s Expo Out 回缩与描边淡出。同一补丁追加 `OnUnfocus` postfix 与 `OnFocus` prefix：鼠标按住返回键拖出区域时恢复白色横幅和正常缩放但保留 `_isPressed`，按住状态下移回按钮会跳过悬停态并重新播放按下视觉，在按钮内松开仍正常触发返回；若已在区域外松开再移回，则清掉残留按下状态按普通悬停处理，修复原版拖出后按下变灰一直残留的问题。
- 修复暂停菜单左下角返回键显示：按游戏内实机还原位置与比例，按钮贴左边缘、左侧约 1/5 被视口裁掉，红色横幅与金色描边用同一 300×202 画布映射自动对齐，只在上/下/右侧露约 2px 金边；悬停 0.05 秒放大到 1.05 并淡入 `#F0B400` 描边（`plus-lighter` 加色混合，不支持时回退 `screen`），移出 0.5 秒回缩到 1.0 并淡出；按下 0.25 秒缩回 1.0，底图与箭头按游戏 `modulate Colors.Gray` 实测结果同步压暗到 75%（保留红色，不做灰度）、描边淡出。
- 图标与原画卡框改为由 Mod 的 `/resources/manifest` + `/resources/asset` 按需从游戏 PCK 提取（内嵌 `resource-recipes.json`：1008 个 `icons/<name>`、71 个 `card-native/<name>`），`/data/assets` 新增 `resource_files` 映射，网页端图标/卡框/事件头像统一切到 API 加载；干净开源仓库 + 游戏 + Mod 即可显示全部图标与原画卡框，不再依赖本地静态游戏图片。
- 修复 Mod 资源派生缓存中 `RecolorRgba` 原地修改缓存源图导致后续条目串色（尤其原画卡框横幅变灰）的问题，并升级 manifest 版本到 v9 使旧缓存失效。
- 恢复游戏暂停菜单末尾的「快速 SL」按钮（单人局内注入，`quick_sl` API 复用同一实现与并发保护）。
- 恢复事件选项的 `has_relic_preview` 字段，修复先古之民事件选项的遗物图标不显示。
- 修复 `NSimpleCardSelectScreen`（如“齿轮玻璃”的选牌加入牌组界面）被识别为 `UNKNOWN` 导致网页端显示“未适配的界面”的问题，按 `CARD_SELECTION` 暴露选牌状态与操作。

### 变更

- 对局内出牌排队提示（已排队的手牌与目标）按端调整位置：移动端放到敌人区上方，桌面端放到战斗区（状态与手牌面板）下方，均作为独立条沿用面板底色与圆角；出牌入队后无需滚动到手牌下方即可看到排队顺序。
- 调整选择角色界面版式：非原画（文字/图标）模式下将进阶条移到角色头像行上方，与原画模式的上下顺序一致；移动端把整块选角面板抬到左下返回键与右下确认键上方，避免固定按钮遮挡进阶箭头或角色头像。
- 移动端返回键与确认键改为贴近视口底部（保留 `env(safe-area-inset-bottom)` 安全区与 6px 边距）；对局内底栏显示时自动抬到底栏上方 6px，不遮挡药水与工具栏；选角面板与单人模式选择面板底部预留同步收紧/避让，面板整体位于按钮上方 8px，不再被返回键或确认键遮挡。
- 优化网页端读档与快速 SL 的黑幕时长：点击后立即发送 `continue_run` / `quick_sl`（带 `wait_settled:false`）并与 0.8 秒角色专用渐黑并行，不再等渐黑播完才触发读档；Mod `/state` 新增 `fade_in_seq`（每次 `NTransition.FadeIn` 开始时递增）作为画面就绪信号，网页端检测到序号变化且战斗场景发出第一张手牌后即开始淡出，不再等待游戏自己的后续淡入和 `WaitForCombatSettledAsync` 稳定判定；淡出期间继续同步发牌进度补齐手牌，并将揭幕前图片等待上限从 1.2 秒降到 500ms。桌面/移动端「继续游戏」与快速 SL 实测总时长由约 6–7 秒降至约 3.5–4.4 秒，手牌仍能在揭幕时完整显示。
- 网页端启动游戏改走 `web/scripts/launch-game.ps1`：优先用 WMI `Win32_Process.Create` 由系统服务代启 `steam.exe -applaunch 2868840`（Steam 未运行时加 `-silent`），避免启动时弹出 Steam 主窗口或「启动中...」提示，同时让 Steam 与游戏不继承豆包等宿主的 Kill-on-close Windows Job Object；若检测到现有 Steam 位于 Job 中且游戏没在运行，会先优雅退出空闲 Steam 再重新拉起，游戏已在运行时直接返回 `already_running`。找不到脚本时回退旧的 `execFile` 直启，找不到 Steam 或自定义了非 `rungameid` 的 `STS2_GAME_URL` 时仍回退原 URL 协议，并支持 `STS2_STEAM_EXE` 指定路径。

- 网页端对局内顶栏改用游戏顶栏底图（经 `/resources/asset` 按需加载）：按游戏逻辑 2560×100×1.01 换算为固定 1292.8×50.5 CSS px、水平居中裁切，石边与投影探出 40px 内容区；快速模式缩放顶栏时背景同步缩放，接口不可用时回退原面板底色。
- 网页端设置弹窗改用游戏风格：弹窗外框使用通用垂直弹窗 `popup_vertical`（按游戏设置弹窗 HSV 着色近似），选项使用暂停菜单按钮 `reward_item_button`（常态压暗、悬停提亮并变金色），遮罩改为与游戏共享遮罩一致的 85% 黑。
- 移动端底栏复用同一张顶栏底图并上下翻转显示（内容区高 40px，石边与投影探出底栏上方）；角色头像和药水栏加上游戏 `top_bar_char_backdrop` 底框（药水栏按游戏 32px 九宫格以 16px border-image 绘制），桌面顶栏药水栏同步生效。
- 网页端 9 个 WOFF2 字体子集改为随仓库分发（`web/public/fonts/`，SIL OFL 1.1，内部字体名已去除保留名并附 `OFL.txt` 与归属说明），干净仓库无需本地生成或回退系统字体。
- 新增通用 Spine 资源提取接口：`GET /resources/spine/manifest` 汇总 PCK 中 170 套骨架及其图集、贴图页映射，`GET /resources/spine/bundle?key=<key>` 返回 atlas 文本、base64 Spine 二进制骨架与贴图页 key；贴图仍由 `/resources/asset` 按需解码，不局限于选角背景。
- 合并为单仓库（monorepo）：原独立仓库 `sts2-web` 源码迁入 `web/`，与 `mod/` 同仓库维护，许可证保持 MIT；版本继续同步发布。
- `renderSelection` 选牌界面改用通用的 `flow-cards` 卡牌列表样式，文字模式下卡牌等高、宽度随内容自适应，每行展示更多卡牌。
- 统一卡牌描述为单行：`/state` 中卡牌的 `rules_text` / `resolved_rules_text` 将换行折叠为空格，与 `/data/cards` 保持一致。
- `web/scripts/install-mod.ps1` 支持 monorepo 默认解析：未配置来源时自动选用 `build/release/STS2Remote-*.zip`，再回退到 git remote origin 指向的 GitHub Release / 源码构建。
- `scripts/install-web.ps1` 支持直接从仓库 `web/` 复制纯净源码到独立目录（默认 `..\sts2-web`），保留本地配置、令牌与素材；仍支持本地 ZIP / URL / GitHub 仓库来源。
- `scripts/package-release.ps1` 增加网页端源码包输出 `sts2-web-<version>.zip` 及 `.sha256`。
- `tools/sync_icons.py` 与 `web/tools/sync_icons.py` 默认路径改为指向 monorepo 内 `web/public` 与 `mod/Data/assets.json`，去掉本机绝对路径。
- 根目录 `README.md`、`NOTICE`、`CONTRIBUTING.md`、`mod/Data/README.md` 与 `web/README.md` 更新为 monorepo 说明，并明确本地游戏素材/配置不随仓库分发。

### 保留

- `scripts/install-web.ps1` 与根目录 `安装网页端.cmd`：从仓库 `web/`、GitHub 仓库 / URL / 本地 ZIP 下载并更新网页端源码到指定目录，保留本地 `config.json`、`token.txt`、`data/` 与游戏素材目录。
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
- 网页端经典界面、伪装界面与 Node 网关（现位于 `web/`），支持网页端一键安装/更新 Mod。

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