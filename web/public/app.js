/* STS2 遥控台 —— 前端逻辑
 * 数据源：/api/state + /api/events/stream（事件驱动，低频兜底刷新）
 * 设计原则：界面永远跟着 available_actions 走，不猜动作是否合法。
 */
'use strict';

const STREAM_IDLE_MS = 5000;   // 事件流正常时的兜底刷新
const STREAM_OFFLINE_MS = 1200; // 事件流断开时的兜底轮询

let state = null;            // /state 的 data
let busy = false;            // 有请求在飞
let pendingCard = null;      // 已选中、等待目标的卡
let pendingPlays = [];       // 已提交、等待游戏 FIFO 队列确认/执行/取消的出牌
let pendingPlaySeq = 1;
let pendingPlayChain = Promise.resolve();
let pendingPlayPollTimer = null;
let endingTurn = null;       // 已提交结束回合，等待敌方行动与新回合（{ round, at }）
let endTurnPollTimer = null;
let mapTraveling = null;     // 已点击地图节点，等待新房间就绪（{ optIndex, row, col, label, at }）
let mapTravelSeq = 0;
let logs = [];
let lastScreen = '';
let lastStateError = '';
let lastHtml = null;         // 上一次渲染的 HTML，内容没变就不动 DOM（否则每 350ms 重建会把 :hover 冲掉）
let bootStatePending = true; // 首次状态请求还没结束：先不渲染「读取中」面板，避免刷新时选项区闪别的文字
let bootReady = false;       // 首次完整数据与本地化就绪前不渲染，避免首屏半成品布局闪一下
let pauseUnderlayState = null; // 暂停菜单打开前的最后一个正常界面状态，暂停时继续垫在遮罩下面
let pausePage = null;          // 暂停菜单子页：null（主菜单）| 'compendium'（百科大全）
let compendiumTab = 'cards';   // 百科大全当前分类：cards | relics | potions
let compendiumQuery = '';
let compendiumCache = Object.create(null);
let compendiumLoading = Object.create(null);
let compendiumErrors = Object.create(null);
let lastPauseHtml = '';
function actionNamesOf(st) {
  const list = (st && st.actions) || [];
  return list.map((a) => (typeof a === 'string' ? a : (a && a.name) || '')).filter(Boolean);
}
function hasAction(st, name) { return actionNamesOf(st).includes(name); }
function pauseMenuPayload() {
  return (state && state.pause_menu && state.pause_menu.open) ? state.pause_menu : null;
}
function pauseMenuActive() {
  return !!pauseMenuPayload() && !!state && (state.screen === 'PAUSE_MENU' || state.screen === 'MODAL');
}
/* 顶栏/底栏只在「对局内」显示：以 Mod 的 session.phase 为准（menu / character_select / multiplayer_lobby / run）。
   不直接用 state.run：主菜单上 run 可能带上一局摘要，选角界面上也没有 run。
   暂停菜单打开时 session.phase 仍是 run：顶栏/底栏保留在 DOM 中，由 body.pause-chrome-hidden
   按原版 NCapstoneSubmenuStack.AfterCapstoneOpened/Closed 的 0.25s 滑出/滑回动画收起，而不是直接隐藏。 */
function inRunUi() {
  if (!state) return false;
  const phase = state.session && state.session.phase;
  if (phase) return phase === 'run';
  return !!state.run;
}
function isBlitzRun() {
  return !!(state && state.run && String(state.run.game_mode || '').toLowerCase() === 'blitz');
}
function newActionRequestId() {
  if (window.crypto && typeof window.crypto.randomUUID === 'function') return window.crypto.randomUUID();
  return 'act_' + Date.now() + '_' + Math.random().toString(16).slice(2);
}
const APP_CACHE_KEY = 'sts2.appHtml';

let game = null;             // 游戏进程状态 { running, api_ready, pid }
let gameBusy = false;        // 启动/关闭请求在飞
let quickLoadBusy = false;   // 快速读档：调用 Mod 的 quick_sl（快速 SL）重读当前对局存档
let modInstallBusy = false;  // 网页端正在下载并安装 Mod
let modInstallMsg = '';      // Mod 安装结果提示
let gameDir = '';            // 'launch' | 'close' | 'mod-install'
let gameMsg = '';            // 一次性的提示（失败原因 / 操作结果）
let settingsOpen = false;    // 顶栏「设置」二级菜单是否展开
let gameAt = 0;              // 上次拉进程状态的时间
let lastGameHtml = null;     // 控制条 DOM 去抖，避免每 350ms 重建冲掉按钮状态
let lastBottomHtml = null;   // 手机底栏 DOM 去抖
let lastHudHtml = null;      // 顶栏 DOM 去抖，避免图标每 350ms 重载闪烁
let lastRelicHtml = null;    // 遗物栏 DOM 去抖，避免图标闪烁
let potionOpen = null;       // 正在操作的药水 { index, step: 'actions' | 'target' }
let lastPotionHtml = null;   // 药水弹窗 DOM 去抖
let relicOpen = null;        // 正在查看详情的遗物 { index }
let lastRelicModalHtml = null; // 遗物详情弹窗 DOM 去抖
let upgradePreview = null;   // 升级候选 { card, after }
let lastUpgradeHtml = null;  // 升级预览弹窗 DOM 去抖
let profileModalOpen = false; // 存档位切换弹窗
let lastProfileModalHtml = null; // 存档位切换弹窗 DOM 去抖
let shopShowUpgraded = false; // 商店「查看升级」：把货架上的卡牌按升级后预览显示

const app = document.getElementById('app');
// 刷新页面时先用上次缓存的界面顶一下，等最新状态回来再替换，避免选项区闪加载文字
try {
  const cached = sessionStorage.getItem(APP_CACHE_KEY);
  if (cached) app.innerHTML = cached;
} catch (e) { /* 隐私模式忽略 */ }
const hudEl = document.getElementById('hud');
const topbarEl = document.getElementById('topbar');
const topInnerEl = document.getElementById('topInner');
const blitzMapEl = document.getElementById('blitzMap');
const relicbarEl = document.getElementById('relicbar');
const bottombarEl = document.getElementById('bottombar');
const pauseMenuEl = document.getElementById('pauseMenu');
const logEl = document.getElementById('log');

/* ---------------- 通用弹层栈（对齐原版 NOverlayStack / NModalContainer） ----------------
   所有页面级弹层统一登记在这里：
   - 打开顺序即层级顺序，由 syncOverlayStack() 动态写入 z-index；后打开的永远盖在上面；
   - 共享一个 #overlayBackstop 遮罩，0.3s 淡入到 85% 黑、关闭后 0.3s 淡出；
   - 只有栈顶弹层可交互，下层弹层加 inert / aria-hidden，关闭栈顶后自动恢复；
   - ESC / 返回统一由 closeTopOverlay() 关闭当前最上层，不再手写固定优先级。 */
const OVERLAY_BASE_Z = 60;
const overlayStack = [];
const overlayDefs = [
  { id: 'sheet', elId: 'sheet', close: () => closeSheet() },
  { id: 'log', elId: 'logModal', close: () => toggleLog(false) },
  { id: 'potion', elId: 'potionModal', close: () => closePotion() },
  { id: 'profile', elId: 'profileModal', close: () => closeProfileModal() },
  { id: 'relic', elId: 'relicModal', close: () => closeRelicModal() },
  { id: 'upgrade', elId: 'upgradeModal', close: () => closeUpgradePreview() },
  { id: 'pause', elId: 'pauseMenu', close: () => closePauseMenuLayer() },
  { id: 'settings', elId: 'settingsMenu', close: () => { settingsOpen = false; renderGameBar(); } },
];
function syncOverlayStack() {
  const openIds = [];
  for (const def of overlayDefs) {
    const el = document.getElementById(def.elId);
    if (el && !el.hidden) openIds.push(def.id);
  }
  // 已关闭的弹层移出栈，清掉它身上的栈状态
  for (let i = overlayStack.length - 1; i >= 0; i--) {
    const id = overlayStack[i];
    if (openIds.includes(id)) continue;
    overlayStack.splice(i, 1);
    const def = overlayDefs.find((d) => d.id === id);
    const el = def && document.getElementById(def.elId);
    if (el) {
      el.inert = false;
      el.removeAttribute('aria-hidden');
      el.style.removeProperty('z-index');
    }
  }
  // 新打开的弹层压到栈顶
  for (const id of openIds) {
    if (!overlayStack.includes(id)) overlayStack.push(id);
  }
  overlayDefs.forEach((def) => {
    const idx = overlayStack.indexOf(def.id);
    const el = document.getElementById(def.elId);
    if (!el || idx < 0) return;
    el.style.zIndex = String(OVERLAY_BASE_Z + idx * 2);
    const isTop = idx === overlayStack.length - 1;
    el.inert = !isTop;
    if (isTop) el.removeAttribute('aria-hidden');
    else el.setAttribute('aria-hidden', 'true');
  });
  const backstop = document.getElementById('overlayBackstop');
  if (backstop) {
    if (overlayStack.length) {
      backstop.style.zIndex = String(OVERLAY_BASE_Z + (overlayStack.length - 1) * 2 - 1);
      backstop.classList.add('show');
    } else {
      backstop.classList.remove('show');
      backstop.style.removeProperty('z-index');
    }
  }
  // 弹层打开期间底层页面整体不可交互/不可聚焦，关闭最后一层后恢复
  const pageLocked = overlayStack.length > 0;
  ['topbar', 'bottombar', 'relicbar', 'app'].forEach((id) => {
    const el = document.getElementById(id);
    if (el) el.inert = pageLocked;
  });
  scheduleGameScrollSync();
}
function closeTopOverlay() {
  syncOverlayStack();
  const id = overlayStack[overlayStack.length - 1];
  if (!id) return false;
  const def = overlayDefs.find((d) => d.id === id);
  if (!def) return false;
  def.close();
  syncOverlayStack();
  return true;
}
function closePauseMenuLayer() {
  if (!state || !pauseMenuActive()) return;
  if (state.screen === 'MODAL') {
    if (state.modal && state.modal.can_dismiss && !busy) act({ action: 'dismiss_modal' });
    return;
  }
  if (pausePage === 'compendium') {
    pausePage = null; compendiumQuery = ''; lastPauseHtml = '';
    renderPauseMenu();
    return;
  }
  if (has('close_pause_menu') && !busy) act({ action: 'close_pause_menu' });
}

/* ---------------- 通用动画生命周期（对应 Godot Tween 的 Kill / 重播） ----------------
   同一元素上的同名动画再次触发时会取消上一次，避免快速切换界面/重复渲染时动画叠加；
   系统开启“减少动态效果”时直接跳过动画，由默认样式呈现最终状态。 */
const uiAnimations = new WeakMap();
function uiAnimReducedMotion() {
  return !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);
}
function uiCancelAnim(el, key) {
  const map = uiAnimations.get(el);
  const prev = map && map.get(key);
  if (!prev) return;
  map.delete(key);
  try { prev.cancel(); } catch (e) { /* 已结束的动画 */ }
}
function uiPlayAnim(el, key, keyframes, options) {
  if (!el || typeof el.animate !== 'function') return null;
  uiCancelAnim(el, key);
  if (uiAnimReducedMotion()) return null;
  const opts = Object.assign({ fill: 'none' }, options || {});
  const anim = el.animate(keyframes, opts);
  let map = uiAnimations.get(el);
  if (!map) { map = new Map(); uiAnimations.set(el, map); }
  map.set(key, anim);
  anim.finished.then(() => {
    if (map.get(key) !== anim) return;
    // fill: both/forwards 的动画结束后仍会停留在元素上，不能丢引用，否则下次同名动画取消不到它
    if (opts.fill !== 'both' && opts.fill !== 'forwards') map.delete(key);
  }, () => { /* 被下一次同名动画取消 */ });
  return anim;
}

/* ---------------- 通用滚动容器（对齐原版 NScrollableContainer / NScrollbar） ----------------
   所有页面级可滚动区域统一登记；桌面端隐藏系统滚动条，用固定层里的原版轨道 + 琥珀滑块
   表示滚动位置：点击轨道按比例跳转、拖动滑块连续滚动、内容未溢出或宿主被隐藏/inert 时自动收起。 */
const GAME_SCROLL_HANDLE_URL = 'api/resources/asset?key=' + encodeURIComponent('images/packed/common_ui/scrollbar_train_large');
const GAME_SCROLL_SELECTOR = [
  '.settings-panel', '.pause-confirm-body', '.comp-list', 'main',
  '.map-wrap', '.log', '.sheet-body', '.potionmodal-body',
  '.profilemodal-body', '.relicmodal-body', '.upgrade-compare',
].join(',');
const gameScrollStates = new WeakMap();
const gameScrollTracked = new Set();
let gameScrollRaf = 0;
let gameScrollResizeObserver = null;
let gameScrollGlobalBound = false;

function gameScrollLayer() {
  return document.getElementById('gameScrollbarLayer');
}
function gameScrollCreateState(host) {
  const layer = gameScrollLayer();
  if (!layer) return null;
  host.classList.add('game-scroll');
  const track = document.createElement('div');
  track.className = 'gscroll-track';
  track.hidden = true;
  track.innerHTML = `<div class="gscroll-track-body"></div><div class="gscroll-handle" aria-hidden="true"><img src="${GAME_SCROLL_HANDLE_URL}" alt="" draggable="false"></div>`;
  layer.appendChild(track);
  const handle = track.querySelector('.gscroll-handle');
  const state = { host, track, handle, dragging: '', dragStartY: 0, dragStartTop: 0 };

  const applyTrackPointer = (clientY) => {
    const rect = track.getBoundingClientRect();
    const max = Math.max(0, host.scrollHeight - host.clientHeight);
    const rel = (clientY - rect.top) / Math.max(1, rect.height);
    const ratio = Math.max(0, Math.min(1, rel <= 0.015 ? 0 : rel >= 0.985 ? 1 : rel));
    host.scrollTop = ratio * max;
    gameScrollUpdate(state);
  };
  track.addEventListener('pointerdown', (e) => {
    if (e.button != null && e.button !== 0) return;
    e.preventDefault();
    if (e.target.closest && e.target.closest('.gscroll-handle')) {
      state.dragging = 'handle';
      state.dragStartY = e.clientY;
      state.dragStartTop = host.scrollTop;
    } else {
      state.dragging = 'track';
      applyTrackPointer(e.clientY);
    }
    track.classList.add('is-dragging');
    try { track.setPointerCapture(e.pointerId); } catch (err) { /* 不支持捕获时仍可拖动 */ }
  });
  track.addEventListener('pointermove', (e) => {
    if (!state.dragging) return;
    if (state.dragging === 'track') { applyTrackPointer(e.clientY); return; }
    const rect = track.getBoundingClientRect();
    const max = Math.max(0, host.scrollHeight - host.clientHeight);
    const dy = e.clientY - state.dragStartY;
    host.scrollTop = Math.max(0, Math.min(max, state.dragStartTop + dy / Math.max(1, rect.height) * max));
    gameScrollUpdate(state);
  });
  const endDrag = (e) => {
    if (!state.dragging) return;
    state.dragging = '';
    track.classList.remove('is-dragging');
    try { track.releasePointerCapture(e.pointerId); } catch (err) { /* 忽略 */ }
  };
  track.addEventListener('pointerup', endDrag);
  track.addEventListener('pointercancel', endDrag);
  host.addEventListener('scroll', () => gameScrollUpdate(state), { passive: true });
  if (typeof ResizeObserver === 'function') {
    state.ro = new ResizeObserver(scheduleGameScrollSync);
    state.ro.observe(host);
  }
  if (typeof MutationObserver === 'function') {
    state.mo = new MutationObserver(scheduleGameScrollSync);
    state.mo.observe(host, { childList: true, subtree: true, attributes: true, attributeFilter: ['hidden', 'style', 'class'] });
  }
  return state;
}
function gameScrollHasInertAncestor(host) {
  for (let el = host; el && el !== document.body; el = el.parentElement) {
    if (el.inert || el.hasAttribute('inert')) return true;
  }
  return false;
}
function gameScrollUpdate(state) {
  const { host, track, handle } = state;
  if (!host.isConnected || !track.isConnected) return;
  // morphInnerHtml 会按模板同步 class，宿主被复用后这里补回滚动容器标记
  if (!host.classList.contains('game-scroll')) host.classList.add('game-scroll');
  const cs = getComputedStyle(host);
  const rect = host.getBoundingClientRect();
  const visible = host.getClientRects().length > 0
    && cs.display !== 'none' && cs.visibility !== 'hidden'
    && rect.width > 0 && rect.height > 0
    && !gameScrollHasInertAncestor(host);
  const max = host.scrollHeight - host.clientHeight;
  if (!visible || max <= 1 || rect.height < 32) {
    track.hidden = true;
    track.classList.remove('is-visible');
    return;
  }
  const top = Math.round(rect.top + 2);
  const height = Math.max(24, Math.round(rect.height - 4));
  const right = Math.round(window.innerWidth - rect.right + 2);
  track.style.top = top + 'px';
  track.style.height = height + 'px';
  track.style.right = right + 'px';
  const handleHeight = 40;
  const ratio = Math.max(0, Math.min(1, host.scrollTop / max));
  handle.style.top = Math.round(ratio * height - handleHeight / 2) + 'px';
  if (track.hidden) track.hidden = false;
  track.classList.add('is-visible');
}
function gameScrollSyncHost(host) {
  let state = gameScrollStates.get(host);
  if (!state) {
    state = gameScrollCreateState(host);
    if (!state) return;
    gameScrollStates.set(host, state);
    gameScrollTracked.add(host);
  }
  gameScrollUpdate(state);
}
function syncGameScrollbars(root) {
  const scope = root && root.querySelectorAll ? root : document;
  const hosts = new Set();
  if (scope.matches && scope.matches(GAME_SCROLL_SELECTOR)) hosts.add(scope);
  scope.querySelectorAll(GAME_SCROLL_SELECTOR).forEach((el) => hosts.add(el));
  hosts.forEach(gameScrollSyncHost);
  // 清理已经被 DOM 合并/替换掉的旧宿主
  gameScrollTracked.forEach((host) => {
    if (host.isConnected) return;
    const state = gameScrollStates.get(host);
    if (state) {
      if (state.ro) state.ro.disconnect();
      if (state.mo) state.mo.disconnect();
      if (state.track) state.track.remove();
      gameScrollStates.delete(host);
    }
    gameScrollTracked.delete(host);
  });
}
function scheduleGameScrollSync() {
  if (gameScrollRaf) return;
  gameScrollRaf = requestAnimationFrame(() => {
    gameScrollRaf = 0;
    syncGameScrollbars(document);
  });
}
function bindGameScrollGlobal() {
  if (gameScrollGlobalBound) return;
  gameScrollGlobalBound = true;
  window.addEventListener('resize', scheduleGameScrollSync);
  document.addEventListener('load', scheduleGameScrollSync, true);
}

/* ---------------- 本地化 ---------------- */
/* 文案与静态数据全部由 Mod 的 /data/* 接口提供，网页只负责渲染。 */
let LOCALE = Object.create(null);
let POTION_LOCALE = Object.create(null);
let RELIC_LOCALE = Object.create(null);
let CARD_LOCALE = Object.create(null);
let KEYWORD_LOCALE = Object.create(null);
let ENCHANTMENT_LOCALE = Object.create(null);
let CHARACTER_LOCALE = Object.create(null);
let ASCENSION_LOCALE = Object.create(null);
let ENCOUNTER_LOCALE = Object.create(null);
let GLOSSARY_LOCALE = Object.create(null);
let RELIC_VALUES = Object.create(null);
let RELIC_ENERGY_PREFIX = Object.create(null);
let RELIC_DYNAMIC_VARS = Object.create(null);
let POTION_VALUES = Object.create(null);
let MODEL_HOVER_TIPS = Object.create(null);
let MODEL_HOVER_TIPS_DYNAMIC = Object.create(null);
let MODEL_DYNAMIC_RULES = Object.create(null);
let ASSET_MANIFEST = null;
let ICON_INDEX = Object.create(null);
let glossaryIndexCache = null;
let cardGlossaryIndexCache = null;
let enchantmentGlossaryIndexCache = null;
let cardMetaIndex = null;     // /data/cards 的元数据：id -> 卡牌（含已解析的 description 数值）
let cardMetaPromise = null;
let powerMetaIndex = null;    // /data/powers 的元数据：id -> 能力（含 stack_type 等）
let powerMetaPromise = null;

async function fetchDataCollection(path) {
  const res = await apiFetch(path, { cache: 'no-cache' });
  if (!res.ok) throw new Error('HTTP ' + res.status);
  const body = await res.json();
  if (!body || !body.ok) throw new Error((body && body.error && body.error.message) || 'data 返回失败');
  return body.data;
}

async function loadLocale() {
  const pick = (tables, name) => {
    const table = tables && tables[name];
    return table && typeof table === 'object' ? Object.assign(Object.create(null), table) : Object.create(null);
  };
  try {
    const data = await fetchDataCollection('data/localization');
    const tables = (data && data.tables) || {};
    // MegaLabel 会按当前语言覆盖标签字体（如中文用 Noto Sans Mono CJK SC），顶栏数字需按语言切换
    if (document.body) document.body.dataset.lang = String((data && data.language) || '').toLowerCase();
    LOCALE = Object.assign(
      Object.create(null),
      pick(tables, 'events'), pick(tables, 'ancients'), pick(tables, 'gameplay_ui'),
      pick(tables, 'map'), pick(tables, 'main_menu_ui'), pick(tables, 'static_hover_tips'),
      pick(tables, 'rest_site_ui'), pick(tables, 'merchant_room'), pick(tables, 'intents'),
      pick(tables, 'run_history')
    );
    POTION_LOCALE = pick(tables, 'potions');
    RELIC_LOCALE = pick(tables, 'relics');
    CARD_LOCALE = pick(tables, 'cards');
    KEYWORD_LOCALE = pick(tables, 'card_keywords');
    ENCHANTMENT_LOCALE = pick(tables, 'enchantments');
    CHARACTER_LOCALE = pick(tables, 'characters');
    ASCENSION_LOCALE = pick(tables, 'ascension');
    ENCOUNTER_LOCALE = pick(tables, 'encounters');
    GLOSSARY_LOCALE = Object.assign(
      Object.create(null),
      pick(tables, 'powers'), pick(tables, 'orbs'), pick(tables, 'afflictions'), pick(tables, 'enchantments')
    );
  } catch (e) {
    console.warn('[locale] 加载失败', e);
  }
  glossaryIndexCache = null;
  cardGlossaryIndexCache = null;
  enchantmentGlossaryIndexCache = null;
}

function normalizeIconKey(path) {
  let s = String(path == null ? '' : path).trim();
  s = s.replace(/[?#].*$/, '');
  s = s.replace(/^\.?\//, '');
  s = s.replace(/^assets\/icons\//i, '');
  s = s.replace(/^icons\//i, '');
  s = s.replace(/\.(png|webp|jpe?g)$/i, '');
  return s.toLowerCase();
}

const BLANK_ICON = 'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7';
const ASSET_MANIFEST_CACHE_KEY = 'sts2.assetManifest.v1';

function iconUrl(path) {
  if (!path) return '';
  const key = normalizeIconKey(path);
  if (!key) return '';
  const hit = ICON_INDEX[key];
  if (hit) return hit;
  if (!ASSET_MANIFEST) return BLANK_ICON;
  // 清单未加载或缺少条目时退回旧的 PNG 静态文件
  return 'icons/' + key + '.png';
}

let gameCursorInputBound = false;
let gameCursorPreloaded = null;

/* 原版 NCursorManager 使用 64×64 画布：默认箭头热点 (14,5)，鼠标按下换 tilted，
   Help 形状（遗物栏、图鉴条目等可查看对象）使用 inspect 热点 (12,12)。
   图集裁出的贴图去掉了画布透明边（default 偏移 10,3；tilted 3,5；inspect 1,2），
   因此 CSS 热点要减去裁切偏移：(14,5)->(4,2)、(14,5)->(11,0)、(12,12)->(11,10)。 */
function applyGameCursor() {
  const root = document.documentElement;
  if (!root) return;
  const fine = !!(window.matchMedia && window.matchMedia('(hover: hover) and (pointer: fine)').matches);
  const keys = ['cursors/default', 'cursors/tilted', 'cursors/inspect'];
  if (!fine || !ICON_INDEX || !keys.every((key) => !!ICON_INDEX[key])) {
    root.classList.remove('game-cursor', 'mouse-down');
    return;
  }
  const absolute = (url) => {
    try { return new URL(url, document.baseURI).href; } catch (e) { return url; }
  };
  const urls = {
    default: absolute(iconUrl('cursors/default')),
    tilted: absolute(iconUrl('cursors/tilted')),
    inspect: absolute(iconUrl('cursors/inspect')),
  };
  root.style.setProperty('--game-cursor-default', `url("${urls.default}") 4 2, auto`);
  root.style.setProperty('--game-cursor-tilted', `url("${urls.tilted}") 11 0, auto`);
  root.style.setProperty('--game-cursor-inspect', `url("${urls.inspect}") 11 10, help`);
  root.classList.add('game-cursor');
  root.classList.remove('mouse-down');
  if (!gameCursorPreloaded) {
    gameCursorPreloaded = {};
    Object.keys(urls).forEach((name) => {
      const img = new Image();
      img.src = urls[name];
      gameCursorPreloaded[name] = img;
    });
  } else {
    Object.keys(urls).forEach((name) => { gameCursorPreloaded[name].src = urls[name]; });
  }
  if (gameCursorInputBound) return;
  gameCursorInputBound = true;
  const isMouseButton = (e) => !!e && e.pointerType === 'mouse' && (e.button === 0 || e.button === 1 || e.button === 2);
  const setDown = () => root.classList.add('mouse-down');
  const setUp = () => root.classList.remove('mouse-down');
  window.addEventListener('pointerdown', (e) => { if (isMouseButton(e)) setDown(); }, true);
  window.addEventListener('pointerup', (e) => { if (e.pointerType === 'mouse' || !e.pointerType) setUp(); }, true);
  window.addEventListener('pointercancel', (e) => { if (e.pointerType === 'mouse' || !e.pointerType) setUp(); }, true);
  window.addEventListener('blur', setUp);
  document.addEventListener('visibilitychange', () => { if (document.hidden) setUp(); });
  document.addEventListener('contextmenu', setUp, true);
}

function loadAssetManifest(data) {
  if (!data || typeof data !== 'object') return;
  ASSET_MANIFEST = data;
  const resourceFiles = data.resource_files;
  const source = resourceFiles && typeof resourceFiles === 'object' && Object.keys(resourceFiles).length
    ? resourceFiles
    : data.files;
  const index = Object.create(null);
  if (source) {
    Object.keys(source).forEach((key) => {
      const value = source[key];
      if (typeof value === 'string' && value) index[normalizeIconKey(key)] = value;
    });
  }
  ICON_INDEX = index;
  const root = document.documentElement;
  if (root && root.style) {
    root.style.setProperty('--icon-map-circle-4', `url("${iconUrl('map_circle_4')}")`);
    root.style.setProperty('--icon-melody-glow', `url("${iconUrl('melody_glow')}")`);
    root.style.setProperty('--icon-pile-count', `url("${iconUrl('icon_pile_count')}")`);
    root.style.setProperty('--icon-map-dot', `url("${iconUrl('icons/blitz/map_dot.png')}")`);
  }
  applyGameCursor();
}

function loadCachedAssetManifest() {
  try {
    const raw = localStorage.getItem(ASSET_MANIFEST_CACHE_KEY);
    if (!raw) return false;
    const cached = JSON.parse(raw);
    const data = cached && cached.data;
    if (!data || typeof data !== 'object') return false;
    loadAssetManifest(data);
    return true;
  } catch (e) {
    return false;
  }
}

function saveAssetManifestCache(data) {
  try {
    localStorage.setItem(ASSET_MANIFEST_CACHE_KEY, JSON.stringify({ at: Date.now(), data }));
  } catch (e) { /* 隐私模式或配额不足时忽略 */ }
}

function applyAssetData(data) {
  if (!data || typeof data !== 'object') return;
  loadAssetManifest(data);
  saveAssetManifestCache(data);
  if (state) render();
}

async function loadStaticData(assetReady) {
  const [relicData, potionData, hoverData, ancientData] = await Promise.all([
    fetchDataCollection('data/relic-values').catch((e) => { console.warn('[data] relic-values 加载失败', e); return null; }),
    fetchDataCollection('data/potion-values').catch((e) => { console.warn('[data] potion-values 加载失败', e); return null; }),
    fetchDataCollection('data/hover-tips').catch((e) => { console.warn('[data] hover-tips 加载失败', e); return null; }),
    fetchDataCollection('data/ancient-dialogues').catch((e) => { console.warn('[data] ancient-dialogues 加载失败', e); return null; }),
  ]);
  if (relicData && typeof relicData === 'object') {
    RELIC_VALUES = Object.assign(Object.create(null), relicData.values || {});
    RELIC_ENERGY_PREFIX = Object.assign(Object.create(null), relicData.energy_prefix || {});
    RELIC_DYNAMIC_VARS = Object.assign(Object.create(null), relicData.dynamic_vars || {});
  }
  if (potionData && typeof potionData === 'object') {
    POTION_VALUES = Object.assign(Object.create(null), potionData.values || {});
  }
  if (hoverData && typeof hoverData === 'object') {
    MODEL_HOVER_TIPS = Object.assign(Object.create(null), hoverData.models || {});
    MODEL_HOVER_TIPS_DYNAMIC = Object.assign(Object.create(null), hoverData.dynamic_models || {});
    MODEL_DYNAMIC_RULES = Object.assign(Object.create(null), hoverData.dynamic_rules || {});
  }
  if (ancientData && typeof ancientData === 'object') {
    ancientDialogueData = ancientData;
  }
  if (assetReady) await assetReady.catch(() => null);
  if (state) render();
}

function t(key, fallback) {
  const v = key ? LOCALE[key] : '';
  return typeof v === 'string' && v ? v : (fallback == null ? key : fallback);
}

/* text_key 有时是完整的 xxx.title，有时只有 xxx；两种都试。 */
function keyText(key, suffix, fallback) {
  let k = String(key || '');
  if (!k) return fallback;
  if (k.endsWith(suffix)) {
    const hit = t(k, '');
    if (hit) return hit;
    k = k.slice(0, -suffix.length);
  }
  return t(k + suffix, '') || fallback;
}

function eventTitle(ev) {
  return keyText(ev && ev.event_id, '.title', (ev && (ev.title || ev.event_id)) || '事件');
}

function eventOptionTitle(o) {
  const key = o && o.text_key;
  // 继续/前进按钮接口给的是英文 "Proceed"，统一走本地化文本
  if (o && (o.is_proceed || key === 'PROCEED' || /\.PROCEED$/i.test(String(key || '')))) {
    return t('PROCEED.title', '继续');
  }
  // 接口返回的 title 已完成 {Gold}/{Potion}/{Relic} 等运行时替换；
  // 本地化表里仍是模板，只在接口没给 title 时才回退。
  if (o && o.title) return o.title;
  const fallback = key === 'PROCEED' ? '继续' : ((o && (o.title || key)) || '');
  return keyText(key, '.title', fallback);
}

/* 只有接口没给描述时才用本地化补；接口给的描述已经带运行时数值。 */
function eventOptionDescription(o) {
  if (o && o.description) return o.description;
  return keyText(o && o.text_key, '.description', '');
}

/* ---------------- 基础工具 ---------------- */

function esc(s) {
  return String(s == null ? '' : s)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

/* 游戏文本自带 BBCode 风格标记（[gold]、[red]、[sine]、[jitter]、[b]…）。
   能还原的就还原：颜色 → 同色文字，b/i → 粗斜体，sine/jitter/shake/rainbow → CSS 动画，
   center/indent → 块级对齐；纯排版类（font_size=、thinky_dots）和支持不了的标记直接丢掉，
   [lb]/[rb] 还原成方括号本身。解析按栈配对，标签不闭合也会自动补齐，不会把 HTML 弄破。 */
const RICH_COLOR = {
  gold: 'rc-gold', blue: 'rc-blue', red: 'rc-red', purple: 'rc-purple', green: 'rc-green',
  orange: 'rc-orange', aqua: 'rc-aqua', pink: 'rc-pink', yellow: 'rc-yellow',
};
const RICH_STYLE = {
  b: 'rb', i: 'ri', center: 't-center', indent: 't-indent',
};
/* 游戏自定义文字效果（Sts2 RichTextTags）：sine/jitter/thinky_dots/rainbow/fade_in/fly_in/scramble。
   原版是逐字计算偏移/颜色/替换字符，这里保留逐字 span 并按源码参数复刻。 */
const RICH_EFFECT_TAGS = {
  sine: 'sine', jitter: 'jitter', shake: 'jitter', thinky_dots: 'thinky', rainbow: 'rainbow',
  fade_in: 'fade_in', fly_in: 'fly_in', scramble: 'scramble',
};
const SCRAMBLE_CHARS = '<!0{541#00>';
const SCRAMBLE_EPOCH = performance.now();
let scrambleTimer = 0;
/* RichTextJitter 原版：FastNoiseLite Perlin，8 层 octave、gain 0.8，
   每字 X 种子 (index+1)*131、Y 种子 (index+1)*737，输入时间 elapsed*600（默认 frequency 0.01 → t*6）。
   原版 offset = noise * 3 逻辑像素，事件描述字号 26px，所以相对字号幅度为 3/26 em。 */
const JITTER_AMPLITUDE_EM = 3 / 26;
const JITTER_NOISE_TIME_SCALE = 6;
const JITTER_EPOCH = performance.now();
const JITTER_MOTION_QUERY = window.matchMedia ? window.matchMedia('(prefers-reduced-motion: reduce)') : null;
let jitterRaf = 0;
function jitterHash(seed, cell) {
  let h = Math.imul(seed | 0, 374761393) ^ Math.imul(cell | 0, 668265263);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0);
}
function jitterNoise1D(seed, x) {
  const cell = Math.floor(x);
  const f = x - cell;
  const fade = f * f * f * (f * (f * 6 - 15) + 10);
  const g0 = (jitterHash(seed, cell) / 4294967295) * 2 - 1;
  const g1 = (jitterHash(seed, cell + 1) / 4294967295) * 2 - 1;
  const v0 = g0 * f;
  const v1 = g1 * (f - 1);
  return (v0 + (v1 - v0) * fade) * 2;
}
function jitterFbm(seed, x) {
  let sum = 0;
  let amp = 1;
  let freq = 1;
  let norm = 0;
  for (let oct = 0; oct < 8; oct += 1) {
    sum += jitterNoise1D((seed + oct * 1013) | 0, x * freq) * amp;
    norm += amp;
    amp *= 0.8;
    freq *= 2;
  }
  return sum / norm;
}
function jitterReducedMotion() {
  return !!(JITTER_MOTION_QUERY ? JITTER_MOTION_QUERY.matches : scrambleReducedMotion());
}
function updateJitterText(now) {
  jitterRaf = 0;
  const nodes = document.querySelectorAll('.fx-jitter');
  if (!nodes.length) return;
  if (jitterReducedMotion()) {
    for (const el of nodes) {
      if (el.style.transform) el.style.transform = '';
    }
    return;
  }
  const t = ((now - JITTER_EPOCH) / 1000) * JITTER_NOISE_TIME_SCALE;
  for (const el of nodes) {
    const idx = parseInt(el.getAttribute('data-jit-i') || '0', 10) || 0;
    const nx = jitterFbm((idx + 1) * 131, t);
    const ny = jitterFbm((idx + 1) * 737, t);
    el.style.transform = `translate(${(nx * JITTER_AMPLITUDE_EM).toFixed(4)}em,${(ny * JITTER_AMPLITUDE_EM).toFixed(4)}em)`;
  }
  jitterRaf = requestAnimationFrame(updateJitterText);
}
function ensureJitterLoop() {
  if (jitterRaf) return;
  if (jitterReducedMotion()) return;
  jitterRaf = requestAnimationFrame(updateJitterText);
}
if (JITTER_MOTION_QUERY && typeof JITTER_MOTION_QUERY.addEventListener === 'function') {
  JITTER_MOTION_QUERY.addEventListener('change', () => {
    if (jitterReducedMotion()) {
      document.querySelectorAll('.fx-jitter').forEach((el) => { el.style.transform = ''; });
    } else {
      ensureJitterLoop();
    }
  });
}
function scrambleReducedMotion() {
  return !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);
}
function updateScrambleText() {
  const nodes = document.querySelectorAll('.fx-scramble');
  if (!nodes.length || scrambleReducedMotion()) return;
  const elapsed = (performance.now() - SCRAMBLE_EPOCH) / 1000;
  for (const el of nodes) {
    if (el.children && el.children.length) continue;
    let base = el.getAttribute('data-scramble-base');
    if (base == null) {
      base = el.textContent || '';
      el.setAttribute('data-scramble-base', base);
    }
    if (!base || base.length !== 1 || /\s/.test(base)) continue;
    const speed = parseFloat(el.getAttribute('data-scramble-speed'));
    const sp = Number.isFinite(speed) ? speed : 1;
    const showBase = el.hasAttribute('data-scramble-show-base');
    const code = base.codePointAt(0) || 0;
    const num2 = (elapsed + code * 10.2) * 4 * sp;
    let next = base;
    if (Math.sin(num2) <= 0 || !showBase) {
      let idx = Math.floor(num2) % SCRAMBLE_CHARS.length;
      if (idx < 0) idx += SCRAMBLE_CHARS.length;
      next = SCRAMBLE_CHARS[idx];
    }
    if (el.textContent !== next) el.textContent = next;
  }
}
function ensureScrambleLoop() {
  if (scrambleTimer) return;
  scrambleTimer = setInterval(updateScrambleText, 50);
}
function richTagParams(rest) {
  const out = {};
  const s = String(rest || '').trim();
  if (!s) return out;
  if (s[0] === '=') { out._ = s.slice(1).trim(); return out; }
  s.replace(/([a-zA-Z_][\w-]*)\s*=\s*("[^"]*"|'[^']*'|[^\s]+)/g, (m, k, v) => {
    out[k.toLowerCase()] = v.replace(/^["']|["']$/g, '');
    return m;
  });
  return out;
}

/* 描述里的 res://…/sprite_fonts/xxx.png 是游戏内的小图标（各职业能量球、星标）。
   游戏里写作“花费[图标]”，网页照原样换成对应贴图，不显示资源路径。 */
function spriteIcon(name) {
  if (name === 'star_icon') return iconUrl('icons/icon_star.png');
  const m = /^([a-z]+)_energy_icon$/.exec(name);
  return m ? iconUrl('icons/icon_energy_' + m[1] + '.png') : '';
}

/* 效果关键词表：powers / 充能球 / 卡牌关键词 / 状态 / 附魔 / 静态提示里
   的 title → description。游戏文本里用 [gold]关键词[/gold] 标出这些词。 */
function glossaryIndex() {
  if (glossaryIndexCache) return glossaryIndexCache;
  const map = new Map();
  const addTable = (table, kind) => {
    if (!table) return;
    for (const key of Object.keys(table)) {
      if (!key.endsWith('.title')) continue;
      const id = key.slice(0, -'.title'.length);
      const rawTitle = table[key];
      const rawDesc = table[id + '.description'];
      if (typeof rawTitle !== 'string' || typeof rawDesc !== 'string' || !rawDesc) continue;
      const title = textOnly(rawTitle);
      if (!title || /[{}]/.test(title)) continue;
      if (!map.has(title)) map.set(title, { desc: rawDesc, kind, id });
    }
  };
  addTable(GLOSSARY_LOCALE, 'effect');
  addTable(CARD_LOCALE, 'card');
  addTable(RELIC_LOCALE, 'relic');
  addTable(KEYWORD_LOCALE, 'keyword');
  addTable(LOCALE, 'static');
  glossaryIndexCache = map;
  return map;
}

/* 同名词条（例如卡牌“异鸟猛击”和它产生的同名 Power）按上下文区分，
   遗物描述里引用的卡牌名应解析为卡牌。 */
function cardGlossaryIndex() {
  if (cardGlossaryIndexCache) return cardGlossaryIndexCache;
  const map = new Map();
  if (CARD_LOCALE) {
    for (const key of Object.keys(CARD_LOCALE)) {
      if (!key.endsWith('.title')) continue;
      const id = key.slice(0, -'.title'.length);
      const rawTitle = CARD_LOCALE[key];
      const rawDesc = CARD_LOCALE[id + '.description'];
      if (typeof rawTitle !== 'string' || typeof rawDesc !== 'string' || !rawDesc) continue;
      const title = textOnly(rawTitle);
      if (!title || /[{}]/.test(title)) continue;
      if (!map.has(title)) map.set(title, { desc: rawDesc, kind: 'card', id });
    }
  }
  cardGlossaryIndexCache = map;
  return map;
}

function enchantmentGlossaryIndex() {
  if (enchantmentGlossaryIndexCache) return enchantmentGlossaryIndexCache;
  const map = new Map();
  if (ENCHANTMENT_LOCALE) {
    for (const key of Object.keys(ENCHANTMENT_LOCALE)) {
      if (!key.endsWith('.title')) continue;
      const id = key.slice(0, -'.title'.length);
      const rawTitle = ENCHANTMENT_LOCALE[key];
      const rawDesc = ENCHANTMENT_LOCALE[id + '.description'];
      if (typeof rawTitle !== 'string' || typeof rawDesc !== 'string' || !rawDesc) continue;
      const title = textOnly(rawTitle);
      if (!title || /[{}]/.test(title)) continue;
      if (!map.has(title)) map.set(title, { desc: rawDesc, kind: 'enchantment', id });
    }
  }
  enchantmentGlossaryIndexCache = map;
  return map;
}

function glossaryEntry(title, preferCard, preferEnchantment) {
  if (preferEnchantment) {
    const enchantment = enchantmentGlossaryIndex().get(title);
    if (enchantment) return enchantment;
  }
  if (preferCard) {
    const card = cardGlossaryIndex().get(title);
    if (card) return card;
  }
  return glossaryIndex().get(title);
}

function runtimePowerDescription(title) {
  const c = state && state.combat;
  if (!c) return '';
  const lists = [c.player && c.player.powers];
  for (const e of (c.enemies || [])) if (e && e.powers) lists.push(e.powers);
  for (const list of lists) {
    if (!Array.isArray(list)) continue;
    for (const x of list) {
      if (x && x.description && textOnly(x.name) === title) return String(x.description);
    }
  }
  return '';
}

function deckCardDescriptionByTitle(title) {
  const deck = (state && state.run && state.run.deck) || [];
  for (const c of deck) {
    if (!c) continue;
    const nm = textOnly(c.name || '').replace(/\+\s*$/, '');
    if (nm !== title) continue;
    if (c.resolved_rules_text) return String(c.resolved_rules_text);
    const char = String((state && state.run && state.run.character_id) || '').toLowerCase();
    const vars = { energyPrefix: char || 'colorless' };
    vars.IfUpgraded = !!(c.upgraded || c.is_upgraded);
    for (const dv of (c.dynamic_values || [])) {
      if (!dv || !dv.name) continue;
      const base = dv.base_value != null ? dv.base_value : dv.current_value;
      const cur = dv.current_value != null ? dv.current_value : base;
      const ench = dv.enchanted_value != null ? dv.enchanted_value : base;
      vars[dv.name] = {
        __dv: 1, base, value: cur, enchanted: ench,
        wasJustUpgraded: !!(dv.was_just_upgraded),
      };
    }
    return relicResolveTemplate(String(c.rules_text || ''), vars, 0);
  }
  return '';
}

function loadCardMeta() {
  if (cardMetaIndex) return Promise.resolve(cardMetaIndex);
  if (cardMetaPromise) return cardMetaPromise;
  cardMetaPromise = (async () => {
    try {
      const r = await apiFetch('data/cards');
      if (!r.ok) throw new Error('HTTP ' + r.status);
      const j = await r.json();
      if (!j.ok || !Array.isArray(j.data)) throw new Error('data/cards 返回失败');
      const idx = new Map();
      for (const c of j.data) {
        if (c && c.id) idx.set(String(c.id).toUpperCase(), c);
      }
      cardMetaIndex = idx;
      // 数据回来时如果鼠标还停在提示目标上，立刻刷新出精确数值
      if (hoverTipTarget && hoverTipTarget.isConnected) showHoverTip(hoverTipTarget);
      return idx;
    } catch (e) {
      cardMetaPromise = null;
      console.warn('[cards] 加载卡牌数据失败', e);
      return null;
    }
  })();
  return cardMetaPromise;
}

function loadPowerMeta() {
  if (powerMetaIndex) return Promise.resolve(powerMetaIndex);
  if (powerMetaPromise) return powerMetaPromise;
  powerMetaPromise = (async () => {
    try {
      const r = await apiFetch('data/powers');
      if (!r.ok) throw new Error('HTTP ' + r.status);
      const j = await r.json();
      if (!j.ok || !Array.isArray(j.data)) throw new Error('data/powers 返回失败');
      const idx = new Map();
      for (const p of j.data) {
        if (p && p.id) idx.set(String(p.id).toUpperCase(), p);
      }
      powerMetaIndex = idx;
      if (hoverTipTarget && hoverTipTarget.isConnected) showHoverTip(hoverTipTarget);
      return idx;
    } catch (e) {
      powerMetaPromise = null;
      console.warn('[powers] 加载能力数据失败', e);
      return null;
    }
  })();
  return powerMetaPromise;
}

function glossaryDescription(title, entryOverride, varsOverride, opts) {
  const entry = entryOverride || glossaryIndex().get(title);
  if (!entry) return '';
  const raw = entry.desc;
  const char = String((state && state.run && state.run.character_id) || '').toLowerCase();
  const isPower = entry.kind === 'effect' && /_power$/i.test(String(entry.id || ''));
  const vars = { energyPrefix: isPower ? 'colorless' : (char || 'colorless') };
  if (entry.kind === 'effect' || entry.kind === 'enchantment') vars.Amount = 1;
  if (varsOverride) Object.assign(vars, varsOverride);
  if (entry.kind === 'card') {
    const meta = cardMetaIndex && cardMetaIndex.get(String(entry.id || '').toUpperCase());
    if (!(opts && opts.canonicalCard)) {
      const known = deckCardDescriptionByTitle(title);
      if (known) return known;
    }
    if (meta && meta.description) return String(meta.description);
    if (!cardMetaIndex) {
      loadCardMeta();
      return '';
    }
  }
  let s = raw;
  if (s.indexOf('{') >= 0) s = relicResolveTemplate(s, vars, 0);
  // 极少数字典里带数值占位符但没有运行时数值，用 X 代指。
  s = s.replace(/\{IfUpgraded:show:([^{}|]*)\|([^{}|]*)\}/g, '');
  s = s.replace(/\{Amount\}/g, 'X').replace(/\{Passive\}/g, 'X');
  s = s.replace(/\{[A-Za-z][A-Za-z0-9_]*:(?:diff|inverseDiff)\(\)\}/g, 'X');
  s = s.replace(/\{[A-Za-z][A-Za-z0-9_]*\}/g, 'X');
  return s;
}

/* 遗物描述里引用的是卡牌还是同名 Power，按反编译生成的模型 HoverTips 判断：
   声明为 card 的条目优先解析为卡牌，其余如“力量”仍按关键词 / Power 解析。 */
function relicCardLinks(entry) {
  if (!entry || entry.kind !== 'relic' || !entry.id) return null;
  const id = String(entry.id).toUpperCase();
  const items = (((MODEL_HOVER_TIPS || {}).relic || {})[id]) || [];
  let titles = null;
  for (const item of items) {
    if (!item || item.kind !== 'card' || !item.id) continue;
    const raw = CARD_LOCALE && CARD_LOCALE[String(item.id).toUpperCase() + '.title'];
    const title = raw ? textOnly(raw) : '';
    if (!title) continue;
    if (!titles) titles = new Set();
    titles.add(title);
  }
  return titles;
}

function rich(text, cardLinkTitles) {
  const kwTerms = [];
  let src = String(text == null ? '' : text);
  src = src.replace(/\[(gold|blue|red|purple|green|orange|aqua|pink|yellow)\]([^\[\]]+)\[\/\1\]/gi, (m, color, inner) => {
    const title = textOnly(inner);
    if (!title || !glossaryIndex().has(title)) return m;
    kwTerms.push({ title, inner, color: color.toLowerCase(), preferCard: !!(cardLinkTitles && cardLinkTitles.has(title)) });
    return '\uE000' + (kwTerms.length - 1) + '\uE001';
  });
  const out = [];
  const stack = [];
  let hasJitter = false;
  const resPathRe = /res:\/\/images\/packed\/sprite_fonts\/([a-z0-9_]+)\.png/g;
  const emitPlain = (str) => {
    out.push(esc(str).replace(resPathRe, (m, name) => {
      const s = spriteIcon(name);
      return s ? `<img class="rich-ico" src="${s}" alt="" />` : '';
    }).replace(/\n/g, '<br>'));
  };
  const emitText = (str) => {
    if (!str) return;
    const effects = stack.filter((e) => e.effect).map((e) => e.effect);
    if (!effects.length) { emitPlain(str); return; }
    const emitChar = (ch) => {
      let html = ch;
      // 嵌套效果（如 [sine][rainbow]）各自一层 span，避免多个 animation 简写互相覆盖。
      for (let k = effects.length - 1; k >= 0; k -= 1) {
        const eff = effects[k];
        const idx = eff.index++;
        let cls = 'fx-ch';
        let style = '';
        let attrs = '';
        if (eff.type === 'sine') {
          cls += ' fx-sine';
          style = `--sine-d:-${(idx * 0.066667).toFixed(3)}s`;
        } else if (eff.type === 'jitter') {
          cls += ' fx-jitter';
          attrs = ` data-jit-i="${idx}"`;
        } else if (eff.type === 'thinky') {
          cls += ' fx-thinky-dots';
          style = `--dots-d:${(idx * 0.1).toFixed(3)}s`;
        } else if (eff.type === 'rainbow') {
          cls += ' fx-rainbow';
          style = `--rb-d:${(idx * eff.rbShift).toFixed(3)}s;${eff.rbStyle}`;
        } else if (eff.type === 'fade_in') {
          cls += ' fx-fade-in';
          style = `--fade-dur:${eff.fadeDur.toFixed(4)}s;--fade-delay:${(idx * eff.fadeStep).toFixed(4)}s`;
        } else if (eff.type === 'fly_in') {
          cls += ' fx-fly-in';
          style = `--fly-dur:${eff.flyDur.toFixed(4)}s;--fly-delay:${(idx * eff.flyDelayStep).toFixed(4)}s;`
            + `--fly-x:${eff.flyX}px;--fly-y:${eff.flyY}px;--fly-r:${eff.flyRot}deg`;
        } else if (eff.type === 'scramble') {
          cls += ' fx-scramble';
          attrs = ` data-scramble-speed="${eff.scrambleSpeed}"${eff.scrambleShowBase ? ' data-scramble-show-base="1"' : ''}`;
        }
        html = `<span class="${cls}" style="${style}"${attrs}>${html}</span>`;
      }
      out.push(html);
    };
    const tokens = str.split(/(\uE000\d+\uE001|res:\/\/images\/packed\/sprite_fonts\/[a-z0-9_]+\.png)/g);
    for (const tok of tokens) {
      if (!tok) continue;
      if (/^res:\/\//.test(tok)) {
        const mm = /res:\/\/images\/packed\/sprite_fonts\/([a-z0-9_]+)\.png/.exec(tok);
        const s = mm ? spriteIcon(mm[1]) : '';
        if (s) out.push(`<img class="rich-ico" src="${s}" alt="" />`);
        continue;
      }
      if (/^\uE000\d+\uE001$/.test(tok)) { emitChar(tok); continue; }
      for (const ch of Array.from(tok)) {
        if (ch === '\n') {
          out.push('<br>');
          for (const eff of effects) eff.index += 1;
        } else {
          emitChar(esc(ch));
        }
      }
    }
  };
  const tagRe = /\[(\/?)([a-zA-Z_]+)([^\]]*)\]/g;
  let last = 0;
  let m;
  while ((m = tagRe.exec(src))) {
    emitText(src.slice(last, m.index));
    last = tagRe.lastIndex;
    const slash = m[1];
    const t = m[2].toLowerCase();
    const rest = m[3];
    if (slash) {
      const i = stack.map((e) => e.tag).lastIndexOf(t);
      if (i < 0) continue;
      while (stack.length > i) {
        const e = stack.pop();
        if (e.close) out.push(e.close);
      }
      continue;
    }
    if (t === 'lb') { emitText('['); continue; }
    if (t === 'rb') { emitText(']'); continue; }
    const colorCls = RICH_COLOR[t];
    if (colorCls) {
      stack.push({ tag: t, close: '</span>' });
      out.push(`<span class="${colorCls}">`);
      continue;
    }
    if (RICH_STYLE[t]) {
      stack.push({ tag: t, close: '</span>' });
      out.push(`<span class="${RICH_STYLE[t]}">`);
      continue;
    }
    if (t === 'font_size') {
      const p = richTagParams(rest);
      const n = parseFloat(p._);
      const ratio = Number.isFinite(n) && n > 0 ? n / 22 : 1;
      stack.push({ tag: t, close: '</span>' });
      out.push(`<span class="fs" style="font-size:${ratio.toFixed(3)}em">`);
      continue;
    }
    const effType = RICH_EFFECT_TAGS[t];
    if (effType) {
      const p = richTagParams(rest);
      const num = (v, def) => { const n = parseFloat(v); return Number.isFinite(n) ? n : def; };
      const eff = { type: effType, index: 0 };
      if (effType === 'rainbow') {
        const freq = Math.max(num(p.freq, 1), 0.01);
        const sat = Math.max(0, num(p.sat, 0.8));
        const val = Math.max(0, num(p.val, 1));
        eff.rbShift = -0.3 / freq;
        eff.rbStyle = `--rb-dur:${(1 / freq).toFixed(3)}s;--rb-sat:${sat};--rb-val:${val}`;
      } else if (effType === 'fade_in') {
        // RichTextFadeIn: alpha = clamp(t * speed - index * tick, 0, 1)，默认 speed=4, tick=0.01
        const speed = Math.max(num(p.speed, 4), 0.01);
        const tick = num(p.tick, 0.01);
        eff.fadeDur = 1 / speed;
        eff.fadeStep = tick / speed;
      } else if (effType === 'fly_in') {
        // RichTextFlyIn: alpha = clamp(t * 3 - index * 0.015, 0, 1)，从 (offset_x, offset_y) 飞入并旋转
        eff.flyX = num(p.offset_x, 0);
        eff.flyY = num(p.offset_y, 0);
        eff.flyDur = 1 / 3;
        eff.flyDelayStep = 0.015 / 3;
        eff.flyRot = eff.flyX < 1 ? 20 : -20;
      } else if (effType === 'jitter') {
        hasJitter = true;
      } else if (effType === 'scramble') {
        // RichTextScramble: 4Hz*speed 轮换 "<!0{541#00>"；存在 showBaseChar 时 sin>0 显示原字
        const sp = num(p.speed, 1);
        eff.scrambleSpeed = Number.isFinite(sp) ? sp : 1;
        eff.scrambleShowBase = Object.prototype.hasOwnProperty.call(p, 'showbasechar')
          || /\bshowBaseChar\b/i.test(String(rest || ''));
        ensureScrambleLoop();
      }
      stack.push({ tag: t, effect: eff, close: '' });
      continue;
    }
    // 未实现的标签（如 fade_in/fly_in 等）：去掉标记，保留内部文字
  }
  emitText(src.slice(last));
  if (hasJitter) {
    if (typeof queueMicrotask === 'function') queueMicrotask(ensureJitterLoop);
    else setTimeout(ensureJitterLoop, 0);
  }
  while (stack.length) {
    const e = stack.pop();
    if (e.close) out.push(e.close);
  }
  let s = out.join('');
  if (kwTerms.length) {
    s = s.replace(/\uE000(\d+)\uE001/g, (m, idx) => {
      const it = kwTerms[Number(idx)];
      if (!it) return '';
      return `<span class="kwterm rc-${it.color}">${rich(it.inner)}</span>`;
    });
  }
  return s;
}

/* 只要纯文字：去掉 [font_size=18] 这类排版标记再转义。
   意图的 label 里会带多段伤害的排版（如 2[font_size=18]×3[/font_size]），不适合走 rich()。 */
function plain(text) {
  const s = String(text == null ? '' : text)
    .replace(/res:\/\/images\/packed\/sprite_fonts\/[a-z0-9_]+\.png/g, '')
    .replace(/\[(\/?)([a-zA-Z_]+)(?:[^\]]*)\]/g, (m, slash, tag) => {
      const t = tag.toLowerCase();
      if (t === 'lb') return '[';
      if (t === 'rb') return ']';
      return '';
    });
  return esc(s);
}

/* 只留可比较的文字：奖励描述可能带 [gold]…[/gold] 或资源路径。 */
function textOnly(text) {
  return String(text == null ? '' : text)
    .replace(/res:\/\/images\/packed\/sprite_fonts\/[a-z0-9_]+\.png/g, '')
    .replace(/\[[^\]]*\]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

/* 稀有度：手牌接口（AgentCardDescriptor）不带 rarity，只有牌库/奖励/商店/选牌屏才给。
   所以把见过的 card_id → rarity 记进 localStorage，手牌按 id 补上；新卡先不染色，下次见到就有。 */
const RARITY_CLASS = {
  basic: 'rar-starter', starter: 'rar-starter', common: 'rar-common', uncommon: 'rar-uncommon', rare: 'rar-rare',
  special: 'rar-special', event: 'rar-event', ancient: 'rar-special',
  curse: 'rar-curse', status: 'rar-status', quest: 'rar-special',
};
const CARD_TYPE_TEXT = {
  attack: '攻击', skill: '技能', power: '能力', status: '状态', curse: '诅咒', quest: '任务',
};
function cardTypeText(type) {
  if (!type) return '';
  return CARD_TYPE_TEXT[String(type).toLowerCase()] || type;
}
const RARITY_KEY = 'sts2.cardRarity';
let rarityCache = {};
try { rarityCache = JSON.parse(localStorage.getItem(RARITY_KEY) || '{}') || {}; } catch (e) { rarityCache = {}; }

function rememberRarity(list) {
  let dirty = false;
  (list || []).forEach((c) => {
    if (!c || !c.card_id || !c.rarity) return;
    const v = String(c.rarity).toLowerCase();
    if (rarityCache[c.card_id] !== v) { rarityCache[c.card_id] = v; dirty = true; }
  });
  if (dirty) { try { localStorage.setItem(RARITY_KEY, JSON.stringify(rarityCache)); } catch (e) { } }
}

/* 每次拿到新 state 就把带 rarity 的卡表收一遍；手牌本身也收（将来接口补字段就自动生效） */
function harvestRarity() {
  if (!state) return;
  rememberRarity(state.run && state.run.deck);
  rememberRarity(state.reward && state.reward.card_options);
  rememberRarity(state.selection && state.selection.cards);
  rememberRarity(state.shop && state.shop.cards);
  rememberRarity(state.cards);
  rememberRarity(state.combat && state.combat.hand);
  (state.bundles || []).forEach((b) => rememberRarity(b && b.cards));
}

function cardRarity(card) {
  const r = (card && card.rarity) || rarityCache[(card && card.card_id) || ''] || '';
  return String(r).toLowerCase();
}

/* 本阶段 Boss：run.boss_id 是遭遇战 id（如 VANTOM_BOSS），中文名取自游戏 encounters.json */
const BOSS_NAME = {
  AEONGLASS_BOSS: '永世沙漏',
  CEREMONIAL_BEAST_BOSS: '仪式兽',
  KAISER_CRAB_BOSS: '帝皇蟹',
  KNOWLEDGE_DEMON_BOSS: '知识恶魔',
  LAGAVULIN_MATRIARCH_BOSS: '乐加维林族母',
  QUEEN_BOSS: '女王',
  SOUL_FYSH_BOSS: '灵魂异鱼',
  TEST_SUBJECT_BOSS: '实验体',
  THE_INSATIABLE_BOSS: '无厌沙虫',
  THE_KIN_BOSS: '同族小队',
  VANTOM_BOSS: '墨影幻灵',
  WATERFALL_GIANT_BOSS: '瀑布巨兽',
};

function bossName(id) {
  if (!id) return '';
  const key = String(id).toUpperCase();
  return BOSS_NAME[key] || BOSS_NAME[key + '_BOSS'] || key.replace(/_BOSS$/, '').replace(/_/g, ' ');
}

/* 幕名：/state 只给 act_id（本局幕列表的下标），第一幕又分密林 / 暗港两条路线，
   所以第一幕得靠本幕 Boss 反查；第二、三幕直接按序号。Boss 未定时不猜第一幕。 */
const ACT_BY_BOSS = {
  VANTOM_BOSS: '密林', CEREMONIAL_BEAST_BOSS: '密林', THE_KIN_BOSS: '密林',
  WATERFALL_GIANT_BOSS: '暗港', SOUL_FYSH_BOSS: '暗港', LAGAVULIN_MATRIARCH_BOSS: '暗港',
  KAISER_CRAB_BOSS: '巢穴', KNOWLEDGE_DEMON_BOSS: '巢穴', THE_INSATIABLE_BOSS: '巢穴',
  AEONGLASS_BOSS: '荣耀', QUEEN_BOSS: '荣耀', TEST_SUBJECT_BOSS: '荣耀',
};
const ACT_BY_ID = ['', '巢穴', '荣耀'];

function actName(run) {
  if (!run) return '';
  const key = String(run.boss_id || '').toUpperCase();
  if (ACT_BY_BOSS[key]) return ACT_BY_BOSS[key];
  return ACT_BY_ID[Number(run.act_id)] || '';
}

/* 地图标题：只留幕名 + 层数（密林 / 暗港 / 巢穴 / 荣耀） */
function mapTitle(floor, act) {
  const parts = [];
  if (act) parts.push(act);
  parts.push('第 ' + (floor != null ? floor : 0) + ' 层');
  return parts.join(' · ');
}

/* 顶栏 boss 图标：游戏里每个 boss 的 85×85 小头像（从 pck 解出，已缩到 72px） */
const BOSS_ICON = {};
['aeonglass', 'ceremonial_beast', 'doormaker', 'kaiser_crab', 'knowledge_demon', 'lagavulin_matriarch',
  'queen', 'soul_fysh', 'test_subject', 'the_insatiable', 'the_kin', 'vantom', 'waterfall_giant']
  .forEach((k) => { BOSS_ICON[k.toUpperCase() + '_BOSS'] = 'icons/boss_' + k + '.png'; });

function bossIcon(id) {
  if (!id) return '';
  const key = String(id).toUpperCase();
  const path = BOSS_ICON[key] || BOSS_ICON[key + '_BOSS'] || '';
  return path ? iconUrl(path) : '';
}

/* 顶栏当前 Boss 图标：还原原版 NTopBarBossIcon 的 85×85 头像 + _outline 轮廓图双层结构。
   两张图都放进 44×44（网页 0.5 倍为 22×22）KeepAspectCentered 框，轮廓在下层、染黑 17.65% 透明度。 */
function bossHudIcon(id) {
  const key = String(id || '').toLowerCase();
  if (!BLITZ_RUN_HISTORY_BOSSES.has(key)) return null;
  const base = `icons/blitz/run_history/${key}.png`;
  return { base, outline: base.replace(/\.png$/, '_outline.png') };
}

/* Boss 遭遇战中文名：优先用游戏本地化 encounters 表，未加载时退回内置表 */
function encounterBossTitle(id) {
  if (!id) return '';
  const base = String(id).replace(/^ENCOUNTER\./i, '');
  return ENCOUNTER_LOCALE[base + '.title'] || bossName(id) || base;
}

/* 本幕 Boss 列表：进阶 10 第三幕有第二 Boss，Mod 以 boss_ids=[第一, 第二] 提供；
   兼容只有 boss_id / 只有 second_boss_id 的状态。 */
function runBossIds(run) {
  if (!run) return [];
  const out = [];
  const push = (id) => {
    if (!id) return;
    const s = String(id);
    if (!out.some((x) => x.toUpperCase() === s.toUpperCase())) out.push(s);
  };
  if (Array.isArray(run.boss_ids)) run.boss_ids.forEach(push);
  push(run.boss_id);
  push(run.second_boss_id);
  return out;
}

/* 原版 second_boss_icon.tscn 使用 boss_map_point_placeholder.gdshader：
   out.rgb = mix(tint, gray * tint, 0.3)（gray=0.299R+0.587G+0.114B），alpha=原alpha*0.75。
   用 SVG feColorMatrix 精确还原（sRGB 空间线性矩阵）。 */
function bossSecondTintMatrix(color) {
  const m = String(color || '').trim().match(/^#?([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i);
  const tint = m ? [parseInt(m[1], 16) / 255, parseInt(m[2], 16) / 255, parseInt(m[3], 16) / 255] : [1, 1, 1];
  const lr = 0.299, lg = 0.587, lb = 0.114;
  const rows = [
    [0.3 * lr * tint[0], 0.3 * lg * tint[0], 0.3 * lb * tint[0], 0, 0.7 * tint[0]],
    [0.3 * lr * tint[1], 0.3 * lg * tint[1], 0.3 * lb * tint[1], 0, 0.7 * tint[1]],
    [0.3 * lr * tint[2], 0.3 * lg * tint[2], 0.3 * lb * tint[2], 0, 0.7 * tint[2]],
    [0, 0, 0, 0.75, 0],
  ];
  return rows.map((row) => row.map((v) => v.toFixed(5)).join(' ')).join(' ');
}

function applyBossSecondTint(color) {
  const node = document.getElementById('bossSecondTintMatrix');
  if (!node) return;
  const values = bossSecondTintMatrix(color);
  if (node.getAttribute('values') !== values) node.setAttribute('values', values);
}

function sameMapCoord(a, b) {
  return !!(a && b && Number(a.row) === Number(b.row) && Number(a.col) === Number(b.col));
}

function bossTopBarState(run) {
  const ids = runBossIds(run);
  if (!ids.length) return null;
  const map = (state && state.map) || {};
  const current = map.current_node || currentRoomNode();
  const firstName = encounterBossTitle(ids[0]);
  const secondId = ids[1] || '';
  const secondName = secondId ? encounterBossTitle(secondId) : '';
  // NTopBarBossIcon.ShouldOnlyShowSecondBossIcon：双 Boss 且当前地图点正是第一 Boss 节点时，只显示第二 Boss 图标
  const onlySecond = !!(secondId && map.second_boss_node && sameMapCoord(current, map.boss_node));
  const inBossRoom = currentRoomType() === 'Boss';
  // 原版 OnRoomEntered：Boss 房间隐藏顶栏 Boss 图标（首 Boss 节点例外，见上），胜利房也隐藏
  const visible = !inBossRoom || onlySecond;
  const shownId = onlySecond ? secondId : ids[0];
  const shownName = onlySecond ? secondName : firstName;
  const hasOverlay = !!secondId && !onlySecond;
  const atBossEnd = sameMapCoord(current, map.boss_node) || sameMapCoord(current, map.second_boss_node);
  const tint = atBossEnd ? (map.traveled_color || '#28231D') : (map.untraveled_color || '#877256');
  let title = shownName;
  let desc = t('BOSS.description', '在这个阶段的终点，你将和[gold]{BossName}[/gold]战斗。')
    .replace(/\{BossName\}/g, shownName);
  if (hasOverlay) {
    title = t('DOUBLE_BOSS.title', '{BossName1} & {BossName2}')
      .replace(/\{BossName1\}/g, firstName)
      .replace(/\{BossName2\}/g, secondName);
    desc = t('DOUBLE_BOSS.description', '在这个阶段的终点，将会和[gold]{BossName1}[/gold]与[gold]{BossName2}[/gold]战斗。')
      .replace(/\{BossName1\}/g, firstName)
      .replace(/\{BossName2\}/g, secondName);
  }
  return {
    ids,
    shownId,
    shownName,
    secondId: hasOverlay ? secondId : '',
    secondName: hasOverlay ? secondName : '',
    onlySecond,
    visible,
    hasOverlay,
    tint,
    title,
    desc,
  };
}

/* 地图 Boss 节点大图标：普通 Boss 来自游戏 *_boss_icon.png，
   三幕主 Boss（女王/仪式兽/饥饿巨兽）来自其地图 Spine 动画渲染的静态帧。 */
const BOSS_NODE_ICON = {};
['aeonglass', 'ceremonial_beast', 'kaiser_crab', 'knowledge_demon', 'lagavulin_matriarch',
  'queen', 'soul_fysh', 'test_subject', 'the_insatiable', 'the_kin', 'vantom', 'waterfall_giant']
  .forEach((k) => { BOSS_NODE_ICON[k.toUpperCase() + '_BOSS'] = 'icons/boss_node_' + k + '.png'; });

function bossNodeIconSrc(n) {
  const ids = runBossIds(state && state.run);
  const id = n && n.is_second_boss && ids[1] ? ids[1] : (ids[0] || '');
  const key = String(id || '').toUpperCase();
  const path = BOSS_NODE_ICON[key];
  return path ? iconUrl(path) : bossIconSrc();
}

/* 战斗数值图标：格挡盾 / 生命红心 / 费用球（费用球按职业取色） */
const ENERGY_ICON = {
  IRONCLAD: 'icons/icon_energy_ironclad.png',
  SILENT: 'icons/icon_energy_silent.png',
  DEFECT: 'icons/icon_energy_defect.png',
  REGENT: 'icons/icon_energy_regent.png',
  NECROBINDER: 'icons/icon_energy_necrobinder.png',
  FOOL: 'icons/icon_energy_fool.png',
  COLORLESS: 'icons/icon_energy_colorless.png',
};

function energyIcon() {
  const id = String((state.run && state.run.character_id) || '').toUpperCase();
  return iconUrl(ENERGY_ICON[id] || ENERGY_COLOR_ICON[id.toLowerCase()] || 'icons/icon_energy_colorless.png');
}

/* 愚者箭矢：对应游戏 NFoolCombatUi / NFoolArrowUi。
   弓始终显示；每个箭槽一根箭，可取回的显示彩色箭矢，已射出的只显示灰色剪影。
   偶数槽正放、奇数槽上下翻转，与游戏 _Ready 里的 FlipV 规则一致。 */
function arrowIsAvailable(arrow) {
  if (typeof arrow === 'string') return arrow.toLowerCase() === 'retrieved';
  return !!(arrow && (arrow.available || String(arrow.status || '').toLowerCase() === 'retrieved'));
}

function arrowHoverDesc(away, availableCount) {
  const title = (LOCALE && LOCALE['ARROW.title']) || '箭矢';
  const raw = (LOCALE && LOCALE[away ? 'ARROW.missing.description' : 'ARROW.description']) || '';
  let desc = raw ? raw.split('{ShowArrowCount:')[0].trim() : '';
  const countRaw = (LOCALE && LOCALE['ARROW.count']) || '';
  if (countRaw) {
    const count = relicResolveTemplate(countRaw, { Arrows: availableCount });
    if (count) desc += (desc ? ' ' : '') + count;
  } else if (!desc) {
    desc = away ? '箭矢目前扎穿了一名目标。攻击那名敌人来使箭矢松脱。' : '可以发射箭矢来扎穿一名目标。';
    desc += availableCount > 0 ? `（你有${availableCount}支箭矢）` : '（你没有箭矢）';
  }
  return { title, desc };
}

/* 愚者旋律图标：对应游戏 NFoolCombatSymbol 与 NFoolCombatUi.SetMelodyAmounts。
   三个旋律按 CardTag 顺序（Wah < Cho < Ki）排序后放在弓弦槽位上：
   1 个在中间 Pos2，2 个在 Pos1/Pos3，3 个在 Pos0/Pos2/Pos4。 */
const FOOL_MELODY_DEFS = [
  { key: 'WAH', field: 'wah_played', src: 'icons/fool_symbol_wah.png', glow: '255, 0, 92', fallbackTitle: '哇 旋律', fallbackDesc: '打出“哇”卡牌时，在本回合中激活。' },
  { key: 'CHO', field: 'cho_played', src: 'icons/fool_symbol_cho.png', glow: '0, 0, 153', fallbackTitle: '啾 旋律', fallbackDesc: '打出“啾”卡牌时，在本回合中激活。' },
  { key: 'KI', field: 'ki_played', src: 'icons/fool_symbol_ki.png', glow: '255, 0, 0', fallbackTitle: '叽 旋律', fallbackDesc: '打出“叽”卡牌时，在本回合中激活。' },
];
const FOOL_MELODY_POS = [[14, 65], [26, 86], [41, 120], [26, 155], [14, 173]];
const FOOL_MELODY_SPOTS = { 1: [2], 2: [1, 3], 3: [0, 2, 4] };

function foolHeldMelodies(player) {
  const raw = (player && player.melody) || {};
  return FOOL_MELODY_DEFS.filter((d) => !!raw[d.field]);
}

function foolMelodyHtml(player) {
  const held = foolHeldMelodies(player);
  if (!held.length) return '';
  const spots = FOOL_MELODY_SPOTS[Math.min(held.length, 3)] || [];
  return held.map((d, i) => {
    const pos = FOOL_MELODY_POS[spots[i] ?? 2];
    const left = (pos[0] / 89 * 100).toFixed(2);
    const top = (pos[1] / 240 * 100).toFixed(2);
    const cls = `melody-symbol melody-${d.key.toLowerCase()}`;
    /* 不再给单颗旋律图标挂独立提示：悬停任意旋律图标都落到弓的 data-tip-keywords，统一显示全部已激活旋律 */
    return `<span class="${cls}" style="left:${left}%;top:${top}%;--melody-glow:${d.glow}" aria-hidden="true"><i class="melody-glow" aria-hidden="true"></i><img class="melody-icon" src="${iconUrl(d.src)}" alt="" draggable="false" /></span>`;
  }).join('');
}

function foolMelodyTipAttr(player) {
  const held = foolHeldMelodies(player);
  if (!held.length) return 'data-tip-keywords=""';
  const terms = held.map((d) => {
    const title = (LOCALE && LOCALE[`${d.key}_MELODY.title`]) || d.fallbackTitle;
    return `[gold]${title}[/gold]`;
  }).join('');
  return `data-tip-keywords="${esc(terms)}"`;
}

function combatArrowsHtml(player) {
  const arrows = Array.isArray(player && player.arrows) ? player.arrows : [];
  const charId = String((state && state.run && state.run.character_id) || '').toUpperCase();
  const melodyHtml = foolMelodyHtml(player);
  if (charId !== 'FOOL' && !arrows.length && !melodyHtml) return '';
  const availableCount = arrows.filter(arrowIsAvailable).length;
  const slots = arrows.map((arrow, i) => {
    const away = !arrowIsAvailable(arrow);
    const tip = arrowHoverDesc(away, availableCount);
    return `<span class="arrow-slot${away ? ' away' : ''}${i % 2 ? ' flip' : ''}" tabindex="0" data-tip-title="${esc(tip.title)}" data-tip-desc="${esc(tip.desc)}"><img class="arrow-stroke" src="${iconUrl('icons/fool_arrow_stroke.png')}" alt="" draggable="false" /><img class="arrow-visual" src="${iconUrl('icons/fool_arrow.png')}" alt="" draggable="false" /></span>`;
  }).join('');
  const tip = arrowHoverDesc(false, availableCount);
  const label = `${tip.title}，可用 ${availableCount}/${arrows.length}`;
  return `<span class="arrows" role="img" aria-label="${esc(label)}" data-tip-title="${esc(tip.title)}" data-tip-desc="${esc(tip.desc)}"><span class="fool-bow-wrap" tabindex="0" ${foolMelodyTipAttr(player)}><img class="ico-inline fool-bow" src="${iconUrl('icons/fool_bow.png')}" alt="" draggable="false" />${melodyHtml}</span>${slots ? `<span class="arrow-slots">${slots}</span>` : ''}</span>`;
}

/* 卡牌费用图标按卡牌自己的牌池取色，不完全跟当前角色一致。
   /api/data/cards 的 color 字段给出常规牌池；少数事件牌在游戏里用 VisualCardPool 覆盖了外观牌池，需要单独补表。 */
const ENERGY_COLOR_ICON = {
  ironclad: 'icons/icon_energy_ironclad.png',
  silent: 'icons/icon_energy_silent.png',
  defect: 'icons/icon_energy_defect.png',
  regent: 'icons/icon_energy_regent.png',
  necrobinder: 'icons/icon_energy_necrobinder.png',
  fool: 'icons/icon_energy_fool.png',
  colorless: 'icons/icon_energy_colorless.png',
  curse: 'icons/icon_energy_colorless.png',
  status: 'icons/icon_energy_colorless.png',
  quest: 'icons/icon_energy_colorless.png',
  event: 'icons/icon_energy_colorless.png',
  token: 'icons/icon_energy_colorless.png',
};
const CARD_VISUAL_COLOR_OVERRIDE = {
  CALTROPS: 'silent',
  DISTRACTION: 'silent',
  OUTMANEUVER: 'silent',
  CLASH: 'ironclad',
  DUAL_WIELD: 'ironclad',
  ENTRENCH: 'ironclad',
  HELLO_WORLD: 'defect',
  REBOUND: 'defect',
  RIP_AND_TEAR: 'defect',
  STACK: 'defect',
};
let CARD_ENERGY_COLOR = Object.create(null);

async function loadCardEnergyColors() {
  try {
    const idx = await loadCardMeta();
    if (!idx) return;
    const next = Object.create(null);
    for (const c of idx.values()) {
      if (c && c.id) next[String(c.id).toUpperCase()] = String(c.color || '').toLowerCase();
    }
    if (Object.keys(next).length) {
      CARD_ENERGY_COLOR = next;
      render();
    }
  } catch (e) {
    console.warn('[cards] 加载卡牌颜色失败', e);
  }
}

function cardEnergyIcon(card) {
  const id = String((card && card.card_id) || '').toUpperCase();
  const color = CARD_VISUAL_COLOR_OVERRIDE[id] || CARD_ENERGY_COLOR[id] || String((card && card.color) || '').toLowerCase();
  if (color && ENERGY_COLOR_ICON[color]) return iconUrl(ENERGY_COLOR_ICON[color]);
  // 卡牌表还没加载完时先按稀有度兜底：事件 / 诅咒 / 状态 / 任务牌都用无色费用球
  const rar = cardRarity(card);
  if (rar === 'event' || rar === 'curse' || rar === 'status' || rar === 'quest' || rar === 'special' || rar === 'ancient') {
    return iconUrl(ENERGY_COLOR_ICON.colorless);
  }
  return energyIcon();
}

/* 角色头像与 buff 图标：都从游戏 pck 里解出来的原图 */
const CHAR_ICON = {
  IRONCLAD: 'ironclad',
  SILENT: 'silent',
  DEFECT: 'defect',
  REGENT: 'regent',
  NECROBINDER: 'necrobinder',
  FOOL: 'fool',
};

function charIcon(id) {
  const key = String(id || '').toUpperCase();
  return CHAR_ICON[key] ? iconUrl('icons/char_' + CHAR_ICON[key] + '.png') : '';
}

function powerIcon(id) {
  const slug = String(id || '').toLowerCase();
  if (!/^[a-z0-9_]+$/.test(slug)) return '';
  return iconUrl('icons/power/' + slug + '.png');
}

/* 能力层数的显示规则见 PowerModel.StackType + NPower.RefreshAmount：
   只有 StackType.Counter 才显示 DisplayAmount；Single / None 一律不显示数字。
   旧接口拿不到 stack_type 时保留 -1 兜底判断。 */
const SIGNED_AMOUNT_POWER = new Set(['STRENGTH_POWER', 'DEXTERITY_POWER', 'FOCUS_POWER']);

function powerAmount(x) {
  const pid = String(x.power_id || '').toUpperCase();
  const amt = x.display_amount != null ? x.display_amount : x.amount;
  if (amt == null) return null;
  const meta = powerMetaIndex && powerMetaIndex.get(pid);
  if (meta) {
    return String(meta.stack_type || '').toLowerCase() === 'counter' ? amt : null;
  }
  if (String(amt) === '-1' && !SIGNED_AMOUNT_POWER.has(pid)) return null;
  return amt;
}

/* buff 药丸：玩家和敌人共用；图标模式下只留图标 + 层数，图标缺失时退回名字 */
/* 旧版 Mod 的 description 取的是 PowerModel.Description（静态通用文案，可能写死 150 之类），
   而游戏内实际悬停的是 PowerModel.HoverTips：有 smartDescription 时用实时 Amount/OwnerName 填入。
   这里兼容旧 Mod：识别出仍是通用文案且存在 smartDescription 时，按实时状态还原成智能文案。 */
function resolvePowerDescriptionText(desc, x, ownerInfo) {
  const raw = String(desc || '');
  const pid = String((x && x.power_id) || '').toUpperCase();
  const dumb = pid && GLOSSARY_LOCALE ? GLOSSARY_LOCALE[pid + '.description'] : null;
  const smart = pid && GLOSSARY_LOCALE ? GLOSSARY_LOCALE[pid + '.smartDescription'] : null;
  let text = raw;
  if (typeof dumb === 'string' && typeof smart === 'string' && smart && raw === dumb) {
    const amt = x && x.amount != null ? x.amount : 1;
    const players = (state && state.combat && Array.isArray(state.combat.players)) ? state.combat.players.length : 1;
    const resolved = relicResolveTemplate(smart, {
      Amount: amt,
      DisplayAmount: x && x.display_amount != null ? x.display_amount : amt,
      OwnerName: (ownerInfo && ownerInfo.name) || '',
      OnPlayer: !!(ownerInfo && ownerInfo.isPlayer),
      IsMultiplayer: !!(state && state.multiplayer),
      PlayerCount: Math.max(1, Number(players) || 1),
    }, 0);
    // 只有占位符全部能还原时才采用；缺变量的智能文案保持原样，避免露出 {Block} 之类模板
    if (resolved && resolved.indexOf('{') < 0 && resolved.indexOf('}') < 0) text = resolved;
  }
  if (text.indexOf('{') < 0) return text;
  const char = String((state && state.run && state.run.character_id) || '').toLowerCase();
  const amount = x && x.amount != null ? x.amount : 1;
  return relicResolveTemplate(text, {
    energyPrefix: char || 'colorless',
    Amount: amount,
  }, 0);
}

function powerChip(x, ownerInfo) {
  const name = esc(x.name || x.power_id);
  const amt = powerAmount(x);
  const showAmt = amt != null;
  const ico = powerIcon(x.power_id);
  const cls = 'chip power' + (ico ? ' ico-only' : '') + (ico && !showAmt ? ' solo' : '');
  const desc = resolvePowerDescriptionText(x.description, x, ownerInfo);
  const pid = String(x.power_id || '').toUpperCase();
  const debuffCls = x.is_debuff ? ' is-debuff' : '';
  return `<span class="${cls}" tabindex="0" data-tip-kind="effect"${pid ? ` data-tip-decl="power:${esc(pid)}"` : ''} data-tip-title="${name}" data-tip-desc="${esc(desc)}">${ico ? `<img src="${ico}" alt="" onerror="this.remove();this.parentNode.classList.remove('ico-only','solo')" />` : ''}<span class="pn">${name}</span>${showAmt ? `<b class="pv${debuffCls}">${amt}</b>` : ''}</span>`;
}

/* 悬停提示：名字 + 描述。描述里出现的关键词直接自动展开成后续提示框，
   递归列出后续所有关键词，不需要再悬停关键词。 */
const hoverTipEl = document.getElementById('hoverTip');
const hoverTipExtraEl = document.getElementById('hoverTipExtra');
let hoverTipTarget = null;

function positionHoverTip(el) {
  if (!hoverTipEl || !el) return;
  const topbar = el.getAttribute && el.getAttribute('data-tip-layout') === 'topbar';
  hoverTipEl.classList.toggle('topbar-tip', !!topbar);
  const gap = 8, margin = 8;
  const r = el.getBoundingClientRect();
  const t = hoverTipEl.getBoundingClientRect();
  if (topbar) {
    // 对齐游戏各顶栏控件的 OnFocus 定位：提示框固定 180px，左列左对齐、右侧按钮右对齐。
    const align = el.getAttribute('data-tip-align') || 'left';
    let left = align === 'right' ? r.right - t.width : r.left;
    if (align !== 'right' && el.classList.contains('char')) {
      // 头像可见底框 36×34 居中在 44px 宽的 PortraitContainer 内，游戏提示框对齐底框左缘。
      const av = el.querySelector('.char-avatar');
      const ar = av && av.getBoundingClientRect();
      left = ar ? ar.left + (ar.width - 36) / 2 : r.left + (r.width - 36) / 2;
    }
    const row = el.closest('.top-inner');
    let top;
    if (row) {
      const rr = row.getBoundingClientRect();
      const scale = rr.height > 0 ? rr.height / 40 : 1;
      const y = Number(el.getAttribute('data-tip-anchor-y')) || 50;
      top = rr.top + y * scale;
    } else {
      // 移动端底栏（药水和工具按钮）：游戏底栏位置不存在，优先下方，放不下改到上方。
      top = r.bottom + 10;
      if (top + t.height > window.innerHeight - margin) top = r.top - t.height - 10;
    }
    left = Math.max(margin, Math.min(left, window.innerWidth - t.width - margin));
    // 游戏 CorrectVerticalOverflow：超出视口底部时贴底，不翻到上方。
    if (row && top + t.height > window.innerHeight - 4) top = window.innerHeight - t.height - 4;
    if (top < 4) top = 4;
    hoverTipEl.style.left = Math.round(left) + 'px';
    hoverTipEl.style.top = Math.round(top) + 'px';
    return;
  }
  let left = r.left + r.width / 2 - t.width / 2;
  left = Math.max(margin, Math.min(left, window.innerWidth - t.width - margin));
  let top = r.bottom + gap;
  if (top + t.height > window.innerHeight - margin) top = r.top - t.height - gap;
  if (top < margin) top = margin;
  hoverTipEl.style.left = Math.round(left) + 'px';
  hoverTipEl.style.top = Math.round(top) + 'px';
}

function positionHoverTipExtra() {
  if (!hoverTipExtraEl || hoverTipExtraEl.hidden || !hoverTipEl) return;
  const topbar = hoverTipExtraEl.classList.contains('topbar-tips');
  const gap = topbar ? 2.5 : 8, margin = 8;
  const pr = hoverTipEl.getBoundingClientRect();
  const er = hoverTipExtraEl.getBoundingClientRect();
  // 后续提示框和主提示框上下排列，左对齐；下方放不下才改放主提示框上方。
  let left = Math.max(margin, Math.min(pr.left, window.innerWidth - er.width - margin));
  let top = pr.bottom + gap;
  if (top + er.height > window.innerHeight - margin) {
    const above = pr.top - er.height - gap;
    if (above >= margin) top = above;
    else top = Math.max(margin, window.innerHeight - margin - er.height);
  }
  hoverTipExtraEl.style.left = Math.round(left) + 'px';
  hoverTipExtraEl.style.top = Math.round(top) + 'px';
}

function hoverTipContent(el) {
  const kw = el.getAttribute('data-kw');
  if (kw) {
    const preferCard = el.getAttribute('data-kw-prefer-card') === '1';
    const entry = glossaryEntry(kw, preferCard);
    return { title: kw, desc: glossaryDescription(kw, entry), entry, cardLinks: null };
  }
  const title = el.getAttribute('data-tip-title') || '';
  const kind = el.getAttribute('data-tip-kind') || '';
  const primary = glossaryIndex().get(title);
  const isRelic = kind === 'relic' || (!kind && primary && primary.kind === 'relic');
  const entry = kind === 'card' ? cardGlossaryIndex().get(title)
    : kind === 'effect' ? primary
    : glossaryEntry(title, false);
  const cardLinks = isRelic ? relicCardLinks(entry) : null;
  let declKind = '', declId = '';
  const declRaw = el.getAttribute('data-tip-decl') || '';
  if (declRaw) {
    const p = declRaw.indexOf(':');
    if (p > 0) { declKind = declRaw.slice(0, p); declId = declRaw.slice(p + 1); }
  }
  if (!declKind) {
    if (kind === 'card' && entry && entry.id) { declKind = 'card'; declId = entry.id; }
    else if (isRelic && entry && entry.id) { declKind = 'relic'; declId = entry.id; }
    else if (kind === 'effect' && entry && entry.kind === 'effect' && /_power$/i.test(String(entry.id || ''))) {
      declKind = 'power'; declId = String(entry.id).toUpperCase();
    }
  }
  return { title, desc: el.getAttribute('data-tip-desc') || '', entry, cardLinks, declKind, declId,
    upgraded: el.getAttribute('data-tip-upgraded') === '1',
    runtimeText: el.getAttribute('data-tip-runtime') || '',
    cardType: el.getAttribute('data-tip-card-type') || '' };
}

function glossaryIcons(entry) {
  if (!entry) return [];
  const id = String(entry.id || '').toLowerCase();
  if (!/^[a-z0-9_]+$/.test(id)) return [];
  if (entry.kind === 'effect') {
    if (id.endsWith('_power')) return [powerIcon(id)];
    if (id.endsWith('_orb')) return [iconUrl(`icons/orbs/${id}.png`)];
  }
  if (entry.kind === 'static') {
    if (id === 'wah_melody') return [iconUrl('icons/melody_wah.png')];
    if (id === 'cho_melody') return [iconUrl('icons/melody_cho.png')];
    if (id === 'ki_melody') return [iconUrl('icons/melody_ki.png')];
    if (id === 'melody') return [iconUrl('icons/melody_wah.png'), iconUrl('icons/melody_cho.png'), iconUrl('icons/melody_ki.png')];
  }
  return [];
}

function glossaryIconByTitle(title, entry) {
  return glossaryIcons(entry !== undefined ? entry : glossaryIndex().get(title));
}

function hoverTipTitleHtml(title, entry) {
  const icons = glossaryIconByTitle(title, entry);
  return `<div class="hovertip-title"><span>${esc(title)}</span>${icons.map((src) =>
    `<img class="hovertip-icon" src="${esc(src)}" alt="" onerror="this.remove()" />`
  ).join('')}</div>`;
}

function fillHoverTip(box, title, desc, entry) {
  if (!box) return false;
  if (!title && !desc) {
    box.hidden = true;
    return false;
  }
  box.innerHTML = (title ? hoverTipTitleHtml(title, entry) : '')
    + (desc ? `<div class="hovertip-desc">${rich(desc, relicCardLinks(entry))}</div>` : '');
  box.hidden = false;
  return true;
}

/* 预声明提示列表：由 Mod 的 /data/hover-tips 接口提供（models / dynamic_models / dynamic_rules）。
   HoverTipFactory.FromPower<T>() → PowerModel.GetDumbHoverTip（canonical，Amount=1），
   其中 description 使用 powers 本地化表的通用 .description（而不是 smartDescription）。 */
function modelLocaleTable(kind) {
  if (kind === 'card') return CARD_LOCALE;
  if (kind === 'potion') return POTION_LOCALE;
  if (kind === 'relic') return RELIC_LOCALE;
  if (kind === 'enchantment') return ENCHANTMENT_LOCALE;
  if (kind === 'keyword') return KEYWORD_LOCALE;
  if (kind === 'static') return LOCALE;
  return GLOSSARY_LOCALE; // power / orb / affliction
}

/* 模型是否有可用的完整预声明提示表（动态模型退回到描述扫描兜底）。 */
function hasPredeclaredTips(kind, id) {
  if (!kind || !id) return false;
  const table = (MODEL_HOVER_TIPS || {})[kind];
  if (!table) return false;
  const key = String(id).toUpperCase();
  if (!Object.prototype.hasOwnProperty.call(table, key)) return false;
  const dyn = ((MODEL_HOVER_TIPS_DYNAMIC || {})[kind]) || [];
  return dyn.indexOf(key) < 0;
}

function resolveDeclaredTip(item) {
  if (!item || !item.kind || !item.id) return null;
  const kind = item.kind;
  const id = String(item.id).toUpperCase();
  const table = modelLocaleTable(kind);
  const rawTitle = table[id + '.title'];
  if (typeof rawTitle !== 'string' || !rawTitle) return null;
  let title = textOnly(rawTitle);
  if (!title || /[{}]/.test(title)) return null;
  const rawDesc = typeof table[id + '.description'] === 'string' ? table[id + '.description'] : '';
  const char = String((state && state.run && state.run.character_id) || '').toLowerCase();
  let entry = null;
  let desc = '';
  const vars = { energyPrefix: char || 'colorless' };
  if (item.amount != null) vars.Amount = item.amount;

  if (kind === 'card') {
    entry = { kind: 'card', id, desc: rawDesc };
    const fake = Number(item.fakeUpgrade || 0);
    const meta = cardMetaIndex && cardMetaIndex.get(id);
    if (fake > 0) {
      // Wither 的 FakeUpgrade：标题追加 +N，伤害从 3 起每级 +3。
      if (!/\+/.test(title)) title += '+' + fake;
      const raw = (meta && meta.description_raw) ? String(meta.description_raw) : rawDesc;
      desc = relicResolveTemplate(raw, { Damage: 3 + 3 * fake, energyPrefix: char || 'colorless' }, 0);
      const unplayable = textOnly(KEYWORD_LOCALE['UNPLAYABLE.title'] || '');
      if (meta && Array.isArray(meta.keywords)
          && meta.keywords.some((k) => String(k).toLowerCase() === 'unplayable')
          && unplayable && desc.indexOf(unplayable) < 0) {
        desc = unplayable + '。 ' + desc;
      }
    } else if (item.upgrade) {
      if (!/\+$/.test(title)) title += '+';
      desc = (meta && meta.upgrade && meta.upgrade.description)
        ? String(meta.upgrade.description)
        : glossaryDescription(title, entry, null, { canonicalCard: true });
    } else {
      desc = glossaryDescription(title, entry, null, { canonicalCard: true });
    }
  } else if (kind === 'power') {
    entry = { kind: 'effect', id: id.toLowerCase(), desc: rawDesc };
    desc = glossaryDescription(title, entry, Object.assign({}, vars, { Amount: item.amount != null ? item.amount : 1, energyPrefix: 'colorless' }), null);
  } else if (kind === 'orb') {
    entry = { kind: 'effect', id: id.toLowerCase(), desc: rawDesc };
    desc = glossaryDescription(title, entry, vars, null);
  } else if (kind === 'affliction') {
    entry = { kind: 'effect', id: id.toLowerCase(), desc: rawDesc };
    desc = glossaryDescription(title, entry, Object.assign({}, vars, { Amount: item.amount != null ? item.amount : 1 }), null);
  } else if (kind === 'enchantment') {
    entry = { kind: 'enchantment', id, desc: rawDesc };
    desc = glossaryDescription(title, entry, Object.assign({}, vars, { Amount: item.amount != null ? item.amount : 1 }), null);
  } else if (kind === 'keyword') {
    entry = { kind: 'keyword', id, desc: rawDesc };
    desc = glossaryDescription(title, entry, vars, null);
  } else if (kind === 'static') {
    entry = { kind: 'static', id, desc: rawDesc };
    // 静态提示里少数带动态变量的模板（如 Glam 的 ReplayDynamic Times=1）
    if (/\{Times\}/.test(rawDesc)) vars.Times = 1;
    desc = glossaryDescription(title, entry, vars, null);
  } else if (kind === 'potion') {
    entry = { kind: 'potion', id, desc: rawDesc };
    desc = rawDesc ? potionResolveDescription({ potion_id: id, description: rawDesc }) : '';
  } else if (kind === 'relic') {
    entry = { kind: 'relic', id, desc: rawDesc };
    desc = rawDesc ? relicResolveDescription({ relic_id: id, name: title, description: rawDesc }) : '';
  } else {
    return null;
  }
  return {
    title, desc, entry,
    declKind: kind, declId: id,
    withTips: !!item.withTips,
    withSelf: item.withSelf !== 0,
  };
}

function dynamicRuleFor(kind, id) {
  if (!kind || !id) return null;
  const table = (MODEL_DYNAMIC_RULES || {})[kind];
  if (!table) return null;
  return table[String(id).toUpperCase()] || null;
}

function stateDeckCards() {
  return (state && state.run && Array.isArray(state.run.deck)) ? state.run.deck : [];
}

function stateRelicIdSet() {
  const list = (state && state.run && (state.run.relics || state.run.relic_ids)) || [];
  const out = new Set();
  for (const r of list) {
    if (!r) continue;
    const id = typeof r === 'string' ? r : (r.relic_id || r.id || '');
    if (id) out.add(String(id).toUpperCase());
  }
  return out;
}

function inferDefendCardId(fallback) {
  const ch = String((state && state.run && state.run.character_id) || '').toUpperCase();
  if (ch) {
    const wanted = 'DEFEND_' + ch;
    if (!cardMetaIndex || cardMetaIndex.has(wanted)) return wanted;
  }
  return fallback || 'DEFEND_IRONCLAD';
}

function inferWitheringPresenceLevel() {
  const chunks = [];
  const pushCards = (list) => {
    if (!Array.isArray(list)) return;
    for (const c of list) {
      if (!c) continue;
      chunks.push([c.name, c.card_id, c.resolved_rules_text, c.rules_text, c.line].filter(Boolean).join(' '));
    }
  };
  if (state) {
    pushCards(state.run && state.run.deck);
    pushCards(state.combat && state.combat.hand);
    const av = state.view || {};
    pushCards(av.combat && av.combat.hand);
    for (const k of ['draw', 'discard', 'exhaust']) {
      pushCards(av.combat && av.combat[k]);
      pushCards(av.run && av.run.piles && av.run.piles[k]);
      pushCards(state.combat && state.combat[k]);
    }
  }
  let level = 0;
  for (const s of chunks) {
    if (!/凋萎/.test(s)) continue;
    if (/凋萎\+2/.test(s) || /凋萎[^。]{0,40}9点伤害/.test(s)) return 2;
    if (/凋萎\+1/.test(s) || /凋萎[^。]{0,40}6点伤害/.test(s)) level = Math.max(level, 1);
  }
  return level;
}

/* 反编译得到的动态模型规则：运行时字段决定 ExtraHoverTips 的 8 个模型。 */
function dynamicRuleItems(rule, ctx) {
  if (!rule) return [];
  ctx = ctx || {};
  const type = rule.type || '';
  if (type === 'fasten') {
    return [
      { kind: 'static', id: 'BLOCK' },
      { kind: 'card', id: inferDefendCardId(rule.fallback) },
    ];
  }
  if (type === 'mad_science') {
    const items = [];
    const text = String(ctx.runtimeText || '');
    let rider = '';
    if (/虚弱|易伤/.test(text)) rider = 'Sapping';
    else if (/紧勒/.test(text) || (/每打出一张牌/.test(text) && /失去/.test(text))) rider = 'Choking';
    else if (/力量/.test(text) && /敏捷/.test(text)) rider = 'Expertise';
    for (const p of ((rider && rule.riders && rule.riders[rider]) || [])) {
      items.push({ kind: 'power', id: p });
    }
    if (rule.energy) items.push({ kind: 'static', id: 'ENERGY' });
    if (rule.blockType && String(ctx.cardType || '') === rule.blockType) {
      items.push({ kind: 'static', id: 'BLOCK' });
    }
    if (ctx.upgraded) {
      for (const kw of (rule.upgradeKeywords || [])) items.push({ kind: 'keyword', id: kw });
    }
    return items;
  }
  if (type === 'withering_presence') {
    return [{
      kind: 'card',
      id: rule.card || 'WITHER',
      withTips: 1,
      fakeUpgrade: inferWitheringPresenceLevel(),
    }];
  }
  if (type === 'archaic_tooth') {
    const cards = stateDeckCards();
    const ids = new Set(cards.map((c) => String((c && c.card_id) || '').toUpperCase()));
    const pairs = rule.pairs || [];
    const pair = pairs.find(([s, a]) => ids.has(a) && !ids.has(s))
      || pairs.find(([, a]) => ids.has(a));
    if (!pair) return [];
    const hit = cards.find((c) => String((c && c.card_id) || '').toUpperCase() === pair[1]);
    const up = hit && (hit.upgraded || /\+/.test(String(hit.name || ''))) ? 1 : 0;
    return [
      { kind: 'card', id: pair[0], withSelf: 0, upgrade: up },
      { kind: 'card', id: pair[0], upgrade: up },
      { kind: 'card', id: pair[1], withSelf: 0, upgrade: up },
      { kind: 'card', id: pair[1], upgrade: up },
    ];
  }
  if (type === 'dusty_tome') {
    const excluded = new Set((rule.exclude || []).map((x) => String(x).toUpperCase()));
    const hits = stateDeckCards().filter((c) => {
      if (!c) return false;
      const id = String(c.card_id || '').toUpperCase();
      if (!id || excluded.has(id)) return false;
      const rarity = String(c.rarity || ((cardMetaIndex && cardMetaIndex.get(id) || {}).rarity) || '');
      return rarity.toLowerCase() === 'ancient';
    });
    const hit = hits[hits.length - 1];
    if (!hit) return [];
    const cardId = String(hit.card_id || '').toUpperCase();
    return [
      { kind: 'card', id: cardId, withSelf: 0 },
      { kind: 'card', id: cardId, upgrade: 1 },
    ];
  }
  if (type === 'touch_of_orobas') {
    const owned = stateRelicIdSet();
    const pairs = rule.pairs || [];
    const pair = pairs.find(([s, u]) => owned.has(u) && !owned.has(s))
      || pairs.find(([, u]) => owned.has(u));
    if (!pair) return [];
    return [
      { kind: 'relic', id: pair[0], withTips: 1 },
      { kind: 'relic', id: pair[1], withTips: 1 },
    ];
  }
  if (type === 'stolen_card') {
    return [];
  }
  return [];
}

/* 按文本中 [gold]关键词[/gold]、[purple]华彩[/purple] 等词条标记的出现顺序收集词条；
   用 seen 去重并阻止循环引用。 */
function glossaryTermsInText(text) {
  const out = [];
  const seen = new Set();
  const src = String(text || '');
  const re = /\[(gold|blue|red|purple|green|orange|aqua|pink|yellow)\]([^\[\]]+)\[\/\1\]/gi;
  let m;
  while ((m = re.exec(src))) {
    const title = textOnly(m[2]);
    if (!title || seen.has(title)) continue;
    if (!glossaryIndex().has(title) && !enchantmentGlossaryIndex().has(title)) continue;
    seen.add(title);
    out.push({ title, tag: m[1].toLowerCase() });
  }
  return out;
}

function buildRelatedTips(desc, primaryTitle, cardLinks, declKind, declId, opts) {
  const list = [];
  const seen = new Set();
  if (primaryTitle) seen.add(textOnly(primaryTitle));
  const predeclared = hasPredeclaredTips(declKind, declId);
  const walk = (raw, depth) => {
    if (depth > 8) return;
    for (const term of glossaryTermsInText(raw)) {
      const title = term.title;
      if (seen.has(title)) continue;
      seen.add(title);
      const entry = glossaryEntry(title, !!(cardLinks && cardLinks.has(title)), term.tag === 'purple');
      const d = glossaryDescription(title, entry);
      if (!d) continue;
      list.push({ title, desc: d, entry });
      walk(d, depth + 1);
    }
  };
  const addDeclared = (kind, id, depth, ctx) => {
    if (!kind || !id || depth > 8) return;
    ctx = ctx || {};
    const table = (MODEL_HOVER_TIPS || {})[kind];
    const rule = dynamicRuleFor(kind, id);
    const items = rule
      ? dynamicRuleItems(rule, ctx)
      : (table && table[String(id).toUpperCase()]);
    if (!Array.isArray(items) || !items.length) return;
    const upgraded = kind === 'card' && !!ctx.upgraded;
    const exclude = ctx.exclude || null;
    for (const item of items) {
      if (item.when === 'up' && !upgraded) continue;
      if (item.when === 'base' && upgraded) continue;
      if (exclude && item.kind === 'keyword' && exclude.indexOf(item.id) >= 0) continue;
      const r = resolveDeclaredTip(item);
      if (!r) continue;
      const recurse = !!(item.withTips || item.kind === 'enchantment' || item.kind === 'affliction' || item.withSelf === 0);
      const childCtx = { upgraded: !!item.upgrade, exclude: item.exclude || null };
      if (item.withSelf !== 0 && r.title && !seen.has(r.title)) {
        seen.add(r.title);
        list.push({ title: r.title, desc: r.desc, entry: r.entry });
        if (recurse) addDeclared(item.kind, item.id, depth + 1, childCtx);
        if (!predeclared && r.desc) walk(r.desc, depth + 1);
      } else if (recurse) {
        addDeclared(item.kind, item.id, depth + 1, childCtx);
      }
    }
  };
  addDeclared(declKind, declId, 0, {
    upgraded: !!(opts && opts.upgraded),
    runtimeText: (opts && opts.runtimeText) || '',
    cardType: (opts && opts.cardType) || '',
  });
  // 有模型 ID 且预声明列表已知时完全按游戏 HoverTips 显示；无模型上下文或动态模型才扫描描述兜底。
  if (!predeclared) walk(desc, 0);
  return list;
}

function renderRelatedTips(list) {
  if (!hoverTipExtraEl) return;
  const topbar = !!(hoverTipTarget && hoverTipTarget.getAttribute && hoverTipTarget.getAttribute('data-tip-layout') === 'topbar');
  hoverTipExtraEl.classList.toggle('topbar-tips', topbar);
  if (!list.length) {
    hoverTipExtraEl.hidden = true;
    hoverTipExtraEl.innerHTML = '';
    return;
  }
  hoverTipExtraEl.innerHTML = list.map((it) =>
    `<div class="hovertip${topbar ? ' topbar-tip' : ''}">${hoverTipTitleHtml(it.title, it.entry)}${it.desc ? `<div class="hovertip-desc">${rich(it.desc)}</div>` : ''}</div>`
  ).join('');
  hoverTipExtraEl.hidden = false;
  positionHoverTipExtra();
}

function showHoverTip(el) {
  if (!hoverTipEl || !el) return;
  const historyKey = el.getAttribute && el.getAttribute('data-tip-history');
  if (historyKey) {
    const m = /^(\d+):(\d+)$/.exec(historyKey);
    const entry = m ? mapHistory[`${m[1]}:${m[2]}`] : null;
    if (entry && entry.player_stats) {
      hoverTipTarget = el;
      hoverTipEl.classList.add('map-history-tip');
      hoverTipEl.innerHTML = mapHistoryTipHtml(entry);
      hoverTipEl.hidden = false;
      positionHoverTip(el);
      renderRelatedTips([]);
      return;
    }
    hideHoverTip();
    return;
  }
  hoverTipEl.classList.remove('map-history-tip');
  const { title, desc, entry, cardLinks, declKind, declId, upgraded, runtimeText, cardType } = hoverTipContent(el);
  const tipOpts = { upgraded: !!upgraded, runtimeText: runtimeText || '', cardType: cardType || '' };
  let mainTitle = title, mainDesc = desc, mainEntry = entry;
  let related = [];
  const kwSource = el.getAttribute && el.getAttribute('data-tip-keywords');
  if (kwSource != null && !title && !desc) {
    const list = buildRelatedTips(kwSource, '', null, declKind, declId, tipOpts);
    if (!list.length) {
      hideHoverTip();
      return;
    }
    mainTitle = list[0].title;
    mainDesc = list[0].desc;
    mainEntry = list[0].entry;
    related = list.slice(1);
  } else {
    if (!title && !desc) return;
    related = buildRelatedTips(desc, title, cardLinks, declKind, declId, tipOpts);
    if (el.getAttribute && el.getAttribute('data-tip-static') === '1') related = [];
  }
  hoverTipTarget = el;
  fillHoverTip(hoverTipEl, mainTitle, mainDesc, mainEntry);
  positionHoverTip(el);
  renderRelatedTips(related);
}

function hideHoverTip() {
  hoverTipTarget = null;
  if (hoverTipEl) hoverTipEl.hidden = true;
  if (hoverTipExtraEl) hoverTipExtraEl.hidden = true;
}

function repositionHoverTips() {
  if (!hoverTipTarget) return;
  positionHoverTip(hoverTipTarget);
  if (hoverTipExtraEl && !hoverTipExtraEl.hidden) positionHoverTipExtra();
}

/* 怪物意图图标：按 intent_type 取游戏原图；攻击按伤害档位换 1~5 号刀剑 */
function intentIcon(it) {
  const t = String((it && it.intent_type) || '').toLowerCase();
  const dmg = Number(it && (it.total_damage != null ? it.total_damage : (it.damage || 0) * (it.hits || 1))) || 0;
  const src = (() => {
    if (t.indexOf('attack') >= 0) {
      // 与游戏 AttackIntent.GetTexture 的分档一致：<5、<10、<20、<40、否则 5 号
      const n = dmg < 5 ? 1 : dmg < 10 ? 2 : dmg < 20 ? 3 : dmg < 40 ? 4 : 5;
      return 'icons/intent_attack_' + n + '.png';
    }
    if (t.indexOf('death') >= 0) return 'icons/intent_death_blow.png';
    if (t.indexOf('carddebuff') >= 0) return 'icons/intent_card_debuff.png';
    if (t.indexOf('status') >= 0) return 'icons/intent_status_card.png';
    if (t.indexOf('debuff') >= 0) return 'icons/intent_debuff.png';
    if (t.indexOf('buff') >= 0) return 'icons/intent_buff.png';
    if (t.indexOf('defend') >= 0) return 'icons/intent_defend.png';
    if (t.indexOf('heal') >= 0) return 'icons/intent_heal.png';
    if (t.indexOf('stun') >= 0) return 'icons/intent_stun.png';
    if (t.indexOf('sleep') >= 0) return 'icons/intent_sleep.png';
    if (t.indexOf('summon') >= 0) return 'icons/intent_summon.png';
    if (t.indexOf('escape') >= 0) return 'icons/intent_escape.png';
    return 'icons/intent_unknown.png';
  })();
  return iconUrl(src);
}

/* 关闭图标时意图改用文字，用词取自 localization/zhs/intents.json 的官方 title */
const INTENT_NAME = {
  attack: '攻势', buff: '强化', debuff: '策略', defend: '守势', heal: '回复', stun: '击晕',
  sleep: '沉睡', summon: '召唤', escape: '懦弱', unknown: '未知', deathblow: '濒死一击',
  statuscard: '策略', carddebuff: '恶意',
};

function intentName(it) {
  const t = String((it && it.intent_type) || '').toLowerCase().replace(/_/g, '');
  if (INTENT_NAME[t]) return INTENT_NAME[t];
  if (t.indexOf('attack') >= 0) return '攻势';
  if (t.indexOf('death') >= 0) return '濒死一击';
  if (t.indexOf('carddebuff') >= 0) return '恶意';
  if (t.indexOf('status') >= 0) return '策略';
  if (t.indexOf('buff') >= 0) return '强化';
  if (t.indexOf('debuff') >= 0) return '策略';
  if (t.indexOf('defend') >= 0) return '守势';
  if (t.indexOf('heal') >= 0) return '回复';
  if (t.indexOf('stun') >= 0) return '击晕';
  if (t.indexOf('sleep') >= 0) return '沉睡';
  if (t.indexOf('summon') >= 0) return '召唤';
  if (t.indexOf('escape') >= 0) return '懦弱';
  return '未知';
}

/* 意图类型 → intents.json 里的 key（Hidden 在游戏里本来就没有悬停提示） */
const INTENT_LOC_KEY = {
  attack: 'ATTACK', buff: 'BUFF', debuff: 'DEBUFF', debuffstrong: 'DEBUFF_STRONG',
  defend: 'DEFEND', escape: 'ESCAPE', heal: 'HEAL', hidden: '', summon: 'SUMMON',
  sleep: 'SLEEP', stun: 'STUN', statuscard: 'STATUS', carddebuff: 'CARD_DEBUFF',
  deathblow: 'DEATH_BLOW', unknown: 'UNKNOWN',
};

function intentLocKey(it) {
  const raw = String((it && it.intent_type) || '').toLowerCase().replace(/_/g, '');
  if (Object.prototype.hasOwnProperty.call(INTENT_LOC_KEY, raw)) return INTENT_LOC_KEY[raw];
  if (raw.indexOf('attack') >= 0) return 'ATTACK';
  if (raw.indexOf('death') >= 0) return 'DEATH_BLOW';
  if (raw.indexOf('carddebuff') >= 0) return 'CARD_DEBUFF';
  if (raw.indexOf('status') >= 0) return 'STATUS';
  if (raw.indexOf('buff') >= 0) return 'BUFF';
  if (raw.indexOf('debuff') >= 0) return 'DEBUFF';
  if (raw.indexOf('defend') >= 0) return 'DEFEND';
  if (raw.indexOf('heal') >= 0) return 'HEAL';
  if (raw.indexOf('stun') >= 0) return 'STUN';
  if (raw.indexOf('sleep') >= 0) return 'SLEEP';
  if (raw.indexOf('summon') >= 0) return 'SUMMON';
  if (raw.indexOf('escape') >= 0) return 'ESCAPE';
  return 'UNKNOWN';
}

function intentTitle(it) {
  const key = intentLocKey(it);
  return key ? t(key + '.title', intentName(it)) : '';
}

/* 接口只给数值，描述模板取自 intents.json，按游戏 LocString 的规则填入当前数值 */
function intentDescription(it, isMultiplayer) {
  const key = intentLocKey(it);
  if (!key) return '';
  const raw = t(key + '.description', '');
  if (!raw) return '';
  const hits = Math.max(1, Number(it.hits) || 1);
  const damage = it.damage != null ? it.damage : (it.total_damage != null ? it.total_damage : 0);
  const cardCount = it.status_card_count != null ? it.status_card_count : 0;
  return relicResolveTemplate(String(raw), {
    IsMultiplayer: !!isMultiplayer,
    Damage: damage,
    CardCount: cardCount,
    Repeat: hits,
  }, 0);
}

/* ---------------- 随时查看：地图 / 牌组 --------------
   map 字段只在 MAP 界面才有，所以每次拿到就缓存一份，之后在任何界面都能翻出来看；
   deck 一直在 run.deck 里，直接实时读。 */
const MAP_CACHE_KEY = 'sts2.mapCache';
let mapCache = null;
try { mapCache = JSON.parse(localStorage.getItem(MAP_CACHE_KEY) || 'null'); } catch (e) { mapCache = null; }
let sheetOpen = '';        // '' | 'map' | 'deck' | 'draw' | 'discard' | 'exhaust'
let lastSheetHtml = '';
let lastSheetMap = null;

/* 界面模式：图标（默认）/ 原画（尽量使用原素材） */
const UI_MODE_KEY = 'sts2.uiMode';
const UI_MODES = ['icons', 'original'];
const FORCE_ICONS_QUERY = window.matchMedia('(max-width: 420px)');
const IS_MOBILE_UA = /Android|iPhone|iPad|iPod|Mobile/i.test(navigator.userAgent);
// 默认图标模式；图标与原画卡框由 Mod 按需提取，旧版文字模式设置自动迁移为图标模式
let uiMode = 'icons';
try {
  const savedMode = localStorage.getItem(UI_MODE_KEY);
  if (UI_MODES.includes(savedMode)) uiMode = savedMode;
  else if (savedMode) localStorage.setItem(UI_MODE_KEY, 'icons');
} catch (e) { /* 隐私模式忽略 */ }

function mobileUiMode() { return IS_MOBILE_UA || FORCE_ICONS_QUERY.matches; }
let lastMobileUi = mobileUiMode();
document.body.dataset.uiMode = uiMode;

/* 精简卡牌描述：独立开关（默认关），与界面模式无关。
   开启后卡牌描述里的「N点伤害 / N点格挡」显示为意图图标 + 数值。 */
const CARD_COMPACT_KEY = 'sts2.compactCard';
let cardCompactOn = false;
try {
  cardCompactOn = localStorage.getItem(CARD_COMPACT_KEY) === '1';
} catch (e) { /* 隐私模式忽略 */ }

/* ---------------- 原画模式：按需加载游戏原画资源 ----------------
   resources.json 和 assets/resources/ 下的原图只在「原画」模式使用；
   图标模式不发请求、不渲染任何原画节点。 */
let ORIGINAL_ART_FILES = null;
let ORIGINAL_ART_PROMISE = null;
let CARD_ART_INDEX = null;

function originalArtEnabled() {
  return uiMode === 'original';
}

function buildCardArtIndex(files) {
  const normal = Object.create(null);
  const beta = Object.create(null);
  const byEntryNormal = Object.create(null);
  const byEntryBeta = Object.create(null);
  const prefix = 'images/packed/card_portraits/';
  Object.keys(files || {}).forEach((key) => {
    if (key.indexOf(prefix) !== 0) return;
    const rest = key.slice(prefix.length);
    const url = files[key];
    if (!url) return;
    const betaAt = rest.indexOf('/beta/');
    if (betaAt >= 0) {
      const pool = rest.slice(0, betaAt);
      const entry = rest.slice(betaAt + 6);
      if (pool && entry && entry.indexOf('/') < 0) {
        beta[pool + '/' + entry] = url;
        if (!byEntryBeta[entry]) byEntryBeta[entry] = url;
      }
      return;
    }
    const slash = rest.indexOf('/');
    if (slash <= 0) return;
    const pool = rest.slice(0, slash);
    const entry = rest.slice(slash + 1);
    if (!pool || !entry || entry.indexOf('/') >= 0) return;
    normal[pool + '/' + entry] = url;
    if (!byEntryNormal[entry]) byEntryNormal[entry] = url;
  });
  return { normal, beta, byEntryNormal, byEntryBeta };
}

function modResourceFiles(data) {
  const entries = data && (data.entries || data.files);
  if (!entries || typeof entries !== 'object') return null;
  const files = Object.create(null);
  Object.keys(entries).forEach((key) => {
    const value = entries[key];
    if (typeof value === 'string') files[key] = value;
    else if (value && typeof value === 'object') files[key] = 'api/resources/asset?key=' + encodeURIComponent(key);
  });
  return Object.keys(files).length ? files : null;
}

function ensureOriginalArt() {
  if (!originalArtEnabled()) return Promise.resolve(null);
  if (ORIGINAL_ART_FILES) return Promise.resolve(ORIGINAL_ART_FILES);
  if (ORIGINAL_ART_PROMISE) return ORIGINAL_ART_PROMISE;
  ORIGINAL_ART_PROMISE = (async () => {
    let files = null;
    try {
      const res = await apiFetch('resources/manifest');
      if (res.ok) {
        const body = await res.json();
        if (body && body.ok) files = modResourceFiles(body.data);
      }
    } catch (e) { /* 旧 Mod 或离线时回退到静态资源清单 */ }
    if (!files) {
      const r = await fetch('assets/resources.json', { cache: 'force-cache' });
      const data = r.ok ? await r.json() : null;
      files = data && data.files;
    }
    if (!files) throw new Error('empty resource manifest');
    ORIGINAL_ART_FILES = files;
    CARD_ART_INDEX = buildCardArtIndex(files);
    if (originalArtEnabled()) {
      if (state) render();
      if (typeof renderSheet === 'function') renderSheet();
    }
    return files;
  })()
    .catch((e) => {
      console.warn('[art] 资源清单加载失败，原画模式暂不可用', e);
      ORIGINAL_ART_PROMISE = null;
      return null;
    });
  return ORIGINAL_ART_PROMISE;
}

function artResourceUrl(key) {
  if (!originalArtEnabled() || !ORIGINAL_ART_FILES || !key) return '';
  return ORIGINAL_ART_FILES[key] || '';
}

function cardArtUrl(card) {
  if (!originalArtEnabled() || !CARD_ART_INDEX || !card) return '';
  const id = String(card.card_id || card.id || '').toUpperCase();
  if (!id) return '';
  const entry = id.toLowerCase();
  const meta = cardMetaIndex && cardMetaIndex.get(id);
  const pools = [];
  const metaPool = String((meta && meta.color) || '').toLowerCase();
  if (metaPool) pools.push(metaPool);
  const char = String((state && state.run && state.run.character_id) || '').toUpperCase();
  const charPool = {
    IRONCLAD: 'ironclad', SILENT: 'silent', DEFECT: 'defect',
    REGENT: 'regent', NECROBINDER: 'necrobinder', FOOL: 'fool',
  }[char];
  if (charPool) pools.push(charPool);
  ['colorless', 'event', 'token', 'status', 'curse', 'quest'].forEach((p) => pools.push(p));
  for (let i = 0; i < pools.length; i++) {
    const p = pools[i];
    const hit = CARD_ART_INDEX.normal[p + '/' + entry] || CARD_ART_INDEX.beta[p + '/' + entry];
    if (hit) return hit;
  }
  return CARD_ART_INDEX.byEntryNormal[entry] || CARD_ART_INDEX.byEntryBeta[entry] || '';
}

function eventArtResourceKey(ev) {
  const raw = String((ev && ev.event_id) || '').trim().toLowerCase();
  if (!raw) return '';
  const candidates = [raw];
  if (raw.slice(-6) === '_event') candidates.push(raw.slice(0, -6));
  else candidates.push(raw + '_event');
  for (let i = 0; i < candidates.length; i++) {
    const key = 'images/events/' + candidates[i];
    if (ORIGINAL_ART_FILES && ORIGINAL_ART_FILES[key]) return key;
  }
  return '';
}

function bannerArtHtml(key, cls) {
  const src = artResourceUrl(key);
  if (!src) return '';
  return `<div class="art-banner ${cls || ''}"><img src="${esc(src)}" alt="" draggable="false" decoding="async" /></div>`;
}

const CRYSTAL_ITEM_ART = {
  Gold: 'images/events/crystal_sphere/crystal_sphere_gold',
  Relic: 'images/events/crystal_sphere/crystal_sphere_relic',
  Curse: 'images/events/crystal_sphere/crystal_sphere_curse',
  CardReward: 'images/events/crystal_sphere/crystal_sphere_common_card_reward',
  Card: 'images/events/crystal_sphere/crystal_sphere_common_card_reward',
  Potion: 'images/events/crystal_sphere/crystal_sphere_common_potion',
};
function crystalItemArtUrl(kind) {
  const key = CRYSTAL_ITEM_ART[kind];
  return key ? artResourceUrl(key) : '';
}

function timelineArtUrl(slot) {
  if (!originalArtEnabled() || !ORIGINAL_ART_FILES || !slot) return '';
  const raw = String(slot.epoch_id || '').trim().toLowerCase();
  if (!raw) return '';
  const candidates = [raw];
  if (raw.slice(-6) === '_epoch') candidates.push(raw.slice(0, -6));
  else candidates.push(raw + '_epoch');
  for (let i = 0; i < candidates.length; i++) {
    const key = 'images/timeline/epoch_portraits/' + candidates[i];
    if (ORIGINAL_ART_FILES[key]) return ORIGINAL_ART_FILES[key];
  }
  return '';
}

function mainMenuLogoHtml() {
  const src = artResourceUrl('animations/backgrounds/mainmenu/logo/main_menu_logo');
  if (src) {
    return `<div class="main-menu-logo" aria-label="Slay the Spire II"><img src="${esc(src)}" alt="Slay the Spire II" draggable="false" /></div>`;
  }
  return '<h3>STS2</h3>';
}

function cacheMap() {
  const m = state && state.map;
  if (!m || !(m.nodes || []).length) return;
  const run = state.run || {};
  const json = JSON.stringify(m);
  const act = actName(run);
  if (mapCache && mapCache.json === json && mapCache.run_id === state.run_id && mapCache.act === act) return;
  mapCache = { run_id: state.run_id, floor: run.floor, act, json, map: m, at: Date.now() };
  try { localStorage.setItem(MAP_CACHE_KEY, JSON.stringify(mapCache)); } catch (e) { }
}

/* 优先用当前这局的实时地图；不在 MAP 界面就退到缓存；缓存还是上一局的会标出来 */
function sheetMap() {
  if (state && state.screen === 'MAP' && state.map && (state.map.nodes || []).length) {
    return { map: state.map, floor: (state.run || {}).floor, act: actName(state.run), live: true };
  }
  if (mapCache && mapCache.map && (mapCache.map.nodes || []).length) {
    return {
      map: mapCache.map, floor: mapCache.floor, act: mapCache.act, live: false, at: mapCache.at,
      stale: !!(state && state.run_id && mapCache.run_id !== state.run_id),
    };
  }
  return null;
}

function renderLog() {
  if (!logEl) return;
  logEl.innerHTML = logs.length ? logs.join('') : '<div class="empty">暂无日志</div>';
  logEl.scrollTop = logEl.scrollHeight;
}

function pushLog(text, kind) {
  logs.push(`<div class="${kind || ''}">${new Date().toLocaleTimeString('zh-CN', { hour12: false })} · ${esc(text)}</div>`);
  logs = logs.slice(-80);
  renderLog();
}

/* 数据通道：默认走当前页面的源站（公网中转）；探到家宽 IPv6 后只把请求切过去，页面本身不跳。
   跨域时 cookie 带不过去，所以改用 X-Sts2-Key 头里的短票据；票据过期或被拒就自动退回中转。 */
let API_BASE = '';
let API_KEY = '';

async function apiFetch(path, opts) {
  const init = Object.assign({ cache: 'no-store' }, opts || {});
  const send = (base, key) => {
    const headers = Object.assign({}, (opts && opts.headers) || {});
    if (key) headers['X-Sts2-Key'] = key;
    return fetch(base + 'api/' + path, Object.assign({}, init, { headers }));
  };
  try {
    const r = await send(API_BASE, API_BASE ? API_KEY : '');
    if (r.status === 401 && API_BASE) {
      // 票据过期：先退回中转，保证这一下不断，再后台补一张新的票
      API_BASE = ''; API_KEY = '';
      markEntry();
      refreshDirect(true);
      return await send('', '');
    }
    return r;
  } catch (e) {
    if (!API_BASE) throw e;
    // 直连掉了（IPv6 断了/地址变了）：退回中转，并把探测结果标记为失效
    API_BASE = ''; API_KEY = '';
    markEntry();
    try { sessionStorage.removeItem(ENTRY_OPT_KEY); } catch (err) { }
    return await send('', '');
  }
}

async function getState() {
  const r = await apiFetch('state');
  if (!r.ok) throw new Error('HTTP ' + r.status);
  const j = await r.json();
  if (!j.ok) throw new Error(j.error && j.error.message || 'state 返回失败');
  return j.data;
}

function clearEndTurn() {
  endingTurn = null;
  if (endTurnPollTimer) {
    clearTimeout(endTurnPollTimer);
    endTurnPollTimer = null;
  }
}

function scheduleEndTurnPoll(delay) {
  if (endTurnPollTimer || !endingTurn) return;
  endTurnPollTimer = setTimeout(async () => {
    endTurnPollTimer = null;
    if (!endingTurn) return;
    if (!busy && !stateBusy) await refreshState();
    if (endingTurn) scheduleEndTurnPoll(150);
  }, delay == null ? 150 : delay);
}

// 新回合一出现（CombatState.RoundNumber 在敌方行动结束、切回玩家侧时 +1）就退出「敌方行动中」状态；
// 离开战斗/切屏也立即退出，避免卡死在锁定态。
function reconcileEndTurnState() {
  if (!endingTurn) return;
  if (!state) {
    clearEndTurn();
    return;
  }
  const combatGone = state.screen !== 'COMBAT' || !state.combat;
  const roundChanged = !combatGone && Number(state.turn) !== Number(endingTurn.round);
  const timedOut = !combatGone && !roundChanged && Date.now() - endingTurn.at > 30000;
  if (!combatGone && !roundChanged && !timedOut) return;
  clearEndTurn();
  if (timedOut) pushLog('等待新回合超时，已解除操作锁定', 'err');
}

async function endTurn(payload) {
  if (busy || endingTurn) return;
  if (!state || state.screen !== 'COMBAT' || !state.combat) return;
  if (state.combat.hand_selection || pendingPlays.length) return;
  if (!has('end_turn')) return;
  const token = { round: state.turn, at: Date.now() };
  endingTurn = token;
  pendingCard = null;
  render();
  scheduleEndTurnPoll(120);
  try {
    // end_turn 不占用全局 busy：按钮/手牌的锁定由 endingTurn 单独负责，
    // 这样敌方行动期间 SSE 和短轮询仍可刷新 /state，看到血量、格挡和意图变化。
    const r = await apiFetch('action', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(Object.assign({ client_request_id: newActionRequestId() }, payload || { action: 'end_turn' }, { action: 'end_turn' })),
    });
    let j = null;
    try { j = await r.json(); } catch (e) { /* 非 JSON 响应 */ }
    if (!r.ok || !j || !j.ok) {
      const msg = (j && j.error && j.error.message) || ('HTTP ' + r.status);
      if (endingTurn === token) {
        clearEndTurn();
        pushLog(`end_turn 失败：${msg}`, 'err');
        render();
        scheduleRefresh(0);
      }
      return;
    }
    const data = j.data || {};
    const st = data.status || 'ok';
    pushLog(`end_turn → ${st}${data.message ? '｜' + data.message : ''}`, st === 'completed' ? 'ok' : '');
    if (endingTurn === token) await refreshState();
  } catch (e) {
    if (endingTurn === token) {
      clearEndTurn();
      pushLog(`end_turn 请求异常：${e.message}`, 'err');
      render();
      scheduleRefresh(0);
    }
  }
}

async function act(payload) {
  // 主菜单「继续游戏 / 继续当前局」也走快速读档流程，确保触发角色专用渐黑过场
  if (payload && payload.action === 'continue_run') {
    await quickLoad();
    return;
  }
  // 结束回合立即进入本地「敌方行动中」状态，不等 Mod 把整段敌方回合跑完
  if (payload && payload.action === 'end_turn') {
    await endTurn(payload);
    return;
  }
  // 地图选点：立即给出选中反馈并渐黑，轮询到新房间状态后就揭幕，不等 Mod 动作接口返回
  if (payload && payload.action === 'choose_map_node') {
    await chooseMapNode(payload);
    return;
  }
  if (busy || endingTurn) return;
  busy = true;
  document.body.style.cursor = 'progress';
  try {
    const r = await apiFetch('action', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(Object.assign({ client_request_id: newActionRequestId() }, payload)),
    });
    const j = await r.json();
    if (!j.ok) {
      pushLog(`${payload.action} 失败：${(j.error && j.error.message) || '未知错误'}`, 'err');
    } else {
      const st = (j.data && j.data.status) || 'ok';
      pushLog(`${payload.action} → ${st}${j.data && j.data.message ? '｜' + j.data.message : ''}`, st === 'completed' ? 'ok' : '');
    }
  } catch (e) {
    pushLog(`${payload.action} 请求异常：${e.message}`, 'err');
  }
  busy = false;
  document.body.style.cursor = '';
  pendingCard = null;
  await refreshState();
  scheduleFallback();
}

/* ---------------- 战斗出牌队列（不硬等动画） ----------------
   游戏本身允许在行动队列播动画时继续 TryManualPlay 入队。这里每张牌点击后先进入
   本地待结算列表并隐藏原手牌（避免重复点击同一张），请求只等待 Mod 入队确认；
   之后短轮询 /state，牌离开手牌则确认打出，队列彻底 settled 却还在手里则是被游戏取消。 */
function handCardCid(card) {
  if (!card || card.combat_card_id == null) return null;
  const n = Number(card.combat_card_id);
  return Number.isFinite(n) ? n : null;
}

function pendingPlayMatchesCard(entry, card) {
  if (!entry || !card) return false;
  const cid = handCardCid(card);
  if (entry.cid != null || cid != null) {
    return entry.cid != null && cid != null && Number(entry.cid) === Number(cid);
  }
  return Number(entry.cardIndex) === Number(card.index)
    && String(entry.cardId || '') === String(card.card_id || '');
}

function isCardPendingPlay(card) {
  return pendingPlays.some((p) => pendingPlayMatchesCard(p, card));
}

function removePendingPlay(entry) {
  const i = pendingPlays.indexOf(entry);
  if (i >= 0) pendingPlays.splice(i, 1);
  if (!pendingPlays.length && pendingPlayPollTimer) {
    clearTimeout(pendingPlayPollTimer);
    pendingPlayPollTimer = null;
  }
}

function clearPendingPlays() {
  pendingPlays = [];
  if (pendingPlayPollTimer) {
    clearTimeout(pendingPlayPollTimer);
    pendingPlayPollTimer = null;
  }
}

function schedulePendingPlayPoll(delay) {
  if (pendingPlayPollTimer || !pendingPlays.length) return;
  pendingPlayPollTimer = setTimeout(async () => {
    pendingPlayPollTimer = null;
    if (!pendingPlays.length) return;
    if (!busy) await refreshState();
    if (pendingPlays.length) schedulePendingPlayPoll(120);
  }, delay == null ? 120 : delay);
}

function reconcilePendingPlays() {
  if (!pendingPlays.length || !state) return;
  if (state.screen !== 'COMBAT' || !state.combat) {
    clearPendingPlays();
    return;
  }
  // 战斗内选牌（熵/弃牌/升级等）会拦住出牌队列，选牌期间不再把牌当成待出牌。
  if (state.combat.hand_selection) {
    clearPendingPlays();
    return;
  }
  const hand = state.combat.hand || [];
  const ar = state.combat.action_readiness || {};
  const settled = !!ar.can_use_combat_actions;
  const now = Date.now();
  for (const p of pendingPlays.slice()) {
    if (now - p.at > 30000) {
      removePendingPlay(p);
      pushLog(`${p.name} 出牌超时，已取消排队`, 'err');
      continue;
    }
    if (!p.sent) continue;
    const match = hand.find((card) => pendingPlayMatchesCard(p, card));
    if (match) {
      p.cardIndex = match.index;
      if (match.name) p.name = match.name;
      if (!settled) {
        p.sawBusy = true;
      } else if (p.sawBusy && ar.actions_settled !== false) {
        // 队列已经完全空下来，但这张牌仍在手牌里，说明执行时被游戏取消/退回。
        removePendingPlay(p);
        pushLog(`${p.name} 未能打出，已退回手牌`, 'err');
      }
    } else {
      removePendingPlay(p);
    }
  }
  if (!pendingPlays.length && pendingPlayPollTimer) {
    clearTimeout(pendingPlayPollTimer);
    pendingPlayPollTimer = null;
  } else if (pendingPlays.length) {
    schedulePendingPlayPoll(120);
  }
}

function queuePlayCard(payload) {
  if (!state || state.screen !== 'COMBAT' || !state.combat || busy || endingTurn || !payload) return;
  const hand = state.combat.hand || [];
  const card = payload.card_cid != null
    ? hand.find((c) => Number(c.combat_card_id) === Number(payload.card_cid))
    : hand.find((c) => Number(c.index) === Number(payload.card_index));
  if (!card || isCardPendingPlay(card)) return;
  let targetName = '';
  if (payload.target_index != null) {
    const enemy = (state.combat.enemies || []).find((e) => Number(e.index) === Number(payload.target_index));
    if (!enemy || enemy.is_alive === false) return;
    targetName = enemy.name || '';
  }
  const entry = {
    seq: pendingPlaySeq++,
    cid: handCardCid(card),
    cardIndex: Number(card.index),
    cardId: String(card.card_id || ''),
    name: card.name || card.card_id || '卡牌',
    targetIndex: payload.target_index != null ? Number(payload.target_index) : null,
    targetName,
    at: Date.now(),
    sent: false,
    sawBusy: false,
  };
  pendingPlays.push(entry);
  pendingCard = null;
  render();
  schedulePendingPlayPoll(60);
  const basePayload = { action: 'play_card' };
  if (entry.targetIndex != null) basePayload.target_index = entry.targetIndex;
  pendingPlayChain = pendingPlayChain.then(() => sendQueuedPlay(entry, basePayload)).catch(() => { });
}

async function sendQueuedPlay(entry, basePayload) {
  const fail = (msg) => {
    removePendingPlay(entry);
    pushLog(`play_card 失败：${msg}`, 'err');
    render();
    scheduleRefresh(0);
  };
  try {
    for (let attempt = 0; attempt < 4; attempt++) {
      let fresh = null;
      try { fresh = await getState(); } catch (e) { /* 状态暂时取不到时仍按上次索引尝试 */ }
      if (fresh) {
        if (fresh.screen !== 'COMBAT' || !fresh.combat) {
          fail('已不在战斗界面');
          return;
        }
        const freshHand = fresh.combat.hand || [];
        const match = entry.cid != null
          ? freshHand.find((c) => handCardCid(c) === entry.cid)
          : freshHand.find((c) => Number(c.index) === Number(entry.cardIndex)
            && String(c.card_id || '') === entry.cardId);
        if (!match) {
          fail('卡牌已不在手牌');
          return;
        }
        entry.cardIndex = Number(match.index);
        if (match.name) entry.name = match.name;
        if (entry.targetIndex != null) {
          const enemy = (fresh.combat.enemies || []).find((e) => Number(e.index) === entry.targetIndex);
          if (!enemy || enemy.is_alive === false) {
            fail('目标已不存在');
            return;
          }
        }
      }
      const payload = Object.assign({}, basePayload, { card_index: entry.cardIndex });
      if (entry.cid != null) payload.card_cid = entry.cid;
      const r = await apiFetch('action', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(Object.assign({ client_request_id: newActionRequestId() }, payload)),
      });
      let j = null;
      try { j = await r.json(); } catch (e) { /* 非 JSON 响应 */ }
      if (j && j.ok) {
        const data = j.data || {};
        const st = data.status || 'ok';
        pushLog(`play_card → ${st}${data.message ? '｜' + data.message : ''}`, 'ok');
        entry.sent = true;
        const rar = data.state && data.state.combat && data.state.combat.action_readiness;
        if (rar && (rar.actions_settled === false || rar.can_use_combat_actions === false)) {
          entry.sawBusy = true;
        }
        schedulePendingPlayPoll(60);
        scheduleRefresh(30);
        return;
      }
      const err = (j && j.error) || {};
      const details = err.details || {};
      // 行动队列变化导致手牌索引位移：Mod 的 card_cid 契约会拒绝错位索引，
      // 这里重新读取状态后按稳定 cid 更新索引再试，仍然由 Mod 核对同一个 cid。
      if (details.stale && attempt < 3) {
        continue;
      }
      fail(err.message || ('HTTP ' + r.status));
      return;
    }
  } catch (e) {
    fail('请求异常：' + (e.message || e));
  }
}

/* 单个动作的原生请求：快速读档要在一个流程里连续发两个动作，不能走 act() 的 busy 锁。 */
async function postAction(payload) {
  const r = await apiFetch('action', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(Object.assign({ client_request_id: newActionRequestId() }, payload)),
  });
  const j = await r.json();
  if (!j.ok) throw new Error((j.error && j.error.message) || ('HTTP ' + r.status));
  const data = j.data || {};
  if (data.status === 'failed') throw new Error(data.message || (payload.action + ' 执行失败'));
  return data;
}

function sleepMs(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitForState(predicate, timeoutMs, label) {
  const deadline = Date.now() + timeoutMs;
  let lastScreen = '未知';
  let lastError = '';
  while (Date.now() < deadline) {
    try {
      const st = await getState();
      lastScreen = (st && st.screen) || 'UNKNOWN';
      if (predicate(st)) return st;
    } catch (e) {
      lastError = e.message || String(e);
    }
    await sleepMs(250);
  }
  throw new Error('等待' + label + '超时（当前界面 ' + lastScreen + (lastError ? '，' + lastError : '') + '）');
}

const SCREEN_FADE_MS = 800;
let screenFadeCleanupTimer = null;

/* 角色专用过场贴图：与游戏 materials/transitions/*_transition_mat.tres 的映射一致 */
const CHAR_TRANSITION_TEXTURES = {
  IRONCLAD: 'ironclad',
  SILENT: 'silent',
  DEFECT: 'ironclad',
  REGENT: 'ironclad',
  NECROBINDER: 'necrobinder',
  FOOL: 'ironclad',
};
const TRANSITION_VS = `attribute vec2 aPos;
varying vec2 vUv;
void main() {
  vUv = aPos * 0.5 + 0.5;
  gl_Position = vec4(aPos, 0.0, 1.0);
}`;
const TRANSITION_FS = `precision mediump float;
varying vec2 vUv;
uniform sampler2D uTex;
uniform float uThreshold;
uniform float uTexAspect;
uniform float uViewAspect;
void main() {
  // 竖屏/宽屏都保持过渡图原始比例：等比铺满并居中裁切，避免横图被压扁
  vec2 uv = vUv;
  if (uViewAspect > uTexAspect) {
    uv.y = (uv.y - 0.5) * (uTexAspect / uViewAspect) + 0.5;
  } else {
    uv.x = (uv.x - 0.5) * (uViewAspect / uTexAspect) + 0.5;
  }
  float falloff = 1.0 - texture2D(uTex, uv).r;
  float remap = mix(-0.1, 1.1, uThreshold);
  float a = step(falloff, remap);
  gl_FragColor = vec4(0.0, 0.0, 0.0, a);
}`;
const transitionImageCache = new Map();
let transitionGLState = null;

function characterTransitionTexture(st) {
  const runChar = st && st.run && st.run.character_id;
  const savedChar = st && st.saved_run && st.saved_run.character_id;
  const cid = String(runChar || savedChar || '').toUpperCase();
  return CHAR_TRANSITION_TEXTURES[cid] || '';
}

function loadTransitionImage(texName) {
  if (!texName) return Promise.resolve(null);
  if (transitionImageCache.has(texName)) return transitionImageCache.get(texName);
  const p = new Promise((resolve) => {
    const img = new Image();
    img.decoding = 'async';
    const done = () => resolve(img);
    img.onload = () => {
      if (typeof img.decode === 'function') img.decode().then(done).catch(done);
      else done();
    };
    img.onerror = () => resolve(null);
    img.src = 'api/resources/asset?key=' + encodeURIComponent('images/ui/transitions/' + texName + '_transition');
  }).then((img) => {
    if (!img) transitionImageCache.delete(texName);
    return img;
  });
  transitionImageCache.set(texName, p);
  return p;
}

function preloadCharacterTransition() {
  const texName = characterTransitionTexture(state);
  if (texName) loadTransitionImage(texName);
}

function screenFadeActive() {
  const el = document.getElementById('screenFade');
  return !!el && !el.hidden && (
    el.classList.contains('fade-in-black')
    || el.classList.contains('holding-black')
    || el.classList.contains('webgl')
  );
}

function transitionCompileShader(gl, type, source) {
  const shader = gl.createShader(type);
  if (!shader) return null;
  gl.shaderSource(shader, source);
  gl.compileShader(shader);
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
    gl.deleteShader(shader);
    return null;
  }
  return shader;
}

function getTransitionGL(canvas) {
  if (transitionGLState && transitionGLState.canvas === canvas && !transitionGLState.gl.isContextLost()) {
    return transitionGLState;
  }
  const gl = canvas.getContext('webgl', {
    alpha: true, premultipliedAlpha: true, antialias: false,
    depth: false, stencil: false, powerPreference: 'low-power',
  });
  if (!gl) return null;
  const vs = transitionCompileShader(gl, gl.VERTEX_SHADER, TRANSITION_VS);
  const fs = transitionCompileShader(gl, gl.FRAGMENT_SHADER, TRANSITION_FS);
  if (!vs || !fs) return null;
  const program = gl.createProgram();
  if (!program) return null;
  gl.attachShader(program, vs);
  gl.attachShader(program, fs);
  gl.linkProgram(program);
  gl.deleteShader(vs);
  gl.deleteShader(fs);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
    gl.deleteProgram(program);
    return null;
  }
  const buffer = gl.createBuffer();
  const texture = gl.createTexture();
  if (!buffer || !texture) return null;
  gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
  transitionGLState = {
    canvas, gl, program, buffer, texture,
    posLoc: gl.getAttribLocation(program, 'aPos'),
    uTex: gl.getUniformLocation(program, 'uTex'),
    uThreshold: gl.getUniformLocation(program, 'uThreshold'),
    uTexAspect: gl.getUniformLocation(program, 'uTexAspect'),
    uViewAspect: gl.getUniformLocation(program, 'uViewAspect'),
  };
  return transitionGLState;
}

function screenFadeToBlackWebGL(el, img) {
  const canvas = document.getElementById('screenFadeCanvas');
  if (!canvas || !img) return null;
  const state = getTransitionGL(canvas);
  if (!state) return null;
  const { gl, program, buffer, texture, posLoc, uTex, uThreshold, uTexAspect, uViewAspect } = state;
  try {
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const cw = Math.max(1, Math.round(window.innerWidth * dpr));
    const ch = Math.max(1, Math.round(window.innerHeight * dpr));
    if (canvas.width !== cw || canvas.height !== ch) {
      canvas.width = cw;
      canvas.height = ch;
    }
    gl.viewport(0, 0, cw, ch);
    gl.useProgram(program);
    gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
    gl.enableVertexAttribArray(posLoc);
    gl.vertexAttribPointer(posLoc, 2, gl.FLOAT, false, 0, 0);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, texture);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, img);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.uniform1i(uTex, 0);
    gl.uniform1f(uTexAspect, (img.naturalWidth || 2560) / (img.naturalHeight || 1200));
    gl.uniform1f(uViewAspect, cw / ch);
    gl.disable(gl.DEPTH_TEST);
    gl.disable(gl.BLEND);
    gl.clearColor(0, 0, 0, 0);
    const draw = (threshold) => {
      gl.clear(gl.COLOR_BUFFER_BIT);
      gl.uniform1f(uThreshold, threshold);
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    };
    draw(0);
    el.classList.add('webgl', 'fade-in-black');
    return new Promise((resolve) => {
      let startedAt = 0;
      const step = (now) => {
        if (!startedAt) startedAt = now;
        const p = Math.min(1, (now - startedAt) / SCREEN_FADE_MS);
        draw(p);
        if (p < 1) {
          requestAnimationFrame(step);
        } else {
          // 动画结束后无缝切回纯黑 CSS 遮罩，避免长时间保留 WebGL 画面
          el.classList.remove('webgl', 'fade-in-black');
          el.classList.add('holding-black');
          resolve();
        }
      };
      requestAnimationFrame(step);
    });
  } catch (e) {
    console.warn('[transition] 角色专用过场失败，回退纯黑淡入', e);
    el.classList.remove('webgl', 'fade-in-black');
    return null;
  }
}

function screenFadeToBlack(transitionImg) {
  const el = document.getElementById('screenFade');
  if (!el) return Promise.resolve();
  if (screenFadeCleanupTimer) {
    clearTimeout(screenFadeCleanupTimer);
    screenFadeCleanupTimer = null;
  }
  el.classList.remove('fade-in-black', 'fade-out-black', 'holding-black', 'webgl');
  el.hidden = false;
  el.style.transition = 'none';
  el.style.opacity = '';
  el.style.pointerEvents = '';
  void el.offsetWidth;
  el.style.transition = '';
  if (transitionImg) {
    const glRun = screenFadeToBlackWebGL(el, transitionImg);
    if (glRun) return glRun;
    el.classList.remove('fade-in-black', 'fade-out-black', 'holding-black', 'webgl');
  }
  // 回退：纯黑线性渐入
  el.style.transition = 'none';
  el.style.opacity = '0';
  el.style.pointerEvents = 'auto';
  void el.offsetWidth;
  el.style.transition = '';
  el.style.opacity = '';
  el.style.pointerEvents = '';
  el.classList.add('fade-in-black');
  return sleepMs(SCREEN_FADE_MS);
}

function screenFadeFromBlack() {
  const el = document.getElementById('screenFade');
  if (!el || el.hidden) return;
  const hadClass = el.classList.contains('fade-in-black')
    || el.classList.contains('fade-out-black')
    || el.classList.contains('holding-black')
    || el.classList.contains('webgl');
  if (!hadClass) return;
  // 从当前全黑状态按游戏 FadeIn 的曲线（0.8s Cubic Ease In）淡出
  el.classList.remove('fade-in-black', 'holding-black', 'webgl');
  el.classList.add('fade-out-black');
  if (screenFadeCleanupTimer) clearTimeout(screenFadeCleanupTimer);
  screenFadeCleanupTimer = setTimeout(() => {
    screenFadeCleanupTimer = null;
    el.hidden = true;
    el.classList.remove('fade-out-black', 'holding-black', 'webgl');
    el.style.transition = '';
    el.style.opacity = '';
    el.style.pointerEvents = '';
  }, SCREEN_FADE_MS + 80);
}

/* 快速读档：局内直接调用 Mod 的 quick_sl 动作（重读当前对局存档并原地恢复对局，和暂停菜单的
   「快速 SL」按钮同一套流程）；主菜单没有对局可重读，仍走 continue_run 继续当前存档。
   转场与游戏读档一致：先渐黑 0.8s，黑幕下读档并渲染新画面，再淡出 0.8s。
   优化：点击后立即发动作，与 0.8s 角色渐黑重叠；不等待 Mod 动作把游戏自己的 FadeOut/FadeIn
   和稳定判定全部等完，只等 /state 的 fade_in_seq 变化（游戏 LoadRun 完成、开始 FadeIn 的时刻）
   就立即渲染并淡出。 */
function isReloadSceneReady(s) {
  if (!s || !s.run) return false;
  if (!s.screen || s.screen === 'UNKNOWN' || s.screen === 'MAIN_MENU') return false;
  if (s.screen === 'COMBAT' && !s.combat) return false;
  return true;
}

function isReloadReadyState(s, baseFadeSeq) {
  if (!isReloadSceneReady(s)) return false;
  return typeof s.fade_in_seq === 'number' && s.fade_in_seq !== baseFadeSeq;
}

let reloadSyncGen = 0;

async function fetchCompactState() {
  const r = await apiFetch('state?view=compact');
  if (!r.ok) throw new Error('HTTP ' + r.status);
  const j = await r.json();
  if (!j.ok) throw new Error(j.error && j.error.message || 'state 返回失败');
  const data = j.data;
  // compact 视图没有完整状态里的 view 别名，补齐一份以兼容 render/agent 相关读取
  if (data && !data.view) data.view = Object.assign({}, data);
  return data;
}

function reloadStateKey(s) {
  const combat = s && s.combat;
  const hand = combat && Array.isArray(combat.hand) ? combat.hand : null;
  const cardIds = hand ? hand.map((c) => c && (c.combat_card_id || c.id || c.name || '')).join(',') : '';
  return [
    s && s.screen,
    s && s.turn,
    hand ? hand.length : -1,
    cardIds,
    combat && combat.action_readiness ? combat.action_readiness.can_use_combat_actions : '',
    combat && combat.player ? combat.player.energy : '',
    s && s.run ? s.run.current_hp : '',
  ].join('|');
}

/* 揭幕后游戏可能还在逐张发牌（手牌动画），在淡出期间继续同步状态，让手牌自然补齐。 */
async function startReloadSync(gen) {
  let last = reloadStateKey(state);
  let stableSince = Date.now();
  const deadline = Date.now() + 3500;
  while (gen === reloadSyncGen && Date.now() < deadline) {
    await sleepMs(120);
    if (gen !== reloadSyncGen || quickLoadBusy || busy) return;
    let s;
    try {
      s = await fetchCompactState();
    } catch (e) {
      continue;
    }
    if (!s || !s.run || !s.screen || s.screen === 'UNKNOWN' || s.screen === 'MAIN_MENU') continue;
    const key = reloadStateKey(s);
    if (key === last) {
      if (Date.now() - stableSince >= 400) return;
      continue;
    }
    last = key;
    stableSince = Date.now();
    state = s;
    cacheMap();
    settingsOpen = false;
    render();
  }
}

async function waitForReloadState(baseFadeSeq, actionPromise, timeoutMs) {
  const tracker = { done: false, error: null, result: null };
  actionPromise.then(
    (r) => { tracker.done = true; tracker.result = r; },
    (e) => { tracker.done = true; tracker.error = e; }
  );
  const deadline = Date.now() + timeoutMs;
  let lastScreen = '未知';
  let lastFadeSeq = null;
  let lastError = '';
  let sceneReadyAt = 0;
  while (Date.now() < deadline) {
    if (tracker.error) throw tracker.error;
    try {
      const s = await fetchCompactState();
      lastScreen = (s && s.screen) || 'UNKNOWN';
      lastFadeSeq = s && s.fade_in_seq;
      if (isReloadReadyState(s, baseFadeSeq)) {
        if (sceneReadyAt === 0) sceneReadyAt = Date.now();
        // 战斗场景等第一张手牌发出后再揭幕，避免闪一下「手牌为空」；
        // 其余手牌在淡出期间由 startReloadSync 持续补齐。若本来就 0 手牌（非发牌动画），
        // 场景就绪 1.3s 后且可操作时兜底放行。
        const handCount = s.combat && Array.isArray(s.combat.hand) ? s.combat.hand.length : 0;
        const canUse = !!(s.combat && s.combat.action_readiness && s.combat.action_readiness.can_use_combat_actions);
        if (s.screen !== 'COMBAT' || handCount > 0 || (Date.now() - sceneReadyAt >= 1300 && canUse)) {
          return s;
        }
      }
    } catch (e) {
      lastError = e.message || String(e);
    }
    await sleepMs(100);
  }
  throw new Error('等待读档完成超时（当前界面 ' + lastScreen + '，fade_in_seq ' + lastFadeSeq
    + ' → 基线 ' + baseFadeSeq + (lastError ? '，' + lastError : '') + '）');
}

async function quickLoad() {
  if (quickLoadBusy || busy || endingTurn) return;
  quickLoadBusy = true;
  const syncGen = ++reloadSyncGen;
  busy = true;
  document.body.style.cursor = 'progress';
  renderGameBar();
  let fadeStarted = false;
  let fadePromise = null;
  let loadedOk = false;
  let actionErrLogged = false;
  let actionPending = null;
  try {
    let st = await getState();
    state = st;

    let actionPayload;
    if (st.screen === 'MAIN_MENU') {
      if (!hasAction(st, 'continue_run')) {
        throw new Error('主菜单没有可继续的存档');
      }
      actionPayload = { action: 'continue_run' };
    } else {
      if (!hasAction(st, 'quick_sl')) {
        throw new Error('当前界面不能快速 SL（需在单人局内）');
      }
      actionPayload = { action: 'quick_sl' };
    }

    const hasFadeSeq = typeof st.fade_in_seq === 'number';
    const baseFadeSeq = hasFadeSeq ? st.fade_in_seq : 0;

    // 先发动作（网页黑幕会兜住画面，不需要 Mod 再等游戏自己转场后的稳定判定），
    // 再与 0.8s 角色渐黑并行，避免“先等渐黑播完才开始读档”的串行等待。
    actionPending = postAction(Object.assign({ wait_settled: false }, actionPayload));
    actionPending.then(
      (r) => { pushLog(actionPayload.action + ' → ' + (r.status || 'ok'), 'ok'); },
      (e) => {
        actionErrLogged = true;
        pushLog(actionPayload.action + ' 失败：' + (e.message || e), 'err');
      }
    );

    const transTex = characterTransitionTexture(st);
    let transitionImg = null;
    if (transTex) {
      transitionImg = await Promise.race([
        loadTransitionImage(transTex),
        sleepMs(350).then(() => null),
      ]);
    }

    fadeStarted = true;
    fadePromise = screenFadeToBlack(transitionImg);

    let loaded;
    if (hasFadeSeq) {
      loaded = await waitForReloadState(baseFadeSeq, actionPending, 25000);
    } else {
      await actionPending;
      loaded = await waitForState((s) => !!s.run && s.screen !== 'MAIN_MENU' && s.screen !== 'UNKNOWN', 25000, '读档进入对局');
    }
    state = loaded;
    cacheMap();
    settingsOpen = false;
    // 黑幕下先把新画面渲染好，避免揭幕时文字和图标再跳出来
    render();
    loadedOk = true;
    pushLog('快速读档完成', 'ok');
  } catch (e) {
    if (!actionErrLogged) pushLog('快速读档失败：' + (e.message || e), 'err');
  } finally {
    quickLoadBusy = false;
    busy = false;
    document.body.style.cursor = '';
    pendingCard = null;
    if (loadedOk) startReloadSync(syncGen).catch(() => {});
    if (fadeStarted && fadePromise) {
      try { await fadePromise; } catch (e) { /* 过场失败时仍继续收尾 */ }
    }
    if (!loadedOk) {
      await refreshState();
    }
    const keepFadeUntilReady = fadeStarted && screenFadeActive();
    if (keepFadeUntilReady) {
      await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      await waitBootImages(500);
    }
    if (fadeStarted) screenFadeFromBlack();
    scheduleFallback();
    if (actionPending) {
      actionPending.then(() => {
        if (!quickLoadBusy && !busy) scheduleRefresh(0);
      }, () => {});
    }
  }
}

/* ---------------- 地图选点：立即反馈 + 渐黑过渡 + 提前揭幕 ----------------
   原版点击可选节点后会先在节点上播选中特效并渐黑，房间加载完成再淡入。
   网页端不再等 Mod 的 choose_map_node 整个稳定返回，而是点击瞬间标记节点、显示选中反馈，
   同时自己渐黑并轮询 /state，新房间一出现就先在黑幕下渲染，随后淡入。 */

function mapTravelNodeElement(payload, sourceEl) {
  if (sourceEl && sourceEl.closest) {
    const fromEl = sourceEl.closest('.map-node.avail') || sourceEl.closest('.map-node');
    if (fromEl) return fromEl;
  }
  const nodes = [...document.querySelectorAll('.map-panel .map-node.avail, .sheet-body .map-node.avail')];
  return nodes.find((n) => {
    try {
      const p = JSON.parse(n.getAttribute('data-act') || '{}');
      return p && p.action === 'choose_map_node' && Number(p.option_index) === Number(payload && payload.option_index);
    } catch (e) {
      return false;
    }
  }) || null;
}

function applyMapTravelFeedback(nodeEl) {
  const panel = nodeEl
    ? (nodeEl.closest('.map-panel') || nodeEl.closest('.sheet-body'))
    : document.querySelector('.map-panel');
  if (!panel) return;
  panel.classList.add('is-traveling');
  panel.setAttribute('aria-busy', 'true');
  panel.querySelectorAll('.map-node.avail').forEach((n) => {
    n.classList.add('travel-dim');
    if (n === nodeEl) n.classList.add('traveling');
  });
  if (nodeEl && !nodeEl.querySelector('.map-travel-ring')) {
    const ring = document.createElement('span');
    ring.className = 'map-travel-ring';
    ring.setAttribute('aria-hidden', 'true');
    nodeEl.appendChild(ring);
  }
}

function clearMapTravelFeedback() {
  document.querySelectorAll('.is-traveling').forEach((p) => {
    p.classList.remove('is-traveling');
    p.removeAttribute('aria-busy');
  });
  document.querySelectorAll('.map-node.traveling, .map-node.travel-dim').forEach((n) => {
    n.classList.remove('traveling', 'travel-dim');
  });
  document.querySelectorAll('.map-travel-ring').forEach((n) => n.remove());
}

function isMapTravelTargetReached(s, travel) {
  if (!s || !s.run || !s.screen) return false;
  if (s.screen === 'UNKNOWN' || s.screen === 'MAIN_MENU' || s.screen === 'PAUSE_MENU' || s.screen === 'MODAL') return false;
  if (s.screen === 'MAP') {
    // 新房间入口也可能是地图房（例如进入下一幕）：必须当前位置已变成目标坐标且不在旅途中
    if (!s.map || s.map.is_traveling) return false;
    const cur = s.map.current_node;
    if (!cur || travel.row == null || travel.col == null) return false;
    return Number(cur.row) === Number(travel.row) && Number(cur.col) === Number(travel.col);
  }
  return true;
}

function isMapTravelScreenReady(s) {
  if (!s || !s.screen) return false;
  switch (s.screen) {
    case 'COMBAT': return !!s.combat;
    case 'EVENT': return !!s.event;
    case 'REST': return !!s.rest;
    case 'SHOP': return !!s.shop;
    case 'CHEST': return !!s.chest;
    case 'REWARD': return !!s.reward;
    case 'SELECTION':
    case 'CARD_SELECTION': return !!s.selection;
    case 'RELIC_SELECTION': return !!s.relic_selection;
    default: return true;
  }
}

async function waitForMapTravelState(travel, actionPromise, timeoutMs) {
  const tracker = { done: false, error: null, result: null };
  actionPromise.then(
    (r) => { tracker.done = true; tracker.result = r; },
    (e) => { tracker.done = true; tracker.error = e; }
  );
  const deadline = Date.now() + timeoutMs;
  let lastScreen = 'MAP';
  let lastError = '';
  let sceneReadyAt = 0;
  while (Date.now() < deadline) {
    if (tracker.error) throw tracker.error;
    try {
      const s = await fetchCompactState();
      lastScreen = (s && s.screen) || 'UNKNOWN';
      if (isMapTravelTargetReached(s, travel) && isMapTravelScreenReady(s)) {
        if (sceneReadyAt === 0) sceneReadyAt = Date.now();
        // 与快速读档一致：战斗场景等第一张手牌发出后再揭幕，避免闪一下「手牌为空」；
        // 其余手牌由 startReloadSync 在淡入期间补齐。若确实是 0 手牌且可操作，1.3s 后兜底放行。
        const handCount = s.combat && Array.isArray(s.combat.hand) ? s.combat.hand.length : 0;
        const canUse = !!(s.combat && s.combat.action_readiness && s.combat.action_readiness.can_use_combat_actions);
        if (s.screen !== 'COMBAT' || handCount > 0 || (Date.now() - sceneReadyAt >= 1300 && canUse)
          || Date.now() - sceneReadyAt >= 4000) {
          return s;
        }
      }
    } catch (e) {
      lastError = e.message || String(e);
    }
    // 动作接口已返回完整 state 时作为兜底，防止轮询接口短暂异常导致卡在黑幕
    if (tracker.done && tracker.result && tracker.result.state) {
      const rs = tracker.result.state;
      if (isMapTravelTargetReached(rs, travel) && isMapTravelScreenReady(rs)
        && (rs.screen !== 'COMBAT' || (rs.combat && Array.isArray(rs.combat.hand) && rs.combat.hand.length > 0))) {
        return rs;
      }
    }
    await sleepMs(100);
  }
  throw new Error('等待前往下一层超时（当前界面 ' + lastScreen + (lastError ? '，' + lastError : '') + '）');
}

async function chooseMapNode(payload, sourceEl) {
  if (busy || endingTurn || quickLoadBusy || mapTraveling) return;
  if (!payload || payload.action !== 'choose_map_node') return;
  const nodeEl = mapTravelNodeElement(payload, sourceEl);
  const travel = {
    optIndex: payload.option_index,
    row: nodeEl ? Number(nodeEl.getAttribute('data-row')) : null,
    col: nodeEl ? Number(nodeEl.getAttribute('data-col')) : null,
    at: Date.now(),
  };
  const token = ++mapTravelSeq;
  mapTraveling = travel;
  const syncGen = ++reloadSyncGen;
  busy = true;
  document.body.style.cursor = 'progress';
  hideHoverTip();
  // 点击瞬间先选中节点并显示反馈，不重建地图（避免滚动位置和呼吸动画跳动）
  applyMapTravelFeedback(nodeEl);
  renderGameBar();

  // 先发动作（新 Mod 收到 wait_settled:false 会点击后立即返回；旧 Mod 仍会等到稳定，但网页不再等它）
  const reqPayload = Object.assign({ wait_settled: false }, payload);
  const actionPromise = postAction(reqPayload);
  let actionLogged = false;
  actionPromise.then(
    (r) => {
      actionLogged = true;
      pushLog(reqPayload.action + ' → ' + (r.status || 'ok') + (r.message ? '｜' + r.message : ''), r.status === 'completed' ? 'ok' : '');
      if (!mapTraveling && !busy && !quickLoadBusy) scheduleRefresh(0);
    },
    (e) => {
      actionLogged = true;
      pushLog(reqPayload.action + ' 失败：' + (e.message || e), 'err');
    }
  );

  let fadeStarted = false;
  let fadePromise = null;
  let loadedOk = false;
  try {
    const transTex = characterTransitionTexture(state);
    let transitionImg = null;
    if (transTex) {
      transitionImg = await Promise.race([
        loadTransitionImage(transTex),
        sleepMs(120).then(() => null),
      ]);
    }
    fadeStarted = true;
    fadePromise = screenFadeToBlack(transitionImg);

    const loaded = await waitForMapTravelState(travel, actionPromise, 18000);
    if (token !== mapTravelSeq) return;
    state = loaded;
    cacheMap();
    settingsOpen = false;
    clearMapTravelFeedback();
    mapTraveling = null;
    // 先解除 busy 再渲染，保证新房间的选项一揭幕就可点
    busy = false;
    document.body.style.cursor = '';
    pendingCard = null;
    // 黑幕下先把新房间渲染好，避免揭幕时文字和图标再跳出来
    render();
    loadedOk = true;
  } catch (e) {
    if (!actionLogged) {
      actionLogged = true;
      pushLog(reqPayload.action + ' 失败：' + (e.message || e), 'err');
    }
    // 清掉本地反馈后按当前真实状态恢复（若游戏其实已经切走，refreshState 会直接显示新界面）
    clearMapTravelFeedback();
    mapTraveling = null;
  } finally {
    if (token === mapTravelSeq) {
      busy = false;
      document.body.style.cursor = '';
      pendingCard = null;
      if (!loadedOk) renderGameBar();
    }
    if (loadedOk) startReloadSync(syncGen).catch(() => {});
    if (fadeStarted && fadePromise) {
      try { await fadePromise; } catch (e) { /* 过场失败时仍继续收尾 */ }
    }
    if (!loadedOk && token === mapTravelSeq) {
      await refreshState();
    }
    // 失败时恢复原地图：直接重建一次，确保 DOM 上残留的选中态被清干净
    if (!loadedOk && token === mapTravelSeq) {
      lastHtml = null;
      render();
    }
    const keepFadeUntilReady = fadeStarted && screenFadeActive();
    if (keepFadeUntilReady) {
      await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      if (loadedOk) await waitBootImages(500);
    }
    if (fadeStarted) screenFadeFromBlack();
    scheduleFallback();
  }
}

/* ---------------- 状态刷新：SSE 推送为主，低频兜底轮询为辅 ----------------
   游戏动画播完没有，状态里本来就有答案：combat.action_readiness.can_use_combat_actions
   以及 reason（hand_in_card_play / game_action_running / not_player_action_phase 等）。
   不再固定 350ms 拉 /state，改由 /events/stream 在“可操作窗口开/关、回合变化、
   界面切换”等时机推送，收到事件后再取一次完整状态。 */

let stateBusy = false;
let stateQueued = false;
let stateTimer = null;
let fallbackTimer = null;
let streamCtl = null;
let streamConnected = false;
let streamRetryTimer = null;
let streamLastEventId = '';

let metaEnsureBusy = false;
let metaEnsureAt = 0;
function ensureMetaLoaded() {
  if (!bootReady) return;
  if ((powerMetaIndex && cardMetaIndex) || metaEnsureBusy) return;
  const now = Date.now();
  if (now - metaEnsureAt < 3000) return;
  metaEnsureAt = now;
  metaEnsureBusy = true;
  Promise.all([loadPowerMeta(), loadCardMeta()]).then(() => {
    metaEnsureBusy = false;
    if (powerMetaIndex || cardMetaIndex) render();
  }).catch(() => { metaEnsureBusy = false; });
}

async function refreshState() {
  // 动作执行期间游戏可能正处于房间切换动画，此时轮询拿到的会是旧房间/过渡态画面，先不刷新
  if (busy) { stateQueued = true; return; }
  if (stateBusy) { stateQueued = true; return; }
  stateBusy = true;
  stateQueued = false;
  try {
    state = await getState();
    cacheMap();
    lastStateError = '';
    ensureMetaLoaded();
  } catch (e) {
    lastStateError = e.message;
  } finally {
    stateBusy = false;
    bootStatePending = false;
  }
  render();
  if (stateQueued) {
    stateQueued = false;
    refreshState();
  }
}

function scheduleRefresh(delay) {
  if (stateTimer) clearTimeout(stateTimer);
  stateTimer = setTimeout(() => {
    stateTimer = null;
    refreshState();
  }, delay == null ? 120 : delay);
}

function scheduleFallback() {
  if (fallbackTimer) clearTimeout(fallbackTimer);
  fallbackTimer = setTimeout(async () => {
    fallbackTimer = null;
    if (!document.hidden && !stateBusy && !busy) await refreshState();
    scheduleFallback();
  }, streamConnected ? STREAM_IDLE_MS : STREAM_OFFLINE_MS);
}

function onStreamEvent(type) {
  // debug_churn 是压测事件，不要跟着它刷状态
  if (type === 'debug_churn') return;
  scheduleRefresh(120);
}

function stopStream() {
  streamConnected = false;
  if (streamRetryTimer) { clearTimeout(streamRetryTimer); streamRetryTimer = null; }
  if (streamCtl) {
    try { streamCtl.abort(); } catch (e) { /* 已断开 */ }
    streamCtl = null;
  }
}

function startStream() {
  stopStream();
  const ctl = new AbortController();
  streamCtl = ctl;
  const base = API_BASE;
  const headers = {};
  if (base && API_KEY) headers['X-Sts2-Key'] = API_KEY;
  if (streamLastEventId) headers['Last-Event-ID'] = streamLastEventId;

  fetch(base + 'api/events/stream', { cache: 'no-store', headers, signal: ctl.signal })
    .then(async (r) => {
      if (r.status === 401 && base) {
        // 直连票据过期：退回中转，再开一条流；状态请求也会自己回退
        API_BASE = ''; API_KEY = '';
        markEntry();
        try { sessionStorage.removeItem(ENTRY_OPT_KEY); } catch (e) { }
        startStream();
        return;
      }
      if (!r.ok || !r.body) throw new Error('HTTP ' + r.status);

      streamConnected = true;
      scheduleFallback();
      const reader = r.body.getReader();
      const decoder = new TextDecoder();
      let buf = '';

      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        buf += decoder.decode(value, { stream: true });
        // SSE 帧以空行结束；兼容 \r\n
        buf = buf.replace(/\r\n/g, '\n');
        let cut;
        while ((cut = buf.indexOf('\n\n')) >= 0) {
          const frame = buf.slice(0, cut);
          buf = buf.slice(cut + 2);
          let type = 'message';
          const dataLines = [];
          for (const line of frame.split('\n')) {
            if (line.startsWith(':')) continue;        // 心跳 / 建流注释
            if (line.startsWith('id:')) streamLastEventId = line.slice(3).trim();
            else if (line.startsWith('event:')) type = line.slice(6).trim();
            else if (line.startsWith('data:')) dataLines.push(line.slice(5).trim());
          }
          if (!dataLines.length) continue;
          try { JSON.parse(dataLines.join('\n')); } catch (e) { continue; }
          onStreamEvent(type);
        }
      }
      throw new Error('事件流已关闭');
    })
    .catch(() => {
      if (streamCtl !== ctl) return;   // 主动停止或被新连接替换
      streamConnected = false;
      streamCtl = null;
      scheduleFallback();
      streamRetryTimer = setTimeout(startStream, 3000);
    });
}

document.addEventListener('visibilitychange', () => {
  if (document.hidden) return;
  if (!stateBusy && !busy) refreshState();
  if (!streamConnected && !streamCtl) startStream();
});

/* 进程状态独立轮询：游戏没开时也要能显示「启动游戏」，与 state 无关 */
gameAt = 0;
refreshGame();
setInterval(() => {
  if (gameBusy || Date.now() - gameAt <= 1500) return;
  gameAt = Date.now();
  refreshGame();
}, 1500);

/* ---------------- 游戏进程控制 ---------------- */

async function refreshGame() {
  try {
    const r = await apiFetch('game/status');
    if (!r.ok) { game = null; return; }
    const j = await r.json();
    game = j && j.ok ? j.data : null;
    if (game && game.running && game.api_ready) gameMsg = '';
  } catch (e) {
    game = null;
  }
  renderGameBar();
  if (!state) {
    render();
    // 启动后 Mod 刚就绪时立刻拉一次状态，不必等兜底轮询；首次启动等完整数据就绪后再统一拉取渲染
    if (bootReady && game && game.running && game.api_ready && !stateBusy && !busy) refreshState();
  }
}

function errText(j) {
  if (!j) return '接口没有返回 JSON';
  const map = {
    steam_not_found: '找不到 Steam，请检查安装路径',
    launch_failed: j.message || 'Steam 拒绝启动',
    auth_required: '登录已失效，刷新页面重试',
  };
  return map[j.error] || j.error || '未知错误';
}

/* 顶栏/底栏里的工具组：地图 / 牌组（有存档时）+ 齿轮（设置入口）。
   设置弹窗本身挂在 #settingsMenu（见 renderSettingsMenu），不再塞在顶栏里。 */
function gameToolsHtml() {
  const running = !!(game && game.running);
  // 地图/牌组：随时可开，不用等切到地图界面或选牌界面。
  // 快速模式的路线直接画在顶栏里，和游戏内一样不再提供普通地图按钮。
  const blitz = isBlitzRun();
  const mapReady = !blitz && (!!(state && state.screen === 'MAP' && state.map && state.map.nodes) || !!(mapCache && mapCache.map));
  const deckCount = (state && state.run && Array.isArray(state.run.deck)) ? state.run.deck.length : 0;
  const deckReady = deckCount > 0;
  // 地图/牌组：只在加载了存档/对局后显示
  const runLoaded = !!(state && state.run);
  const runTools = runLoaded
    ? (blitz ? '' : `<button class="ghost tool" data-sheet="map" ${mapReady ? '' : 'disabled'}${staticGameTipAttrs('MAP')}${topbarTipAttrs('right')} aria-label="地图"><img src="${iconUrl('icons/icon_map.png')}" alt="" /></button>`)
      + `<button class="ghost tool" data-sheet="deck" ${deckReady ? '' : 'disabled'}${staticGameTipAttrs('DECK')}${topbarTipAttrs('right')} aria-label="牌组，${deckCount} 张"><img src="${iconUrl('icons/icon_deck.png')}" alt="" />${deckCount > 0 ? `<span class="deck-count" aria-hidden="true">${deckCount}</span>` : ''}</button>`
    : '';
  // 主菜单选项区已有「设置」；游戏未启动时由离线页负责启动，顶栏/底栏不再显示设置按钮。
  const hideSettingsButton = !state || state.screen === 'MAIN_MENU' || !running;
  const settingsButton = hideSettingsButton
    ? ''
    : `<button class="ghost tool settingstool ${settingsOpen ? 'on' : ''}" data-settings="1" aria-haspopup="dialog" aria-expanded="${settingsOpen}"${staticGameTipAttrs('SETTINGS')}${topbarTipAttrs('right')}><img src="${iconUrl('icons/icon_settings.png')}" alt="设置" /></button>`;
  return runTools + `<div class="settings-wrap">${settingsButton}</div>`;
}

/* 设置面板里「启动/关闭游戏」那颗按钮的状态 */
function gamePowerButton() {
  let label = '', act = '', dis = '';
  if (gameBusy) {
    label = gameDir === 'launch' ? '启动中' : '关闭中';
    act = 'none';
    dis = 'disabled';
  } else if (game && game.running) {
    label = '关闭游戏'; act = 'close';
  } else if (!game) {
    label = '重试'; act = 'status';
  } else {
    label = '启动游戏'; act = 'launch';
  }
  const btnCls = act === 'launch' ? 'primary' : act === 'close' ? 'danger' : 'ghost';
  return { btnCls, act, label, dis };
}

let lastSettingsMenuHtml = '';
/* 设置弹窗挂在 body 级独立容器 #settingsMenu：顶栏/底栏只在对局内显示，
   但主菜单选项区的「设置」、对局内顶栏的齿轮都要能弹出它。 */
function renderSettingsMenu() {
  const el = document.getElementById('settingsMenu');
  if (!el) return;
  const running = !!(game && game.running);
  const show = settingsOpen && state && (state.screen === 'MAIN_MENU' || running);
  if (!show) {
    if (!el.hidden) el.hidden = true;
    if (el.innerHTML) el.innerHTML = '';
    lastSettingsMenuHtml = '';
    syncOverlayStack();
    return;
  }
  const { btnCls, act, label, dis } = gamePowerButton();
  const acts = actionNamesOf(state);
  const canQuickLoad = !!state && (state.screen === 'MAIN_MENU'
    ? acts.includes('continue_run')
    : acts.includes('quick_sl'));
  const openAgentBtn = mobileUiMode() ? '' : `<button class="ghost" data-open-agent="1">伪装界面</button>`;
  const windowHidden = !!(state && state.window && (state.window.hidden || state.window.visible === false));
  const toggleWindowBtn = running
    ? `<button class="ghost" data-window-toggle="1">${windowHidden ? '显示游戏窗口' : '隐藏游戏窗口'}</button>`
    : '';
  const html = `<div class="settings-panel" role="dialog" aria-modal="true" aria-label="设置">
      <button class="ghost" data-log="1">日志</button>
      <div class="modeswitch" role="group" aria-label="界面模式">
        <button class="ghost ${uiMode === 'icons' ? 'on' : ''}" data-ui-mode="icons" aria-pressed="${uiMode === 'icons'}">图标</button>
        <button class="ghost ${uiMode === 'original' ? 'on' : ''}" data-ui-mode="original" aria-pressed="${uiMode === 'original'}">原画</button>
      </div>
      <div class="settings-toggle-row">
        <span class="settings-toggle-label">精简卡牌描述</span>
        ${gameTickboxHtml({ checked: cardCompactOn, label: '精简卡牌描述', attrs: ' data-card-compact="1"' })}
      </div>
      <button class="ghost" data-quickload="1" ${canQuickLoad && !quickLoadBusy && !busy && !gameBusy ? '' : 'disabled'}>${quickLoadBusy ? '读档中…' : '快速读档'}</button>
      ${toggleWindowBtn}
      ${openAgentBtn}
      <button class="${btnCls}" data-game="${act}" ${dis}>${esc(label)}</button>
    </div>`;
  if (html !== lastSettingsMenuHtml) {
    lastSettingsMenuHtml = html;
    morphInnerHtml(el, html);
  }
  el.hidden = false;
  syncOverlayStack();
}

function compendiumMeta(kind, it) {
  const parts = [];
  if (kind === 'cards') {
    if (it.type) parts.push(cardTypeText(it.type));
    if (it.is_x_cost) parts.push('费用 X');
    else if (it.cost != null && it.cost !== '') parts.push('费用 ' + it.cost);
    if (it.rarity) parts.push(String(it.rarity));
  } else {
    if (it.rarity) parts.push(String(it.rarity));
    if (it.pool) parts.push(String(it.pool));
  }
  return parts.join(' · ');
}

function ensureCompendiumData() {
  const kind = compendiumTab;
  if (compendiumCache[kind] || compendiumLoading[kind]) return;
  compendiumLoading[kind] = true;
  delete compendiumErrors[kind];
  fetchDataCollection('data/' + kind)
    .then((list) => { compendiumCache[kind] = Array.isArray(list) ? list : []; })
    .catch((e) => { compendiumErrors[kind] = e.message || String(e); })
    .finally(() => {
      compendiumLoading[kind] = false;
      if (pausePage === 'compendium' && compendiumTab === kind) renderPauseMenu();
    });
}

function applyCompendiumFilter() {
  if (!pauseMenuEl) return;
  const input = pauseMenuEl.querySelector('[data-comp-search]');
  const q = gameSearchNormalize(input ? input.value : compendiumQuery);
  let shown = 0;
  const items = pauseMenuEl.querySelectorAll('[data-comp-item]');
  items.forEach((it) => {
    const hit = !q || (it.getAttribute('data-search') || '').includes(q);
    it.hidden = !hit;
    if (hit) shown++;
  });
  const count = pauseMenuEl.querySelector('[data-comp-count]');
  if (count) count.textContent = q ? `匹配 ${shown} 项` : `共 ${shown} 项`;
  const empty = pauseMenuEl.querySelector('[data-comp-empty]');
  if (empty) {
    empty.hidden = shown > 0;
    empty.textContent = q ? '没有匹配的条目' : (items.length ? '' : '暂无条目');
  }
  scheduleGameScrollSync();
}

function pauseBackHtml() {
  return gameBackButtonHtml({ pauseAction: 'back', label: '返回', className: 'pause-back' });
}

function renderPauseMenu() {
  const el = pauseMenuEl;
  if (!el) return;
  const menu = pauseMenuPayload();
  const show = !!menu && !!state && (state.screen === 'PAUSE_MENU' || state.screen === 'MODAL');
  if (!show) {
    if (!el.hidden) el.hidden = true;
    if (el.innerHTML) el.innerHTML = '';
    lastPauseHtml = '';
    pausePage = null;
    compendiumQuery = '';
    syncOverlayStack();
    return;
  }
  let html = '';
  if (state.screen === 'MODAL') {
    pausePage = null;
    const m = state.modal || {};
    const fixLabel = (label, fallback) => {
      const s = String(label == null ? '' : label).trim();
      return (!s || s === 'YesButton' || s === 'NoButton') ? fallback : s;
    };
    const title = m.title || '你确定吗？';
    const body = m.body || '';
    const dis = busy ? 'disabled' : '';
    const confirmBtn = m.can_confirm
      ? `<button class="pause-btn danger" type="button" data-pause-action="confirm_modal" ${dis}>${esc(fixLabel(m.confirm_label, '确认'))}</button>`
      : '';
    const dismissBtn = m.can_dismiss
      ? `<button class="pause-btn" type="button" data-pause-action="dismiss_modal" ${dis}>${esc(fixLabel(m.dismiss_label, '取消'))}</button>`
      : '';
    html = `<div class="pause-confirm">
      <div class="pause-confirm-panel" role="alertdialog" aria-modal="true" aria-label="${esc(title)}">
        <div class="pause-confirm-title">${esc(title)}</div>
        <div class="pause-confirm-body">${esc(body)}</div>
        <div class="pause-confirm-actions">${confirmBtn}${dismissBtn}</div>
      </div>
    </div>`;
  } else if (pausePage === 'compendium') {
    const tabs = [['cards', '卡牌'], ['relics', '遗物'], ['potions', '药水']].map(([id, label]) =>
      `<button class="pause-btn comp-tab ${compendiumTab === id ? 'on' : ''}" type="button" role="tab" aria-selected="${compendiumTab === id}" data-comp-tab="${id}">${label}</button>`
    ).join('');
    const list = compendiumCache[compendiumTab];
    const loading = !!compendiumLoading[compendiumTab];
    const err = compendiumErrors[compendiumTab] || '';
    let listHtml = '';
    let countText = '';
    if (list) {
      countText = `共 ${list.length} 项`;
      const rows = list.map((it) => {
        const name = textOnly(it.name || it.id || '');
        const desc = textOnly(it.description || it.description_raw || '');
        const meta = compendiumMeta(compendiumTab, it);
        const search = gameSearchNormalize(`${name} ${desc} ${meta} ${it.id || ''}`);
        return `<div class="comp-item" data-comp-item="1" data-search="${esc(search)}">
          <div class="comp-item-name">${esc(name)}${meta ? `<span class="comp-item-meta">${esc(meta)}</span>` : ''}</div>
          ${desc ? `<div class="comp-item-desc">${esc(desc)}</div>` : ''}
        </div>`;
      }).join('');
      listHtml = `${rows}<div class="comp-empty" data-comp-empty="1" ${list.length ? 'hidden' : ''}>${list.length ? '没有匹配的条目' : '暂无条目'}</div>`;
    } else if (err) {
      listHtml = `<div class="comp-empty">加载失败：${esc(err)}<button class="comp-retry" type="button" data-comp-retry="1">重试</button></div>`;
    } else if (loading) {
      countText = '加载中…';
      listHtml = `<div class="comp-empty">加载中…</div>`;
    } else {
      listHtml = `<div class="comp-empty">加载中…</div>`;
    }
    html = `<div class="pause-panel compendium-panel" role="dialog" aria-modal="true" aria-label="百科大全">
      <div class="comp-head"><div class="comp-title">百科大全</div><div class="comp-count" data-comp-count="1">${countText}</div></div>
      <div class="comp-tabs" role="tablist">${tabs}</div>
      ${gameSearchBarHtml({ placeholder: '搜索', value: compendiumQuery, attrs: ' data-comp-search="1"' })}
      <div class="comp-list">${listHtml}</div>
    </div>${menu.can_back !== false ? pauseBackHtml() : ''}`;
  } else {
    const buttons = Array.isArray(menu.buttons) ? menu.buttons : [];
    const btnsHtml = buttons.map((b) => {
      const id = String((b && b.id) || '');
      if (!id) return '';
      const local = id === 'settings' || id === 'compendium';
      const disabled = b.enabled === false || (!local && (busy || quickLoadBusy || gameBusy));
      const danger = !!(b.danger || id === 'give_up');
      return `<button class="pause-btn${danger ? ' danger' : ''}" type="button" data-pause-action="${esc(id)}" ${disabled ? 'disabled' : ''}>${esc(b.label || id)}</button>`;
    }).join('');
    html = `<div class="pause-panel" role="dialog" aria-modal="true" aria-label="${esc(menu.title || '已暂停')}">
      <div class="pause-title">${esc(menu.title || '已暂停')}</div>
      <div class="pause-buttons">${btnsHtml}</div>
    </div>${menu.can_back !== false ? pauseBackHtml() : ''}`;
  }
  if (html !== lastPauseHtml) {
    lastPauseHtml = html;
    morphInnerHtml(el, html);
  }
  el.hidden = false;
  syncOverlayStack();
  if (state.screen !== 'MODAL' && pausePage === 'compendium' && compendiumCache[compendiumTab]) applyCompendiumFilter();
}

function renderGameBar() {
  const el = document.getElementById('gamebar');
  const bottom = document.getElementById('bottombar');
  if (!el || !bottom) return;

  const mobile = mobileUiMode();
  const inRun = inRunUi();
  const pauseChromeHidden = inRun && pauseMenuActive();
  document.body.classList.toggle('mobile-ui', mobile);
  // 暂停时顶部/底部 UI 滑出（原版 TopBar.AnimHide / RelicInventory.AnimHide），恢复时滑回
  document.body.classList.toggle('pause-chrome-hidden', pauseChromeHidden);
  // 顶栏只在「对局内」显示：主菜单 / 单人模式子菜单 / 选角 / 时间线等界面不显示
  if (topbarEl) topbarEl.hidden = !inRun;
  if (mobile) {
    // 手机上把药水栏和地图/牌组/设置挪到底栏（底栏同样只在对局内显示）
    if (lastGameHtml !== '') { lastGameHtml = ''; el.innerHTML = ''; }
    const html = `<div class="bottom-potions">${renderPotionItem()}</div><div class="bottom-tools">${gameToolsHtml()}</div>`;
    if (html !== lastBottomHtml) {
      lastBottomHtml = html;
      morphInnerHtml(bottom, html);
    }
    bottom.hidden = !inRun;
  } else {
    const html = gameToolsHtml();
    if (html !== lastGameHtml) {
      lastGameHtml = html;
      morphInnerHtml(el, html);
    }
    if (!bottom.hidden || bottom.innerHTML) {
      bottom.hidden = true;
      bottom.innerHTML = '';
    }
    lastBottomHtml = null;
  }
  renderSettingsMenu();
}

async function gameCmd(cmd) {
  if (gameBusy) return;
  if (cmd === 'status') { gameMsg = ''; gameAt = 0; refreshGame(); return; }

  gameBusy = true;
  gameDir = cmd;
  gameMsg = '';
  renderGameBar();
  if (!state) render();
  try {
    const r = await apiFetch('game/' + cmd, { method: 'POST' });
    const j = await r.json().catch(() => null);
    if (!j || !j.ok) {
      gameMsg = (cmd === 'launch' ? '启动失败：' : '关闭失败：') + errText(j);
      pushLog(gameMsg, 'err');
    } else {
      const d = j.data || {};
      if (cmd === 'close') {
        gameMsg = d.status === 'not_running' ? '游戏本来就没开'
          : d.forced ? '已强制结束游戏（没等到正常退出）' : '游戏已关闭';
      } else {
        gameMsg = d.status === 'already_running' ? '游戏已经在运行' : '';
      }
      if (gameMsg) pushLog(gameMsg, 'ok');
    }
  } catch (e) {
    gameMsg = '请求失败：' + e.message;
    pushLog(gameMsg, 'err');
  }
  gameBusy = false;
  gameDir = '';
  gameAt = 0;
  await refreshGame();
  renderGameBar();
  if (!state) render();
  // 提示只留一会儿，免得"启动失败"之类的字样一直挂在那儿
  if (gameMsg) setTimeout(() => { if (!gameBusy) { gameMsg = ''; renderGameBar(); if (!state) render(); } }, 10000);
}

async function installMod() {
  if (modInstallBusy || gameBusy) return;
  if (game && game.running) {
    gameMsg = '请先关闭游戏，再安装或更新 Mod。';
    if (!state) render();
    return;
  }
  modInstallBusy = true;
  modInstallMsg = '';
  gameMsg = '';
  pushLog('正在下载并安装 Mod…', '');
  if (!state) render();
  try {
    const r = await fetch('api/mod/install', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{}',
    });
    const j = await r.json().catch(() => null);
    if (!r.ok || !j || !j.ok) throw new Error((j && j.error && j.error.message) || ('HTTP ' + r.status));
    const d = j.data || {};
    modInstallMsg = d.message || 'Mod 已安装。';
    pushLog(modInstallMsg, 'ok');
  } catch (e) {
    modInstallMsg = '安装失败：' + e.message;
    pushLog(modInstallMsg, 'err');
  }
  modInstallBusy = false;
  gameMsg = modInstallMsg;
  gameAt = 0;
  if (!state) render();
  refreshGame();
  if (modInstallMsg) setTimeout(() => {
    if (modInstallBusy) return;
    modInstallMsg = '';
    if (!state) { gameMsg = ''; render(); }
  }, 15000);
}

/* ---------------- 顶栏 ---------------- */

const ROOM_LABEL = {
  Monster: '怪物', Elite: '精英', RestSite: '休息处', Rest: '休息处',
  Shop: '商店', Event: '事件', Unknown: '未知', Treasure: '宝箱',
  Chest: '宝箱', Boss: 'Boss', Neow: '妮欧', Ancient: '先古之民',
};

/* 节点名称以游戏本地化表为准；ROOM_LABEL 只作为表缺失时的兜底。 */
const NODE_LOCALE_KEY = {
  Monster: 'LEGEND_ENEMY',
  Enemy: 'LEGEND_ENEMY',
  Elite: 'LEGEND_ELITE',
  RestSite: 'LEGEND_REST',
  Rest: 'LEGEND_REST',
  Shop: 'LEGEND_MERCHANT',
  Merchant: 'LEGEND_MERCHANT',
  Event: 'LEGEND_EVENT',
  Unknown: 'LEGEND_UNKNOWN',
  Treasure: 'LEGEND_TREASURE',
  Chest: 'LEGEND_TREASURE',
  Boss: 'LEGEND_BOSS',
  Ancient: 'LEGEND_ANCIENT',
};

const UNKNOWN_RESOLVED_LABEL_KEY = {
  Monster: 'ROOM_UNKNOWN_ENEMY.title',
  Enemy: 'ROOM_UNKNOWN_ENEMY.title',
  Elite: 'ROOM_UNKNOWN_ELITE.title',
  Event: 'ROOM_UNKNOWN_EVENT.title',
  Shop: 'ROOM_UNKNOWN_MERCHANT.title',
  Merchant: 'ROOM_UNKNOWN_MERCHANT.title',
  Treasure: 'ROOM_UNKNOWN_TREASURE.title',
  Chest: 'ROOM_UNKNOWN_TREASURE.title',
};

function roomLabel(type, hover) {
  if (!type) return '';
  const key = NODE_LOCALE_KEY[type];
  if (!key) return ROOM_LABEL[type] || type;
  if (hover) {
    const hoverText = t(key + '.hoverTip.title', '');
    if (hoverText) return hoverText;
  }
  return t(key + '.title', ROOM_LABEL[type] || type);
}

function mapNodeTitle(node, resolved) {
  if (!node) return '';
  if (node.node_type === 'Unknown') {
    const resolvedKey = resolved && UNKNOWN_RESOLVED_LABEL_KEY[resolved];
    if (resolvedKey) return t(resolvedKey, roomLabel(resolved, true));
    return roomLabel('Unknown', true);
  }
  return roomLabel(node.node_type, true);
}

/* 问号房间已经进入后，地图图标会换成带对应轮廓的问号版本。 */
const UNKNOWN_ROOM_ICON = {
  Monster: { src: 'icons/map_unknown_monster.png', label: '怪物' },
  Elite: { src: 'icons/map_unknown_elite.png', label: '精英' },
  Shop: { src: 'icons/map_unknown_shop.png', label: '商店' },
  Treasure: { src: 'icons/map_unknown_chest.png', label: '宝箱' },
};

/* 顶栏当前房间图标：游戏 NTopBarRoomIcon 统一走 ImageHelper.GetRoomIconPath
   -> images/ui/run_history/*.png；地图节点用的是 ui_atlas 里的 map_* 那套（更暗的标记色），别混用。 */
const HUD_ROOM_ICON = {
  Monster: { src: 'icons/room_monster.png?v=1', label: '怪物' },
  Elite: { src: 'icons/room_elite.png?v=1', label: '精英' },
  RestSite: { src: 'icons/room_rest_site.png?v=1', label: '休息处' },
  Rest: { src: 'icons/room_rest_site.png?v=1', label: '休息处' },
  Shop: { src: 'icons/room_shop.png?v=1', label: '商店' },
  Event: { src: 'icons/room_event.png?v=1', label: '事件' },
  Treasure: { src: 'icons/room_treasure.png?v=1', label: '宝箱' },
  Chest: { src: 'icons/room_treasure.png?v=1', label: '宝箱' },
};

/* 顶栏问号房已揭示的图标：游戏 GetRoomIconSuffix(Unknown, roomType)
   -> 除 Event 用 event.png（无圆底黄色问号）外，其余用 unknown_<roomType>.png；同样来自 run_history。 */
const HUD_UNKNOWN_ROOM_ICON = {
  Monster: { src: 'icons/room_unknown_monster.png?v=1', label: '怪物' },
  Elite: { src: 'icons/room_unknown_elite.png?v=1', label: '精英' },
  Shop: { src: 'icons/room_unknown_shop.png?v=1', label: '商店' },
  Treasure: { src: 'icons/room_unknown_treasure.png?v=1', label: '宝箱' },
  Event: { src: 'icons/room_event.png?v=1', label: '未知 - 事件' },
};

let monsterMeta = null;
let monsterMetaPending = null;

function loadMonsterMeta() {
  if (monsterMeta || monsterMetaPending) return;
  monsterMetaPending = apiFetch('data/monsters')
    .then((r) => (r.ok ? r.json() : null))
    .then((j) => {
      const arr = (j && j.data) || [];
      monsterMeta = {};
      arr.forEach((m) => {
        if (m && m.id) monsterMeta[String(m.id)] = m.type;
      });
    })
    .catch(() => {})
    .finally(() => {
      monsterMetaPending = null;
      if (state) renderHud();
    });
}

function currentRoomNode() {
  const map = state && state.map;
  const nodes = (map && map.nodes) || [];
  let node = nodes.find((n) => n.is_current);
  if (!node && map && map.current_node) {
    const c = map.current_node;
    node = nodes.find((n) => n.row === c.row && n.col === c.col);
  }
  return node || null;
}

/* 当前房间类型：优先用地图里 is_current 的节点，地图没加载时按界面兜底 */
function currentRoomType() {
  const node = currentRoomNode();
  if (node && node.node_type) return node.node_type;
  const byScreen = {
    COMBAT: 'Monster', REST: 'RestSite', SHOP: 'Shop',
    EVENT: 'Unknown', CHEST: 'Treasure', TREASURE: 'Treasure', BOSS: 'Boss',
  };
  return byScreen[state && state.screen] || null;
}

function combatHasElite() {
  const enemies = (state && state.combat && state.combat.enemies) || [];
  if (!enemies.length) return false;
  if (!monsterMeta) { loadMonsterMeta(); return false; }
  return enemies.some((e) => monsterMeta[String(e.enemy_id)] === 'Elite');
}

/* ? 房间的地图节点类型仍是 Unknown，进入后用当前屏幕还原它变成了什么。 */
function resolvedUnknownRoomType() {
  const screen = state && state.screen;
  if (screen === 'COMBAT') return combatHasElite() ? 'Elite' : 'Monster';
  if (screen === 'SHOP') return 'Shop';
  if (screen === 'CHEST' || screen === 'TREASURE') return 'Treasure';
  if (screen === 'EVENT') return 'Event';
  return null;
}

/* 顶栏当前房间图标提示：对齐 NTopBarRoomIcon.GetHoverTipPrefixForRoomType。
   按地图节点类型（不是界面/战斗房型）取 static_hover_tips 的 ROOM_*；? 节点再按进入后还原的房型取 ROOM_UNKNOWN_*。 */
function roomHoverTipKey() {
  const type = currentRoomType();
  if (!type) return 'ROOM_MAP';
  if (type === 'Unknown') {
    const actual = resolvedUnknownRoomType();
    return ({
      Elite: 'ROOM_UNKNOWN_ELITE', Monster: 'ROOM_UNKNOWN_ENEMY', Treasure: 'ROOM_UNKNOWN_TREASURE',
      Shop: 'ROOM_UNKNOWN_MERCHANT', Event: 'ROOM_UNKNOWN_EVENT',
    })[actual] || 'ROOM_UNKNOWN_EVENT';
  }
  return ({
    Shop: 'ROOM_MERCHANT', Treasure: 'ROOM_TREASURE', RestSite: 'ROOM_REST', Monster: 'ROOM_ENEMY',
    Elite: 'ROOM_ELITE', Boss: 'ROOM_BOSS', Ancient: 'ROOM_ANCIENT',
  })[type] || 'ROOM_MAP';
}

function roomHudTipAttrs() {
  return staticGameTipAttrs(roomHoverTipKey());
}

/* 先古之民小头像：来自游戏 images/ui/run_history/<id>.png（85×85） */
const ANCIENT_AVATAR_FILES = {
  darv: 'icons/ancient_avatar_darv.png?v=2',
  neow: 'icons/ancient_avatar_neow.png?v=2',
  nonupeipe: 'icons/ancient_avatar_nonupeipe.png?v=2',
  orobas: 'icons/ancient_avatar_orobas.png?v=2',
  pael: 'icons/ancient_avatar_pael.png?v=2',
  tanx: 'icons/ancient_avatar_tanx.png?v=2',
  tezcatara: 'icons/ancient_avatar_tezcatara.png?v=2',
  vakuu: 'icons/ancient_avatar_vakuu.png?v=2',
};

function roomIconForHud() {
  const node = currentRoomNode();
  const type = currentRoomType();
  /* 当前在先古事件里：楼层前显示该先古的小头像（替代通用房间图标） */
  if (state && state.screen === 'EVENT' && state.event) {
    const eid = String(state.event.event_id || '').toLowerCase();
    if (ANCIENT_AVATAR_FILES[eid]) {
      return { src: iconUrl(ANCIENT_AVATAR_FILES[eid]), label: state.event.title || roomLabel('Ancient', true) || '先古之民' };
    }
  }
  if (type === 'Ancient') {
    const m = String(ancientIconFile || '').match(/ancient_node_([a-z0-9_]+)\.png/i);
    const slug = m && m[1].toLowerCase();
    if (slug && ANCIENT_AVATAR_FILES[slug]) {
      return { src: iconUrl(ANCIENT_AVATAR_FILES[slug]), label: roomLabel('Ancient', true) || '先古之民' };
    }
  }
  if (type === 'Boss') {
    const ids = runBossIds(state && state.run);
    const cur = currentRoomNode();
    const bid = cur && cur.is_second_boss && ids[1] ? ids[1] : (ids[0] || '');
    const b = bossIcon(bid);
    if (b) return { src: b, label: roomLabel('Boss', true) || 'Boss' };
  }
  let it = null;
  let label = '';
  if (node && node.node_type === 'Unknown') {
    const live = resolvedUnknownRoomType();
    if (!live) loadMapHistory();
    const resolved = live || mapHistoryType(node);
    const unknown = resolved && HUD_UNKNOWN_ROOM_ICON[resolved];
    if (unknown) {
      it = unknown;
      label = mapNodeTitle(node, resolved) || roomLabel(resolved, true) || unknown.label;
    }
  }
  if (!it) {
    it = type && (HUD_ROOM_ICON[type] || NODE_ICON[type]);
    label = type ? (roomLabel(type, true) || (it && it.label) || '') : '';
  }
  return it ? { src: iconUrl(it.src), label } : null;
}

/* 药水栏：桌面放顶栏金币右侧，手机放底栏 */
function potionResolveDescription(p) {
  const raw = String((p && p.description) || '');
  if (!raw) return '';
  if (raw.indexOf('{') < 0) return raw;
  const id = String(p.potion_id || '').toUpperCase();
  const vars = Object.assign({}, (POTION_VALUES || {})[id] || {});
  const char = String((state && state.run && state.run.character_id) || '').toLowerCase();
  if (!vars.energyPrefix) vars.energyPrefix = char || 'colorless';
  return relicResolveTemplate(raw, vars, 0);
}

function renderPotionItem() {
  const run = state && state.run;
  const potions = (run && run.potions) || [];
  if (!potions.length) return '';
  return `<div class="item potions">${potions.map((p, i) => {
    if (!p || !p.occupied) {
      return `<span class="potion-slot is-empty"${staticGameTipAttrs('POTION_SLOT')}${topbarTipAttrs('left')}><img src="${iconUrl('icons/potion_empty.png')}" alt="" /></span>`;
    }
    const pid = String(p.potion_id || '').toLowerCase();
    const pname = esc(p.name || '药水');
    const pdesc = potionResolveDescription(p);
    const slotIndex = p.index != null ? p.index : i;
    return `<span class="potion-slot" data-potion-index="${slotIndex}" role="button" tabindex="0" data-tip-decl="potion:${esc(String(p.potion_id || '').toUpperCase())}" data-tip-title="${pname}"${pdesc ? ` data-tip-desc="${esc(pdesc)}"` : ''}${topbarTipAttrs('left')}><img src="${iconUrl(`icons/potions/${pid}.png`)}" alt="${pname}" /></span>`;
  }).join('')}</div>`;
}

/* 异鸟宝宝 BYRDPIP 进化后变成小异鸟 BYRDINE，两者图标不同：
   BYRDPIP -> byrdpip.png，BYRDINE -> byrdine.png。 */
const RELIC_ICON_ALIAS = { BYRDINE: 'byrdine', BYRDPIP: 'byrdpip' };

function relicIconSlug(relicId) {
  const raw = String(relicId || '').toUpperCase();
  if (RELIC_ICON_ALIAS[raw]) return RELIC_ICON_ALIAS[raw];
  if (raw === 'YUMMY_COOKIE') {
    const char = String((state && state.run && state.run.character_id) || '').toUpperCase();
    const charSlug = {
      IRONCLAD: 'ironclad', SILENT: 'silent', DEFECT: 'defect',
      NECROBINDER: 'necro', REGENT: 'regent', FOOL: 'fool',
    }[char] || 'ironclad';
    return `yummy_cookie_${charSlug}`;
  }
  return raw.toLowerCase().replace(/[^a-z0-9_]/g, '_');
}

function relicAt(index) {
  const list = (state && state.run && state.run.relics) || [];
  return list.find((r, i) => {
    if (!r) return false;
    const ri = r.index != null ? Number(r.index) : i;
    return ri === Number(index);
  }) || null;
}

function renderRelicBar() {
  if (!relicbarEl) return;
  const relics = (state && state.run && state.run.relics) || [];
  if (!relics.length) {
    relicbarEl.hidden = true;
    if (lastRelicHtml !== '') {
      if (hoverTipTarget && relicbarEl.contains(hoverTipTarget)) hideHoverTip();
      relicbarEl.innerHTML = '';
      lastRelicHtml = '';
    }
    return;
  }
  const html = relics.map((r, i) => {
    const iconSlug = relicIconSlug(r.relic_id);
    if (!iconSlug) return '';
    const name = esc(r.name || r.relic_id || '遗物');
    const desc = relicStatusDescription(r, relicResolveDescription(r));
    const count = r.stack != null && Number.isFinite(Number(r.stack)) ? Number(r.stack) : null;
    const idx = r.index != null ? r.index : i;
    const relicUpper = String(r.relic_id || '').toUpperCase();
    const disabled = relicIsDisabled(r) && !r.is_melted;
  return `<div class="relic${disabled ? ' disabled' : ''}" data-relic-index="${idx}" role="button" tabindex="0" data-tip-kind="relic"${relicUpper ? ` data-tip-decl="relic:${esc(relicUpper)}"` : ''} data-tip-title="${name}" data-tip-desc="${esc(desc)}" aria-label="${name}"><img src="${iconUrl(`icons/relics/${iconSlug}.png`)}" alt="${name}" draggable="false" />${count != null ? `<span class="relic-count">${count}</span>` : ''}</div>`;
  }).join('');
  if (html !== lastRelicHtml) {
    if (hoverTipTarget && relicbarEl.contains(hoverTipTarget)) hideHoverTip();
    morphInnerHtml(relicbarEl, html);
    lastRelicHtml = html;
  }
  relicbarEl.hidden = false;
}

/* 遗物详情弹窗：点击遗物栏图标先预览，不发送任何动作 */
function openRelic(index) {
  const r = relicAt(index);
  if (!r) return;
  hideHoverTip();
  relicOpen = { index: r.index != null ? r.index : index };
  lastRelicModalHtml = null;
  renderRelicModal();
}

function closeRelicModal() {
  relicOpen = null;
  lastRelicModalHtml = null;
  const el = document.getElementById('relicModal');
  if (el) { el.hidden = true; el.innerHTML = ''; }
  syncOverlayStack();
}

const RELIC_STAR_ICON = '[img]res://images/packed/sprite_fonts/star_icon.png[/img]';

function relicIconToken(prefix, kind) {
  if (kind === 'star') return RELIC_STAR_ICON;
  return `[img]res://images/packed/sprite_fonts/${prefix}_energy_icon.png[/img]`;
}

function relicIconRun(prefix, count, kind) {
  return relicIconToken(prefix, kind).repeat(Math.max(0, count));
}

function relicNumText(value) {
  const n = Number(value);
  return Number.isFinite(n) ? String(Math.trunc(n)) : String(value == null ? '' : value);
}

function splitRelicCond(text) {
  let depth = 0;
  for (let i = 0; i < text.length; i++) {
    if (text[i] === '{') depth++;
    else if (text[i] === '}') depth--;
    else if (text[i] === '|' && depth === 0) return [text.slice(0, i), text.slice(i + 1)];
  }
  return [text, ''];
}

/* SmartFormat 子集：按游戏 LocManager 注册的 formatter 还原
   （cond/choose/plural/show/diff/inverseDiff/abs/percentMore/percentLess/energyIcons/starIcons）。 */
function splitTopLevel(text, sep) {
  const out = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (ch === '{' || ch === '(' || ch === '[') depth++;
    else if (ch === '}' || ch === ')' || ch === ']') depth--;
    else if (ch === sep && depth <= 0) {
      out.push(text.slice(start, i));
      start = i + 1;
    }
  }
  out.push(text.slice(start));
  return out;
}

function smartDv(v) {
  return !!(v && typeof v === 'object' && v.__dv);
}
function smartRawNumber(v) {
  if (smartDv(v)) return Number(v.value != null ? v.value : v.base);
  return Number(v);
}
function smartPlain(v) {
  if (v == null) return '';
  if (smartDv(v)) return relicNumText(v.value != null ? v.value : v.base);
  if (typeof v === 'boolean') return v ? 'True' : 'False';
  if (typeof v === 'number') return relicNumText(v);
  return String(v);
}
function smartHighlight(v, inverse) {
  if (!smartDv(v)) return smartPlain(v);
  const shown = Math.trunc(Number(v.value != null ? v.value : v.base));
  const ench = Math.trunc(Number(v.enchanted != null ? v.enchanted : (v.base != null ? v.base : shown)));
  let baseComparison;
  if (v.wasJustUpgraded) baseComparison = 1;
  else baseComparison = inverse ? (ench > shown ? 1 : ench < shown ? -1 : 0) : (shown > ench ? 1 : shown < ench ? -1 : 0);
  if (baseComparison > 0) return '[green]' + relicNumText(shown) + '[/green]';
  if (baseComparison < 0) return '[red]' + relicNumText(shown) + '[/red]';
  return relicNumText(shown);
}
function smartUpgradeDisplay(v) {
  if (v && typeof v === 'object' && !smartDv(v)) v = v.upgradeDisplay != null ? v.upgradeDisplay : v.display;
  if (typeof v === 'boolean') return v ? 'upgraded' : 'normal';
  if (typeof v === 'number') return v >= 2 ? 'preview' : (v === 1 ? 'upgraded' : 'normal');
  const s = String(v == null ? '' : v).toLowerCase();
  if (s === 'upgraded' || s === 'true' || s === '1') return 'upgraded';
  if (s === 'preview' || s === 'upgradepreview' || s === 'upgrade_preview' || s === '2') return 'preview';
  return 'normal';
}

function relicResolvePlaceholder(content, vars, depth, selfVal) {
  // 取出顶层 key 与 format（format 内可能有嵌套 {} 以及 cond/choose 的参数）
  let colon = -1;
  let bDepth = 0;
  for (let i = 0; i < content.length; i++) {
    const ch = content[i];
    if (ch === '{' || ch === '(' || ch === '[') bDepth++;
    else if (ch === '}' || ch === ')' || ch === ']') bDepth--;
    else if (ch === ':' && bDepth === 0) { colon = i; break; }
  }
  const rawKey = (colon < 0 ? content : content.slice(0, colon)).trim();
  const fmt = colon < 0 ? '' : content.slice(colon + 1);
  let key = rawKey;
  if (key.endsWith('.StringValue')) key = key.slice(0, -'.StringValue'.length);

  const lookup = () => {
    if (rawKey === '') return selfVal;
    if (rawKey === 'energyPrefix') return vars.energyPrefix || 'colorless';
    if (rawKey === 'singleStarIcon') return RELIC_STAR_ICON;
    if (Object.prototype.hasOwnProperty.call(vars, rawKey)) return vars[rawKey];
    if (key !== rawKey && Object.prototype.hasOwnProperty.call(vars, key)) return vars[key];
    return undefined;
  };
  const val = lookup();
  const hasVal = val !== undefined;

  if (colon < 0) {
    if (!hasVal) return '{' + content + '}';
    return smartPlain(val);
  }

  const child = (branch, cur) => relicResolveTemplate(branch, vars, depth + 1, cur === undefined ? val : cur);

  // 1) IfUpgraded:show:分支1|分支2
  const showM = /^show(?::([\s\S]*))?$/.exec(fmt);
  if (showM) {
    if (!hasVal && val === undefined) {
      // 没有 IfUpgraded 变量时按未升级（Normal）处理
    }
    const opts = splitTopLevel(showM[1] || '', '|');
    const first = opts[0] || '';
    const second = opts.length > 1 ? opts[1] : '';
    const disp = smartUpgradeDisplay(hasVal ? val : vars.IfUpgraded);
    if (disp === 'upgraded') return child(first, vars.IfUpgraded);
    if (disp === 'preview') return '[green]' + child(first, vars.IfUpgraded) + '[/green]';
    return second ? child(second, vars.IfUpgraded) : '';
  }

  // 2) choose(opt1|opt2):choice1|choice2|default?
  const chooseM = /^choose\(([\s\S]*?)\)(?::([\s\S]*))?$/.exec(fmt);
  if (chooseM) {
    const options = splitTopLevel(chooseM[1], '|');
    const choices = splitTopLevel(chooseM[2] || '', '|');
    const valStr = val == null ? 'null' : (smartDv(val) ? smartPlain(val) : String(val));
    let idx = options.findIndex((o) => o.toLowerCase() === valStr.toLowerCase());
    if (idx < 0) idx = choices.length === options.length + 1 ? choices.length - 1 : 0;
    const picked = choices[idx] != null ? choices[idx] : '';
    return child(picked, val);
  }

  // 3) plural:单数|复数
  const pluralM = /^plural:([\s\S]*)$/.exec(fmt);
  if (pluralM) {
    const forms = splitTopLevel(pluralM[1], '|');
    const n = Number(smartDv(val) ? (val.value != null ? val.value : val.base) : val);
    if (!forms.length) return '';
    if (forms.length === 1) return child(forms[0], val);
    return child(Math.abs(n) === 1 ? forms[0] : forms[forms.length - 1], val);
  }

  // 4) cond:条件?文本 / 默认分支
  if (fmt === 'cond' || fmt.startsWith('cond:')) {
    const body = fmt.startsWith('cond:') ? fmt.slice(5) : '';
    const branches = splitTopLevel(body, '|');
    const isBool = typeof val === 'boolean';
    const isStr = typeof val === 'string';
    const num = !isBool && !isStr && val != null ? Number(smartDv(val) ? smartRawNumber(val) : val) : NaN;
    if (Number.isFinite(num)) {
      for (let i = 0; i < branches.length; i++) {
        const br = branches[i];
        const cm = /^((?:\s*(?:[&/]?)\s*(?:<=|>=|==|!=|<|>|=)\s*-?[0-9.]+)+)\s*\?([\s\S]*)$/.exec(br);
        if (!cm) {
          if (i === 0) break;
          return child(br, val);
        }
        let ok = false;
        let first = true;
        const condRe = /\s*([&/]?)\s*(<=|>=|==|!=|<|>|=)\s*(-?[0-9.]+)/g;
        let part;
        while ((part = condRe.exec(cm[1]))) {
          const op = part[2];
          const rhs = Number(part[3]);
          const flag = op === '>' ? num > rhs : op === '<' ? num < rhs : op === '>=' ? num >= rhs
            : op === '<=' ? num <= rhs : op === '!=' ? num !== rhs : num === rhs;
          if (first) ok = flag;
          else if (part[1] === '/') ok = ok || flag;
          else ok = ok && flag;
          first = false;
        }
        if (ok) return child(cm[2], val);
      }
      let idx;
      if (num < 0) idx = branches.length - 1;
      else idx = Math.min(Math.floor(num), branches.length - 1);
      // 若上面某个分支是带条件的，且都没命中，取 floor 对应的分支（SmartFormat 同款）
      const picked = branches[Math.max(0, idx)] || '';
      const pm = /^((?:\s*(?:[&/]?)\s*(?:<=|>=|==|!=|<|>|=)\s*-?[0-9.]+)+)\s*\?([\s\S]*)$/.exec(picked);
      return child(pm ? pm[2] : picked, val);
    }
    const idx = isBool ? (val ? 0 : 1) : (val == null || val === '' ? 1 : 0);
    return child(branches[Math.min(idx, branches.length - 1)] || '', val);
  }

  // 5) 无名 formatter：{HasRider:{...}|{...}} 这类布尔/字符串自动条件
  const namedM = /^([A-Za-z_][A-Za-z0-9_]*)\s*(?:\(([^)]*)\))?$/.exec(fmt);
  if (!namedM) {
    const branches = splitTopLevel(fmt, '|');
    if (branches.length >= 2) {
      const isBool = typeof val === 'boolean';
      let idx;
      if (isBool) idx = val ? 0 : 1;
      else if (val == null || val === '') idx = 1;
      else if (typeof val === 'number' || (smartDv(val) && Number.isFinite(smartRawNumber(val)))) {
        const n = smartRawNumber(val);
        idx = n < 0 ? branches.length - 1 : Math.min(Math.floor(n), branches.length - 1);
      } else idx = 0;
      return child(branches[Math.min(idx, branches.length - 1)] || '', val);
    }
    // SmartFormat DefaultFormatter：format 里有嵌套占位符时按子模板继续求值
    if (fmt.indexOf('{') >= 0) return child(fmt, val);
    if (hasVal) return smartPlain(val);
    return '{' + content + '}';
  }
  const fname = namedM[1];
  const arg = namedM[2];

  if (fname === 'diff' || fname === 'inverseDiff') {
    if (!hasVal) return '{' + content + '}';
    return smartHighlight(val, fname === 'inverseDiff');
  }
  if (fname === 'abs') {
    if (!hasVal) return '{' + content + '}';
    const n = Math.abs(Number(smartDv(val) ? smartRawNumber(val) : val));
    return Number.isFinite(n) ? relicNumText(n) : smartPlain(val);
  }
  if (fname === 'percentMore' || fname === 'percentLess') {
    if (!hasVal) return '{' + content + '}';
    const n = Number(smartDv(val) ? (val.base != null ? val.base : smartRawNumber(val)) : val);
    const r = fname === 'percentMore' ? (n - 1) * 100 : (1 - n) * 100;
    return String(Math.round(r));
  }
  if (fname === 'energyIcons') {
    let count;
    let prefix = '';
    if (typeof val === 'string' && !smartDv(val)) {
      prefix = val;
      count = parseInt(arg || '1', 10);
      if (!Number.isFinite(count)) count = 1;
    } else if (hasVal) {
      count = Math.trunc(smartRawNumber(val));
    } else if (rawKey === 'energyPrefix') {
      prefix = vars.energyPrefix || 'colorless';
      count = parseInt(arg || '1', 10);
      if (!Number.isFinite(count)) count = 1;
    } else {
      return '{' + content + '}';
    }
    if (!prefix) prefix = vars.energyPrefix || 'colorless';
    if (count > 0 && count < 5) return relicIconRun(prefix, count, 'energy');
    return (smartDv(val) ? smartHighlight(val, false) : relicNumText(count)) + relicIconToken(prefix, 'energy');
  }
  if (fname === 'starIcons') {
    if (!hasVal) return '{' + content + '}';
    const count = Math.trunc(smartRawNumber(val));
    if (count > 0 && count < 5) return relicIconRun('star', count, 'star');
    return (smartDv(val) ? smartHighlight(val, false) : relicNumText(count)) + RELIC_STAR_ICON;
  }
  if (fname === 'n' || fname === 'number') {
    if (!hasVal) return '{' + content + '}';
    const n = Number(smartDv(val) ? smartRawNumber(val) : val);
    if (!Number.isFinite(n)) return smartPlain(val);
    const digits = arg ? Math.max(0, parseInt(arg.replace(/[^0-9]/g, ''), 10) || 0) : 0;
    return n.toLocaleString('en-US', { minimumFractionDigits: digits, maximumFractionDigits: digits });
  }
  if (!hasVal) return '{' + content + '}';
  return smartPlain(val);
}

function relicResolveTemplate(text, vars, depth, selfVal) {
  if (!text) return '';
  if (depth > 10) return text;
  let out = '';
  let i = 0;
  while (i < text.length) {
    if (text[i] !== '{') {
      out += text[i++];
      continue;
    }
    let level = 0;
    let j = i;
    for (; j < text.length; j++) {
      if (text[j] === '{') level++;
      else if (text[j] === '}') {
        level--;
        if (level === 0) break;
      }
    }
    if (j >= text.length) {
      out += text.slice(i);
      break;
    }
    out += relicResolvePlaceholder(text.slice(i + 1, j), vars, depth, selfVal);
    i = j + 1;
  }
  return out;
}

/* 遗物描述里的运行时动态变量：由 tools/gen_relic_values.py 写进 RELIC_DYNAMIC_VARS。
   Mod 只有 ShowCounter 时才会给 stack（DisplayAmount）；对象里没有 stack 字段说明是静态预览。 */
function relicSeaGlassCharacter(r) {
  const name = textOnly(r && r.name);
  const chars = ['IRONCLAD', 'SILENT', 'DEFECT', 'NECROBINDER', 'REGENT', 'FOOL'];
  for (const cid of chars) {
    const title = textOnly(RELIC_LOCALE['SEA_GLASS.' + cid + '.title'] || '');
    if (title && name === title) {
      const charTitle = textOnly(CHARACTER_LOCALE[cid + '.title'] || '');
      if (charTitle) return charTitle;
      if (state && state.run && String(state.run.character_id || '').toUpperCase() === cid) {
        return (state.run.character_name || '');
      }
    }
  }
  return (state && state.run && state.run.character_name) || '';
}

function applyRelicDynamicVars(id, r, vars) {
  const dyn = (RELIC_DYNAMIC_VARS || {})[id];
  if (!dyn) return;
  const live = !!(r && Object.prototype.hasOwnProperty.call(r, 'stack'));
  const stack = r && r.stack != null && Number.isFinite(Number(r.stack)) ? Number(r.stack) : null;
  for (const key of Object.keys(dyn)) {
    const spec = dyn[key];
    const kind = typeof spec === 'string' ? spec : (spec && spec.kind);
    if (kind === 'enchantment') {
      vars[key] = textOnly(ENCHANTMENT_LOCALE[spec.id + '.title'] || '');
    } else if (kind === 'displayAmount') {
      if (live) vars[key] = stack != null ? stack : 0;
    } else if (kind === 'wuppyMaxHp') {
      const strongTitle = textOnly(RELIC_LOCALE['WUPPY_STRONG.title'] || '');
      const rname = textOnly(r && r.name);
      vars[key] = (strongTitle && rname === strongTitle) || rname.indexOf('强壮') >= 0 ? 60 : 30;
    } else if (kind === 'paelsToothCardTitles') {
      vars[key] = live && stack != null && stack > 0 ? `- 剩余 ${stack} 张牌` : '';
    } else if (kind === 'seaGlassCharacter') {
      vars[key] = relicSeaGlassCharacter(r);
    }
  }
}

function relicIsDisabled(r) {
  if (!r) return false;
  return String(r.status || '').toLowerCase() === 'disabled' || r.is_used_up === true;
}

/* 原版 RelicModel.HoverTip：失效（用完/禁用）或融化时用 gameplay_ui 模板包住描述 */
function relicStatusDescription(r, desc) {
  const raw = String(desc || '');
  if (!raw || !r) return raw;
  if (r.is_melted) {
    return t('RELIC_IS_MELTED', '[red]这个遗物已经融化。[/red]\n{description}').replace('{description}', raw);
  }
  if (relicIsDisabled(r) && r.is_used_up === true) {
    return t('RELIC_USED_UP', '[red]这件遗物已经用完。[/red]\n{description}').replace('{description}', raw);
  }
  return raw;
}

function relicResolveDescription(r) {
  const raw = String((r && r.description) || '');
  if (!raw) return '';
  if (raw.indexOf('{') < 0) return raw;
  const id = String(r.relic_id || '').toUpperCase();
  const vars = Object.assign({}, (RELIC_VALUES || {})[id] || {});
  vars.energyPrefix = (RELIC_ENERGY_PREFIX || {})[id] || 'colorless';
  applyRelicDynamicVars(id, r, vars);
  return relicResolveTemplate(raw, vars, 0);
}

function renderRelicModal() {
  const el = document.getElementById('relicModal');
  if (!el) return;
  if (!relicOpen) {
    el.hidden = true;
    el.innerHTML = '';
    syncOverlayStack();
    return;
  }
  const r = relicAt(relicOpen.index);
  if (!r) { closeRelicModal(); return; }
  const name = esc(r.name || r.relic_id || '遗物');
  const iconSlug = relicIconSlug(r.relic_id);
  const icon = iconSlug ? `<img src="${iconUrl(`icons/relics/${iconSlug}.png`)}" alt="" />` : '';
  const count = r.stack != null && Number.isFinite(Number(r.stack)) ? Number(r.stack) : null;
  const metaParts = [];
  if (count != null) metaParts.push(`计数 ×${count}`);
  if (r.is_melted) metaParts.push('已熔毁');
  else if (relicIsDisabled(r)) metaParts.push('已失效');
  const meta = metaParts.length ? `<div class="relicmodal-meta">${esc(metaParts.join(' · '))}</div>` : '';
  const descRaw = r.description ? relicStatusDescription(r, relicResolveDescription(r)) : '';
  const relicDeclId = String(r.relic_id || '').toUpperCase();
  const desc = r.description
    ? `<div class="relicmodal-desc" data-tip-keywords="${esc(descRaw)}"${relicDeclId ? ` data-tip-decl="relic:${esc(relicDeclId)}"` : ''}>${rich(descRaw)}</div>`
    : '<div class="relicmodal-empty">暂无描述</div>';
  const disabled = relicIsDisabled(r) && !r.is_melted;
  const html = `<div class="relicmodal-panel game-dialog${disabled ? ' disabled' : ''}" role="dialog" aria-modal="true" aria-label="${name}">
      <div class="relicmodal-head">
        ${icon}
        <h3>${name}</h3>
        <button class="ghost relicmodal-x" data-relic-close="1" aria-label="关闭">✕</button>
      </div>
      <div class="relicmodal-body">${meta}${desc}</div>
    </div>`;
  if (html !== lastRelicModalHtml) {
    lastRelicModalHtml = html;
    morphInnerHtml(el, html);
  }
  el.hidden = false;
  syncOverlayStack();
}

/* 顶栏角色头像提示：对齐 AscensionHelper.GetPortraitHoverTip。
   标题只是角色名；正文依次为游戏模式行（标准/极速/每日/恐惧，未知或多人按原版模板包装）、
   进阶标题 + 1..N 级进阶名列表（恐惧模式改列 4 条规则）、以及每日/自定义对局的成就锁定提示。 */
function portraitGameModeLine(run) {
  const gm = String((run && run.game_mode) || '').toLowerCase();
  // GameMode 枚举定义内的值（含 None→未知）走原版映射；未定义值才包一层“（Mod）”。
  const known = { standard: 'standard', daily: 'daily', dread: 'dread', blitz: 'blitz', none: 'unknown' }[gm] || '';
  let label;
  if (known) {
    label = relicResolveTemplate(ASCENSION_LOCALE['PORTRAIT_GAME_MODE.' + known] || '', {}, 0);
  } else {
    label = relicResolveTemplate(ASCENSION_LOCALE['PORTRAIT_GAME_MODE.unknown'] || '', {}, 0);
    label = relicResolveTemplate(ASCENSION_LOCALE.PORTRAIT_GAME_MODE_MODDED || '{gameMode}（Mod）', { gameMode: label }, 0);
  }
  if (Array.isArray(run && run.players) && run.players.length > 1) {
    label = relicResolveTemplate(ASCENSION_LOCALE.PORTRAIT_GAME_MODE_MULTIPLAYER || '{gameMode}，多人', { gameMode: label }, 0);
  }
  return relicResolveTemplate(ASCENSION_LOCALE.PORTRAIT_GAME_MODE || '游戏模式：{gameMode}', { gameMode: label }, 0);
}

function portraitTooltipState(run) {
  const gm = String((run && run.game_mode) || '').toLowerCase();
  const asc = Math.max(0, Number(run && run.ascension) || 0);
  const charId = String((run && run.character_id) || '').toUpperCase();
  const title = String((run && run.character_name) || CHARACTER_LOCALE[charId + '.title'] || '');
  const parts = [portraitGameModeLine(run)];
  if (gm === 'dread') {
    const rules = ['DREAD_RULE_01', 'DREAD_RULE_02', 'DREAD_RULE_03', 'DREAD_RULE_04']
      .map((k) => ASCENSION_LOCALE[k] || '').filter(Boolean);
    if (rules.length) parts.push('[blue]规则：[/blue]\n' + rules.join('\n'));
  } else if (asc > 0) {
    const header = relicResolveTemplate(ASCENSION_LOCALE.PORTRAIT_ASCENSION_HEADER || '[gold]进阶{ascension}[/gold]', { ascension: asc }, 0);
    const titles = [];
    for (let i = 1; i <= asc; i += 1) {
      const key = gm === 'blitz' ? ({ 1: '02', 2: '04', 3: '08', 4: '09', 5: '05' }[i] || '00') : String(i).padStart(2, '0');
      const name = ASCENSION_LOCALE[`LEVEL_${key}.title`] || '';
      if (name) titles.push('+' + name);
    }
    parts.push(header + (titles.length ? '\n' + titles.join('\n') : ''));
  }
  if (gm === 'daily' || !!(run && run.is_custom_game)) {
    const locked = t('ACHIEVEMENTS_LOCKED', '');
    if (locked) parts.push(locked);
  }
  return { title, desc: parts.filter(Boolean).join('\n\n') };
}

function renderHud() {
  if (!state) {
    if (lastHudHtml !== '') {
      lastHudHtml = '';
      hudEl.innerHTML = '';
    }
    return;
  }
  const profileId = Math.min(3, Math.max(1, Number(state.native_profile_id) || 1));
  const profileTitle = t('OPEN_PROFILE_SCREEN.title', '存档{Id}').replace('{Id}', profileId);
  const canSwitchProfile = hasAction(state, 'switch_profile');
  const profileTip = `data-tip-title="${esc(profileTitle)}" data-tip-desc="${esc(t('OPEN_PROFILE_SCREEN.description', '点击编辑'))}"`;
  const profileInner = `<span class="profile-main"><img class="ico profile" src="${iconUrl(`icons/profile_icon_${profileId}.png`)}" alt="" /><span class="profile-label">${esc(profileTitle)}</span></span>`;
  const profileItem = state.screen !== 'MAIN_MENU' ? '' : canSwitchProfile
    ? `<button type="button" class="item profilebtn" ${profileTip} data-profile-open="1" aria-label="${esc(profileTitle)}" aria-haspopup="dialog">${profileInner}</button>`
    : `<div class="item profilebtn static" ${profileTip} aria-label="${esc(profileTitle)}">${profileInner}</div>`;
  const run = state.run;

  if (!run) {
    if (profileItem !== lastHudHtml) {
      lastHudHtml = profileItem;
      morphInnerHtml(hudEl, profileItem);
    }
    return;
  }
  const p = (state.combat && state.combat.player) || run;
  const hp = p.current_hp != null ? p.current_hp : run.current_hp;
  const max = p.max_hp != null ? p.max_hp : run.max_hp;
  const bossTop = bossTopBarState(run);
  const charTip = portraitTooltipState(run);
  const charTitle = charTip.title || run.character_name || '';
  const cname = esc(charTitle);
  const cico = charIcon(run.character_id);
  // 顶栏角色头像右下角的进阶徽章：普通/恐惧用火焰，快速模式（blitz）用闪电，和选角界面的进阶图标一致
  const blitzRun = isBlitzRun();
  const asc = Math.max(0, Number(run.ascension) || 0);
  const ascBlitz = blitzRun;
  const ascIcon = asc > 0
    ? iconUrl(ascBlitz ? 'icons/ascension_blitz.png' : 'icons/ascension_fire.png')
    : '';
  const ascBadge = ascIcon
    ? `<span class="char-asc${ascBlitz ? ' blitz' : ''}" aria-label="进阶 ${asc}"><img src="${esc(ascIcon)}" alt="" draggable="false" /><span class="char-asc-num">${asc}</span></span>`
    : '';
  const bico = bossTop ? bossIcon(bossTop.shownId) : '';
  const bpair = bossTop ? bossHudIcon(bossTop.shownId) : null;
  const secPair = bossTop && bossTop.hasOverlay ? bossHudIcon(bossTop.secondId) : null;
  const secBase = secPair ? secPair.base : (bossTop && bossTop.hasOverlay ? bossIcon(bossTop.secondId) : '');
  const secOutline = secPair ? secPair.outline : '';
  const floor = run.floor;
  const room = roomIconForHud();
  const roomTip = room ? roomHudTipAttrs() : '';
  const floorTip = staticGameTipAttrs('FLOOR');
  const potionItem = mobileUiMode() ? '' : renderPotionItem();
  const roomIco = room ? `<img class="ico room" src="${esc(room.src)}" alt="${esc(room.label)}"${roomTip}${topbarTipAttrs('left')} />` : '';
  // 快速模式下顶栏由单线地图占据药水右侧的位置，不再单独显示当前房间/楼层/Boss；
  // 原版 NTopBar.Initialize 在 Blitz 下会直接隐藏 Gold 节点，顶栏也不显示金币。
  // 房间图标与楼层在游戏里是两个独立的悬停控件（NTopBarRoomIcon / NTopBarFloorIcon），提示框各自独立。
  const floorItem = blitzRun ? '' : `<div class="item floor">${roomIco}<span class="floor-part"${floorTip}${topbarTipAttrs('left')}><img class="ico floor" src="${iconUrl('icons/icon_floor.png')}" alt="" /><span class="num">${floor}</span></span></div>`;
  // 金币项按游戏 TopBarGold 结构：Spacer(30→15px) + GoldIcon(容器 54→27px、KeepAspectCentered) + GoldLabel(最小宽 80→40px)，间隔 4→2px
  const goldItem = blitzRun ? '' : `<div class="item gold-item"${staticGameTipAttrs('MONEY_POUCH')}${topbarTipAttrs('left')}><img class="ico gold" src="${iconUrl('icons/icon_gold.png')}" alt="金币" /><span class="num gold">${run.gold}</span></div>`;
  const showBoss = !blitzRun && bossTop && bossTop.visible;
  const secHtml = (showBoss && secBase)
    ? `<span class="boss-second" aria-hidden="true">${secOutline
      ? `<img class="boss-second-outline" src="${esc(iconUrl(secOutline))}" alt="" draggable="false" />`
      : ''}<img class="boss-second-icon" src="${esc(iconUrl(secBase))}" alt="" draggable="false" /></span>`
    : '';
  if (secHtml) applyBossSecondTint(bossTop.tint);
  const mainBossHtml = bpair
    ? `<img class="boss-outline" src="${esc(iconUrl(bpair.outline))}" alt="" aria-hidden="true" draggable="false" /><img class="ico boss" src="${esc(iconUrl(bpair.base))}" alt="${esc(bossTop.shownName)}" draggable="false" />`
    : bico ? `<img class="ico boss" src="${bico}" alt="${esc(bossTop.shownName)}" draggable="false" />` : `<span class="num">${esc(bossTop.shownName)}</span>`;
  const bossInner = (secHtml || bpair) ? `<span class="boss-ico">${mainBossHtml}${secHtml}</span>` : mainBossHtml;
  const bossItem = showBoss
    ? `<div class="item boss" data-tip-title="${esc(bossTop.title)}" data-tip-desc="${esc(bossTop.desc)}" data-tip-static="1"${topbarTipAttrs('left', 48)}>${bossInner}</div>`
    : '';
  // 游戏 RoomIcons HBox：RoomIconResizer、FloorIcon、BossIcon 同组，组内 separation 6→3px；
  // 当前房间/楼层/Boss 不再是三个独立顶栏项，楼层与 Boss 之间不再套 12px 顶栏项间距。
  const roomIconsHtml = (!blitzRun && (floorItem || bossItem))
    ? `<div class="item roomicons">${floorItem}${bossItem}</div>`
    : '';
  const html = `${profileItem}
    <div class="item char" data-tip-title="${esc(charTitle)}"${charTip.desc ? ` data-tip-desc="${esc(charTip.desc)}"` : ''} data-tip-static="1"${topbarTipAttrs('left', 46)}>${cico ? `<span class="char-avatar"><img class="ico char" src="${cico}" alt="" />${ascBadge}</span>` : `<span class="num">${cname}</span>`}</div>
    <div class="item"${staticGameTipAttrs('HIT_POINTS')}${topbarTipAttrs('left')}><img class="ico hp" src="${iconUrl('icons/icon_hp.png')}" alt="生命" /><span class="hpv"><span class="num hp">${hp}</span><span class="dim">/${max}</span></span></div>
    ${goldItem}
    ${potionItem}
    ${roomIconsHtml}
  `;
  if (html !== lastHudHtml) {
    lastHudHtml = html;
    morphInnerHtml(hudEl, html);
  }
}

/* ---------------- 渲染分发 ---------------- */

function setUiMode(mode) {
  if (!UI_MODES.includes(mode) || mode === uiMode) return;
  uiMode = mode;
  document.body.dataset.uiMode = uiMode;
  try { localStorage.setItem(UI_MODE_KEY, uiMode); } catch (e) { /* 隐私模式忽略 */ }
  if (originalArtEnabled()) ensureOriginalArt();
  render();
}

function setCardCompact(on) {
  const v = !!on;
  if (v === cardCompactOn) return;
  cardCompactOn = v;
  try { localStorage.setItem(CARD_COMPACT_KEY, v ? '1' : '0'); } catch (e) { /* 隐私模式忽略 */ }
  render();
}

/* 跨过手机断点时只切换布局，不改变用户选定的界面模式 */
function syncIconMode() {
  const mobile = mobileUiMode();
  document.body.classList.toggle('mobile-ui', mobile);
  if (mobile === lastMobileUi) return;
  lastMobileUi = mobile;
  render();
}

if (FORCE_ICONS_QUERY.addEventListener) FORCE_ICONS_QUERY.addEventListener('change', syncIconMode);
else if (FORCE_ICONS_QUERY.addListener) FORCE_ICONS_QUERY.addListener(syncIconMode);

function renderOffline() {
  const running = !!(game && game.running);
  const ready = !!(game && game.api_ready);
  const launching = gameBusy && gameDir === 'launch';
  const installing = modInstallBusy;
  let head = '正在读取游戏状态…';
  let info = gameMsg || lastStateError || '';
  let showLaunch = false;
  let launchLabel = '启动游戏';
  if (installing) {
    head = '正在安装 / 更新 Mod…';
    info = modInstallMsg || gameMsg || '正在下载并安装 Mod，请稍候…';
  } else if (gameBusy) {
    head = launching ? '正在启动游戏…' : '正在关闭游戏…';
    info = gameMsg || (launching ? '正在通过 Steam 启动游戏，请稍候…' : '');
    showLaunch = launching;
    launchLabel = '启动中…';
  } else if (running && !ready) {
    head = '游戏已启动';
    info = gameMsg || 'Mod 接口还没就绪，稍等一下…';
  } else if (running && ready) {
    // Mod 刚就绪时旧的 lastStateError 可能还是启动前的 502，这里不要展示
    head = '正在读取游戏状态…';
    info = gameMsg || '';
  } else if (game) {
    head = '游戏未启动';
    info = gameMsg || '当前没有检测到运行中的游戏。可以启动游戏，或先安装 / 更新 Mod。';
    showLaunch = true;
  } else {
    head = '正在读取游戏状态…';
    info = gameMsg || lastStateError || '';
  }
  const actions = [];
  if (showLaunch) actions.push(optionBtn('game_launch', launchLabel, { disabled: gameBusy || modInstallBusy }));
  if (game && !running) {
    const installDis = (gameBusy || modInstallBusy || busy) ? 'disabled' : '';
    actions.push(`<button type="button" class="option option-btn" data-mod-install="1" ${installDis}>
      <span class="opt-body"><span class="opt-text"><span class="t">${installing ? '安装中…' : '安装 / 更新 Mod'}</span></span></span>
      <span class="d">›</span>
    </button>`);
  }
  const actionHtml = actions.length ? `<div class="col">${actions.join('')}</div>` : '';
  return `<div class="panel">
    <h3>${esc(head)}</h3>
    ${info ? `<p style="color:#c3cad6;margin:0 0 12px">${esc(info)}</p>` : ''}
    ${actionHtml}
  </div>`;
}

function openProfileModal() {
  if (!state || state.screen !== 'MAIN_MENU' || !hasAction(state, 'switch_profile')) return;
  profileModalOpen = true;
  lastProfileModalHtml = null;
  renderProfileModal();
}

function closeProfileModal() {
  profileModalOpen = false;
  lastProfileModalHtml = null;
  const el = document.getElementById('profileModal');
  if (el) {
    el.hidden = true;
    el.innerHTML = '';
  }
  syncOverlayStack();
}

function renderProfileModal() {
  const el = document.getElementById('profileModal');
  if (!el) return;
  if (!profileModalOpen || !state || state.screen !== 'MAIN_MENU' || !hasAction(state, 'switch_profile')) {
    if (profileModalOpen) profileModalOpen = false;
    if (!el.hidden) { el.hidden = true; }
    if (el.innerHTML) el.innerHTML = '';
    lastProfileModalHtml = null;
    syncOverlayStack();
    return;
  }
  const cur = Math.min(3, Math.max(1, Number(state.native_profile_id) || 1));
  const slots = [1, 2, 3].map((n) => {
    const isCur = n === cur;
    return `<div class="option profile-slot ${isCur ? 'current' : ''}" ${isCur ? '' : `data-profile-slot="${n}"`} ${isCur ? 'aria-current="true"' : `role="button" tabindex="0"`}>
      <div class="opt-body">
        <span class="opt-icon"><img src="${iconUrl(`icons/profile_icon_${n}.png`)}" alt="" /></span>
        <div class="opt-text">
          <div class="t">存档${n}${isCur ? '<span class="profile-cur-tag"> · 当前</span>' : ''}</div>
          <div class="d">${isCur ? '当前使用的存档' : `点击切换到存档${n}`}</div>
        </div>
      </div>
      <span class="d">${isCur ? '当前' : '›'}</span>
    </div>`;
  }).join('');
  const html = `<div class="profilemodal-panel game-dialog" role="dialog" aria-modal="true" aria-label="切换存档">
    <div class="profilemodal-head">
      <h3>切换存档</h3>
      <button class="ghost profilemodal-x" data-profile-close="1" aria-label="关闭">✕</button>
    </div>
    <div class="profilemodal-body"><div class="col">${slots}</div></div>
  </div>`;
  if (html !== lastProfileModalHtml) {
    lastProfileModalHtml = html;
    morphInnerHtml(el, html);
  }
  el.hidden = false;
  syncOverlayStack();
}

/* ---------------- 返回/确认键出现动画 ----------------
   对齐原版 NBackButton / NConfirmButton.OnEnable：0.35s Ease Out + Back 从屏幕外侧滑入。
   morphInnerHtml / patchCharSelect 会复用已有按钮节点，CSS 动画不会自动重播，所以按：
   - 新出现或从隐藏变可见的按钮（新节点 / 弹层打开）播放一次；
   - 整个界面切换时，对当前可见的复用按钮强制重播。 */
const gameButtonSeen = new WeakMap();
let lastGameButtonScreen = null;
function gameButtonReducedMotion() {
  return !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);
}
function playGameButtonEnter(el) {
  if (!el || gameButtonReducedMotion()) return;
  el.classList.remove('is-entering');
  void el.offsetWidth; // 重排一次，确保移除/重新添加类名会从头播放动画
  el.classList.add('is-entering');
}
function syncGameButtonEntrance(forceAll) {
  const list = document.querySelectorAll('.game-btn, .game-back, .game-confirm, .game-proceed');
  list.forEach((el) => {
    const visible = el.getClientRects().length > 0;
    const wasVisible = !!gameButtonSeen.get(el);
    if (!visible) {
      if (wasVisible) gameButtonSeen.set(el, false);
      return;
    }
    gameButtonSeen.set(el, true);
    if (!wasVisible || forceAll) playGameButtonEnter(el);
  });
}
document.addEventListener('animationend', (e) => {
  if (e.animationName === 'game-btn-in-left' || e.animationName === 'game-btn-in-right' || e.animationName === 'game-proceed-in') {
    if (e.target && e.target.classList) e.target.classList.remove('is-entering');
  }
});

function render() {
  if (!bootReady) return;
  reconcileEndTurnState();
  preloadCharacterTransition();
  renderHud();
  renderProfileModal();
  renderGameBar();
  renderPauseMenu();
  renderBlitzMap();
  renderRelicBar();
  renderSheet();      // 弹层开着时跟着数据刷新（牌组/地图都会动）
  renderPotionModal(); // 药水弹窗跟着状态刷新（药水用掉后自动关）
  renderRelicModal();  // 遗物详情弹窗跟着状态刷新（遗物不存在时自动关）
  renderUpgradeModal(); // 升级预览跟着状态刷新（选择完成后自动关）
  // 弹层/暂停菜单里的按钮可能走早退分支，先同步一次它们的出现动画
  syncGameButtonEntrance(false);
  // 统一弹层栈：所有弹层渲染完后按当前可见状态刷新层级、共享遮罩和顶层可交互状态
  syncOverlayStack();
  if (!state) {
    // 首次请求结束前不画读取中面板；刷新时沿用缓存内容，避免闪出别的文本
    if (bootStatePending) return;
    const emptyHtml = renderOffline();
    if (emptyHtml !== lastHtml) {
      lastHtml = emptyHtml;
      hideHoverTip();
      morphInnerHtml(app, emptyHtml);
      try { sessionStorage.removeItem(APP_CACHE_KEY); } catch (e) { /* 忽略 */ }
    }
    return;
  }
  harvestRarity();
  reconcilePendingPlays();
  if (state.screen !== lastScreen) {
    pendingCard = null;
    if (lastScreen === 'SHOP' && state.screen !== 'SHOP') shopShowUpgraded = false;
    lastScreen = state.screen;
  }
  // 暂停菜单打开期间，底层继续显示打开前的最后一个正常界面（游戏里暂停遮罩下面就是暂停的游戏画面）。
  const pauseActive = pauseMenuActive();
  if (!pauseActive && state.screen !== 'PAUSE_MENU') pauseUnderlayState = state;
  // 选中的牌在卡牌区刷新/手牌重排/牌面数据变化后立即失效，避免高亮落到新牌上
  const handSelectingNow = !!(state.screen === 'COMBAT' && state.combat && state.combat.hand_selection);
  if (handSelectingNow) pendingCard = null;
  if (pendingCard) {
    const hand = (state.combat && state.combat.hand) || [];
    const cur = (pendingCard.combat_card_id != null
      ? hand.find((c) => c.combat_card_id != null && samePendingCard(c, pendingCard))
      : null)
      || hand.find((c) => Number(c.index) === Number(pendingCard.index) && samePendingCard(c, pendingCard));
    if (state.screen !== 'COMBAT' || !cur || !cur.playable || isCardPendingPlay(cur)) {
      pendingCard = null;
    } else {
      pendingCard = cur;
    }
  }
  if (pauseActive && !pauseUnderlayState) return; // 刷新时暂停中且无底层状态：保留 sessionStorage 里的上一屏
  const uiState = (pauseActive && pauseUnderlayState) ? pauseUnderlayState : state;
  syncCharSelectBg(); // 原画模式下选角界面挂上角色 Spine 背景（其它模式/界面自动隐藏）
  // 选角界面：仅原画模式 + 宽屏时 style.css 会切到游戏原版全屏舞台布局；图标模式保持普通居中面板
  document.body.classList.toggle('charsel-screen', uiState.screen === 'CHARACTER_SELECT' && originalArtEnabled());
  const fn = RENDERERS[uiState.screen] || renderFallback;
  const html = fn(uiState);
  const buttonScreenChanged = uiState.screen !== lastGameButtonScreen;
  if (buttonScreenChanged) lastGameButtonScreen = uiState.screen;
  if (html === lastHtml) {
    if (buttonScreenChanged) syncGameButtonEntrance(true);
    return;   // DOM 没变化就别重写，保住悬停/选中态和过渡动画
  }
  // 角色选择页切换角色/进阶时只局部更新动态内容，避免整页重建导致头像/按钮图片闪一下
  if (uiState.screen === 'CHARACTER_SELECT' && patchCharSelect(html)) {
    lastHtml = html;
    if (buttonScreenChanged) syncGameButtonEntrance(true);
    try { sessionStorage.setItem(APP_CACHE_KEY, html); } catch (e) { /* 忽略 */ }
    return;
  }
  // 整块 app 也改为增量合并：相同节点原地更新、<img> 不重建，避免状态刷新时图标重新解码闪烁。
  // 地图连线 SVG 是 afterRender 动态插入的，先移除再合并，避免和模板里的节点错位。
  app.querySelectorAll('.map-edges').forEach((n) => n.remove());
  lastHtml = html;
  hideHoverTip();
  morphInnerHtml(app, html);
  try { sessionStorage.setItem(APP_CACHE_KEY, html); } catch (e) { /* 忽略 */ }
  // 刷新后光标可能还停在原位置，先压住新元素的 :hover 高亮，等鼠标真正移动再恢复
  app.classList.add('hover-reset');
  afterRender();
  syncGameButtonEntrance(buttonScreenChanged);
}

function patchCharSelect(html) {
  const curPanel = app.querySelector('.panel');
  if (!curPanel || !app.querySelector('.char-select-title')) return false;
  const tpl = document.createElement('template');
  tpl.innerHTML = html;
  const nextPanel = tpl.content.querySelector('.panel');
  if (!nextPanel || !nextPanel.querySelector('.char-select-title')) return false;

  // 除角色标题、基础信息、头像状态和进阶面板外，其余结构必须完全一致
  const a = curPanel.cloneNode(true), b = nextPanel.cloneNode(true);
  ['.char-select-title', '.char-info', '.char-grid', '.asc-panel'].forEach((sel) => {
    a.querySelector(sel)?.remove();
    b.querySelector(sel)?.remove();
  });
  if (a.innerHTML.replace(/\s+/g, ' ') !== b.innerHTML.replace(/\s+/g, ' ')) return false;

  const curGrid = curPanel.querySelector('.char-grid'), nextGrid = nextPanel.querySelector('.char-grid');
  const curOpts = curGrid ? [...curGrid.querySelectorAll('.char-option')] : [];
  const nextOpts = nextGrid ? [...nextGrid.querySelectorAll('.char-option')] : [];
  if (curOpts.length !== nextOpts.length) return false;
  for (let i = 0; i < curOpts.length; i++) {
    const oldImg = curOpts[i].querySelector('.char-portrait');
    const newImg = nextOpts[i].querySelector('.char-portrait');
    if (!!oldImg !== !!newImg) return false;
    if (oldImg && (oldImg.getAttribute('src') !== newImg.getAttribute('src') || oldImg.getAttribute('alt') !== newImg.getAttribute('alt'))) {
      return false;
    }
  }

  // 头像 DOM 不重建，只改选中/锁定样式和点击动作
  curOpts.forEach((el, i) => {
    const n = nextOpts[i];
    el.className = n.className;
    const act = n.getAttribute('data-act');
    if (act != null) el.setAttribute('data-act', act); else el.removeAttribute('data-act');
    const label = n.getAttribute('aria-label');
    if (label != null) el.setAttribute('aria-label', label);
  });

  const curTitle = curPanel.querySelector('.char-select-title'), nextTitle = nextPanel.querySelector('.char-select-title');
  if (curTitle && nextTitle && curTitle.innerHTML !== nextTitle.innerHTML) curTitle.innerHTML = nextTitle.innerHTML;
  const curInfo = curPanel.querySelector('.char-info'), nextInfo = nextPanel.querySelector('.char-info');
  if (curInfo && nextInfo) {
    if (curInfo.innerHTML !== nextInfo.innerHTML) curInfo.innerHTML = nextInfo.innerHTML;
  } else if (!!curInfo !== !!nextInfo) {
    return false;
  }

  const curAsc = curPanel.querySelector('.asc-panel'), nextAsc = nextPanel.querySelector('.asc-panel');
  if (!!curAsc !== !!nextAsc) return false;
  if (curAsc && nextAsc) {
    const curIcon = curAsc.querySelector('.asc-icon'), nextIcon = nextAsc.querySelector('.asc-icon');
    if (curIcon && nextIcon) {
      if (curIcon.getAttribute('src') !== nextIcon.getAttribute('src')) curIcon.setAttribute('src', nextIcon.getAttribute('src'));
      curIcon.className = nextIcon.className;
    }
    const curLevel = curAsc.querySelector('.asc-level'), nextLevel = nextAsc.querySelector('.asc-level');
    if (curLevel && nextLevel) curLevel.textContent = nextLevel.textContent;
    const curAscInfo = curAsc.querySelector('.asc-info'), nextAscInfo = nextAsc.querySelector('.asc-info');
    if (curAscInfo && nextAscInfo) curAscInfo.innerHTML = nextAscInfo.innerHTML;

    const curArrows = curAsc.querySelectorAll('.asc-arrow'), nextArrows = nextAsc.querySelectorAll('.asc-arrow');
    if (curArrows.length !== nextArrows.length) return false;
    curArrows.forEach((btn, i) => {
      const nb = nextArrows[i];
      btn.className = nb.className;
      btn.disabled = nb.disabled;
      const act = nb.getAttribute('data-act');
      if (act != null) btn.setAttribute('data-act', act); else btn.removeAttribute('data-act');
      const label = nb.getAttribute('aria-label');
      if (label != null) btn.setAttribute('aria-label', label);
    });
  }
  return true;
}

function sameStatsShape(a, b) {
  return a.children.length === b.children.length && a.querySelectorAll('img').length === b.querySelectorAll('img').length;
}

/* 战斗手牌是否还是原来那张牌：优先用战斗内稳定 ID，没有时退回索引 + 完整牌面指纹。 */
function samePendingCard(a, b) {
  if (!a || !b) return false;
  if (a.combat_card_id != null || b.combat_card_id != null) {
    if (a.combat_card_id == null || b.combat_card_id == null) return false;
    if (Number(a.combat_card_id) !== Number(b.combat_card_id)) return false;
    return handCardKey(a) === handCardKey(b);
  }
  if (Number(a.index) !== Number(b.index)) return false;
  return handCardKey(a) === handCardKey(b);
}

function syncCombatStats(oldEl, fresh) {
  ['.hpall', '.blk', '.ev'].forEach((sel) => {
    const a = oldEl.querySelector(sel), b = fresh.querySelector(sel);
    if (a && b && a.textContent !== b.textContent) a.textContent = b.textContent;
  });
  const ob = oldEl.querySelectorAll('b'), nb = fresh.querySelectorAll('b');
  if (ob.length === nb.length) ob.forEach((el, i) => { if (el.textContent !== nb[i].textContent) el.textContent = nb[i].textContent; });
  // 箭矢可取回/已射出、旋律切换时图片数量不变，必须按实际标记更新，不能只同步数字
  const oa = oldEl.querySelector('.arrows'), na = fresh.querySelector('.arrows');
  if (oa && na) {
    if (oa.outerHTML !== na.outerHTML) oa.replaceWith(na);
  } else if (oa) {
    oa.remove();
  } else if (na) {
    oldEl.appendChild(na);
  }
}

/* 选中目标牌只是本地状态：就地改 class/属性，不重绘整个战斗区。
   重绘会让生命值等 DOM 被整体替换，在手机上表现为一闪。 */
function applyPendingCard() {
  if (!state || state.screen !== 'COMBAT') return;
  app.querySelectorAll('[data-card]').forEach((el) => {
    el.classList.toggle('selected', !!pendingCard && Number(el.getAttribute('data-card')) === pendingCard.index);
  });
  app.querySelectorAll('.enemy[data-eindex]').forEach((el) => {
    const idx = Number(el.getAttribute('data-eindex'));
    const on = !!pendingCard && (pendingCard.valid_target_indices || []).indexOf(idx) >= 0;
    el.classList.toggle('targetable', on);
    if (on) {
      const payload = { action: 'play_card', card_index: pendingCard.index, target_index: idx };
      if (pendingCard.combat_card_id != null) payload.card_cid = pendingCard.combat_card_id;
      el.setAttribute('data-act', JSON.stringify(payload));
    } else {
      el.removeAttribute('data-act');
    }
    const slot = el.querySelector('.enemy-preview-slot');
    if (slot) {
      const html = on ? enemyPreviewHtml(idx) : '';
      slot.hidden = !html;
      slot.innerHTML = html;
    }
  });
  // 记住就地改完后的样子，下一次状态刷新就不会因为 HTML 对不上而整块重绘
  lastHtml = renderCombat();
}

const RENDERERS = {
  MAIN_MENU: renderMainMenu,
  SINGLEPLAYER_MENU: renderSingleplayerMenu,
  CHARACTER_SELECT: renderCharacterSelect,
  MAP: renderMap,
  COMBAT: renderCombat,
  REWARD: renderReward,
  EVENT: renderEvent,
  REST: renderRest,
  CHEST: renderChest,
  RELIC_SELECTION: renderRelicSelection,
  BUNDLE_SELECTION: renderBundleSelection,
  CRYSTAL_SPHERE: renderCrystalSphere,
  TIMELINE: renderTimeline,
  UNLOCK: renderUnlock,
  CAPSTONE_SELECTION: renderCapstoneSelection,
  SHOP: renderShop,
  SELECTION: renderSelection,
  CARD_SELECTION: renderSelection,
  CARDS_VIEW: renderCardsView,
  CARD_PILE: renderCardsView,
  MODAL: renderModal,
  GAME_OVER: renderGameOver,
};

/* ---------------- 通用小部件 ---------------- */

function gameAssetUrl(key) {
  return 'api/resources/asset?key=' + encodeURIComponent(key);
}

/* 屏幕横幅：对应原版 NCommonBanner（reward_banner.png 327×81，文字居中带描边）。 */
const GAME_BANNER_URL = gameAssetUrl('images/ui/reward_screen/reward_banner');
const gameBannerStates = new WeakMap();
function gameBannerHtml(text, opts) {
  const o = opts || {};
  const content = o.html ? String(text == null ? '' : text) : esc(String(text == null ? '' : text));
  const tip = o.tipKeywords ? ` data-tip-keywords="${esc(o.tipKeywords)}"` : '';
  // 非原画模式（图标）不使用原版横幅贴图，直接用普通标题；原画模式保留 NCommonBanner 横幅。
  if (!originalArtEnabled()) {
    const plainCls = ['plain-game-banner', o.className || ''].filter(Boolean).join(' ');
    return `<h3 class="${esc(plainCls)}" role="heading" aria-level="${o.level || 3}" data-plain-banner="1"${tip}>${content}</h3>`;
  }
  const cls = ['game-banner', o.className || ''].filter(Boolean).join(' ');
  return `<div class="${cls}" role="heading" aria-level="${o.level || 3}" data-game-banner="1">
    <div class="game-banner-inner">
      <img class="game-banner-bg" src="${GAME_BANNER_URL}" alt="" draggable="false" decoding="async" />
      <span class="game-banner-text" data-banner-text="1"${tip}>${content}</span>
    </div>
  </div>`;
}
function gameBannerAnimateIn(el) {
  if (!el) return;
  const inner = el.querySelector('.game-banner-inner');
  uiPlayAnim(el, 'game-banner-fade', [{ opacity: 0 }, { opacity: 1 }], {
    duration: 400, easing: 'cubic-bezier(0.16, 1, 0.3, 1)', fill: 'both',
  });
  if (inner) {
    uiPlayAnim(inner, 'game-banner-slide', [{ transform: 'translateY(25px)' }, { transform: 'translateY(0px)' }], {
      duration: 400, easing: 'cubic-bezier(0.34, 1.56, 0.64, 1)', fill: 'both',
    });
  }
}
function gameBannerAnimateOut(el) {
  if (!el) return null;
  const from = getComputedStyle(el).opacity;
  return uiPlayAnim(el, 'game-banner-fade', [{ opacity: from }, { opacity: 0 }], {
    duration: 400, easing: 'cubic-bezier(0.16, 1, 0.3, 1)', fill: 'both',
  });
}
function gameBannerChangeText(el) {
  const textEl = el && el.querySelector('[data-banner-text]');
  if (!textEl) return;
  uiPlayAnim(textEl, 'game-banner-text', [{ opacity: 0 }, { opacity: 1 }], {
    duration: 250, easing: 'linear',
  });
}
function syncGameBanners(root) {
  const scope = root && root.querySelectorAll ? root : document;
  const screen = state && state.screen ? String(state.screen) : '';
  const list = [];
  if (scope.matches && scope.matches('.game-banner')) list.push(scope);
  scope.querySelectorAll('.game-banner').forEach((el) => list.push(el));
  list.forEach((el) => {
    const textEl = el.querySelector('[data-banner-text]');
    const text = textEl ? textEl.innerHTML : '';
    const prev = gameBannerStates.get(el);
    // 换屏后即使模板复用同一个横幅节点且文案相同，也按 NCommonBanner.AnimateIn 重新入场
    if (!prev || prev.screen !== screen) {
      gameBannerStates.set(el, { text, screen });
      gameBannerAnimateIn(el);
    } else if (prev.text !== text) {
      prev.text = text;
      gameBannerChangeText(el);
    }
  });
}

/* 通用复选框：对应原版 NTickbox（checkbox_ticked / checkbox_unticked）。 */
const GAME_TICKBOX_TICKED_URL = gameAssetUrl('images/packed/common_ui/checkbox_ticked');
const GAME_TICKBOX_UNTICKED_URL = gameAssetUrl('images/packed/common_ui/checkbox_unticked');
function gameTickboxHtml(opts) {
  const o = opts || {};
  const checked = !!o.checked;
  const attrs = o.attrs || '';
  const cls = ['game-tickbox', o.className || ''].filter(Boolean).join(' ');
  const label = o.label ? ` aria-label="${esc(o.label)}"` : '';
  return `<button type="button" class="${cls}" role="switch" aria-checked="${checked}"${label}${attrs}>
    <span class="game-tickbox-visuals">
      <img class="game-tickbox-on" src="${GAME_TICKBOX_TICKED_URL}" alt="" draggable="false" decoding="async"${checked ? '' : ' hidden'} />
      <img class="game-tickbox-off" src="${GAME_TICKBOX_UNTICKED_URL}" alt="" draggable="false" decoding="async"${checked ? ' hidden' : ''} />
    </span>
  </button>`;
}

/* 通用搜索框：对应原版 NSearchBar（输入框 + 原版 back_button_x 清空键）。 */
const GAME_SEARCH_CLEAR_URL = gameAssetUrl('images/compressed_ui/back_button_x');
function gameSearchBarHtml(opts) {
  const o = opts || {};
  const attrs = o.attrs || '';
  const cls = ['game-search', o.className || ''].filter(Boolean).join(' ');
  return `<div class="${cls}">
    <input class="game-search-input" type="text" inputmode="search" enterkeyhint="search" autocomplete="off" spellcheck="false"
      placeholder="${esc(o.placeholder || '搜索')}" value="${esc(o.value || '')}"${attrs} />
    <button type="button" class="game-search-clear" data-comp-clear="1" aria-label="清空搜索"><img src="${GAME_SEARCH_CLEAR_URL}" alt="" draggable="false" /></button>
  </div>`;
}
function gameSearchNormalize(text) {
  return String(text == null ? '' : text)
    .replace(/[\t\r\n]/g, ' ')
    .trim()
    .replace(/\s{2,}/g, ' ')
    .toLowerCase();
}

/* 通用金色箭头按钮：对应原版 NGoldArrowButton（悬停/按压/失焦动画由 CSS 过渡驱动）。 */
function gameArrowButtonHtml(dir, opts) {
  const o = opts || {};
  const cls = ['game-arrow-btn', 'asc-arrow', o.hidden ? 'invisible' : '', o.className || ''].filter(Boolean).join(' ');
  const attrs = o.attrs || '';
  const dis = o.disabled ? ' disabled' : '';
  const label = o.label || (dir === 'left' ? '上一个' : '下一个');
  const src = o.iconSrc || iconUrl(`icons/ascension_${dir}.png`);
  return `<button type="button" class="${cls}"${attrs}${dis} aria-label="${esc(label)}"><img class="game-arrow-icon" src="${src}" alt="" draggable="false" /></button>`;
}

/* 通用卡牌布局容器：对应原版 NCardPreviewContainer 的居中横排 + 固定间距布局。 */
function cardPreviewContainerHtml(contentHtml, opts) {
  const o = opts || {};
  const cls = ['card-layout', 'card-layout-row', o.className || ''].filter(Boolean).join(' ');
  const style = o.style ? ` style="${o.style}"` : '';
  return `<div class="${cls}"${style}>${contentHtml}</div>`;
}
function layoutCardPreviewContainers(root) {
  const scope = root && root.querySelectorAll ? root : document;
  if (!scope.querySelectorAll) return;
  scope.querySelectorAll('.card-layout-row').forEach((el) => {
    if (getComputedStyle(el).display === 'grid') {
      el.style.removeProperty('--card-gap');
      return;
    }
    const items = Array.from(el.children).filter((c) => c.classList && (c.classList.contains('card') || c.classList.contains('hand-card')));
    if (items.length < 2) {
      el.style.removeProperty('--card-gap');
      return;
    }
    const widths = items.map((c) => c.getBoundingClientRect().width);
    if (widths.some((w) => !w)) return;
    const cs = getComputedStyle(el);
    const inner = el.clientWidth - parseFloat(cs.paddingLeft || '0') - parseFloat(cs.paddingRight || '0');
    const total = widths.reduce((a, b) => a + b, 0);
    const n = items.length;
    const gapMax = 34;
    let gap = gapMax;
    if (total + gapMax * (n - 1) > inner) {
      gap = Math.max(10, Math.floor((inner - total) / Math.max(1, n - 1)));
    }
    el.style.setProperty('--card-gap', gap + 'px');
  });
}

function actionBtn(action, label, opts) {
  const o = opts || {};
  const dis = busy || o.disabled ? 'disabled' : '';
  const cls = ['', o.primary ? 'primary' : '', o.ghost ? 'ghost' : '', o.danger ? 'danger' : '', o.cls || ''].join(' ');
  return `<button class="${cls}" data-act='${esc(JSON.stringify(o.payload || { action }))}' ${dis}${o.tip || ''}>${esc(label)}</button>`;
}

/* 房间里的跳过/前进/继续等按钮：外观和列表里的 .option 保持一致 */
function optionBtn(action, label, opts) {
  const o = opts || {};
  const dis = busy || o.disabled ? 'disabled' : '';
  const payload = o.payload || { action };
  return `<button type="button" class="option option-btn" data-act='${esc(JSON.stringify(payload))}' ${dis}>
    <span class="opt-body"><span class="opt-text"><span class="t">${esc(label)}</span></span></span>
    <span class="d">›</span>
  </button>`;
}

function has(a) { return hasAction(state, a); }

/* 通用游戏风格按钮：对应游戏 NBackButton（红色返回横幅）、NConfirmButton（蓝色确认横幅）与
   NProceedButton（右下角前进/跳过/继续箭头）；三者共用 .game-btn 基类（出现检测、按压、拖出移回）。
   opts:
     act         动作名或完整 data-act 负载对象（普通按钮）
     pauseAction 暂停菜单的 data-pause-action 值
     attrs       额外原生属性（如 data-upgrade-cancel="1"）
     label       无障碍名称 / 悬浮提示 / 前进键可见文字
     disabled    禁用
     className   追加类名（如 pause-back 定位类）
     pulse       仅前进键：是否开启描边呼吸（默认 true，商人房间 false） */
function plainGameButtonHtml(kind, opts) {
  const o = opts || {};
  const label = o.label || (kind === 'confirm' ? '确认' : '返回');
  const cls = ['plain-game-btn', kind === 'confirm' ? 'primary' : '', o.className || ''].filter(Boolean).join(' ');
  let attrs = '';
  if (o.act) {
    const payload = typeof o.act === 'string' ? { action: o.act } : o.act;
    attrs += ` data-act='${esc(JSON.stringify(payload))}'`;
  }
  if (o.attrs) attrs += ` ${o.attrs}`;
  return `<button type="button" class="${esc(cls)}"${attrs}${o.disabled ? ' disabled' : ''}>${esc(label)}</button>`;
}
function gameBackButtonHtml(opts) {
  const o = opts || {};
  // 非原画模式（图标）不使用原版返回箭头贴图，改成普通文字按钮；暂停菜单保留原版样式。
  if (!originalArtEnabled() && !o.pauseAction) return plainGameButtonHtml('back', o);
  const cls = `game-btn game-back${o.className ? ` ${o.className}` : ''}`;
  let attrs = '';
  if (o.pauseAction) attrs += ` data-pause-action="${esc(o.pauseAction)}"`;
  if (o.act) {
    const payload = typeof o.act === 'string' ? { action: o.act } : o.act;
    attrs += ` data-act='${esc(JSON.stringify(payload))}'`;
  }
  if (o.attrs) attrs += ` ${o.attrs}`;
  const label = o.label || '返回';
  return `<button type="button" class="${esc(cls)}"${attrs}${o.disabled ? ' disabled' : ''} aria-label="${esc(label)}" title="${esc(label)}"><span class="game-btn-shadow" aria-hidden="true"></span><span class="game-back-arrow" aria-hidden="true"></span></button>`;
}
function gameConfirmButtonHtml(opts) {
  const o = opts || {};
  // 非原画模式（图标）不使用原版确认箭头贴图，改成普通主按钮。
  if (!originalArtEnabled()) return plainGameButtonHtml('confirm', o);
  const cls = `game-btn game-confirm${o.className ? ` ${o.className}` : ''}`;
  let attrs = '';
  if (o.act) {
    const payload = typeof o.act === 'string' ? { action: o.act } : o.act;
    attrs += ` data-act='${esc(JSON.stringify(payload))}'`;
  }
  if (o.attrs) attrs += ` ${o.attrs}`;
  const label = o.label || '确认';
  return `<button type="button" class="${esc(cls)}"${attrs}${o.disabled ? ' disabled' : ''} aria-label="${esc(label)}" title="${esc(label)}"><span class="game-btn-shadow" aria-hidden="true"></span><span class="game-confirm-tick" aria-hidden="true"></span></button>`;
}
function gameProceedButtonHtml(opts) {
  const o = opts || {};
  // 非原画模式（图标）不使用原版前进箭头贴图，改成普通选项（单独一个面板，和其他“跳过/前进”选项一致）。
  if (!originalArtEnabled()) {
    const payload = typeof o.act === 'string' ? { action: o.act } : (o.act || { action: 'proceed' });
    const action = payload.action || 'proceed';
    return `<div class="panel proceed-option-panel" data-proceed-option="1"><div class="col">${optionBtn(action, o.label || '继续', { payload, disabled: o.disabled })}</div></div>`;
  }
  const cls = `game-btn game-proceed${o.pulse === false ? '' : ' is-pulsing'}${o.className ? ` ${o.className}` : ''}`;
  let attrs = '';
  if (o.act) {
    const payload = typeof o.act === 'string' ? { action: o.act } : o.act;
    attrs += ` data-act='${esc(JSON.stringify(payload))}'`;
  }
  if (o.attrs) attrs += ` ${o.attrs}`;
  const label = o.label || '继续';
  return `<button type="button" class="${esc(cls)}"${attrs}${o.disabled ? ' disabled' : ''} aria-label="${esc(label)}"><span class="game-btn-shadow" aria-hidden="true"></span><span class="game-proceed-label" aria-hidden="true">${esc(label)}</span></button>`;
}

/* ---------------- 卡牌描述着色还原 ----------------
   Mod 接口返回的 resolved_rules_text 是纯文本，游戏原本的 [gold] 关键词、
   [purple] 异常追加文本和动态数值红绿都被 NormalizeCardRulesText 剥掉了。
   这里按游戏规则尽量补回来：
   - 关键词：取本地化 cards.json 原文里的着色片段；
   - 自动追加的卡牌关键词（消耗/保留等）：按 card_keywords.json 补金色；
   - 异常追加文本（污染等）：游戏里在 CardModel.GetDescriptionForPile 中包 [purple]；
   - 动态数值：高于附魔/基础值绿色、低于红色（本轮升级预览同理）。 */
const CARD_KEYWORD_BEFORE = ['ETHEREAL', 'SLY', 'RETAIN', 'INNATE', 'UNPLAYABLE'];
const CARD_KEYWORD_AFTER = ['EXHAUST', 'ETERNAL'];

function escRe(s) {
  return String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function cardLocaleId(card) {
  return String((card && (card.card_id || card.id)) || '').toUpperCase();
}

function cardRawDescription(card) {
  const id = cardLocaleId(card);
  const v = id ? CARD_LOCALE[id + '.description'] : '';
  return typeof v === 'string' ? v : '';
}

function cardKeywordTitle(id) {
  const v = KEYWORD_LOCALE[id + '.title'];
  return typeof v === 'string' ? v : '';
}

function resolveCardTerm(text, upgraded) {
  const s = String(text || '');
  if (!s) return '';
  const out = relicResolveTemplate(s, { IfUpgraded: !!upgraded }, 0);
  if (/[{}\[\]]/.test(out)) return '';
  return out.replace(/\s+/g, ' ').trim();
}

function cardColorTerms(card) {
  const terms = new Map();
  const raw = cardRawDescription(card);
  if (!raw) return terms;
  for (const m of raw.matchAll(/\[(gold|blue|purple|red|green|orange)\]([\s\S]*?)\[\/\1\]/g)) {
    const term = resolveCardTerm(m[2], !!(card && card.upgraded));
    if (term && !terms.has(term)) terms.set(term, m[1]);
  }
  return terms;
}

function addKeywordRanges(text, ranges) {
  const before = CARD_KEYWORD_BEFORE.map(cardKeywordTitle).filter(Boolean);
  const after = CARD_KEYWORD_AFTER.map(cardKeywordTitle).filter(Boolean);
  let pos = 0;
  while (pos < text.length && before.length) {
    const title = before.find((t) => text.startsWith(t + '。', pos));
    if (!title) break;
    ranges.push({ start: pos, end: pos + title.length, tag: 'gold', prio: 2 });
    pos += title.length + 1;
    while (text[pos] === ' ') pos += 1;
  }
  let end = text.length;
  while (end > 0 && after.length) {
    if (text[end - 1] !== '。') break;
    const title = after.find((t) => text.slice(end - 1 - t.length, end - 1) === t);
    if (!title) break;
    const start = end - 1 - title.length;
    if (start > 0 && !/\s/.test(text[start - 1])) break;
    ranges.push({ start, end: start + title.length, tag: 'gold', prio: 2 });
    end = start;
    while (end > 0 && /\s/.test(text[end - 1])) end -= 1;
  }
}

function addAfflictionRanges(text, ranges) {
  // afflictions.json 里的 extraCardText：魂缚 / 昏眩 / 受到X点伤害 / 获得X层污染。
  const patterns = [/获得\d+层污染。/g, /昏眩。/g, /受到\d+点伤害。/g, /魂缚/g];
  for (const re of patterns) {
    re.lastIndex = 0;
    let m;
    while ((m = re.exec(text))) {
      const start = m.index;
      const end = start + m[0].length;
      const beforeOk = start === 0 || /\s/.test(text[start - 1]);
      const afterOk = end === text.length || /\s/.test(text[end]);
      if (beforeOk && afterOk) ranges.push({ start, end, tag: 'purple', prio: 3 });
    }
  }
}

function dynamicValueColor(dv, inverse) {
  if (!dv) return '';
  const cur = Number(dv.current_value != null ? dv.current_value : dv.base_value);
  const ench = Number(dv.enchanted_value != null ? dv.enchanted_value : (dv.base_value != null ? dv.base_value : cur));
  if (!Number.isFinite(cur)) return '';
  let higher = null;
  if (dv.was_just_upgraded) higher = true;
  else if (Number.isFinite(ench) && cur > ench) higher = true;
  else if (Number.isFinite(ench) && cur < ench) higher = false;
  if (higher == null) return '';
  if (inverse) higher = !higher;
  return higher ? 'green' : 'red';
}

function addDynamicValueRanges(card, text, ranges) {
  const vals = Array.isArray(card && card.dynamic_values) ? card.dynamic_values : [];
  const tpl = String((card && card.rules_text) || '');
  if (!vals.length || !tpl) return;
  const byName = new Map(vals.map((v) => [String(v.name || ''), v]));
  const nums = [];
  const numRe = /-?\d+/g;
  let m;
  while ((m = numRe.exec(text))) nums.push({ start: m.index, end: m.index + m[0].length, value: m[0] });
  if (!nums.length) return;
  // 按模板占位符出现顺序，把数值对到 resolved 文本中的数字；条件分支里未出现的占位符会自然匹配不到。
  const phRe = /\{([A-Za-z][A-Za-z0-9_]*)(?::(diff\(\)|inverseDiff\(\)))?\}/g;
  let cursor = 0;
  while ((m = phRe.exec(tpl))) {
    const name = m[1];
    const fmt = m[2] || '';
    if (fmt !== 'diff()' && fmt !== 'inverseDiff()') continue;
    const dv = byName.get(name);
    if (!dv) continue;
    const cur = Number(dv.current_value != null ? dv.current_value : dv.base_value);
    if (!Number.isFinite(cur)) continue;
    const shown = String(Math.trunc(cur));
    let k = cursor;
    while (k < nums.length && nums[k].value !== shown) k += 1;
    if (k >= nums.length) continue;
    const tag = dynamicValueColor(dv, fmt === 'inverseDiff()');
    if (tag) ranges.push({ start: nums[k].start, end: nums[k].end, tag, prio: 2 });
    cursor = k + 1;
  }
}

function applyCardTextRanges(text, ranges) {
  if (!ranges.length) return text;
  const tags = new Array(text.length).fill('');
  const prios = new Array(text.length).fill(0);
  for (const r of ranges) {
    const s = Math.max(0, r.start);
    const e = Math.min(text.length, r.end);
    for (let i = s; i < e; i += 1) {
      if (r.prio >= prios[i]) { tags[i] = r.tag; prios[i] = r.prio; }
    }
  }
  let out = '';
  let i = 0;
  while (i < text.length) {
    const tag = tags[i];
    let j = i + 1;
    while (j < text.length && tags[j] === tag) j += 1;
    const seg = text.slice(i, j);
    out += tag ? `[${tag}]${seg}[/${tag}]` : seg;
    i = j;
  }
  return out;
}

function cardStyledText(card) {
  const text = String((card && (card.resolved_rules_text || card.rules_text)) || '');
  if (!text) return '';
  const ranges = [];
  const terms = cardColorTerms(card);
  if (terms.size) {
    const list = [...terms.keys()].sort((a, b) => b.length - a.length);
    const re = new RegExp(list.map(escRe).join('|'), 'g');
    let m;
    while ((m = re.exec(text))) {
      const tag = terms.get(m[0]) || 'gold';
      ranges.push({ start: m.index, end: m.index + m[0].length, tag, prio: 1 });
      if (!m[0].length) re.lastIndex += 1;
    }
  }
  addKeywordRanges(text, ranges);
  addAfflictionRanges(text, ranges);
  addDynamicValueRanges(card, text, ranges);
  return applyCardTextRanges(text, ranges);
}

/* 精简卡牌描述：状态名 → 能力图标文件（icons/power/<kind>.png）。
   「重放」等没有对应能力图标的写法保留原文。 */
const CARD_STATUS_KIND = {
  易伤: 'vulnerable_power', 虚弱: 'weak_power', 中毒: 'poison_power', 灾厄: 'doom_power',
  无实体: 'intangible_power', 覆甲: 'plating_power', 脆弱: 'frail_power',
  污染: 'tainted_power',
};
/* 「获得/失去N点XX」的增益/减益：同样取各自的能力图标（失去力量/集中没有通用下降图标，复用原图标） */
const CARD_BUFF_KIND = {
  力量: 'strength_power', 敏捷: 'dexterity_power', 集中: 'focus_power',
  瞄准: 'aim_power', 拉伸: 'stretch_power', 活力: 'vigor_power', 荆棘: 'thorns_power',
};
/* 「生成N个XX充能球」→ icons/orbs/<orb>_orb.png */
const CARD_ORB_KIND = {
  闪电: 'orb_lightning', 冰霜: 'orb_frost', 黑暗: 'orb_dark', 玻璃: 'orb_glass', 等离子: 'orb_plasma',
};

/* 「造成N点伤害M次」的次数写法 → 阿拉伯数字；游戏多段伤害的“两次/一次”统一显示为 ×2/×1 */
const CARD_CN_NUM = { 一: '1', 两: '2', 二: '2', 三: '3', 四: '4', 五: '5', 六: '6', 七: '7', 八: '8', 九: '9', 十: '10' };
function cardHitCountNum(raw) {
  return CARD_CN_NUM[raw] || raw;
}

/* 精简卡牌描述（仅 cardCompactOn 开启时由 cardDescHtml 调用）：
   把样式串里的「造成N点伤害M次」「造成/获得 N点伤害/格挡」「给予/获得 N层XX」换成私有区标记 + 数字，保留数字原本的红/绿染色；
   「受到/失去 N点伤害」这类自伤/反伤保留原文。rich() 之后由 cardDescHtml 落成图标 + 数值。 */
function cardCompactIconify(styled) {
  const s = String(styled || '');
  const statusWords = Object.keys(CARD_STATUS_KIND).join('|');
  const buffWords = Object.keys(CARD_BUFF_KIND).join('|');
  const orbWords = Object.keys(CARD_ORB_KIND).join('|');
  const hitWords = '\\d+|X|[一二两三四五六七八九十]+';
  const re = new RegExp(
    `造成(\\d+|X)点伤害(${hitWords})次`
    + `|(?:造成|获得)(\\d+)点格挡(${hitWords})次`
    + `|(?:获得|失去)(\\d+)点(${buffWords})(${hitWords})次`
    + `|给予(?:所有敌人|敌人|该敌人|自身|另一名玩家)?(\\d+)层(${statusWords})(?:和(${statusWords}))?(${hitWords})次`
    + `|(?:造成|获得)?\\d+点(?:伤害|格挡)`
    + `|(?:给予|获得)\\d+层(?:${statusWords})(?:和(?:${statusWords}))?`
    + `|(?:失去|回复)\\d+点生命`
    + `|(?:获得|失去)\\d+点(?:${buffWords})`
    + `|生成\\d+个(?:${orbWords})充能球`
    + `|抽\\d+张牌`,
    'g');
  if (!s) return s;
  const chars = [];
  const tagAt = [];
  let tag = '';
  for (let i = 0; i < s.length;) {
    if (s[i] === '[') {
      const m = /^\[(\/?)([a-z]+)\]/i.exec(s.slice(i));
      if (m) { tag = m[1] ? '' : m[2]; i += m[0].length; continue; }
    }
    chars.push(s[i]);
    tagAt.push(tag);
    i += 1;
  }
  const plain = chars.join('');
  if (!re.test(plain)) return s;
  re.lastIndex = 0;
  let m;
  let last = 0;
  let out = '';
  const flush = (from, to) => {
    let i = from;
    while (i < to) {
      const t = tagAt[i];
      let j = i + 1;
      while (j < to && tagAt[j] === t) j += 1;
      const seg = chars.slice(i, j).join('');
      out += t ? `[${t}]${seg}[/${t}]` : seg;
      i = j;
    }
  };
  const emit = (kind, num, t) => { out += `\uE100${kind}${t ? `[${t}]${num}[/${t}]` : num}\uE101`; };
  // 重复效果：图标 +「数值×次数」，两处数值各自保留原来的染色
  const emitX = (kind, val, hits, valAt, hitsAt) => {
    const tV = tagAt[valAt];
    const tH = tagAt[hitsAt];
    const vHtml = tV ? `[${tV}]${val}[/${tV}]` : val;
    const hHtml = tH ? `[${tH}]${hits}[/${tH}]` : hits;
    out += `\uE100${kind}${vHtml}×${hHtml}\uE101`;
  };
  while ((m = re.exec(plain))) {
    const tok = m[0];
    if (m[1] != null) {
      // 「造成N点伤害M次」→ 攻击意图图标 + N×M（次数“一/两”等统一转成数字，保留两处数值原染色）
      flush(last, m.index);
      emitX('D', m[1], cardHitCountNum(m[2]), m.index + 2, m.index + tok.length - 1 - m[2].length);
      last = m.index + tok.length;
      continue;
    }
    if (m[3] != null) {
      // 「获得N点格挡M次」→ 格挡图标 + N×M
      flush(last, m.index);
      emitX('B', m[3], cardHitCountNum(m[4]), m.index + 2, m.index + tok.length - 1 - m[4].length);
      last = m.index + tok.length;
      continue;
    }
    if (m[5] != null) {
      // 「获得/失去N点XX M次」→ 能力图标 + N×M（如“获得8点瞄准X次”）
      const kind = CARD_BUFF_KIND[m[6]];
      if (kind) {
        flush(last, m.index);
        emitX(kind, m[5], cardHitCountNum(m[7]), m.index + 2, m.index + tok.length - 1 - m[7].length);
        last = m.index + tok.length;
      }
      continue;
    }
    if (m[8] != null) {
      // 「给予/获得 N层XX M次」→ 状态图标 + N×M（如“随机给予敌人3层中毒3次”）
      const num = m[8];
      const rawHits = m[11];
      const layerIdx = tok.indexOf('层');
      const valAt = m.index + layerIdx - num.length;
      const hitsAt = m.index + tok.length - 1 - rawHits.length;
      flush(last, m.index);
      [m[9], m[10]].forEach((w) => {
        const kind = w ? CARD_STATUS_KIND[w] : '';
        if (kind) emitX(kind, num, cardHitCountNum(rawHits), valAt, hitsAt);
      });
      last = m.index + tok.length;
      continue;
    }
    if (tok.endsWith('张牌')) {
      // 「抽N张牌」：保留“抽”字，只把「N张牌」换成卡牌图标 + 数字
      const num = tok.slice(1, tok.indexOf('张'));
      flush(last, m.index + 1);
      emit('CARD', num, tagAt[m.index + 1]);
      last = m.index + tok.length;
      continue;
    }
    if (tok.indexOf('层') < 0 && tok.endsWith('充能球')) {
      // 「生成N个XX充能球」整段换成充能球图标 + 数字（随机充能球不在匹配内，保留原文）
      const num = tok.slice(2, tok.indexOf('个'));
      const orbWord = tok.slice(tok.indexOf('个') + 1, tok.length - 3);
      flush(last, m.index);
      emit(CARD_ORB_KIND[orbWord], num, tagAt[m.index + 2]);
      last = m.index + tok.length;
      continue;
    }
    if (tok.indexOf('层') >= 0) {
      // 「给予 / 获得 N层XX」→ 状态图标 + 数字；「虚弱和易伤」拆成两个图标各跟数字
      const rest = tok.slice(2);
      const layerAt = rest.indexOf('层');
      const num = rest.slice(0, layerAt);
      const targets = rest.slice(layerAt + 1).split('和');
      flush(last, m.index);
      const t = tagAt[m.index + 2];
      targets.forEach((w) => { const kind = CARD_STATUS_KIND[w]; if (kind) emit(kind, num, t); });
      last = m.index + tok.length;
      continue;
    }
    if (tok.indexOf('点') >= 0 && /(?:伤害|格挡)$/.test(tok)) {
      const kind = tok.slice(-2) === '伤害' ? 'D' : 'B';
      // 「造成 / 获得」一起省掉，只留图标 + 数值
      const verbLen = (tok.startsWith('造成') || tok.startsWith('获得')) ? 2 : 0;
      if (kind === 'D') {
        const pre = plain.slice(Math.max(0, m.index - 6), m.index);
        if (/受到|失去/.test(pre)) continue;
        if (!verbLen) continue;
      }
      const phrase = tok.slice(verbLen);
      const num = phrase.slice(0, phrase.indexOf('点'));
      flush(last, m.index);
      emit(kind, num, tagAt[m.index + verbLen]);
      last = m.index + tok.length;
      continue;
    }
    // 「失去N点生命」→ 生命图标 + -N；「回复N点生命」→ 治疗图标 + 数字；
    // 「获得/失去N点XX」→ 能力图标 + 数字（动词和“点XX”一起省掉）
    const verb = tok.slice(0, 2);
    const rest = tok.slice(2);
    const dianAt = rest.indexOf('点');
    const num = rest.slice(0, dianAt);
    const word = rest.slice(dianAt + 1);
    if (word === '生命' && verb === '失去') {
      flush(last, m.index);
      emit('HEART', `-${num}`, tagAt[m.index + 2]);
      last = m.index + tok.length;
      continue;
    }
    let kind = '';
    if (word === '生命') kind = 'HEAL';
    else if (word === '敏捷' && verb === '失去') kind = 'dexterity_down_power';
    else kind = CARD_BUFF_KIND[word] || '';
    if (!kind) continue;
    flush(last, m.index);
    emit(kind, num, tagAt[m.index + 2]);
    last = m.index + tok.length;
  }
  if (!last) return s;
  flush(last, plain.length);
  return out;
}

/* 精简卡牌描述占位 kind → 图标 URL：
   D/B = 攻击/格挡意图图标；CARD/HEART/HEAL = 抽牌/生命/回复；orb_* = 充能球；其余为能力图标（power/<kind>.png）。 */
function cardCompactIconSrc(kind, n) {
  if (kind === 'D') return iconUrl('icons/intent_attack_' + (n < 5 ? 1 : n < 10 ? 2 : n < 20 ? 3 : n < 40 ? 4 : 5) + '.png');
  if (kind === 'B') return iconUrl('icons/intent_defend.png');
  if (kind === 'CARD') return iconUrl('icons/icon_deck.png');
  if (kind === 'HEART') return iconUrl('icons/icon_hp.png');
  if (kind === 'HEAL') return iconUrl('icons/intent_heal.png');
  if (kind.indexOf('orb_') === 0) return iconUrl('icons/orbs/' + kind.slice(4) + '_orb.png');
  return iconUrl('icons/power/' + kind + '.png');
}

/* 卡牌描述 → HTML（原画 / 图标模式共用）。开关开启时把占位标记换成意图/状态/机制图标 + 数值。 */
function cardDescHtml(styled) {
  let html = rich(cardCompactOn ? cardCompactIconify(styled) : styled);
  if (cardCompactOn) {
    // 图标 + 数值 + 紧跟的标点作为整体不拆行（避免句号被甩到下一行行首）。
    // 标点可能被染色包在 span 内（如污染整句紫色），也要一并收进不拆行片段。
    const out = [];
    const markerRe = /\uE100([A-Za-z_]+)([\s\S]*?)\uE101/g;
    let last = 0;
    let m;
    while ((m = markerRe.exec(html))) {
      out.push(html.slice(last, m.index));
      const [full, kind, numHtml] = m;
      const n = parseInt(String(numHtml).replace(/<[^>]+>/g, ''), 10) || 0;
      const src = cardCompactIconSrc(kind, n);
      const cls = kind === 'D' ? 'ci-dmg' : kind === 'B' ? 'ci-blk' : 'ci-buff';
      const ico = `<span class="card-inline-ico ${cls}"><img class="ci-ico" src="${src}" alt="" draggable="false" /><span class="ci-v">${numHtml}</span></span>`;
      let end = m.index + full.length;
      const tailMatch = /^(?:<span[^>]*>[，。！？；：、,.!?;:）】》]+<\/span>|[，。！？；：、,.!?;:）】》]+)/.exec(html.slice(end));
      const tail = tailMatch ? tailMatch[0] : '';
      if (tail) {
        end += tail.length;
        markerRe.lastIndex = end;
        out.push(`<span class="ci-keep">${ico}${tail}</span>`);
      } else {
        out.push(ico);
      }
      last = end;
    }
    out.push(html.slice(last));
    html = out.join('');
  }
  // 内联资源小图标（能量/星标等）后紧跟的标点必须粘在一起，避免换行时把句号/逗号甩到下一行行首。
  return html.replace(
    /((?:<img class="rich-ico"[^>]*>\s*)+)((?:<span[^>]*>[，。！？；：、,.!?;:）】》]+<\/span>|[，。！？；：、,.!?;:）】》]+))/g,
    '<span class="rich-keep">$1$2</span>'
  );
}

const NC_FRAME_MAT = {
  ironclad: 'red', silent: 'green', defect: 'blue', regent: 'orange',
  necrobinder: 'pink', fool: 'yellow', curse: 'curse', quest: 'quest',
};
const NC_ENERGY_KEY = {
  ironclad: 'ironclad', silent: 'silent', defect: 'defect', regent: 'regent',
  necrobinder: 'necrobinder', fool: 'fool',
};
const NC_COST_OUTLINE = {
  ironclad: '#802020', silent: '#1A6625', defect: '#1D5673', regent: '#803D0E',
  necrobinder: '#803367', fool: '#5A4411', quest: '#431E14',
};
const NC_TITLE_OUTLINE = {
  uncommon: '#005C75', rare: '#6B4B00', curse: '#550B9E',
  quest: '#7E3E15', status: '#4F522F', event: '#1B6131',
};
const NC_BANNER_MAT = {
  uncommon: 'uncommon', rare: 'rare', curse: 'curse',
  status: 'status', event: 'event', quest: 'quest',
};

/* 原画模式：按游戏 NCard / card.tscn 的 300×422 原生布局解析卡面信息。
   卡框材质取自 CardPool（颜色），横幅/插画框/名牌材质取自稀有度。 */
function nativeCardInfo(card, meta) {
  const id = String((card && (card.card_id || card.id)) || '').toUpperCase();
  const rarity = cardRarity(card) || String((meta && meta.rarity) || '').toLowerCase();
  const rawType = String((card && card.card_type) || (meta && (meta.card_type || meta.type)) || '').toLowerCase();
  let color = CARD_VISUAL_COLOR_OVERRIDE[id] || CARD_ENERGY_COLOR[id]
    || String((card && card.color) || (meta && meta.color) || '').toLowerCase();
  if (!color) {
    if (rarity === 'curse') color = 'curse';
    else if (rarity === 'quest') color = 'quest';
    else if (rarity === 'status') color = 'status';
    else if (rarity === 'event') color = 'event';
    else if (rarity === 'token') color = 'token';
    else color = 'colorless';
  }
  const type = rawType === 'attack' ? 'attack'
    : rawType === 'power' ? 'power'
      : rawType === 'quest' ? 'quest' : 'skill';
  const borderType = rawType === 'attack' ? 'border_attack'
    : rawType === 'power' ? 'border_power' : 'border_skill';
  const bannerMat = NC_BANNER_MAT[rarity] || 'common';
  const frameMat = NC_FRAME_MAT[color] || (rarity === 'curse' ? 'curse' : rarity === 'quest' ? 'quest' : 'colorless');
  const energyKey = NC_ENERGY_KEY[color] || 'colorless';
  const energyResKey = energyKey === 'fool'
    ? 'images/packed/energy_icons/energy_fool'
    : 'images/packed/common_ui/card/energy_' + energyKey;
  const energyIcon = artResourceUrl(energyResKey) || artResourceUrl('images/packed/common_ui/card/energy_colorless') || '';
  const isAncient = rarity === 'ancient';
  const ancientBgType = rawType === 'attack' ? 'attack' : rawType === 'power' ? 'power' : 'skill';
  const nativeUrl = (name) => artResourceUrl('card-native/' + name) || ('assets/card-native/' + name + '.webp');
  return {
    id, rarity, rawType, color, type, borderType, bannerMat, frameMat, energyKey,
    energyIcon, isAncient, ancientBgType,
    frameUrl: nativeUrl('frame_' + frameMat + '_' + type),
    bannerUrl: nativeUrl('banner_' + bannerMat),
    borderUrl: nativeUrl(borderType + '_' + bannerMat),
    plaqueUrl: nativeUrl('plaque_' + bannerMat),
    ancientBorderUrl: artResourceUrl('images/compressed_ui/ancient_card_border') || '',
    ancientTextBgUrl: artResourceUrl('images/compressed_ui/ancient_text_bg_' + ancientBgType) || '',
    ancientBannerUrl: artResourceUrl('images/packed/common_ui/card/ancient_banner') || '',
    starIconUrl: artResourceUrl('images/ui/combat/energy_star') || '',
    costOutline: NC_COST_OUTLINE[color] || (rarity === 'quest' ? '#431E14' : '#5C5440'),
    titleOutline: card && card.upgraded ? '#1B6131' : (NC_TITLE_OUTLINE[rarity] || '#4D4B40'),
  };
}

function nativeCardHtml(card, o, rootClass, rootAttrs, artSrc, cost, hideCost, text, meta) {
  const info = nativeCardInfo(card, meta);
  const typeText = cardTypeText(info.rawType);
  const titleBase = String(card.name == null ? '' : card.name);
  const plus = card.upgraded && !/\+\s*$/.test(titleBase) ? '+' : '';
  const title = titleBase + plus;
  const iconCount = (String(text).match(/res:\/\/images\/packed\/sprite_fonts\/[^"']+\.png/g) || []).length;
  const plainLen = textOnly(text).length + iconCount;
  const descCls = plainLen > 68 ? ' nc-desc-xs' : plainLen > 44 ? ' nc-desc-sm' : plainLen > 20 ? ' nc-desc-md' : '';
  const titleCls = title.length > 9 ? ' nc-title-xs' : title.length > 6 ? ' nc-title-sm' : '';
  const vars = `--nc-title:${card.upgraded ? '#7FFF00' : '#FFF6E2'};--nc-title-outline:${info.titleOutline};--nc-cost-outline:${info.costOutline}`;
  const imgAttr = 'alt="" draggable="false" loading="lazy" decoding="async"';
  const artImg = artSrc ? `<img src="${esc(artSrc)}" ${imgAttr} />` : '';
  const bannerUrl = info.isAncient ? info.ancientBannerUrl : info.bannerUrl;
  const layers = info.isAncient
    ? `
      <div class="ncard-ancient-art">${artImg}</div>
      <div class="ncard-ancient-border" style="background-image:url('${esc(info.ancientBorderUrl)}')"></div>
      <div class="ncard-ancient-textbg" style="background-image:url('${esc(info.ancientTextBgUrl)}')"></div>
      <div class="ncard-banner ncard-ancient-banner">${bannerUrl ? `<img src="${esc(bannerUrl)}" ${imgAttr} />` : ''}</div>`
    : `
      <div class="ncard-portrait">${artImg}</div>
      <div class="ncard-frame" style="background-image:url('${esc(info.frameUrl)}')"></div>
      <div class="ncard-portrait-border" style="background-image:url('${esc(info.borderUrl)}')"></div>
      <div class="ncard-banner">${bannerUrl ? `<img src="${esc(bannerUrl)}" ${imgAttr} />` : ''}</div>`;
  const costHtml = (!hideCost && info.energyIcon)
    ? `<div class="ncard-energy"><img src="${esc(info.energyIcon)}" ${imgAttr} /><span class="ncard-cost">${esc(cost)}</span></div>`
    : '';
  const starHtml = card.star_cost
    ? `<div class="ncard-star">${info.starIconUrl ? `<img src="${esc(info.starIconUrl)}" ${imgAttr} />` : ''}<span>${esc(card.star_cost)}</span></div>`
    : '';
  const descHtml = cardDescHtml(text);
  return `
    <div class="${rootClass}${info.isAncient ? ' nc-ancient' : ''}${descCls}${titleCls}" ${rootAttrs} style="${vars}">
      ${layers}
      <div class="ncard-desc"><div class="ncard-desc-in">${descHtml}</div></div>
      ${typeText ? `<div class="ncard-plaque" style="background-image:url('${esc(info.plaqueUrl)}')"><span>${esc(typeText)}</span></div>` : ''}
      <div class="ncard-title"><span class="nc-t"><span class="nc-t-o" aria-hidden="true">${esc(title)}</span><span class="nc-t-f">${esc(title)}</span></span></div>
      ${costHtml}
      ${starHtml}
    </div>`;
}

function cardHtml(card, opts) {
  const o = opts || {};
  const cls = ['card'];
  if (o.selected) cls.push('selected');
  if (o.disabled) cls.push('disabled');
  if (card.upgraded) cls.push('upgraded');
  const rar = cardRarity(card);
  if (rar && RARITY_CLASS[rar]) cls.push(RARITY_CLASS[rar]);
  const rawCost = card.costs_x ? 'X' : card.energy_cost;
  const hideCost = rawCost === -1 || rawCost === '-1' || rawCost === undefined || rawCost === null || rawCost === '';
  const cost = rawCost;
  const star = card.star_cost ? `✦${card.star_cost}` : '';
  const cardId = String(card.card_id || card.id || '').toUpperCase();
  const artSrc = cardArtUrl(card);
  const native = originalArtEnabled() && !!ORIGINAL_ART_FILES && !!card;
  if (native) cls.push('native-card');
  else if (artSrc) cls.push('has-art');
  if (hideCost) cls.push('no-cost');
  if (star) cls.push('has-star');
  const text = cardStyledText(card);
  const payload = o.payload || null;
  let attr = payload ? `data-act='${esc(JSON.stringify(payload))}'` : '';
  if (o.upgradeCard != null) attr = `data-upgrade-card="${o.upgradeCard}"`;
  if (!payload && o.pickable && !o.disabled) attr = `data-card="${card.index}"`;
  const tipCardId = cardId;
  const tipMeta = cardMetaIndex && cardMetaIndex.get(tipCardId);
  const tipCardType = String(card.card_type || (tipMeta && tipMeta.type) || '');
  const tipRuntime = String(card.resolved_rules_text || card.rules_text || (tipMeta && tipMeta.description) || '');
  // 卡牌只显示其预声明绑定的提示（ExtraHoverTips + 关键词/格挡等自动项），不重复显示卡牌本身。
  const tipAttrs = ` data-tip-keywords=""${tipCardId ? ` data-tip-decl="card:${esc(tipCardId)}"` : ''}${card.upgraded ? ' data-tip-upgraded="1"' : ''}${tipCardType ? ` data-tip-card-type="${esc(tipCardType)}"` : ''}${tipRuntime ? ` data-tip-runtime="${esc(tipRuntime)}"` : ''}`;
  if (native) {
    return nativeCardHtml(card, o, cls.join(' '), `${attr}${tipAttrs}`, artSrc, cost, hideCost, text, tipMeta);
  }
  return `
    <div class="${cls.join(' ')}" ${attr}${tipAttrs}>
      ${artSrc ? `<div class="card-art"><img src="${esc(artSrc)}" alt="" draggable="false" loading="lazy" decoding="async" /></div>` : ''}
      ${hideCost ? '' : `<div class="cost"><img class="cost-bg" src="${cardEnergyIcon(card)}" alt="" draggable="false" /><span class="cost-num">${esc(cost)}</span></div>`}
      ${star ? `<div class="cost-star">${esc(star)}</div>` : ''}
      <div class="title">
        <div class="name">${esc(card.name)}${card.upgraded && !/\+\s*$/.test(String(card.name || '')) ? ' <span style="color:var(--green)">+</span>' : ''}</div>
        ${card.card_type ? `<span class="type">${esc(cardTypeText(card.card_type))}</span>` : ''}
      </div>
      <div class="text"><div class="text-in">${cardDescHtml(text)}</div></div>
    </div>`;
}

function optionHtml(idx, title, desc, payload, disabled, icon, tip) {
  const tipTitle = tip && tip.title ? tip.title : '';
  const tipDesc = tip && tip.desc ? tip.desc : '';
  const tipAttrs = (tip && tip.kind ? ` data-tip-kind="${esc(tip.kind)}"` : '')
    + (tip && tip.decl ? ` data-tip-decl="${esc(tip.decl)}"` : '')
    + (tipTitle ? ` data-tip-title="${esc(tipTitle)}"` : '')
    + (tipDesc ? ` data-tip-desc="${esc(tipDesc)}"` : '')
    + (!tipTitle && !tipDesc && (title || desc) ? ` data-tip-keywords="${esc(String(title || '') + ' ' + String(desc || ''))}"` : '');
  return `
    <div class="option ${disabled ? 'locked' : ''}"${tipAttrs} ${disabled ? '' : `data-act='${esc(JSON.stringify(payload))}'`}>
      <div class="opt-body">
        ${icon || ''}
        <div class="opt-text">
          <div class="t">${rich(title)}</div>
          ${desc ? `<div class="d">${rich(desc)}</div>` : ''}
        </div>
      </div>
      ${disabled ? '<span class="d">不可选</span>' : '<span class="d">›</span>'}
    </div>`;
}

/* 先古之民的事件选项在游戏里会带对应遗物的图标；
   text_key 最后一段通常就是遗物 id 的小写形式。 */
function eventOptionRelicIcon(o) {
  if (!o || !o.has_relic_preview) return '';
  const key = String(o.text_key || '').split('.').pop().toLowerCase();
  if (!key) return '';
  const char = String((state && state.run && state.run.character_id) || '').toUpperCase();
  const charSlug = {
    IRONCLAD: 'ironclad', SILENT: 'silent', DEFECT: 'defect',
    NECROBINDER: 'necro', REGENT: 'regent', FOOL: 'fool',
  }[char];
  const aliases = {
    /* 压缩饼干是角色专属遗物，图标文件带角色后缀 */
    yummy_cookie: `yummy_cookie_${charSlug || 'ironclad'}`,
  };
  const slug = aliases[key] || key;
  return `<span class="opt-icon"><img src="${iconUrl(`icons/relics/${slug}.png`)}" alt="" draggable="false" onerror="this.closest('.opt-icon').style.display='none'" /></span>`;
}

/* ---------------- 各界面 ---------------- */

const MAIN_MENU_ACTION = {
  continue_run: { localeKey: 'CONTINUE', label: '继续当前局', desc: '读取上次存档，回到上次进度' },
  open_singleplayer_menu: { localeKey: 'SINGLE_PLAYER', label: '单人模式', desc: '选择标准/每日/极速/恐惧/自定模式' },
  open_character_select: { localeKey: 'SINGLE_PLAYER', label: '开始新的一局', desc: '选择角色和模式，进入新对局' },
  switch_profile: { localeKey: 'OPEN_PROFILE_SCREEN.title', label: '存档{Id}', desc: '' },
  open_timeline: { localeKey: 'TIMELINE', label: '时间线', desc: '查看并选择时间线纪元' },
  invite_ai_teammate: { label: '邀请 AI 队友', desc: '启动第二个游戏实例作为 AI 队友' },
  continue_ai_teammate: { label: '继续联机存档', desc: '读取联机存档并重新拉起 AI 队友' },
  abandon_run: { localeKey: 'ABANDON_RUN', label: '放弃当前局', descLocaleKey: 'ABANDON_RUN_CONFIRMATION.body', desc: '放弃当前存档中的这一局' },
  hide_game_window: { label: '隐藏游戏窗口', desc: '隐藏游戏窗口并静音，Ctrl+Alt+H 可恢复显示' },
  show_game_window: { label: '显示游戏窗口', desc: '恢复显示游戏窗口' },
  close_main_menu_submenu: { label: '返回', desc: '关闭当前主菜单子页面' },
};
const MAIN_MENU_ORDER = [
  'open_singleplayer_menu', 'open_character_select', 'continue_run', 'abandon_run', 'open_timeline',
  'hide_game_window', 'show_game_window', 'invite_ai_teammate', 'continue_ai_teammate', 'close_main_menu_submenu',
];

function mainMenuOptionMeta(action) {
  const meta = MAIN_MENU_ACTION[action] || { label: action, desc: '' };
  let label = meta.localeKey ? t(meta.localeKey, meta.label) : meta.label;
  let desc = meta.descLocaleKey ? t(meta.descLocaleKey, meta.desc) : meta.desc;
  if (action === 'switch_profile') {
    const cur = Number(state.native_profile_id) || 1;
    const next = cur >= 3 ? 1 : cur + 1;
    label = label.replace('{Id}', cur);
    desc = `当前存档位 ${cur}，点击切换到存档位 ${next}`;
  }
  return { label, desc };
}

function mainMenuOptionPayload(action) {
  if (action === 'switch_profile') {
    const cur = Number(state.native_profile_id) || 1;
    const next = cur >= 3 ? 1 : cur + 1;
    return { action, option_index: next };
  }
  return { action };
}

function renderMainMenu() {
  const run = state.run;
  // 顶栏（含存档按钮）只在対局内显示，存档切换入口放在主菜单选项区
  // open_character_select 是直通选角的 API 快捷动作，和「单人模式」子菜单入口重复，首页只保留后者
  const acts = actionNamesOf(state).filter((a) => a !== 'switch_profile' && a !== 'open_character_select');
  const ordered = MAIN_MENU_ORDER.filter((a) => acts.includes(a))
    .concat(acts.filter((a) => !MAIN_MENU_ORDER.includes(a)));
  const profileId = Math.min(3, Math.max(1, Number(state.native_profile_id) || 1));
  const profileTitle = t('OPEN_PROFILE_SCREEN.title', '存档{Id}').replace('{Id}', profileId);
  const canSwitchProfile = hasAction(state, 'switch_profile');
  const profileRow = `<div class="option"${canSwitchProfile ? ' data-profile-open="1"' : ''}>
    <div class="opt-body">
      <span class="opt-icon"><img src="${iconUrl(`icons/profile_icon_${profileId}.png`)}" alt="" /></span>
      <div class="opt-text">
        <div class="t">${esc(profileTitle)}</div>
        ${canSwitchProfile ? `<div class="d">${esc(t('OPEN_PROFILE_SCREEN.description', '点击编辑'))}</div>` : ''}
      </div>
    </div>
    ${canSwitchProfile ? '<span class="d">›</span>' : ''}
  </div>`;
  const settingsRow = `<div class="option" data-open-settings="1">
    <div class="opt-body"><div class="opt-text">
      <div class="t">${esc(t('SETTINGS', '设置'))}</div>
    </div></div>
    <span class="d">›</span>
  </div>`;
  const rows = ordered.map((a) => {
    const meta = mainMenuOptionMeta(a);
    return optionHtml(a, meta.label, '', mainMenuOptionPayload(a), false);
  });
  const inviteIdx = ordered.indexOf('invite_ai_teammate');
  const tailRows = profileRow + settingsRow;
  if (inviteIdx >= 0) rows.splice(inviteIdx, 0, tailRows);
  else rows.push(tailRows);
  const options = rows.join('');

  return `
    <div class="panel">
      ${mainMenuLogoHtml()}
      <div class="col">${options || '<span class="empty">当前没有可用动作</span>'}</div>
    </div>
    ${run ? `<div class="panel">
      <h3>上一局</h3>
      <div class="stats">
        <span>角色 <b>${esc(run.character_name || '')}</b></span>
        <span>层数 <b>${run.floor}</b></span>
        <span>HP <b>${run.current_hp}/${run.max_hp}</b></span>
        <span>金币 <b>${run.gold}</b></span>
      </div>
    </div>` : ''}
  `;
}

/* 单人模式子菜单：原版 NSingleplayerSubmenu 的五个大按钮（标准/每日/极速/恐惧/自定）。
   原画模式按原版按钮结构渲染竖卡（面板底色 + 模式插画 + 头像框 + 锁）；图标模式只列文字行。
   按钮的标题/描述由 mod 接口直接从游戏按钮读出（singleplayer_menu.modes）。 */
const SP_MODE_HUE = {
  standard: { h: 0, s: 0.8, v: 0.8 },
  daily: { h: 0.48, s: 0.8, v: 0.7 },
  blitz: { h: 0.24, s: 1, v: 0.7 },
  dread: { h: 0.75, s: 1, v: 0.65 },
  custom: { h: 0.93, s: 1.2, v: 0.65 },
};

/* 锁定或接口还不能驱动的模式都不可点；每日挑战目前没有对应的状态/动作接口 */
function singleplayerModeBlocked(m) {
  return !m || !!m.is_locked || m.is_supported === false;
}

function singleplayerModeCardHtml(m) {
  const hsv = SP_MODE_HUE[m.mode] || SP_MODE_HUE.standard;
  const blocked = singleplayerModeBlocked(m);
  const panel = artResourceUrl('images/packed/common_ui/submenu_panel');
  const art = artResourceUrl(`images/ui/main_menu/submenu_${m.mode}`);
  const frame = artResourceUrl('images/ui/main_menu/submenu_portrait_frame');
  const lock = artResourceUrl('images/ui/main_menu/submenu_locked');
  const payload = blocked ? '' : `data-act='${esc(JSON.stringify({ action: 'choose_singleplayer_mode', option_index: m.index }))}'`;
  const panelStyle = `filter:hue-rotate(${Math.round(hsv.h * 360)}deg) saturate(${hsv.s}) brightness(${hsv.v})`;
  const note = m.is_supported === false ? '<div class="sp-note">网页端暂不支持</div>' : '';
  return `<div class="sp-card${blocked ? ' locked' : ''}" ${payload} role="button" aria-label="${esc(m.title)}">
      ${panel ? `<img class="sp-panel" src="${esc(panel)}" style="${panelStyle}" alt="" draggable="false">` : ''}
      <div class="sp-portrait">
        ${art ? `<img class="sp-art" src="${esc(art)}" alt="" draggable="false">` : ''}
        ${blocked && lock ? `<img class="sp-lock" src="${esc(lock)}" alt="" draggable="false">` : ''}
        ${frame ? `<img class="sp-frame" src="${esc(frame)}" alt="" draggable="false">` : ''}
      </div>
      <div class="sp-title">${esc(m.title)}</div>
      <div class="sp-desc">${rich(m.description)}</div>
      ${note}
    </div>`;
}

function singleplayerModeRowHtml(m) {
  const blocked = singleplayerModeBlocked(m);
  const payload = blocked ? '' : `data-act='${esc(JSON.stringify({ action: 'choose_singleplayer_mode', option_index: m.index }))}'`;
  return `<div class="option sp-option${blocked ? ' locked' : ''}" ${payload}>
    <div class="opt-body"><div class="opt-text">
      <div class="t">${esc(m.title)}</div>
      ${m.description ? `<div class="d">${rich(m.description)}</div>` : ''}
      ${m.is_supported === false ? '<div class="d">网页端暂不支持</div>' : ''}
    </div></div>
    ${blocked ? '<span class="d">不可选</span>' : '<span class="d">›</span>'}
  </div>`;
}

function renderSingleplayerMenu() {
  const sm = state.singleplayer_menu || {};
  const modes = (sm.modes || []).filter((m) => m && m.is_visible !== false);
  const useArt = originalArtEnabled() && !!ORIGINAL_ART_FILES;
  const body = modes.length
    ? (useArt
      ? `<div class="sp-grid">${modes.map(singleplayerModeCardHtml).join('')}</div>`
      : `<div class="col">${modes.map(singleplayerModeRowHtml).join('')}</div>`)
    : '<span class="empty">当前没有可选的游戏模式</span>';
  const footBack = has('close_main_menu_submenu')
    ? gameBackButtonHtml({ act: 'close_main_menu_submenu', label: '返回', disabled: busy })
    : '';
  return `
    <div class="panel sp-menu">
      ${useArt ? '' : `<h3 class="char-select-title">${esc(t('SINGLE_PLAYER', '单人模式'))}</h3>`}
      ${body}
      ${footBack ? `<div class="char-actions"><div class="char-actions-back">${footBack}</div></div>` : ''}
    </div>`;
}

/* 选角头像：游戏原版 packed/character_select/char_select_<角色>.png（132×195） */
const CHAR_SELECT_PORTRAIT = {
  IRONCLAD: 'ironclad',
  SILENT: 'silent',
  DEFECT: 'defect',
  REGENT: 'regent',
  NECROBINDER: 'necrobinder',
  FOOL: 'fool',
  RANDOM_CHARACTER: 'random',
  RANDOM: 'random',
  ROTATING_CHARACTER: 'rotating',
  ROTATING: 'rotating',
};
/* 反编译自角色类与 CharacterModel：选角界面 InfoPanel 显示名称、描述、生命、金币和初始遗物 */
const CHAR_SELECT_INFO = {
  IRONCLAD: { hp: 80, gold: 99, relic: 'BURNING_BLOOD' },
  SILENT: { hp: 70, gold: 99, relic: 'RING_OF_THE_SNAKE' },
  DEFECT: { hp: 75, gold: 99, relic: 'CRACKED_CORE' },
  REGENT: { hp: 75, gold: 99, relic: 'DIVINE_RIGHT' },
  NECROBINDER: { hp: 66, gold: 99, relic: 'BOUND_PHYLACTERY' },
  FOOL: { hp: 77, gold: 99, relic: 'SONG_BOW' },
};
/* CharacterModel.GetUnlockText(): {Prerequisite} 取解锁链上一个角色；未解锁则用 LOCKED.title */
const CHAR_UNLOCK_AFTER = {
  REGENT: 'SILENT',
  NECROBINDER: 'REGENT',
  DEFECT: 'NECROBINDER',
  FOOL: 'DEFECT',
};
function charSelectPortrait(c) {
  const id = String(c.character_id || '').toUpperCase();
  let slug = CHAR_SELECT_PORTRAIT[id];
  if (!slug && c.is_random) slug = /rotat/i.test(id) || /轮换/.test(c.name || '') ? 'rotating' : 'random';
  if (!slug) return '';
  const suffix = c.is_locked ? '_locked' : '';
  if (originalArtEnabled()) {
    const artSrc = artResourceUrl(`images/packed/character_select/char_select_${slug}${suffix}`);
    if (artSrc) return artSrc;
  }
  return iconUrl(`icons/char_select_${slug}${suffix}.png`);
}

/* ---------- 选择角色界面背景：游戏原版选角 Spine 原画（仅原画模式） ----------
   反编译 char_select_bg_<角色>.tscn：根 Control 锚在屏幕中心，是 2560×1200 的舞台，
   由 NCharacterSelectScreenBg 整体放大 1.1 倍；SpineSprite scale 0.46，位置按角色不同。
   silent / necrobinder / fool 在 Spine 下面还垫了一张 2561×1201 的底层贴图（TextureRect）。
   资源已从 pck 导出为 webp + atlas + skel，放在 assets/char_bg/（spine-webgl 4.2 运行时也在那里）。 */
const CHAR_BG_SLUGS = {
  IRONCLAD: 'ironclad',
  SILENT: 'silent',
  DEFECT: 'defect',
  REGENT: 'regent',
  NECROBINDER: 'necrobinder',
  FOOL: 'fool',
};
const CHAR_BG_BASE = 'assets/char_bg/';
const CHAR_BG_STAGE_W = 2560;
const CHAR_BG_STAGE_H = 1200;
const CHAR_BG_SPINE_POS = {
  ironclad: [-185, -20],
  silent: [-185, -20],
  defect: [-266, -27],
  regent: [-185, -20],
  necrobinder: [-185, -20],
  fool: [886, 538.655],
};
/* 各场景根 Control 的 offset_top（anchor 0.5）：决定舞台相对屏幕中心的纵向偏移 */
const CHAR_BG_ROOT_TOP = {
  ironclad: -523,
  silent: -521,
  defect: -521,
  regent: -521,
  necrobinder: -521,
  fool: -523,
};
const CHAR_BG_UNDER = {
  silent: { src: 'silent_under.webp', x: -437, y: -107, w: 2634, h: 1236 },
  necrobinder: { src: 'necrobinder_under.webp', x: -437, y: -107, w: 2634, h: 1236 },
  fool: { src: 'fool_under.webp', x: -297, y: -86, w: 2470.2, h: 1173.715 },
};
let charBgActiveSlug = '';   // 当前界面应当显示的角色
let charBgShownSlug = '';    // 已经加载完成、正在渲染的角色
let charBgRaf = 0;
let charBgLastTs = 0;
let charBgSpine = null;      // { gl, renderer, am, cache: Map<slug, figure> }
let charBgScriptPromise = null;
/* 竖屏巡览：原版选角原画是 2560×1200 的横幅，竖屏「铺满高度」后横向只能看到约 18%。
   实测角色本体（不含底图）的包围盒也差不多是 2:1（例如铁甲战士 2375×1131 舞台单位），
   缩到能看全幅时只剩约 180px 高，等于没有背景。所以竖屏不缩小原画，而是让取景框在
   整幅画水平范围内缓慢来回平移（Ken Burns），开场停在原版构图对准角色的那一帧。 */
let charBgPan = { active: false, since: 0 };   // 仅竖屏生效；横屏保持原版固定构图
const CHAR_BG_PAN_PERIOD = 48000;              // 左右一个来回的周期（ms）

function charBgEls() {
  return {
    root: document.getElementById('charbg'),
    stage: document.getElementById('charbgStage'),
    under: document.getElementById('charbgUnder'),
    canvas: document.getElementById('charbgCanvas'),
  };
}
function charBgDesiredSlug() {
  if (!state || state.screen !== 'CHARACTER_SELECT' || !originalArtEnabled()) return '';
  const cs = state.character_select || {};
  const chars = cs.characters || [];
  const sel = chars.find((c) => c.is_selected)
    || chars.find((c) => String(c.character_id || '').toUpperCase() === String(cs.selected_character_id || '').toUpperCase())
    || null;
  if (!sel || sel.is_locked) return '';
  return CHAR_BG_SLUGS[String(sel.character_id || '').toUpperCase()] || '';
}
function charBgLoadRuntime() {
  if (window.spine) return Promise.resolve();
  if (charBgScriptPromise) return charBgScriptPromise;
  charBgScriptPromise = new Promise((resolve, reject) => {
    const s = document.createElement('script');
    s.src = CHAR_BG_BASE + 'spine-webgl.min.js';
    s.onload = () => resolve();
    s.onerror = () => { charBgScriptPromise = null; s.remove(); reject(new Error('spine runtime load failed')); };
    document.head.appendChild(s);
  });
  return charBgScriptPromise;
}
function charBgInitGL() {
  if (charBgSpine) return true;
  const { canvas } = charBgEls();
  if (!canvas || !window.spine) return false;
  // ManagedWebGLRenderingContext 自带 context lost/restored 处理（纹理自动重传）
  const ctx = new spine.ManagedWebGLRenderingContext(canvas, { alpha: true, premultipliedAlpha: true, antialias: true });
  const gl = ctx.gl;
  if (!gl) return false;
  charBgSpine = {
    ctx,
    gl,
    renderer: new spine.SceneRenderer(canvas, ctx),
    cache: new Map(),
  };
  return true;
}
/* 骨架二进制 + atlas 文本打成 <slug>.skel.js（text/javascript），用 <script> 懒加载。
   不能再用 fetch 取 .skel.bin：application/octet-stream + .bin 后缀会被迅雷/IDM 这类下载扩展
   当成下载拦截，浏览器弹下载框、fetch 拿不到数据，背景就出不来（且别的机器上复现不了）。 */
const charBgSkelPromises = new Map();
function charBgLoadSkelBundle(slug) {
  const have = window.CHAR_BG_SKEL && window.CHAR_BG_SKEL[slug];
  if (have) return Promise.resolve(have);
  if (charBgSkelPromises.has(slug)) return charBgSkelPromises.get(slug);
  const p = new Promise((resolve, reject) => {
    const s = document.createElement('script');
    s.src = CHAR_BG_BASE + slug + '.skel.js';
    s.onload = () => {
      const b = window.CHAR_BG_SKEL && window.CHAR_BG_SKEL[slug];
      if (b) { resolve(b); return; }
      charBgSkelPromises.delete(slug); s.remove(); reject(new Error('skel bundle empty'));
    };
    s.onerror = () => { charBgSkelPromises.delete(slug); s.remove(); reject(new Error('skel bundle load failed')); };
    document.head.appendChild(s);
  });
  charBgSkelPromises.set(slug, p);
  return p;
}
async function charBgLoadSkeletonData(rt, slug) {
  const bundle = await charBgLoadSkelBundle(slug);
  let atlasText = bundle.atlas || '';
  const raw = atob(bundle.bin || '');
  const bin = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i++) bin[i] = raw.charCodeAt(i);
  // Godot 导入时纹理带 mipmap；网页端用 WebGL2 时让 spine 也走三线性过滤并生成 mipmap，
  // 否则细线条（愚者的弓弦等）在缩小绘制时会明显锯齿。WebGL1 不支持非 2 次幂 mipmap，保持双线性。
  const isGL2 = typeof WebGL2RenderingContext !== 'undefined' && rt.gl instanceof WebGL2RenderingContext;
  if (isGL2) atlasText = atlasText.replace(/^filter:Linear,Linear\s*$/m, 'filter:MipMapLinearLinear,MipMapLinearLinear');
  const atlas = new spine.TextureAtlas(atlasText);
  // spine-webgl 按预乘 alpha 混合（ONE, ONE_MINUS_SRC_ALPHA），而图集贴图是直通 alpha，
  // 透明区残留的白色 RGB 会被画成白条/色块；上传前必须让 WebGL 预乘 alpha。
  rt.gl.pixelStorei(rt.gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);
  await Promise.all(atlas.pages.map((page) => new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => {
      try {
        page.setTexture(new spine.GLTexture(rt.ctx, img));
        resolve();
      } catch (e) { reject(e); }
    };
    img.onerror = () => reject(new Error('texture ' + page.name));
    img.src = CHAR_BG_BASE + page.name;
  })));
  return new spine.SkeletonBinary(new spine.AtlasAttachmentLoader(atlas)).readSkeletonData(bin);
}
/* 逐帧把骨架渲染到小画布并读回 alpha，求「每一帧都保证被实际画到」的舞台矩形：
   包围盒不可靠——很多大图（光晕、星座连线等）四周有大片全透明区域，包围盒比实际画面大很多，
   用它算铺满会在屏幕边缘留出底色条；按不透明像素算才准。 */
function charBgSampleCover(rt, data, anim, p, u) {
  const canvas = charBgEls().canvas;
  const gl = rt && rt.gl;
  if (!canvas || !gl) return null;
  const SW = 624, SH = 336;                        // 采样画布像素（覆盖下面这块舞台区域）
  const SX0 = -700, SX1 = 3200, SY0 = -500, SY1 = 1600;
  const s = SW / (SX1 - SX0);                      // 画布像素 / 舞台单位（0.16）
  const CX = (SX0 + SX1) / 2, CY = (SY0 + SY1) / 2;
  const scanSk = new spine.Skeleton(data);
  const scanSt = new spine.AnimationState(new spine.AnimationStateData(data));
  if (anim) scanSt.setAnimation(0, anim.name, true);
  scanSk.setToSetupPose();
  scanSk.scaleX = 0.46 * s;
  scanSk.scaleY = 0.46 * s;
  scanSk.x = (p[0] - CX) * s;
  scanSk.y = -(p[1] - CY) * s;
  const okW = canvas.width, okH = canvas.height;
  canvas.width = SW; canvas.height = SH;
  rt.renderer.camera.setViewport(SW, SH);
  const buf = new Uint8Array(SW * SH * 4);
  const one = 1 / s;                               // 1 像素对应的舞台单位
  const G = { x0: -Infinity, x1: Infinity, y0: -Infinity, y1: Infinity };
  let frames = 0;
  const sampleOne = () => {
    gl.viewport(0, 0, SW, SH);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);
    rt.renderer.begin();
    rt.renderer.drawSkeleton(scanSk, true);
    rt.renderer.end();
    gl.readPixels(0, 0, SW, SH, gl.RGBA, gl.UNSIGNED_BYTE, buf);
    let mx0 = SW, mx1 = -1, my0 = SH, my1 = -1;
    for (let y = 0; y < SH; y++) {
      const row = y * SW * 4 + 3;
      for (let x = 0; x < SW; x++) {
        if (buf[row + x * 4] > 8) {
          if (x < mx0) mx0 = x;
          if (x > mx1) mx1 = x;
          if (y < my0) my0 = y;
          if (y > my1) my1 = y;
        }
      }
    }
    if (mx1 < 0) return;
    const fx0 = CX + (mx0 - SW / 2) / s - one, fx1 = CX + (mx1 + 1 - SW / 2) / s + one;
    const fy0 = CY - (my1 + 1 - SH / 2) / s - one, fy1 = CY - (my0 - SH / 2) / s + one;
    let x0 = fx0, x1 = fx1, y0 = fy0, y1 = fy1;
    if (u) {
      x0 = Math.min(x0, u.x); x1 = Math.max(x1, u.x + u.w);
      y0 = Math.min(y0, u.y); y1 = Math.max(y1, u.y + u.h);
    }
    G.x0 = Math.max(G.x0, x0); G.x1 = Math.min(G.x1, x1);
    G.y0 = Math.max(G.y0, y0); G.y1 = Math.min(G.y1, y1);
    frames++;
  };
  if (anim && anim.duration > 0) {
    const span = Math.min(anim.duration, 12);
    const steps = Math.round(span * 60);
    const every = Math.max(1, Math.round(60 / 4)); // 每秒采样 4 帧
    // 从头到尾采样两轮，不跳过第一轮：物理约束（披风/飘带摆动）在头几秒还没进稳态，
    // 只统计第二轮会漏掉角色刚切出来时的姿态，边缘照样可能露底。
    for (let i = 0; i <= steps * 2; i++) {
      if (i > 0) scanSt.update(1 / 60);
      scanSt.apply(scanSk);
      scanSk.updateWorldTransform(spine.Physics.update);
      // 前 0.75 秒是入场过渡（披风、飘带从 setup 姿态荡开），姿态变化快，加密采样
      if (i < 45 ? i % 3 === 0 : i % every === 0) sampleOne();
    }
  } else {
    scanSk.updateWorldTransform(spine.Physics.update);
    sampleOne();
  }
  canvas.width = okW; canvas.height = okH;
  rt.renderer.camera.setViewport(okW, okH);
  if (!frames || G.x1 <= G.x0 || G.y1 <= G.y0) return null;
  return { x0: G.x0, x1: G.x1, y0: G.y0, y1: G.y1 };
}
function charBgMakeFigure(slug, data, rt) {
  const skeleton = new spine.Skeleton(data);
  const state = new spine.AnimationState(new spine.AnimationStateData(data));
  const anim = data.findAnimation('animation') || (data.animations && data.animations[0]);
  if (anim) state.setAnimation(0, anim.name, true);
  skeleton.setToSetupPose();
  if (anim) state.apply(skeleton);
  skeleton.updateWorldTransform(spine.Physics.update);
  const p = CHAR_BG_SPINE_POS[slug] || [0, 0];
  const u = CHAR_BG_UNDER[slug];
  let artRect = null;
  try { artRect = charBgSampleCover(rt, data, anim, p, u); } catch (e) { artRect = null; }
  if (!artRect) {
    // 兜底：像素采样不可用时退回包围盒扫描（1/60 步长模拟两轮，第一轮预热物理，第二轮统计）
    const covAt = (sk) => {
      const b = sk.getBoundsRect();
      let x0 = p[0] + 0.46 * b.x, x1 = p[0] + 0.46 * (b.x + b.width);
      let y0 = p[1] - 0.46 * (b.y + b.height), y1 = p[1] - 0.46 * b.y;
      if (u) {
        x0 = Math.min(x0, u.x); x1 = Math.max(x1, u.x + u.w);
        y0 = Math.min(y0, u.y); y1 = Math.max(y1, u.y + u.h);
      }
      return [x0, x1, y0, y1];
    };
    const G = { x0: -Infinity, x1: Infinity, y0: -Infinity, y1: Infinity };
    const measure = (sk) => {
      const [x0, x1, y0, y1] = covAt(sk);
      G.x0 = Math.max(G.x0, x0); G.x1 = Math.min(G.x1, x1);
      G.y0 = Math.max(G.y0, y0); G.y1 = Math.min(G.y1, y1);
    };
    if (anim && anim.duration > 0) {
      const scanSk = new spine.Skeleton(data);
      const scanSt = new spine.AnimationState(new spine.AnimationStateData(data));
      scanSt.setAnimation(0, anim.name, true);
      scanSk.setToSetupPose();
      const steps = Math.max(8, Math.ceil(Math.min(anim.duration, 12) * 60));
      for (let i = 0; i <= steps * 2; i++) {
        if (i > 0) scanSt.update(1 / 60);
        scanSt.apply(scanSk);
        scanSk.updateWorldTransform(spine.Physics.update);
        measure(scanSk);
      }
    } else {
      measure(skeleton);
    }
    artRect = (G.x1 > G.x0 && G.y1 > G.y0) ? { x0: G.x0, x1: G.x1, y0: G.y0, y1: G.y1 } : { x0: -200, x1: 2760, y0: -100, y1: 1300 };
  }
  return { data, skeleton, state, artRect };
}
function charBgDrawFrame(rt, fig, dt) {
  if (dt > 0) fig.state.update(dt);
  fig.state.apply(fig.skeleton);
  fig.skeleton.updateWorldTransform(spine.Physics.update);
  const gl = rt.gl;
  const canvas = charBgEls().canvas;
  gl.viewport(0, 0, canvas.width, canvas.height);
  gl.clearColor(0, 0, 0, 0);
  gl.clear(gl.COLOR_BUFFER_BIT);
  rt.renderer.begin();
  rt.renderer.drawSkeleton(fig.skeleton, true);
  rt.renderer.end();
}
function charBgLoop(ts) {
  charBgRaf = 0;
  const rt = charBgSpine;
  if (!rt || !charBgShownSlug) return;
  const fig = rt.cache.get(charBgShownSlug);
  if (!fig) return;
  const dt = charBgLastTs ? Math.min(0.05, Math.max(0, (ts - charBgLastTs) / 1000)) : 0;
  charBgLastTs = ts;
  charBgPanStep(ts);
  charBgDrawFrame(rt, fig, dt);
  charBgRaf = requestAnimationFrame(charBgLoop);
}
function charBgLayout() {
  const els = charBgEls();
  const rt = charBgSpine;
  if (!els.stage || !els.canvas || !charBgShownSlug) return;
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  const slug = charBgShownSlug;
  const pos = CHAR_BG_SPINE_POS[slug] || [0, 0];
  // 1) 游戏原版构图（char_select_bg_*.tscn + NCharacterSelectScreenBg）：
  //    以 1920×1080 为基准等比缩放；舞台 pivot(1280,600) 落在「屏幕中心 + 根节点偏移」；
  //    宽高比 <16:9 时舞台再放大（4:3 最大 1.2683，16:9 及以上 1.1）。
  const ratio = vw / vh;
  let bgScale = 1.1;
  if (ratio < 16 / 9) {
    const p = Math.max(0, Math.min(1, (ratio - 4 / 3) / (4 / 9)));
    const eased = 1 - Math.pow(1 - p, 3);
    bgScale = 1.2683 + (1.1 - 1.2683) * eased;
  }
  const base = Math.min(vw / 1920, vh / 1080);
  let k = bgScale * base;                                   // css px / 舞台单位
  const ax = vw / 2 + base * 320;                           // 舞台 pivot 在屏幕上的位置
  const ay = vh / 2 + base * ((CHAR_BG_ROOT_TOP[slug] || -521) + 600);
  // 2) 网页视口比例五花八门：按原版构图边缘会露出底色时，把画面等比放大到刚好铺满
  const fig = rt && rt.cache.get(slug);
  const rect = fig && fig.artRect;
  if (rect) {
    // 四周再留 3% 视口的余量：原画边缘并不齐整（波浪背景、飘出的光点），只按外接矩形卡边仍可能露一线底色
    const m = Math.max(vw, vh) * 0.03;
    const need = Math.max(
      (ax + m) / Math.max(1, 1280 - rect.x0),
      (vw + m - ax) / Math.max(1, rect.x1 - 1280),
      (ay + m) / Math.max(1, 600 - rect.y0),
      (vh + m - ay) / Math.max(1, rect.y1 - 600)
    );
    if (isFinite(need) && need > k) k = need * 1.012;
  }
  const cssW = CHAR_BG_STAGE_W * k;
  const cssH = CHAR_BG_STAGE_H * k;
  els.stage.style.width = cssW + 'px';
  els.stage.style.height = cssH + 'px';
  els.stage.style.left = (ax - 1280 * k) + 'px';
  els.stage.style.top = (ay - 600 * k) + 'px';
  // 画布范围 = 舞台盒 ∪ 原画实际包围盒：原画常常探出 2560×1200 舞台（例如各角色头顶在舞台上沿之上），
  // 画布若只铺舞台盒，探出去的部分会被 canvas 自身裁掉，屏幕顶边就会露出一条底色。
  let cvL = 0, cvT = 0, cvR = CHAR_BG_STAGE_W, cvB = CHAR_BG_STAGE_H;
  if (rect) {
    cvL = Math.min(0, Math.floor(rect.x0) - 8);
    cvT = Math.min(0, Math.floor(rect.y0) - 8);
    cvR = Math.max(cvR, Math.ceil(rect.x1) + 8);
    cvB = Math.max(cvB, Math.ceil(rect.y1) + 8);
  }
  const cvW = cvR - cvL, cvH = cvB - cvT;          // 舞台单位
  const fullW = cvW * k, fullH = cvH * k;          // CSS 像素
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  let pxScale = dpr;
  if (fullW * pxScale > 4096 || fullH * pxScale > 4096) {
    pxScale = Math.max(1, Math.min(4096 / fullW, 4096 / fullH));
  }
  const cw = Math.max(1, Math.round(fullW * pxScale));
  const ch = Math.max(1, Math.round(fullH * pxScale));
  els.canvas.style.left = (cvL * k) + 'px';
  els.canvas.style.top = (cvT * k) + 'px';
  els.canvas.style.width = fullW + 'px';
  els.canvas.style.height = fullH + 'px';
  if (els.canvas.width !== cw) els.canvas.width = cw;
  if (els.canvas.height !== ch) els.canvas.height = ch;
  if (rt) rt.renderer.camera.setViewport(cw, ch);
  if (fig) {
    const kc = cw / cvW;   // 画布像素 / 舞台单位（宽高同比）
    fig.skeleton.x = (pos[0] - cvL) * kc - cw / 2;
    fig.skeleton.y = ch / 2 - (pos[1] - cvT) * kc;
    fig.skeleton.scaleX = 0.46 * kc;
    fig.skeleton.scaleY = 0.46 * kc;
  }
  // 竖屏：不缩小原画，取景框在整幅画水平范围内缓慢来回平移（横屏仍停在原版构图）
  charBgPan = { active: false, since: 0 };
  if (vh > vw && rect) {
    const viewW = vw / k;                              // 视口宽换算成舞台单位
    const camMin = rect.x0 + viewW / 2;                // 取景框中心能到达的最左 / 最右（不露出画外）
    const camMax = rect.x1 - viewW / 2;
    if (camMax > camMin + 1) {
      const camMid = (camMin + camMax) / 2;
      const camAmp = (camMax - camMin) / 2;
      // 原版构图下屏幕中心对应的舞台 x：screenX(s) = ax + (s - 1280) * k = vw / 2
      const cam0 = Math.max(camMin, Math.min(camMax, 1280 - (ax - vw / 2) / k));
      charBgPan = {
        active: true,
        since: performance.now(),
        vw, k, camMid, camAmp,
        // 初始相位：t=0 恰好停在 cam0，之后朝一侧缓慢移动
        phase: Math.asin(Math.max(-1, Math.min(1, (cam0 - camMid) / camAmp))),
      };
      charBgPanStep(charBgPan.since);
    }
  }
}

function charBgPanStep(ts) {
  const P = charBgPan;
  if (!P.active) return;
  const t = Math.max(0, ts - P.since);
  const cam = P.camMid + P.camAmp * Math.sin(P.phase + (t / CHAR_BG_PAN_PERIOD) * Math.PI * 2);
  const els = charBgEls();
  // 舞台左上角：让舞台坐标 cam 落在屏幕水平中心
  if (els.stage) els.stage.style.left = (P.vw / 2 - cam * P.k) + 'px';
}
function charBgShow(slug) {
  const els = charBgEls();
  const u = CHAR_BG_UNDER[slug];
  if (u) {
    const src = CHAR_BG_BASE + u.src;
    if (els.under.getAttribute('src') !== src) els.under.src = src;
    els.under.hidden = false;
    els.under.style.left = (u.x / CHAR_BG_STAGE_W * 100) + '%';
    els.under.style.top = (u.y / CHAR_BG_STAGE_H * 100) + '%';
    els.under.style.width = (u.w / CHAR_BG_STAGE_W * 100) + '%';
    els.under.style.height = (u.h / CHAR_BG_STAGE_H * 100) + '%';
  } else {
    els.under.hidden = true;
    els.under.removeAttribute('src');
  }
  charBgLayout();
  els.root.hidden = false;
  document.body.classList.add('charbg-on');
  charBgLastTs = 0;
  // 首帧立即出图，不等下一帧 rAF
  const rt = charBgSpine;
  const fig = rt && rt.cache.get(slug);
  if (rt && fig) charBgDrawFrame(rt, fig, 0);
  if (!charBgRaf) charBgRaf = requestAnimationFrame(charBgLoop);
}
async function charBgActivate(slug) {
  try {
    await charBgLoadRuntime();
    if (charBgActiveSlug !== slug) return;
    if (!charBgInitGL()) return;
    const rt = charBgSpine;
    let fig = rt.cache.get(slug);
    if (!fig) {
      const data = await charBgLoadSkeletonData(rt, slug);
      if (charBgActiveSlug !== slug || charBgSpine !== rt) return;
      fig = charBgMakeFigure(slug, data, rt);
      rt.cache.set(slug, fig);
    }
    if (charBgActiveSlug !== slug) return;
    charBgShownSlug = slug;
    charBgShow(slug);
  } catch (e) {
    /* 加载失败就不显示背景，页面照常可用 */
  }
}
function charBgHide() {
  if (charBgRaf) { cancelAnimationFrame(charBgRaf); charBgRaf = 0; }
  charBgShownSlug = '';
  charBgLastTs = 0;
  const els = charBgEls();
  if (els.root) els.root.hidden = true;
  if (els.under) { els.under.hidden = true; els.under.removeAttribute('src'); }
  document.body.classList.remove('charbg-on');
}
function syncCharSelectBg() {
  const slug = charBgDesiredSlug();
  if (slug === charBgActiveSlug) return;
  charBgActiveSlug = slug;
  if (!slug) { charBgHide(); return; }
  charBgActivate(slug);
}
window.addEventListener('resize', () => { if (charBgActiveSlug) charBgLayout(); });

function charSelectInfoHtml(c, chars) {
  if (!c) return '';
  const id = String(c.character_id || '').toUpperCase();
  const isRandom = !!c.is_random || id === 'RANDOM_CHARACTER' || id === 'ROTATING_CHARACTER';
  const base = CHAR_SELECT_INFO[id];
  const locDesc = CHARACTER_LOCALE[id + '.description'] || '';
  let descHtml = rich(locDesc);
  let hp = '';
  let gold = '';
  let relicId = '';
  let relicTitle = '';
  let relicDesc = '';
  let relicLocked = false;

  if (c.is_locked) {
    const unlockTpl = CHARACTER_LOCALE[id + '.unlockText'] || '';
    let prereq = '';
    const prevId = CHAR_UNLOCK_AFTER[id];
    if (prevId) {
      const prev = (chars || []).find((x) => String(x.character_id || '').toUpperCase() === prevId);
      if (prev && !prev.is_locked) prereq = textOnly(CHARACTER_LOCALE[prevId + '.title'] || '');
    }
    if (!prereq) prereq = textOnly(CHARACTER_LOCALE['LOCKED.title'] || '？？？');
    descHtml = rich(unlockTpl.replace(/\{Prerequisite\}/g, prereq));
    hp = '??/??';
    gold = '???';
    if (!isRandom && base && base.relic) {
      relicId = base.relic;
      relicTitle = t('CHARACTER_SELECT.lockedRelic.title', '未知遗物');
      relicDesc = t('CHARACTER_SELECT.lockedRelic.description', '这个角色的遗物还尚未被发现。');
      relicLocked = true;
    }
  } else if (isRandom) {
    hp = '??/??';
    gold = '???';
  } else if (base) {
    hp = `${base.hp}/${base.hp}`;
    gold = String(base.gold);
    if (base.relic) {
      relicId = base.relic;
      const tip = relicOptionTip(base.relic);
      relicTitle = tip ? tip.title : '';
      relicDesc = tip ? tip.desc : '';
    }
  }

  const stats = (hp || gold) ? `<div class="char-info-stats">
    ${hp ? `<span class="char-stat"><img src="${iconUrl('icons/icon_hp.png')}" alt="">${esc(hp)}</span>` : ''}
    ${gold ? `<span class="char-stat"><img src="${iconUrl('icons/icon_gold.png')}" alt="">${esc(gold)}</span>` : ''}
  </div>` : '';
  const relic = relicId ? `<div class="char-info-relic${relicLocked ? ' locked' : ''}">
    <img src="${iconUrl(`icons/relics/${relicIconSlug(relicId)}.png`)}" alt="" draggable="false" onerror="this.style.display='none'">
    <div class="char-info-relic-text">
      <div class="char-info-relic-name">${rich(relicTitle)}</div>
      <div class="char-info-relic-desc">${rich(relicDesc)}</div>
    </div>
  </div>` : '';

  return `<div class="char-info">
    ${stats}
    ${descHtml ? `<div class="char-info-desc">${descHtml}</div>` : ''}
    ${relic}
  </div>`;
}

/* NAscensionPanel / AscensionHelper：进阶等级、火焰图标和箭头显隐按反编译还原 */
const BLITZ_ASCENSION_KEY = { 0: '00', 1: '02', 2: '04', 3: '08', 4: '09', 5: '05' };
function charSelectAscensionHtml(cs, tinyBgUrl) {
  const max = Number(cs.max_ascension) || 0;
  if (max <= 0) return '';
  const mode = String(cs.mode || 'standard').toLowerCase();
  const level = Math.max(0, Math.min(max, Number(cs.ascension) || 0));
  const key = mode === 'blitz' ? (BLITZ_ASCENSION_KEY[level] || '00') : String(level).padStart(2, '0');
  const title = ASCENSION_LOCALE[`LEVEL_${key}.title`] || '';
  const desc = ASCENSION_LOCALE[`LEVEL_${key}.description`] || '';
  const arrowsVisible = mode !== 'dread';
  const showLeft = arrowsVisible && level > 0;
  const showRight = arrowsVisible && level < max;
  const canDec = cs.can_decrease_ascension != null ? !!cs.can_decrease_ascension : has('decrease_ascension');
  const canInc = cs.can_increase_ascension != null ? !!cs.can_increase_ascension : has('increase_ascension');
  const arrow = (dir, show, can, action) => {
    const act = show && can ? ` data-act='${esc(JSON.stringify({ action }))}'` : '';
    return gameArrowButtonHtml(dir, {
      hidden: !show,
      disabled: !show || !can,
      attrs: act,
      label: dir === 'left' ? '降低进阶' : '提高进阶',
      iconSrc: iconUrl(`icons/ascension_${dir}.png`),
    });
  };
  const icon = iconUrl(mode === 'blitz' ? 'icons/ascension_blitz.png' : 'icons/ascension_fire.png');
  const info = title || desc ? rich(`[b][gold]${title}[/gold][/b]\n${desc}`) : '';
  return `<div class="asc-panel${tinyBgUrl ? ' has-art' : ''}"${tinyBgUrl ? ` style="--cs-tiny:url('${esc(tinyBgUrl)}')"` : ''}>
    <div class="asc-row">
      ${arrow('left', showLeft, canDec, 'decrease_ascension')}
      <div class="asc-badge">
        <img class="asc-icon${mode === 'blitz' ? ' blitz' : ''}" src="${icon}" alt="" draggable="false">
        <span class="asc-level">${esc(String(level))}</span>
      </div>
      <div class="asc-info"><div class="asc-info-in">${info}</div></div>
      ${arrow('right', showRight, canInc, 'increase_ascension')}
    </div>
  </div>`;
}

function renderCharacterSelect() {
  const cs = state.character_select || {};
  const chars = cs.characters || [];
  const selected = chars.find((c) => c.is_selected) || chars.find((c) => String(c.character_id || '').toUpperCase() === String(cs.selected_character_id || '').toUpperCase()) || null;
  const info = charSelectInfoHtml(selected, chars);
  const selId = String((selected && selected.character_id) || '').toUpperCase();
  const titleHtml = selected
    ? (selected.is_locked
      ? rich(t('CHARACTER_SELECT.locked.title', '锁定'))
      : rich(CHARACTER_LOCALE[selId + '.title'] || selected.name || ''))
    : '选择角色';
  // 游戏原版选角界面贴图（九宫格底、按钮遮罩、选中金框、锁）：只在原画模式使用
  const artOn = originalArtEnabled();
  const fuzzyUrl = artOn ? artResourceUrl('images/ui/fuzzy_nine_patch_char_select') : '';
  const tinyUrl = artOn ? artResourceUrl('images/ui/tiny_nine_patch') : '';
  const maskUrl = artOn ? artResourceUrl('images/packed/character_select/char_select_button_mask') : '';
  const outlineUrl = artOn ? artResourceUrl('images/packed/character_select/char_select_outline') : '';
  const lockUrl = artOn ? artResourceUrl('images/packed/character_select/char_select_lock3') : '';
  const gridVars = [
    maskUrl ? `--cs-mask:url('${esc(maskUrl)}')` : '',
    outlineUrl ? `--cs-outline:url('${esc(outlineUrl)}')` : '',
  ].filter(Boolean).join(';');
  const list = chars.map((c) => {
    const portrait = charSelectPortrait(c);
    return `
    <div class="option char-option ${c.is_locked ? 'locked' : ''} ${c.is_selected ? 'selected' : ''}"
      ${c.is_locked ? '' : `data-act='${esc(JSON.stringify({ action: 'select_character', option_index: c.index }))}'`}
      aria-label="${esc(c.name)}">
      <span class="char-tile">${portrait ? `<img class="char-portrait" src="${portrait}" alt="${esc(c.name)}" draggable="false">` : ''}</span>
      ${c.is_locked && lockUrl ? `<img class="char-tile-lock" src="${esc(lockUrl)}" alt="" draggable="false" aria-hidden="true">` : ''}
    </div>`;
  }).join('');

  const footBack = has('close_main_menu_submenu')
    ? gameBackButtonHtml({ act: 'close_main_menu_submenu', label: '返回', disabled: busy })
    : '';
  const footMid = has('unready') ? actionBtn('unready', '取消准备') : '';
  const footConfirm = has('embark')
    ? gameConfirmButtonHtml({ act: 'embark', label: '确定', disabled: busy })
    : '';

  return `
    <div class="panel char-select-screen">
      <div class="cs-info-panel${fuzzyUrl ? ' has-art' : ''}"${fuzzyUrl ? ` style="--cs-nine:url('${esc(fuzzyUrl)}')"` : ''}>
        <div class="cs-info-inner">
          <h3 class="char-select-title">${titleHtml}</h3>
          ${info}
        </div>
      </div>
      ${charSelectAscensionHtml(cs, tinyUrl)}
      <div class="char-grid"${gridVars ? ` style="${gridVars}"` : ''}>${list}</div>
      <div class="char-actions">
        <div class="char-actions-back">${footBack}</div>
        <div class="char-actions-mid">${footMid}</div>
        <div class="char-actions-confirm">${footConfirm}</div>
      </div>
    </div>`;
}

/* 地图节点图标：直接从游戏本体 pck 里解出来的原图（public/icons/），类型认不出来才退回文字 */
const NODE_ICON = {
  Monster: { src: 'icons/map_monster.png', label: 'Monster' },
  Elite: { src: 'icons/map_elite.png', label: 'Elite' },
  RestSite: { src: 'icons/map_rest.png', label: 'Rest' },
  Rest: { src: 'icons/map_rest.png', label: 'Rest' },
  Shop: { src: 'icons/map_shop.png', label: 'Shop' },
  Event: { src: 'icons/map_unknown.png', label: 'Event' },
  Unknown: { src: 'icons/map_unknown.png', label: 'Unknown' },
  Treasure: { src: 'icons/map_chest.png', label: 'Treasure' },
  Chest: { src: 'icons/map_chest.png', label: 'Treasure' },
  Boss: { src: 'icons/map_chest_boss.png', label: 'Boss' },
  Neow: { src: 'icons/map_unknown.png', label: 'Neow' },
};

/* 当前节点光标：游戏按角色取 map_marker_<character>.png，铁甲战士是红色下箭头。
   其他角色也保留对应原图，换角色时不用再改代码。 */
const MAP_MARKER = {
  IRONCLAD: 'icons/map_marker_ironclad.png',
  SILENT: 'icons/map_marker_silent.png',
  DEFECT: 'icons/map_marker_defect.png',
  REGENT: 'icons/map_marker_regent.png',
  NECROBINDER: 'icons/map_marker_necrobinder.png',
  FOOL: 'icons/map_marker_fool.png',
};
function mapMarkerSrc() {
  const key = String((state && state.run && state.run.character_id) || 'IRONCLAD').toUpperCase();
  return iconUrl(MAP_MARKER[key] || MAP_MARKER.IRONCLAD);
}

/* 先古之民不是一个通用图标：游戏按本幕实际抽到的 Ancient 使用对应的头像。
   /api/save?path=acts.<act>.id&path=acts.<act>.rooms.ancient_id 只取需要的字段。 */
const ANCIENT_ICON_FILES = {
  neow: 'icons/ancient_node_neow.png',
  darv: 'icons/ancient_node_darv.png',
  orobas: 'icons/ancient_node_orobas.png',
  pael: 'icons/ancient_node_pael.png',
  tanx: 'icons/ancient_node_tanx.png',
  tezcatara: 'icons/ancient_node_tezcatara.png',
  vakuu: 'icons/ancient_node_vakuu.png',
  nonupeipe: 'icons/ancient_node_nonupeipe.png',
  zlatir: 'icons/ancient_node_zlatir.png',
};
/* 先古图标的原图像素尺寸，用于按原图 50% 设置容器大小 */
const ANCIENT_ICON_SIZES = {
  'icons/ancient_node_neow.png': [204, 166],
  'icons/ancient_node_darv.png': [203, 205],
  'icons/ancient_node_orobas.png': [185, 194],
  'icons/ancient_node_pael.png': [196, 202],
  'icons/ancient_node_tanx.png': [196, 200],
  'icons/ancient_node_tezcatara.png': [203, 183],
  'icons/ancient_node_vakuu.png': [190, 202],
  'icons/ancient_node_nonupeipe.png': [208, 204],
  'icons/ancient_node_zlatir.png': [190, 202],
};
/* 游戏里 Ancient 图标是「深色墨线 + 本幕地图底色的描边剪影」两层叠加：
   MapTraveledColor 上色主体，MapBgColor 上色 Outline。 */
const ACT_MAP_COLORS = {
  'ACT.OVERGROWTH': { bg: '#A78A67', ink: '#28231D' },
  'ACT.HIVE': { bg: '#9B9562', ink: '#27221C' },
  'ACT.GLORY': { bg: '#819A97', ink: '#1D1E2F' },
  'ACT.UNDERDOCKS': { bg: '#9F95A5', ink: '#180F24' },
};
let ancientIconFile = '';
let ancientIconSrc = '';
let ancientOutlineSrc = '';
let ancientHaloColor = '#9B9562';
let ancientInkColor = '#27221C';
let ancientIconKey = '';
let ancientIconPending = false;
let ancientIconPromise = null;
let ancientIconLoaded = false;
let ancientIconRetryAt = 0;

function fetchAncientAct(index) {
  const paths = ['current_act_index', `acts.${index}.id`, `acts.${index}.rooms.ancient_id`];
  return apiFetch('save?' + paths.map((p) => 'path=' + encodeURIComponent(p)).join('&'))
    .then((r) => (r.ok ? r.json() : null))
    .then((j) => (j && j.data) || null);
}

function loadAncientIcon() {
  if (!state || !state.run_id || !state.run) return;
  const key = `${state.run_id}:${state.run.act_id || ''}`;
  if (key !== ancientIconKey) {
    ancientIconKey = key;
    ancientIconFile = '';
    ancientIconSrc = '';
    ancientOutlineSrc = '';
    ancientHaloColor = '#9B9562';
    ancientInkColor = '#27221C';
    ancientIconLoaded = false;
    ancientIconRetryAt = 0;
  }
  if (ancientIconPending) return ancientIconPromise;
  if (ancientIconLoaded || Date.now() < ancientIconRetryAt) return null;
  ancientIconPending = true;
  const requested = Number(state.run.act_id);
  const hasRequested = Number.isInteger(requested) && requested >= 0;
  const first = hasRequested ? requested : 0;
  ancientIconPromise = fetchAncientAct(first)
    .then(async (data) => {
      if (!data) throw new Error('save unavailable');
      let actIndex = first;
      let actId = data[`acts.${actIndex}.id`];
      let raw = data[`acts.${actIndex}.rooms.ancient_id`];
      const fallback = Number(data.current_act_index);
      if ((!hasRequested || actId == null)
          && Number.isInteger(fallback) && fallback >= 0 && fallback !== actIndex) {
        const alt = await fetchAncientAct(fallback);
        if (alt && alt[`acts.${fallback}.id`] != null) {
          actIndex = fallback;
          actId = alt[`acts.${actIndex}.id`];
          raw = alt[`acts.${actIndex}.rooms.ancient_id`];
        }
      }
      const name = String(raw || '').replace(/^EVENT\./i, '').toLowerCase();
      ancientIconFile = ANCIENT_ICON_FILES[name] || '';
      ancientIconSrc = ancientIconFile ? iconUrl(ancientIconFile) : '';
      ancientOutlineSrc = ancientIconFile ? iconUrl(ancientIconFile.replace(/\.png$/i, '_outline.png')) : '';
      const colors = ACT_MAP_COLORS[actId] || {};
      ancientHaloColor = colors.bg || '#9B9562';
      ancientInkColor = colors.ink || '#27221C';
      ancientIconLoaded = true;
    })
    .catch(() => {
      ancientIconRetryAt = Date.now() + 15000;
    })
    .finally(() => {
      ancientIconPending = false;
      ancientIconPromise = null;
      if (state) render();
    });
  return ancientIconPromise;
}

/* 地图最上方的 Boss 节点在游戏里用的是当前 Boss 的专属头像，
   不是通用的 map_chest_boss。复用顶栏的 bossIcon() 映射。 */
function bossIconSrc() {
  return bossIcon(state && state.run && state.run.boss_id) || iconUrl('icons/map_chest_boss.png');
}

/* 已走过的 ? 房间会从存档历史里拿到真实类型；当前房间还没写进历史时按实况屏幕判断。
   历史提示框需要完整记录（血量/金币/动作/奖励），这里直接从 save?path=… 读当前幕历史，
   不需要改变后端接口；只有当前幕的已访问节点签名变化时才重新拉取。 */
let mapHistory = {};
let mapHistoryGameMode = '';
let mapHistoryRun = '';
let mapHistorySig = '';
let mapHistoryNeedsRetry = false;
let mapHistoryAt = 0;
let mapHistoryRetryAt = 0;
let mapHistoryPending = false;

function normalizeHistoryRoomType(raw) {
  const s = String(raw || '').toLowerCase();
  if (s === 'monster' || s === 'enemy') return 'Monster';
  if (s === 'elite') return 'Elite';
  if (s === 'boss') return 'Boss';
  if (s === 'rest_site' || s === 'restsite' || s === 'rest') return 'RestSite';
  if (s === 'shop' || s === 'merchant') return 'Shop';
  if (s === 'treasure' || s === 'chest') return 'Treasure';
  if (s === 'event' || s === 'ancient') return 'Event';
  return raw ? 'Unknown' : null;
}

function normalizeHistoryMapPointType(raw) {
  const s = String(raw || '').toLowerCase();
  if (s === 'monster' || s === 'enemy') return 'Monster';
  if (s === 'elite') return 'Elite';
  if (s === 'boss') return 'Boss';
  if (s === 'rest_site' || s === 'restsite' || s === 'rest') return 'RestSite';
  if (s === 'shop' || s === 'merchant') return 'Shop';
  if (s === 'treasure' || s === 'chest') return 'Treasure';
  if (s === 'ancient') return 'Ancient';
  if (s === 'unknown' || s === 'event') return 'Unknown';
  return raw ? String(raw) : '';
}

function mapHistoryStateSignature() {
  const map = state && state.map;
  if (!map || !Array.isArray(map.nodes)) return 'no-map';
  return map.nodes
    .filter((n) => n && (n.visited || n.is_current))
    .map((n) => `${n.row}:${n.col}:${n.is_current ? 1 : 0}:${n.node_type || ''}`)
    .sort()
    .join(',');
}

function chooseMapHistoryOffset(coords, history, nodeTypes) {
  const maxOffset = Math.max(0, Math.min(coords.length, coords.length - history.length + 1));
  let bestOffset = 0;
  let bestScore = -1;
  for (let offset = 0; offset <= maxOffset && offset < 3; offset++) {
    let matched = 0;
    let score = 0;
    const count = Math.min(history.length, coords.length - offset);
    for (let i = 0; i < count; i++) {
      const c = coords[i + offset];
      if (!c) continue;
      const pointType = normalizeHistoryMapPointType(history[i] && history[i].map_point_type);
      const nodeType = nodeTypes[`${c.row}:${c.col}`];
      if (!pointType || !nodeType) continue;
      matched += 1;
      if (nodeType === pointType || nodeType === 'Unknown') score += 1;
    }
    const ratio = matched ? score / matched : 0;
    if (ratio > bestScore + 0.001) {
      bestScore = ratio;
      bestOffset = offset;
    }
  }
  return bestOffset;
}

function buildMapHistoryFromSave(data) {
  const out = {};
  const historyRoot = data && data.map_point_history;
  const currentAct = Number(data && data.current_act_index);
  let history = [];
  let priorFloor = 0;
  if (Array.isArray(historyRoot) && historyRoot.length) {
    if (Array.isArray(historyRoot[0])) {
      const actIndex = Number.isInteger(currentAct) && currentAct >= 0 && currentAct < historyRoot.length
        ? currentAct
        : historyRoot.length - 1;
      for (let i = 0; i < actIndex; i++) {
        if (Array.isArray(historyRoot[i])) priorFloor += historyRoot[i].length;
      }
      history = historyRoot[actIndex] || [];
    } else {
      history = historyRoot;
    }
  }
  const coords = Array.isArray(data && data.visited_map_coords) ? data.visited_map_coords : [];
  const playerId = data && Array.isArray(data.players) && data.players[0]
    ? data.players[0].net_id
    : null;
  const nodeTypes = {};
  ((state && state.map && state.map.nodes) || []).forEach((n) => {
    if (n) nodeTypes[`${n.row}:${n.col}`] = n.node_type;
  });
  const offset = chooseMapHistoryOffset(coords, history, nodeTypes);
  const count = Math.min(history.length, Math.max(0, coords.length - offset));
  for (let i = 0; i < count; i++) {
    const coord = coords[i + offset];
    const entry = history[i];
    if (!coord || !entry || !Array.isArray(entry.rooms) || !entry.rooms.length) continue;
    const room = entry.rooms[0] || {};
    const roomType = normalizeHistoryRoomType(room.room_type);
    if (!roomType) continue;
    const statsRaw = entry.player_stats;
    let stats = null;
    if (Array.isArray(statsRaw)) {
      stats = statsRaw.find((s) => s && String(s.player_id) === String(playerId)) || statsRaw[0] || null;
    } else if (statsRaw && typeof statsRaw === 'object') {
      stats = statsRaw;
    }
    const row = Number(coord.row);
    const col = Number(coord.col);
    if (!Number.isInteger(row) || !Number.isInteger(col)) continue;
    out[`${row}:${col}`] = {
      row,
      col,
      floor: priorFloor + row + 1,
      map_point_type: normalizeHistoryMapPointType(entry.map_point_type) || normalizeHistoryMapPointType(room.room_type),
      room_type: roomType,
      rooms: entry.rooms,
      player_stats: stats,
      game_mode: data && data.game_mode,
    };
  }
  return out;
}

function loadMapHistory() {
  if (!state) return;
  const runId = String(state.run_id || (state.run && state.run.run_id) || '');
  if (!runId) return;
  if (mapHistoryRun !== runId) {
    mapHistoryRun = runId;
    mapHistory = {};
    mapHistoryGameMode = '';
    mapHistorySig = '';
    mapHistoryNeedsRetry = false;
    mapHistoryAt = 0;
    mapHistoryRetryAt = 0;
    mapHistoryPending = false;
  }
  const now = Date.now();
  if (mapHistoryPending || now < mapHistoryRetryAt) return;
  const sig = mapHistoryStateSignature();
  if (mapHistorySig === sig && !mapHistoryNeedsRetry) return;
  if (mapHistoryAt && now - mapHistoryAt < 500) return;
  mapHistoryAt = now;
  mapHistoryPending = true;
  const fields = ['map_point_history', 'current_act_index', 'players', 'game_mode', 'visited_map_coords'];
  apiFetch('save?' + fields.map((f) => 'path=' + encodeURIComponent(f)).join('&'))
    .then((r) => (r.ok ? r.json() : null))
    .then((j) => {
      if (!j || !j.ok || !j.data) throw new Error('map history unavailable');
      const next = buildMapHistoryFromSave(j.data);
      mapHistory = next;
      mapHistoryGameMode = String(j.data.game_mode || '');
      mapHistorySig = sig;
      const pastKeys = ((state && state.map && state.map.nodes) || [])
        .filter((n) => n && n.visited && !n.is_current)
        .map((n) => `${n.row}:${n.col}`);
      mapHistoryNeedsRetry = pastKeys.some((key) => !next[key]);
      if (mapHistoryNeedsRetry) mapHistoryRetryAt = Date.now() + 1200;
    })
    .catch(() => {
      mapHistoryRetryAt = Date.now() + 15000;
    })
    .finally(() => {
      mapHistoryPending = false;
      if (state) render();
    });
}

function mapHistoryEntryFor(node) {
  if (!node) return null;
  return mapHistory[`${node.row}:${node.col}`] || null;
}

function mapHistoryDetailFor(node) {
  if (!node || !node.visited || node.is_current) return null;
  const entry = mapHistoryEntryFor(node);
  return entry && entry.player_stats ? entry : null;
}

function mapHistoryType(node) {
  if (!node || node.node_type !== 'Unknown') return null;
  if (node.is_current) {
    const live = resolvedUnknownRoomType();
    if (live) return live;
  }
  const entry = mapHistoryEntryFor(node);
  if (!entry) return null;
  return typeof entry === 'string' ? entry : entry.room_type || null;
}

function nodeIcon(type, resolved, n) {
  if (type === 'Ancient') {
    if (!ancientIconSrc) return '·';
    const outline = ancientOutlineSrc || (ancientIconFile ? iconUrl(ancientIconFile.replace(/\.png$/i, '_outline.png')) : '');
    const sz = ANCIENT_ICON_SIZES[ancientIconFile] || [204, 204];
    const w = sz[0] / 2;
    const h = sz[1] / 2;
    return `<span class="ancient-node-icon" role="img" aria-label="先古之民" style="width:${w}px;height:${h}px;--ancient-halo:${ancientHaloColor};--ancient-ink:${ancientInkColor};--ancient-mask:url('${ancientIconSrc}');--ancient-outline-mask:url('${outline}')"><i class="ancient-halo"></i><i class="ancient-ink"></i></span>`;
  }
  const alt = type === 'Unknown' && resolved ? roomLabel(resolved, true) : roomLabel(type, true);
  if (type === 'Boss') {
    const src = bossNodeIconSrc(n);
    return `<img class="node-icon boss boss-big" src="${src}" alt="${esc(alt)}" draggable="false" />`;
  }
  let it = type === 'Unknown' && resolved ? UNKNOWN_ROOM_ICON[resolved] : null;
  if (!it) it = NODE_ICON[type];
  if (!it) return '·';
  const src = iconUrl(it.src);
  const cls = type === 'Unknown' && !resolved ? 'node-icon unknown' : 'node-icon';
  return `<img class="${cls}" src="${src}" alt="${esc(alt)}" draggable="false" />`;
}

const MAP_LEGEND_KEYS = {
  Monster: 'LEGEND_ENEMY', Elite: 'LEGEND_ELITE', RestSite: 'LEGEND_REST',
  Shop: 'LEGEND_MERCHANT', Unknown: 'LEGEND_UNKNOWN', Treasure: 'LEGEND_TREASURE',
  Boss: 'LEGEND_BOSS', Ancient: 'LEGEND_ANCIENT',
};

function mapBossTipName() {
  const run = (state && state.run) || {};
  const ids = Array.isArray(run.boss_ids) && run.boss_ids.length ? run.boss_ids : [run.boss_id];
  const id = ids.find(Boolean);
  if (!id) return '';
  const base = String(id).replace(/^ENCOUNTER\./i, '');
  return ENCOUNTER_LOCALE[base + '.title'] || bossName(id) || base;
}

function mapLegendTip(type) {
  const legendKey = MAP_LEGEND_KEYS[type] || MAP_LEGEND_KEYS.Unknown;
  const title = roomLabel(type, true) || t(legendKey + '.hoverTip.title', '') || t(legendKey + '.hoverTip.title', '');
  let desc = t(legendKey + '.hoverTip.description', '');
  if (type === 'Boss') {
    const boss = mapBossTipName();
    if (boss) {
      const extra = t('BOSS.description', '在这个阶段的终点，你将和[gold]{BossName}[/gold]战斗。')
        .replace('{BossName}', boss);
      desc = desc ? desc + '\n\n' + extra : extra;
    }
  }
  return { title, desc };
}

function mapLegendTipAttrs(type) {
  const tip = mapLegendTip(type);
  return ` data-tip-title="${esc(tip.title)}" data-tip-desc="${esc(tip.desc)}" data-tip-kind="map" data-tip-static="1"`;
}

const MAP_HISTORY_ROOM_KEYS = {
  Shop: 'ROOM_MERCHANT', Treasure: 'ROOM_TREASURE', RestSite: 'ROOM_REST',
  Monster: 'ROOM_ENEMY', Elite: 'ROOM_ELITE', Boss: 'ROOM_BOSS', Ancient: 'ROOM_ANCIENT',
};
const MAP_HISTORY_UNKNOWN_ROOM_KEYS = {
  Monster: 'ROOM_UNKNOWN_ENEMY', Treasure: 'ROOM_UNKNOWN_TREASURE',
  Shop: 'ROOM_UNKNOWN_MERCHANT', Elite: 'ROOM_UNKNOWN_ELITE', Event: 'ROOM_EVENT',
};
const MAP_HISTORY_ICONS = {
  gold: () => iconUrl('icons/history_gold.png'),
  card: () => iconUrl('icons/history_card.png'),
  chest: () => iconUrl('icons/history_chest.png'),
  potion: () => iconUrl('icons/history_potion.png'),
};

function historyField(obj, ...names) {
  if (!obj || typeof obj !== 'object') return null;
  for (const name of names) {
    if (obj[name] !== undefined && obj[name] !== null) return obj[name];
  }
  return null;
}

function historyModelSuffix(ref) {
  const text = String(ref || '');
  return text.includes('.') ? text.slice(text.lastIndexOf('.') + 1) : text;
}

function historyLocalizedEventTitle(ref) {
  const base = historyModelSuffix(ref);
  return LOCALE[base + '.title'] || base;
}

function historyLocalizedEncounterTitle(ref) {
  const base = historyModelSuffix(ref);
  return ENCOUNTER_LOCALE[base + '.title'] || base;
}

function historyCardTitle(card) {
  if (card == null) return '';
  if (typeof card === 'string') return historyModelTitle(card);
  const id = historyField(card, 'id', 'card_id', 'CardId') || '';
  const base = historyModelSuffix(id);
  const title = CARD_LOCALE[base + '.title'] || base;
  const level = Number(historyField(card, 'current_upgrade_level', 'upgrade_level', 'UpgradeLevel') || 0);
  if (level > 0) return title + (level > 1 ? `+${level}` : '+');
  return title;
}

function historyModelTitle(ref) {
  if (ref && typeof ref === 'object') return historyCardTitle(ref);
  const text = String(ref || '');
  if (!text) return '';
  const upper = text.toUpperCase();
  const base = historyModelSuffix(text);
  if (upper.startsWith('CARD.')) return CARD_LOCALE[base + '.title'] || base;
  if (upper.startsWith('RELIC.')) return RELIC_LOCALE[base + '.title'] || base;
  if (upper.startsWith('POTION.')) return POTION_LOCALE[base + '.title'] || base;
  if (upper.startsWith('ENCHANTMENT.')) return ENCHANTMENT_LOCALE[base + '.title'] || base;
  if (upper.startsWith('CHARACTER.')) {
    return CHARACTER_LOCALE[base + '.shortTitle'] || CHARACTER_LOCALE[base + '.title'] || base;
  }
  if (upper.startsWith('EVENT.')) return historyLocalizedEventTitle(text);
  if (upper.startsWith('ENCOUNTER.')) return historyLocalizedEncounterTitle(text);
  return LOCALE[text + '.title'] || base;
}

function historyLocRefText(ref) {
  if (!ref) return '';
  if (typeof ref === 'string') return ref;
  if (ref && typeof ref === 'object') {
    const key = historyField(ref, 'key', 'Key', 'text_key', 'TextKey');
    const table = String(historyField(ref, 'table', 'Table', 'loc_table', 'LocTable') || '').toLowerCase();
    if (key) {
      const k = String(key);
      if (table === 'relics') return RELIC_LOCALE[k] || k;
      if (table === 'cards') return CARD_LOCALE[k] || k;
      if (table === 'potions') return POTION_LOCALE[k] || k;
      if (table === 'encounters') return ENCOUNTER_LOCALE[k] || k;
      if (table === 'ascension') return ASCENSION_LOCALE[k] || LOCALE[k] || k;
      return LOCALE[k] || RELIC_LOCALE[k] || CARD_LOCALE[k] || k;
    }
    const id = historyField(ref, 'id', 'model_id');
    if (id) return historyModelTitle(id);
    if (ref.title) return historyLocRefText(ref.title);
  }
  return String(ref);
}

function historyLocLine(icon, key, fallback, vars) {
  let text = String(t(key, fallback) || fallback || key);
  text = text.replace(/\{Icon\}/g, '');
  for (const [name, value] of Object.entries(vars || {})) {
    text = text.replace(new RegExp(`\\{${name}\\}`, 'g'), String(value));
  }
  text = text.replace(/\{[A-Za-z0-9_]+\}/g, '').trim();
  return { icon, text };
}

function historyAsHtmlList(lines, multi) {
  if (!lines.length) return '';
  const itemHtml = (line) => {
    const src = line.icon && MAP_HISTORY_ICONS[line.icon] ? MAP_HISTORY_ICONS[line.icon]() : '';
    const ico = src ? `<img class="hist-ico" src="${src}" alt="" draggable="false" />` : '';
    return `<div class="map-hist-item">${ico}<span>${rich(line.text)}</span></div>`;
  };
  if (!multi || lines.length <= 5) {
    return `<div class="map-hist-items">${lines.map(itemHtml).join('')}</div>`;
  }
  const split = Math.max(5, Math.ceil(lines.length / 2));
  const left = lines.slice(0, split);
  const right = lines.slice(split);
  return `<div class="map-hist-items multi"><div class="map-hist-col">${left.map(itemHtml).join('')}</div>`
    + `<div class="map-hist-col">${right.map(itemHtml).join('')}</div></div>`;
}

function historyMapPointRoomTitle(entry) {
  const pointType = entry.map_point_type || '';
  let key = '';
  if (pointType === 'Unknown') {
    key = MAP_HISTORY_UNKNOWN_ROOM_KEYS[entry.room_type] || '';
  } else {
    key = MAP_HISTORY_ROOM_KEYS[pointType] || '';
  }
  if (!key) return '';
  return t(key + '.title', roomLabel(entry.room_type, true) || '');
}

function historyRoomModelTitle(entry) {
  const room = (entry.rooms || [])[0] || {};
  const modelId = room.model_id;
  if (!modelId) return '';
  const roomType = normalizeHistoryRoomType(room.room_type) || entry.room_type;
  if (roomType === 'Event') return historyLocalizedEventTitle(modelId);
  if (roomType === 'Monster' || roomType === 'Elite' || roomType === 'Boss') {
    return historyLocalizedEncounterTitle(modelId);
  }
  return '';
}

function blitzMerchantChoiceTitle(choice) {
  const rawType = historyField(choice, 'type', 'Type', 'entry_type') || '';
  const snake = String(rawType)
    .replace(/([a-z0-9])([A-Z])/g, '$1_$2')
    .replace(/[\s-]+/g, '_')
    .toLowerCase();
  const key = `MERCHANT.blitz.${snake}_entry.title`;
  let title = t(key, snake);
  if (snake === 'glam') {
    title = title.replace('{Enchantment}', historyModelTitle('ENCHANTMENT.GLAM'));
  } else if (snake === 'card_enchant') {
    const mid = historyField(choice, 'model_id', 'ModelId');
    title = title.replace('{Enchantment}', historyModelTitle(mid));
  } else if (snake === 'prismatic_card_reward') {
    const mid = historyField(choice, 'model_id', 'ModelId') || '';
    const base = historyModelSuffix(mid);
    const character = CHARACTER_LOCALE[base + '.shortTitle'] || CHARACTER_LOCALE[base + '.title'] || base;
    title = title.replace('{Character}', character);
  }
  return title;
}

function mapHistoryTipHtml(entry) {
  const ps = entry.player_stats || {};
  const showGold = String(entry.game_mode || mapHistoryGameMode || (state && state.run && state.run.game_mode) || '')
    .toLowerCase() !== 'blitz';
  const floor = entry.floor != null ? entry.floor : Number(entry.row || 0) + 1;
  const title = t('MAP_POINT_HISTORY.header', '第{FloorNum}层').replace('{FloorNum}', String(floor));
  const playerTpl = showGold
    ? t('MAP_POINT_HISTORY.player_stats', '[red]{HP}/{MaxHP}生命[/red]    [gold]{Gold}金币[/gold]')
    : t('MAP_POINT_HISTORY.player_stats_no_gold', '[red]{HP}/{MaxHP}生命[/red]');
  const playerLine = playerTpl
    .replace('{HP}', String(ps.current_hp != null ? ps.current_hp : 0))
    .replace('{MaxHP}', String(ps.max_hp != null ? ps.max_hp : 0))
    .replace('{Gold}', String(ps.current_gold != null ? ps.current_gold : 0));
  const roomTypeTitle = historyMapPointRoomTitle(entry);
  const modelTitle = historyRoomModelTitle(entry);
  const roomLine = roomTypeTitle + (modelTitle ? `: ${modelTitle}` : '');

  const actions = [];
  const addAction = (line) => actions.push(line);
  const addChoiceAction = (choiceText, chosen) => {
    if (!choiceText) return;
    addAction(chosen
      ? historyLocLine(null, 'MAP_POINT_HISTORY.chose', '选择了{Choice}', { Choice: choiceText })
      : historyLocLine(null, 'MAP_POINT_HISTORY.skipped', '跳过了{Choice}', { Choice: choiceText }));
  };

  if (entry.map_point_type === 'Ancient') {
    const choices = Array.isArray(ps.ancient_choice) ? ps.ancient_choice : [];
    choices.forEach((choice) => {
      const titleRef = historyField(choice, 'title', 'Title');
      addChoiceAction(historyLocRefText(titleRef), !!(historyField(choice, 'was_chosen', 'WasChosen')));
    });
  } else {
    const hasEventRoom = (entry.rooms || []).some((r) => normalizeHistoryRoomType(r && r.room_type) === 'Event');
    if (hasEventRoom && Array.isArray(ps.event_choices)) {
      ps.event_choices.forEach((choice) => {
        addChoiceAction(historyLocRefText(historyField(choice, 'title', 'Title')), true);
      });
    }
  }
  (Array.isArray(ps.rest_site_choices) ? ps.rest_site_choices : []).forEach((raw) => {
    const name = t('OPTION_' + String(raw || '').toUpperCase() + '.name', '');
    if (name) addChoiceAction(name, true);
  });
  const combatRoom = (entry.rooms || []).find((r) => {
    const rt = normalizeHistoryRoomType(r && r.room_type);
    return rt === 'Monster' || rt === 'Elite' || rt === 'Boss';
  });
  if (ps.is_affected_by_fur_coat) {
    const furText = (RELIC_LOCALE['FUR_COAT.historyEntry'] || '敌人们受到了{Title}的影响。')
      .replace('{Title}', RELIC_LOCALE['FUR_COAT.title'] || '皮草大衣');
    addAction({ icon: null, text: furText });
  }
  if (Number(ps.max_hp_lost) > 0) {
    addAction(historyLocLine(null, 'MAP_POINT_HISTORY.maxHpLost', '[red]失去了{HP}最大生命[/red]', { HP: ps.max_hp_lost }));
  }
  if (Number(ps.damage_taken) > 0 || combatRoom) {
    addAction(historyLocLine(null, 'MAP_POINT_HISTORY.damageTaken', '[red]{Damage}点伤害[/red]', {
      Damage: ps.damage_taken != null ? ps.damage_taken : 0,
    }));
  }
  if (Number(ps.max_hp_gained) > 0) {
    addAction(historyLocLine(null, 'MAP_POINT_HISTORY.maxHpGained', '[green]获得了{HP}最大生命[/green]', { HP: ps.max_hp_gained }));
  }
  if (Number(ps.hp_healed) > 0) {
    addAction(historyLocLine(null, 'MAP_POINT_HISTORY.healed', '[green]回复了{HP}点生命[/green]', { HP: ps.hp_healed }));
  }
  if (combatRoom) {
    addAction(historyLocLine(null, 'MAP_POINT_HISTORY.turnsTaken', '{Turns}回合', {
      Turns: combatRoom.turns_taken != null ? combatRoom.turns_taken : 0,
    }));
  }
  (Array.isArray(ps.completed_quests) ? ps.completed_quests : []).forEach((quest) => {
    addAction(historyLocLine(null, 'MAP_POINT_HISTORY.questCompleted', '完成了 {Quest} 任务。', {
      Quest: historyModelTitle(quest),
    }));
  });
  (Array.isArray(ps.potion_used) ? ps.potion_used : []).forEach((potion) => {
    addAction(historyLocLine('potion', 'HISTORY_ENTRY.used', '{Icon}{Title}被使用。', {
      Title: historyModelTitle(potion),
    }));
  });
  (Array.isArray(ps.potion_discarded) ? ps.potion_discarded : []).forEach((potion) => {
    addAction(historyLocLine('potion', 'HISTORY_ENTRY.removed', '{Icon}{Title}被移除。', {
      Title: historyModelTitle(potion),
    }));
  });
  if (showGold && Number(ps.gold_spent) > 0) {
    addAction(historyLocLine(null, 'HISTORY_ENTRY.goldSpent', '花费{Amount}金币', { Amount: ps.gold_spent }));
  }
  if (showGold && Number(ps.gold_lost) > 0) {
    addAction(historyLocLine(null, 'HISTORY_ENTRY.goldLost', '失去{Amount}金币', { Amount: ps.gold_lost }));
  }
  if (showGold && Number(ps.gold_stolen) > 0) {
    addAction(historyLocLine('gold', 'HISTORY_ENTRY.goldStolen', '{Amount}金币被偷走', { Amount: ps.gold_stolen }));
  }

  const rewards = [];
  const skipped = [];
  const pushObtained = (icon, title, toSkipped) => {
    if (!title) return;
    const line = historyLocLine(icon, 'HISTORY_ENTRY.obtained', '{Icon}{Title}', { Title: title });
    (toSkipped ? skipped : rewards).push(line);
  };
  if (showGold && Number(ps.gold_gained) > 0) {
    rewards.push(historyLocLine('gold', 'HISTORY_ENTRY.goldGained', '{Icon}{Amount}金币', { Amount: ps.gold_gained }));
  }
  (Array.isArray(ps.blitz_merchant_choices) ? ps.blitz_merchant_choices : []).forEach((choice) => {
    pushObtained('gold', blitzMerchantChoiceTitle(choice),
      !(historyField(choice, 'was_picked', 'wasPicked', 'WasPicked')));
  });
  (Array.isArray(ps.cards_gained) ? ps.cards_gained : []).forEach((card) => {
    pushObtained('card', historyCardTitle(card), false);
  });
  (Array.isArray(ps.card_choices) ? ps.card_choices : []).forEach((choice) => {
    if (!historyField(choice, 'was_picked', 'wasPicked', 'WasPicked')) {
      pushObtained('card', historyCardTitle(historyField(choice, 'card', 'Card')), true);
    }
  });
  (Array.isArray(ps.relic_choices) ? ps.relic_choices : []).forEach((choice) => {
    pushObtained('chest', historyModelTitle(historyField(choice, 'choice', 'Choice')),
      !historyField(choice, 'was_picked', 'wasPicked', 'WasPicked'));
  });
  (Array.isArray(ps.potion_choices) ? ps.potion_choices : []).forEach((choice) => {
    pushObtained('potion', historyModelTitle(historyField(choice, 'choice', 'Choice')),
      !historyField(choice, 'was_picked', 'wasPicked', 'WasPicked'));
  });
  (Array.isArray(ps.cards_removed) ? ps.cards_removed : []).forEach((card) => {
    if (!card) return;
    rewards.push(historyLocLine('card', 'HISTORY_ENTRY.removed', '{Icon}{Title}被移除。', {
      Title: historyCardTitle(card),
    }));
  });
  (Array.isArray(ps.relics_removed) ? ps.relics_removed : []).forEach((relic) => {
    rewards.push(historyLocLine('chest', 'HISTORY_ENTRY.removed', '{Icon}{Title}被移除。', {
      Title: historyModelTitle(relic),
    }));
  });
  (Array.isArray(ps.upgraded_cards) ? ps.upgraded_cards : []).forEach((card) => {
    rewards.push(historyLocLine('card', 'HISTORY_ENTRY.upgraded', '{Icon}{Title}被升级。', {
      Title: historyModelTitle(card),
    }));
  });
  (Array.isArray(ps.downgraded_cards) ? ps.downgraded_cards : []).forEach((card) => {
    rewards.push(historyLocLine('card', 'HISTORY_ENTRY.downgraded', '{Icon}{Title}被降级了。', {
      Title: historyModelTitle(card),
    }));
  });
  (Array.isArray(ps.cards_enchanted) ? ps.cards_enchanted : []).forEach((item) => {
    if (!item) return;
    rewards.push(historyLocLine('card', 'HISTORY_ENTRY.enchanted', '{Icon}{Title1}增加了[purple]{Title2}[/purple]附魔。', {
      Title1: historyCardTitle(historyField(item, 'card', 'Card')),
      Title2: historyModelTitle(historyField(item, 'enchantment', 'Enchantment')),
    }));
  });
  (Array.isArray(ps.cards_transformed) ? ps.cards_transformed : []).forEach((item) => {
    if (!item) return;
    rewards.push(historyLocLine('card', 'HISTORY_ENTRY.transformed', '{Icon}{Title1}变化为{Title2}。', {
      Title1: historyCardTitle(historyField(item, 'original_card', 'OriginalCard')),
      Title2: historyCardTitle(historyField(item, 'final_card', 'FinalCard')),
    }));
  });

  const actionHtml = actions.length
    ? actions.map((line) => {
      const src = line.icon && MAP_HISTORY_ICONS[line.icon] ? MAP_HISTORY_ICONS[line.icon]() : '';
      const ico = src ? `<img class="hist-ico" src="${src}" alt="" draggable="false" />` : '';
      return `<div class="map-hist-action">${ico}<span>${rich(line.text)}</span></div>`;
    }).join('')
    : '';
  const rewardHtml = rewards.length
    ? `<div class="map-hist-section"><div class="map-hist-header">${rich(t('HISTORY_ENTRY.rewardsHeader', '奖励：'))}</div>${historyAsHtmlList(rewards, true)}</div>`
    : '';
  const skippedHtml = skipped.length
    ? `<div class="map-hist-section"><div class="map-hist-header">${rich(t('HISTORY_ENTRY.skippedHeader', '跳过：'))}</div>${historyAsHtmlList(skipped, true)}</div>`
    : '';
  return `<div class="hovertip-title map-hist-title">${rich(title)}</div>`
    + `<div class="map-hist-player">${rich(playerLine)}</div>`
    + (roomLine ? `<div class="map-hist-room">${rich(roomLine)}</div>` : '')
    + (actionHtml ? `<div class="map-hist-actions">${actionHtml}</div>` : '')
    + rewardHtml + skippedHtml;
}

function mapLegend() {
  const legend = ['Monster', 'Elite', 'RestSite', 'Shop', 'Unknown', 'Treasure', 'Boss']
    .map((type) => `<span class="chip"${mapLegendTipAttrs(type)}><img src="${type === 'Boss' ? bossIconSrc() : iconUrl(NODE_ICON[type].src)}" alt="" /><i>${esc(roomLabel(type))}</i></span>`).join('');
  return `<div class="chips">${legend}</div>`;
}

/* 地图棋盘：主界面和「随时看地图」弹层共用一套画法。
   interactive=false 时只画不点（缓存的地图、或者不在 MAP 界面时）。 */
function mapBoard(map, interactive) {
  loadMapHistory();
  loadAncientIcon();
  map = map || {};
  const nodes = map.nodes || [];
  const avail = map.available_nodes || [];
  // 节点本身不再带 index（新版 Mod 用 row/col 定位），可选的 index 只在 available_nodes 里，
  // 所以按坐标把两者对上，顺带兼容旧版只有 index 的返回。
  const availByPos = new Map(avail.filter((n) => n && n.row !== undefined).map((n) => [`${n.row}:${n.col}`, n]));
  const availByIdx = new Map(avail.filter((n) => n && n.index !== undefined).map((n) => [n.index, n]));
  // 游戏给的列坐标可能不是从 0 起步（这层只用到 1..6），按实际占用范围收紧，
  // 否则左边会白空一整列。行列都按当前这层的实际数据算，不写死 map.cols。
  const colUsed = nodes.map((n) => n.col).filter((c) => typeof c === 'number');
  const firstCol = colUsed.length ? Math.min(...colUsed) : 0;
  const cols = colUsed.length ? Math.max(...colUsed) - firstCol + 1 : (map.cols || 7);
  const maxRow = Math.max(...nodes.map((n) => n.row), map.rows || 0);

  const cells = nodes.map((n) => {
    const hit = availByPos.get(`${n.row}:${n.col}`) || (n.index !== undefined ? availByIdx.get(n.index) : null);
    const optIndex = hit ? hit.index : (n.is_available && n.index !== undefined ? n.index : undefined);
    /* 当前节点即使也被列在 available_nodes 里，也优先按“当前位置”显示蓝色发光，
       不能再套绿色可选样式（否则当前节点和后续节点看起来一样）。 */
    const isAvail = optIndex !== undefined && !n.is_current;
    const cls = ['map-cell', 'map-node'];
    if (n.visited) cls.push('visited');
    if (n.is_current) cls.push('here');
    if (isAvail) cls.push('avail');
    const resolved = n.visited || n.is_current ? mapHistoryType(n) : null;
    const glyph = nodeIcon(n.node_type, resolved, n);
    /* 游戏里只有普通节点在走过之后画手绘圈；先古和 Boss 节点不画。 */
    const ring = n.visited && n.node_type !== 'Ancient' && n.node_type !== 'Boss'
      ? '<span class="map-visited-ring" aria-hidden="true"></span>' : '';
    const here = n.is_current
      ? `<span class="map-here-marker" aria-hidden="true"><img src="${mapMarkerSrc()}" alt="" draggable="false" /></span>` : '';
    const title = mapNodeTitle(n, resolved);
    const act = isAvail && interactive ? `data-act='${esc(JSON.stringify({ action: 'choose_map_node', option_index: optIndex }))}'` : '';
    // 普通地图按游戏逻辑：只有已走过且非当前节点才有历史提示框；当前/未走节点只保留图标缩放动画。
    const historyTip = mapHistoryDetailFor(n)
      ? ` data-tip-history="${n.row}:${n.col}" data-tip-kind="map" data-tip-static="1"` : '';
    // 游戏里每个可选节点初始相位随机（Rng.Chaotic.NextFloat），这里按坐标生成稳定相位，
    // 既接近原版不完全同步的呼吸，也避免每次重渲染时动画跳回起点。
    const phase = isAvail ? ((((Number(n.row) || 0) + 1) * 73856093) ^ (((Number(n.col) || 0) + 1) * 19349663)) >>> 0 : 0;
    const pulseDelay = isAvail ? `;--pulse-delay:-${((phase % 1571) / 1000).toFixed(3)}s` : '';
    return `<div class="${cls.join(' ')}" data-row="${n.row}" data-col="${n.col}" style="grid-row:${maxRow - n.row + 1};grid-column:${n.col - firstCol + 1}${pulseDelay}" aria-label="${esc(title)}"${historyTip} ${act}>${ring}${glyph}${here}</div>`;
  }).join('');

  // 图标按原图 50% 显示后，普通行高 50px、行间距 16px（足够容纳 59px 的手绘圈）；
  // 有先古之民的那一行再单独加高，避免 100px 左右的先古图标压到上下节点。
  const ancientRows = new Set(nodes.filter((n) => n.node_type === 'Ancient').map((n) => n.row));
  const bossRows = new Set(nodes.filter((n) => n.node_type === 'Boss').map((n) => n.row));
  const rowHeights = Array.from({ length: maxRow + 1 }, (_, i) => {
    const row = maxRow - i;
    return ancientRows.has(row) || bossRows.has(row) ? 104 : 50;
  });
  const rowTemplate = rowHeights.map((h) => h + 'px').join(' ');

  return `
      <div class="map-wrap">
        <div class="map" style="grid-template-columns:repeat(${cols}, minmax(0, 1fr));grid-template-rows:${rowTemplate}">
          ${cells}
        </div>
      </div>`;
}

/* ---------------- 快速模式（Blitz）顶栏地图 ----------------
   游戏里快速模式不走普通地图界面：顶栏横向画一条单线，中心间距 70（设计尺寸）；
   普通节点 80×80、先古/Boss 60×60（KeepAspectCentered），当前节点下面挂角色箭头。
   这里内部坐标保持游戏 1:1 设计值，绘制时整体乘 BLITZ_MAP_UI_SCALE=0.5，与顶栏字号
   和其他顶栏图标的 0.5 倍比例一致；移动端间距仍按之前要求略收紧。 */
let lastBlitzMapHtml = '';
const BLITZ_MAP_UI_SCALE = 0.5;
const BLITZ_MAP_STEP = 70;
// 移动端顶栏可用宽度更窄，节点中心间距再收紧一点（设计坐标 50 → 最终绘制 25px）。
const BLITZ_MAP_STEP_MOBILE = 50;

function blitzMapNodes(map) {
  const nodes = (map && Array.isArray(map.nodes)) ? map.nodes : [];
  if (!nodes.length) return [];
  const keyOf = (n) => `${n.row}:${n.col}`;
  const byPos = new Map(nodes.map((n) => [keyOf(n), n]));
  const start = (map.starting_node && byPos.get(`${map.starting_node.row}:${map.starting_node.col}`))
    || nodes.find((n) => n.is_start) || nodes[0];
  if (!start) return nodes.slice().sort((a, b) => (a.row - b.row) || (a.col - b.col));
  const out = [];
  const seen = new Set();
  let cur = start;
  while (cur) {
    const k = keyOf(cur);
    if (seen.has(k)) break;
    seen.add(k);
    out.push(cur);
    const child = (cur.children || [])[0];
    cur = child ? byPos.get(`${child.row}:${child.col}`) : null;
  }
  // 链数据不完整时兜底把剩余节点按行序补上
  if (out.length < nodes.length) {
    nodes.slice().sort((a, b) => (a.row - b.row) || (a.col - b.col)).forEach((n) => {
      if (!seen.has(keyOf(n))) out.push(n);
    });
  }
  return out;
}

/* 游戏 NBlitzTopBarMapPoint 的普通节点用 AtlasTexture 放进 80×80 TextureRect（KeepAspectCentered）：
   .tres 里 get_width = region.size + margin.size，所有普通图标和描边有效贴图都是 128×128，
   其中可见 region 只占 61~95px（如 map_monster 66×68、margin.position 30,29），
   所以按 80/128=0.625 缩放后普通节点实际可见尺寸明显小于 60×60 的先古/Boss。
   下面按各 .tres 的 region 与 margin 预先算好 80×80 框内的可见尺寸和居中偏移（游戏设计 px，
   内部布局保持 1:1，外层 .blitz-map 统一乘 BLITZ_MAP_UI_SCALE=0.5 绘制）。 */
const BLITZ_MAP_ICON_BOX = {
  'icons/blitz/map_monster.png': [41.25, 42.5, -0.625, -0.625],
  'icons/blitz/map_monster_outline.png': [45, 46.25, 0, 0],
  'icons/blitz/map_elite.png': [55.625, 43.75, -0.312, -1.25],
  'icons/blitz/map_elite_outline.png': [59.375, 48.125, 0.312, -0.938],
  'icons/blitz/map_rest.png': [38.125, 56.25, -0.312, -0.625],
  'icons/blitz/map_rest_outline.png': [45.625, 59.375, 0.938, -0.938],
  'icons/blitz/map_shop.png': [43.125, 45, -0.312, 1.25],
  'icons/blitz/map_shop_outline.png': [46.25, 47.5, 0.625, -0.625],
  'icons/blitz/map_unknown.png': [45.625, 45, -0.312, 0],
  'icons/blitz/map_unknown_outline.png': [50, 48.75, 0, 0],
  'icons/blitz/map_chest.png': [52.5, 36.875, 0.625, -0.312],
  'icons/blitz/map_chest_outline.png': [55, 41.875, 0, 0.312],
  'icons/blitz/map_unknown_monster.png': [41.25, 42.5, -0.625, -0.625],
  'icons/blitz/map_unknown_elite.png': [55.625, 43.75, -0.312, -1.25],
  'icons/blitz/map_unknown_shop.png': [43.125, 45, -0.312, 1.25],
  'icons/blitz/map_unknown_chest.png': [52.5, 36.875, 0.625, -0.312],
};
const BLITZ_MAP_NORMAL_ICON = {
  Monster: 'icons/blitz/map_monster.png',
  Elite: 'icons/blitz/map_elite.png',
  RestSite: 'icons/blitz/map_rest.png',
  Rest: 'icons/blitz/map_rest.png',
  Shop: 'icons/blitz/map_shop.png',
  Event: 'icons/blitz/map_unknown.png',
  Unknown: 'icons/blitz/map_unknown.png',
  Neow: 'icons/blitz/map_unknown.png',
  Treasure: 'icons/blitz/map_chest.png',
  Chest: 'icons/blitz/map_chest.png',
  Boss: 'icons/blitz/map_chest_boss.png',
};
const BLITZ_MAP_NORMAL_OUTLINE = {
  Monster: 'icons/blitz/map_monster_outline.png',
  Elite: 'icons/blitz/map_elite_outline.png',
  RestSite: 'icons/blitz/map_rest_outline.png',
  Rest: 'icons/blitz/map_rest_outline.png',
  Shop: 'icons/blitz/map_shop_outline.png',
  Event: 'icons/blitz/map_unknown_outline.png',
  Unknown: 'icons/blitz/map_unknown_outline.png',
  Neow: 'icons/blitz/map_unknown_outline.png',
  Treasure: 'icons/blitz/map_chest_outline.png',
  Chest: 'icons/blitz/map_chest_outline.png',
  Boss: 'icons/blitz/map_chest_boss_outline.png',
};
const BLITZ_MAP_UNKNOWN_ICON = {
  Monster: 'icons/blitz/map_unknown_monster.png',
  Elite: 'icons/blitz/map_unknown_elite.png',
  Shop: 'icons/blitz/map_unknown_shop.png',
  Treasure: 'icons/blitz/map_unknown_chest.png',
};
/* 先古/Boss 在游戏里读 res://images/ui/run_history/<modelId.Entry 小写>.png 与其 _outline.png，
   放进 60×60 头像框（85×85 图，带透明边）。 */
const BLITZ_RUN_HISTORY_ANCIENTS = new Set(['darv', 'neow', 'nonupeipe', 'orobas', 'pael', 'tanx', 'tezcatara', 'vakuu']);
const BLITZ_RUN_HISTORY_BOSSES = new Set([
  'aeonglass_boss', 'ceremonial_beast_boss', 'doormaker_boss', 'kaiser_crab_boss',
  'knowledge_demon_boss', 'lagavulin_matriarch_boss', 'queen_boss', 'soul_fysh_boss',
  'test_subject_boss', 'the_insatiable_boss', 'the_kin_boss', 'vantom_boss',
  'waterfall_giant_boss',
]);

function blitzIconBoxStyle(key) {
  const box = BLITZ_MAP_ICON_BOX[key];
  if (!box) return '';
  const [w, h, dx, dy] = box;
  return ` style="--blitz-icon-w:${w}px;--blitz-icon-h:${h}px;--blitz-icon-dx:${dx}px;--blitz-icon-dy:${dy}px"`;
}

function blitzIconPair(iconKey, outlineKey, alt, cls) {
  const outline = outlineKey
    ? `<img class="node-outline" src="${iconUrl(outlineKey)}"${blitzIconBoxStyle(outlineKey)} alt="" aria-hidden="true" draggable="false" />`
    : '';
  return `${outline}<img class="${cls || 'node-icon'}" src="${iconUrl(iconKey)}"${blitzIconBoxStyle(iconKey)} alt="${esc(alt)}" draggable="false" />`;
}

function blitzNodeGlyph(n) {
  const type = n && n.node_type;
  if (type === 'Ancient') {
    const m = String(ancientIconFile || '').match(/ancient_node_([a-z0-9_]+)\.png/i);
    const slug = m && m[1].toLowerCase();
    if (slug && BLITZ_RUN_HISTORY_ANCIENTS.has(slug)) {
      const base = `icons/blitz/run_history/${slug}.png`;
      return blitzIconPair(base, base.replace(/\.png$/, '_outline.png'), roomLabel(type, true) || '先古之民');
    }
    const avatar = slug && ANCIENT_AVATAR_FILES[slug] ? iconUrl(ANCIENT_AVATAR_FILES[slug]) : '';
    if (avatar) return `<img class="node-icon" src="${avatar}" alt="${esc(roomLabel(type, true) || '先古之民')}" draggable="false" />`;
    // 先古头像信息还在请求中时留空，不要先显示 nodeIcon('Ancient') 的兜底小点，避免“小点变成图标”的闪烁
    if (ancientIconSrc || !ancientIconPending) return nodeIcon('Ancient');
    return '';
  }
  if (type === 'Boss') {
    const id = String((state && state.run && state.run.boss_id) || '').toLowerCase();
    if (BLITZ_RUN_HISTORY_BOSSES.has(id)) {
      const base = `icons/blitz/run_history/${id}.png`;
      return blitzIconPair(base, base.replace(/\.png$/, '_outline.png'), roomLabel(type, true) || 'Boss');
    }
    const src = bossIcon(state && state.run && state.run.boss_id);
    if (src) return `<img class="node-icon" src="${src}" alt="${esc(roomLabel(type, true) || 'Boss')}" draggable="false" />`;
    return blitzIconPair(BLITZ_MAP_NORMAL_ICON.Boss, BLITZ_MAP_NORMAL_OUTLINE.Boss, roomLabel(type, true) || 'Boss');
  }
  let resolved = null;
  if (type === 'Unknown') resolved = mapHistoryType(n);
  const srcKey = (type === 'Unknown' && resolved && BLITZ_MAP_UNKNOWN_ICON[resolved])
    || BLITZ_MAP_NORMAL_ICON[type] || BLITZ_MAP_NORMAL_ICON.Unknown;
  const outlineKey = (type === 'Unknown' && resolved && BLITZ_MAP_NORMAL_OUTLINE[resolved])
    || BLITZ_MAP_NORMAL_OUTLINE[type] || BLITZ_MAP_NORMAL_OUTLINE.Unknown;
  const alt = type === 'Unknown' && resolved ? roomLabel(resolved, true) : roomLabel(type, true);
  const cls = type === 'Unknown' && !resolved ? 'node-icon unknown' : 'node-icon';
  return blitzIconPair(srcKey, outlineKey, alt, cls);
}

function blitzMapDashesSvg(nodes, step) {
  const dashes = [];
  const mapDot = iconUrl('icons/blitz/map_dot.png');
  for (let i = 0; i < nodes.length - 1; i++) {
    const startX = 40 + i * step;
    for (let d = 1; d <= 3; d++) {
      // NMapScreen.CreatePath：原版每 22px 放一个 16×16 的 map_dot 短划贴图，沿连线方向旋转；
      // 这里缩小节点间距后按同样数量等分排布，仍保留 ±3px / ±0.1rad 的抖动。
      const jx = (((i * 97 + d * 53) % 19) - 9) / 9 * 3;
      const jy = (((i * 41 + d * 29) % 19) - 9) / 9 * 3;
      const jitterDeg = (((i * 13 + d * 7) % 21) - 10) / 10 * (0.1 * 180 / Math.PI);
      const x = startX + d * (step / 4) + jx;
      const y = 40 + jy;
      dashes.push(`<image class="blitz-map-dash" href="${mapDot}" x="-8" y="-8" width="16" height="16" preserveAspectRatio="xMidYMid meet" transform="translate(${x.toFixed(2)} ${y.toFixed(2)}) rotate(${(90 + jitterDeg).toFixed(2)})" />`);
    }
  }
  return dashes.join('');
}

function fitBlitzMap() {
  if (!blitzMapEl || blitzMapEl.hidden) return;
  const inner = blitzMapEl.querySelector('.blitz-map');
  if (!inner) return;
  // 内部按游戏设计坐标布局，实际渲染宽度要乘 BLITZ_MAP_UI_SCALE
  const designW = Number(inner.dataset.width) || inner.offsetWidth || 0;
  const baseW = designW * BLITZ_MAP_UI_SCALE;
  const boxW = blitzMapEl.clientWidth;
  // 按实际布局宽度判断：放得下保持 1，只有真正超出可用宽度时才整体等比缩小。
  const avail = boxW - 4;
  const fit = baseW > 0 && boxW > 0
    ? (boxW >= baseW ? 1 : (avail > 0 ? Math.max(0.1, avail / baseW) : 1))
    : 1;
  const scale = BLITZ_MAP_UI_SCALE * fit;
  inner.style.transform = `translate(-50%, -50%) scale(${scale.toFixed(4)})`;
}

// 顶栏整体等比缩放：快速模式单线地图放不下时，不再只挤压地图，
// 而是把 HUD + 地图 + 按钮按各自自然宽度排好后整体缩小。
function fitTopbar() {
  if (!topbarEl || !topInnerEl) return;
  const blitz = topbarEl.classList.contains('blitz-run') && blitzMapEl && !blitzMapEl.hidden;
  const mapInner = blitz ? blitzMapEl.querySelector('.blitz-map') : null;
  const mapW = mapInner
    ? (Number(mapInner.dataset.width) || mapInner.offsetWidth || 0) * BLITZ_MAP_UI_SCALE
    : 0;
  if (!blitz || !mapW) {
    topInnerEl.style.width = '';
    topInnerEl.style.transform = '';
    topbarEl.style.height = '';
    topbarEl.style.removeProperty('--topbar-bg-scale');
    fitBlitzMap();
    return;
  }
  const cs = getComputedStyle(topInnerEl);
  const pad = (parseFloat(cs.paddingLeft) || 0) + (parseFloat(cs.paddingRight) || 0);
  const gap = parseFloat(cs.columnGap) || 0;
  const widths = [];
  if (hudEl && hudEl.offsetWidth) widths.push(hudEl.offsetWidth);
  widths.push(mapW);
  const gb = document.getElementById('gamebar');
  if (gb && gb.offsetWidth) widths.push(gb.offsetWidth);
  const naturalW = pad + widths.reduce((a, b) => a + b, 0) + gap * Math.max(0, widths.length - 1);
  const avail = topbarEl.clientWidth;
  const scale = naturalW > 0 && avail > 0 ? Math.min(1, Math.max(0.1, avail / naturalW)) : 1;
  if (scale < 0.9999) {
    topInnerEl.style.width = naturalW + 'px';
    topInnerEl.style.transform = `scale(${scale})`;
    // 顶栏背景（.top::before）随内容一起等比缩放，没有边框需要额外计入高度
    topbarEl.style.setProperty('--topbar-bg-scale', scale.toFixed(4));
    topbarEl.style.height = (topInnerEl.offsetHeight * scale).toFixed(2) + 'px';
  } else {
    topInnerEl.style.width = '';
    topInnerEl.style.transform = '';
    topbarEl.style.height = '';
    topbarEl.style.removeProperty('--topbar-bg-scale');
  }
  fitBlitzMap();
}

function renderBlitzMap() {
  if (!blitzMapEl) return;
  const map = state && state.map;
  const nodes = (isBlitzRun() && map && (map.nodes || []).length) ? blitzMapNodes(map) : [];
  const show = nodes.length > 0;
  if (topbarEl) topbarEl.classList.toggle('blitz-run', show);
  if (!show) {
    if (!blitzMapEl.hidden) blitzMapEl.hidden = true;
    if (lastBlitzMapHtml) {
      lastBlitzMapHtml = '';
      blitzMapEl.innerHTML = '';
    }
    fitTopbar();
    return;
  }
  loadAncientIcon();
  loadMapHistory();
  const step = mobileUiMode() ? BLITZ_MAP_STEP_MOBILE : BLITZ_MAP_STEP;
  const width = Math.max(80, (nodes.length - 1) * step + 80);
  const currentKey = map.current_node ? `${map.current_node.row}:${map.current_node.col}` : '';
  let hereIdx = nodes.findIndex((n) => n.is_current || (currentKey && `${n.row}:${n.col}` === currentKey));
  if (hereIdx < 0 && !nodes.some((n) => n.visited || n.is_current)) hereIdx = 0;
  const cells = nodes.map((n, i) => {
    const special = n.node_type === 'Ancient' || n.node_type === 'Boss';
    const glyph = blitzNodeGlyph(n);
    const marker = i === hereIdx
      ? `<span class="blitz-here-marker" aria-hidden="true"><img src="${mapMarkerSrc()}" alt="" draggable="false" /></span>` : '';
    const resolved = n.node_type === 'Unknown' ? mapHistoryType(n) : null;
    const title = mapNodeTitle(n, resolved);
    // 快速模式顶栏单线地图：已走过且非当前节点 → 历史记录框；其余 → 图例类型说明（Boss 额外接 Boss 专属提示）。
    const tipAttrs = mapHistoryDetailFor(n)
      ? ` data-tip-history="${n.row}:${n.col}" data-tip-kind="map" data-tip-static="1"`
      : mapLegendTipAttrs(n.node_type);
    return `<div class="blitz-map-node${special ? ' special' : ''}${i === hereIdx ? ' here' : ''}" style="left:${i * step + 20}px"${tipAttrs} aria-label="${esc(title)}">${glyph}${marker}</div>`;
  }).join('');
  const svg = `<svg class="blitz-map-paths" width="${width}" height="80" viewBox="0 0 ${width} 80" aria-hidden="true">${blitzMapDashesSvg(nodes, step)}</svg>`;
  const html = `<div class="blitz-map" data-width="${width}" style="width:${width}px">${svg}${cells}</div>`;
  blitzMapEl.hidden = false;
  if (html !== lastBlitzMapHtml) {
    lastBlitzMapHtml = html;
    morphInnerHtml(blitzMapEl, html);
  }
  fitTopbar();
  requestAnimationFrame(fitTopbar);
}

if (typeof ResizeObserver !== 'undefined') {
  const topbarRO = new ResizeObserver(() => fitTopbar());
  if (topbarEl) topbarRO.observe(topbarEl);
  if (topInnerEl) topbarRO.observe(topInnerEl);
  if (hudEl) topbarRO.observe(hudEl);
  if (blitzMapEl) topbarRO.observe(blitzMapEl);
  const gb = document.getElementById('gamebar');
  if (gb) topbarRO.observe(gb);
}

function renderMap() {
  const map = state.map || {};
  return `
    <div class="panel map-panel">
      <h3 style="margin:0 0 10px;text-align:center">${mapTitle(state.run ? state.run.floor : null, actName(state.run))}</h3>
      ${mapBoard(map, true)}
    </div>`;
}

function scrollMapToCurrent(mapEl) {
  if (!mapEl || !mapEl.isConnected) return;
  const wrap = mapEl.parentElement;
  const cur = mapEl.querySelector('.map-node.here');
  if (!wrap || !cur) return;
  const wr = wrap.getBoundingClientRect();
  const cr = cur.getBoundingClientRect();
  const centerY = cr.top - wr.top + wrap.scrollTop + cr.height / 2;
  const maxTop = Math.max(0, wrap.scrollHeight - wrap.clientHeight);
  wrap.scrollTop = Math.round(Math.max(0, Math.min(maxTop, centerY - wrap.clientHeight / 2)));
  wrap.scrollLeft = 0;
}

/* 地图连线：还原游戏 NMapScreen.CreatePath 的点阵墨迹。
   游戏里沿节点中心连线每 22 设计像素盖一个 16×16 的 map_dot 贴图（位置随机 ±3px、角度高斯抖动
   σ=0.1rad、随机水平翻转），未走路径用当前幕 MapUntraveledColor，已走路径用 MapTraveledColor。
   网页节点图标统一按原图 50% 显示，这里的点距/贴图/抖动也按 0.5 缩放；抖动使用固定哈希而不是
   Math.random，避免状态刷新重画时整张地图的点阵乱跳。 */
const MAP_EDGE_SCALE = 0.5;
const MAP_EDGE_DOT_SPACING = 22 * MAP_EDGE_SCALE;
const MAP_EDGE_DOT_SIZE = 16 * MAP_EDGE_SCALE;
const MAP_EDGE_DOT_JITTER = 3 * MAP_EDGE_SCALE;
const MAP_EDGE_ANGLE_SIGMA = 0.1;
const MAP_ACT_EDGE_COLORS = {
  '密林': { traveled: '#a78a67', untraveled: '#877256' },
  '暗港': { traveled: '#9f95a5', untraveled: '#534a62' },
  '巢穴': { traveled: '#9b9562', untraveled: '#6e7750' },
  '荣耀': { traveled: '#819a97', untraveled: '#60717c' },
};

function mapEdgeRand(seed, salt) {
  let h = (seed ^ Math.imul(salt + 1, 0x9e3779b1)) >>> 0;
  h = Math.imul(h ^ (h >>> 16), 0x85ebca6b) >>> 0;
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35) >>> 0;
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

function mapEdgeGaussian(seed, salt) {
  const u1 = Math.max(1e-9, mapEdgeRand(seed, salt));
  const u2 = mapEdgeRand(seed, salt + 1);
  const z = Math.sqrt(-2 * Math.log(u1)) * Math.cos(2 * Math.PI * u2);
  return Math.max(-3, Math.min(3, z));
}

function mapEdgeColors(map) {
  const act = (map && map.act_name) || (state && state.run ? actName(state.run) : '');
  const fallback = MAP_ACT_EDGE_COLORS[act] || { traveled: '#a78a67', untraveled: '#877256' };
  const asHex = (value, fb) => (/^#[0-9a-f]{6}$/i.test(String(value || '')) ? value : fb);
  return {
    // 游戏羊皮纸底上「已走」是深色墨线；网页深色底上改用同幕的 MapBgColor（同色系、更醒目），
    // 未走路径保留原 MapUntraveledColor，保持「已走清晰、未走淡化」的层次。
    traveled: asHex(map && map.bg_color, fallback.traveled),
    untraveled: asHex(map && map.untraveled_color, fallback.untraveled),
  };
}

function drawMapEdges(mapEl, map, prefix) {
  if (!mapEl) return;

  // 地图第一次插入 DOM 时宽度还没稳定（grid 最小宽度 / 滚动条 / 窗口尺寸），
  // 线如果按旧宽度算，节点一动就会整体偏移。地图尺寸变化时自动重画。
  mapEl._edgeMap = map || {};
  mapEl._edgePrefix = prefix;
  if (!mapEl._edgeRO && typeof ResizeObserver !== 'undefined') {
    mapEl._edgeRO = new ResizeObserver(() => {
      if (mapEl.isConnected && mapEl._edgeMap) {
        drawMapEdges(mapEl, mapEl._edgeMap, mapEl._edgePrefix);
      }
    });
    mapEl._edgeRO.observe(mapEl);
    // 首帧再画一次，等浏览器完成这一轮布局
    requestAnimationFrame(() => {
      if (mapEl.isConnected && mapEl._edgeMap) {
        drawMapEdges(mapEl, mapEl._edgeMap, mapEl._edgePrefix);
      }
    });
  }

  const stale = mapEl.querySelector('.map-edges');
  if (stale) stale.remove();

  map = map || {};
  const nodes = map.nodes || [];
  if (!nodes.length) return;

  const cells = new Map();
  const nodeByPos = new Map();
  mapEl.querySelectorAll('.map-node[data-row]').forEach((el) => {
    cells.set(el.dataset.row + ':' + el.dataset.col, el);
  });
  nodes.forEach((n) => nodeByPos.set(`${n.row}:${n.col}`, n));

  const visitedPath = Array.isArray(map.visited_path) ? map.visited_path : [];
  const traveledEdges = new Set();
  for (let i = 0; i < visitedPath.length - 1; i++) {
    const a = visitedPath[i], b = visitedPath[i + 1];
    if (!a || !b) continue;
    traveledEdges.add(`${a.row}:${a.col}>${b.row}:${b.col}`);
  }
  const colors = mapEdgeColors(map);

  const geo = (el) => ({
    x: el.offsetLeft + el.offsetWidth / 2,
    y: el.offsetTop + el.offsetHeight / 2,
  });
  const half = MAP_EDGE_DOT_SIZE / 2;
  const dots = [];

  nodes.forEach((n) => {
    const from = cells.get(`${n.row}:${n.col}`);
    if (!from) return;
    const a = geo(from);
    (n.children || []).forEach((c) => {
      const to = cells.get(`${c.row}:${c.col}`);
      if (!to) return;
      const b = geo(to);
      const dx = b.x - a.x, dy = b.y - a.y;
      const dist = Math.hypot(dx, dy);
      if (!(dist > 0)) return;
      const ux = dx / dist, uy = dy / dist;
      const baseAngle = Math.atan2(dy, dx) + Math.PI / 2;
      const edgeKey = `${n.row}:${n.col}>${c.row}:${c.col}`;
      const childNode = nodeByPos.get(`${c.row}:${c.col}`);
      const traveled = traveledEdges.has(edgeKey)
        || (!visitedPath.length && !!(n.visited && childNode && childNode.visited));
      const edgeSeed = (((Number(n.row) || 0) * 131 + (Number(n.col) || 0) * 17) * 31
        + ((Number(c.row) || 0) * 619 + (Number(c.col) || 0) * 7919)) >>> 0;
      // 原版：num3 = (int)(距离 / 22) + 1，i = 1 .. num3-1，等距盖点。
      const count = Math.floor(dist / MAP_EDGE_DOT_SPACING) + 1;
      for (let i = 1; i < count; i++) {
        const jx = (mapEdgeRand(edgeSeed, i * 7 + 1) * 2 - 1) * MAP_EDGE_DOT_JITTER;
        const jy = (mapEdgeRand(edgeSeed, i * 7 + 2) * 2 - 1) * MAP_EDGE_DOT_JITTER;
        const x = a.x + ux * (i * MAP_EDGE_DOT_SPACING) + jx;
        const y = a.y + uy * (i * MAP_EDGE_DOT_SPACING) + jy;
        const rot = baseAngle + mapEdgeGaussian(edgeSeed, i * 7 + 3) * MAP_EDGE_ANGLE_SIGMA;
        const flip = mapEdgeRand(edgeSeed, i * 7 + 6) < 0.5 ? -1 : 1;
        const deg = (rot * 180 / Math.PI).toFixed(2);
        dots.push(`<span class="map-edge-dot${traveled ? ' traveled' : ''}" style="left:${(x - half).toFixed(2)}px;top:${(y - half).toFixed(2)}px;transform:rotate(${deg}deg) scaleX(${flip})"></span>`);
      }
    });
  });

  const edges = document.createElement('div');
  edges.className = 'map-edges';
  edges.setAttribute('aria-hidden', 'true');
  edges.style.setProperty('--map-edge-traveled', colors.traveled);
  edges.style.setProperty('--map-edge-untraveled', colors.untraveled);
  edges.innerHTML = dots.join('');
  mapEl.insertBefore(edges, mapEl.firstChild);

  // 进入地图（主界面重绘或地图弹层打开）时，把当前房间滚动到视野中间。
  // 只挪 .map-wrap 自己的滚动位置，不让整页跟着跳（scrollIntoView 会连带外层一起滚）。
  // 每张新地图元素只自动定位一次，避免打断之后的手动滚动。
  if (!mapEl._scrollCentered) {
    mapEl._scrollCentered = true;
    scrollMapToCurrent(mapEl);
    requestAnimationFrame(() => scrollMapToCurrent(mapEl));
  }
}

let edgeResizeTimer = 0;
window.addEventListener('resize', () => {
  clearTimeout(edgeResizeTimer);
  edgeResizeTimer = setTimeout(redrawMaps, 150);
});

const PILE_META = {
  draw: { title: '抽牌堆', icon: 'icons/icon_draw_pile.png', tipKey: 'DRAW_PILE' },
  discard: { title: '弃牌堆', icon: 'icons/icon_discard_pile.png', tipKey: 'DISCARD_PILE' },
  exhaust: { title: '消耗堆', icon: 'icons/icon_exhaust_pile.png', tipKey: 'EXHAUST_PILE' },
};

/* 游戏内 static_hover_tips 的静态提示框；Hotkey 传 None 以隐藏“（）”快捷键后缀。 */
function staticGameTipAttrs(key) {
  const titleRaw = t(key + '.title', '');
  const descRaw = t(key + '.description', '');
  if (!titleRaw && !descRaw) return '';
  const title = titleRaw ? textOnly(relicResolveTemplate(titleRaw, { Hotkey: 'None' }, 0)) : '';
  const desc = descRaw ? relicResolveTemplate(descRaw, {}, 0) : '';
  return `${title ? ` data-tip-title="${esc(title)}"` : ''}${desc ? ` data-tip-desc="${esc(desc)}"` : ''} data-tip-static="1"`;
}

/* 顶栏提示框按游戏 NHoverTipSet 对齐：左列控件左对齐、右侧按钮右对齐，固定宽 180px。
   y 为相对 40px 顶栏行顶部的偏移（0.5 倍游戏像素）：头像控件高 68+20→46，Boss 顶端 -4 后 96→48，
   其余顶栏控件 80+20→50。 */
function topbarTipAttrs(align, y) {
  return ` data-tip-layout="topbar" data-tip-align="${align || 'left'}"${y != null ? ` data-tip-anchor-y="${y}"` : ''}`;
}

function pileGroups(kind) {
  const av = state && state.view;
  const groups = (av && av.combat && av.combat[kind])
    || (av && av.run && av.run.piles && av.run.piles[kind])
    || (state && state.combat && state.combat[kind])
    || [];
  return Array.isArray(groups) ? groups : [];
}

function pileGroupCount(g) {
  if (g && Number.isFinite(Number(g.count)) && Number(g.count) > 0) return Number(g.count);
  const m = String((g && g.line) || '').match(/\*(\d+)/);
  return m ? Number(m[1]) : 1;
}

function pileTotal(groups) {
  return groups.reduce((n, g) => n + pileGroupCount(g), 0);
}

/* 牌堆接口给的是「合并行」，不是完整 card 对象；从行文本还原出卡面需要的字段。
   例：打击*3 [1费]：造成6点伤害。 → 名称、数量、费用、描述。 */
function pileCardMeta(cardId) {
  if (!cardId || !state) return null;
  const lists = [
    state.run && state.run.deck,
    state.combat && state.combat.hand,
  ];
  for (const list of lists) {
    const hit = (list || []).find((c) => c && String(c.card_id || '') === String(cardId));
    if (hit) return hit;
  }
  return null;
}

function pileCardData(g) {
  // 新 Mod 的 combat.draw/discard/exhaust 直接返回完整卡牌对象，保留卡框/原画/升级与精简描述等字段
  if (g && !g.line && (g.card_id || g.resolved_rules_text || g.rules_text)) {
    return Object.assign({
      name: '卡牌',
      upgraded: false,
      energy_cost: 0,
      costs_x: false,
      star_cost: 0,
      resolved_rules_text: g.resolved_rules_text || g.rules_text || '',
      card_id: g.card_id || '',
      card_type: g.card_type || g.type || '',
      rarity: g.rarity || '',
    }, g);
  }
  const raw = String((g && g.line) || (g && g.card_ids || []).join(' / ') || '').trim();
  const m = raw.match(/^(.*?)(?:\s*\[([^\]]+)\])?\s*[：:]\s*([\s\S]*)$/);
  let name = (m ? m[1] : raw).replace(/\*\d+/g, '').trim();
  let upgraded = false;
  if (/\+$/.test(name)) {
    upgraded = true;
    name = name.replace(/\+$/, '').trim();
  }
  const bracket = m && m[2] ? m[2].replace(/\s+/g, '') : '';
  const cm = bracket.match(/^(X|\d+)/i);
  const costsX = !!(cm && /^X$/i.test(cm[1]));
  const star = bracket.match(/(\d+)(?:星|✦)/);
  const meta = pileCardMeta(g && g.card_ids && g.card_ids[0]);
  return {
    name: name || '卡牌',
    upgraded,
    energy_cost: costsX ? 0 : (cm ? Number(cm[1]) : 0),
    costs_x: costsX,
    star_cost: star ? Number(star[1]) : 0,
    resolved_rules_text: (m && m[3] || '').trim(),
    card_id: (g && g.card_ids && g.card_ids[0]) || '',
    card_type: meta ? (meta.card_type || meta.type || '') : '',
    rarity: meta ? (meta.rarity || '') : '',
  };
}

function pileCardHtml(g) {
  const n = pileGroupCount(g);
  const data = pileCardData(g);
  const tipCardId = String(data.card_id || data.id || '').toUpperCase();
  const pileMeta = cardMetaIndex && cardMetaIndex.get(tipCardId);
  const pileCardType = String(data.card_type || (pileMeta && pileMeta.type) || '');
  const pileRuntime = String(data.resolved_rules_text || data.rules_text || '');
  return `<div class="pile-card" data-tip-keywords=""${tipCardId ? ` data-tip-decl="card:${esc(tipCardId)}"` : ''}${data.upgraded ? ' data-tip-upgraded="1"' : ''}${pileCardType ? ` data-tip-card-type="${esc(pileCardType)}"` : ''}${pileRuntime ? ` data-tip-runtime="${esc(pileRuntime)}"` : ''}>
    ${cardHtml(data, {})}
    ${n > 1 ? `<span class="pile-count">×${n}</span>` : ''}
  </div>`;
}

function pileButtonHtml(kind) {
  const meta = PILE_META[kind];
  const n = pileTotal(pileGroups(kind));
  return `<button type="button" class="pilebtn" data-pile="${kind}"${staticGameTipAttrs(meta.tipKey)} aria-label="${meta.title}，${n} 张"><img src="${iconUrl(meta.icon)}" alt="" /><span class="pile-n">${n}</span></button>`;
}

/* 目标牌的逐敌人实际数值在 compact agent_view 里（combat.hand[].vs）；
   /state 的 combat.hand 只有基础 resolved_rules_text，需要按 index/cid 补回来。 */
function agentHandCardFor(card) {
  if (!card) return null;
  const list = (state && state.view && state.view.combat && state.view.combat.hand) || [];
  const index = card.index != null ? card.index : card.i;
  const byIndex = list.find((c) => c && Number(c.index != null ? c.index : c.i) === Number(index));
  if (byIndex) return byIndex;
  const cid = card.combat_card_id != null ? card.combat_card_id : card.cid;
  if (cid == null) return null;
  return list.find((c) => c && Number(c.combat_card_id != null ? c.combat_card_id : c.cid) === Number(cid)) || null;
}

function targetVsFor(card, enemyIndex) {
  const av = agentHandCardFor(card);
  const vs = card && Array.isArray(card.vs) ? card.vs : (av && Array.isArray(av.vs) ? av.vs : null);
  if (!vs) return null;
  return vs.find((v) => Number(v.enemy) === Number(enemyIndex)) || null;
}

function enemyPreviewHtml(enemyIndex) {
  if (!pendingCard) return '';
  const v = targetVsFor(pendingCard, enemyIndex);
  if (!v) return '';
  const damage = v.damage == null ? null : Number(v.damage);
  const per = v.per_hit == null ? null : Number(v.per_hit);
  const hits = v.hits == null ? null : Number(v.hits);
  const after = v.after_block == null ? null : Number(v.after_block);
  const total = damage != null && Number.isFinite(damage)
    ? damage
    : (per != null && Number.isFinite(per) ? per * (hits && hits > 0 ? hits : 1) : null);
  // 血条右侧显示真正会掉的血：有挡后值就用挡后值，否则用总伤害。
  const actual = after != null && Number.isFinite(after) ? after : total;
  if (actual == null || !Number.isFinite(actual)) return '';
  const shown = Math.max(0, Math.round(actual));
  const parts = [];
  if (per != null && Number.isFinite(per) && hits != null && hits > 1) parts.push(`每段 ${per} × ${hits}`);
  if (total != null) parts.push(`总伤害 ${total}`);
  if (after != null && Number.isFinite(after) && after !== total) parts.push(`挡后 ${after}`);
  if (v.kills) parts.push('击杀');
  return `<span class="ep-damage${shown === 0 ? ' zero' : ''}${v.kills ? ' kill' : ''}" data-tip-title="${esc(parts.join(' · '))}">-${shown}</span>`;
}

/* 手牌中除了 index / combat_card_id 之外完全相同的牌合并成一组。
   index 用来出牌，不能参与比较；动态数值、目标可用性和不可用原因都纳入比较，
   避免把强化牌、附魔牌或当前不可出的同类牌误合并。 */
function handKeyValue(value) {
  if (value == null) return '';
  if (typeof value === 'object') {
    try { return JSON.stringify(value); } catch (e) { return String(value); }
  }
  return String(value);
}

function handCardKey(card) {
  const fields = [
    card.card_id, card.upgraded, card.costs_x, card.star_costs_x,
    card.energy_cost, card.star_cost, card.card_type, card.name,
    card.rules_text, card.resolved_rules_text,
    card.playable, card.can_play_result, card.requires_target,
    card.glow_gold, card.glow_red,
    card.target_type, card.target_index_space, card.unplayable_reason,
    card.valid_target_indices || [],
    card.dynamic_values || [],
  ];
  return fields.map(handKeyValue).join('\u0001');
}

function groupHandCards(hand) {
  const groups = new Map();
  for (const card of hand || []) {
    if (!card) continue;
    const key = handCardKey(card);
    let group = groups.get(key);
    if (!group) {
      group = { card, indexes: [], count: 0 };
      groups.set(key, group);
    } else if (Number(card.index) > Number(group.card.index)) {
      // 堆叠代表优先用序号靠后的牌：打出后其余副本序号和位置不变，手牌顺序不跳
      group.card = card;
    }
    group.count += 1;
    group.indexes.push(card.index);
  }
  return [...groups.values()];
}

/* 牌组界面只合并相邻的完全相同的牌，不跨过中间其他牌 */
function groupAdjacentDeckCards(deck) {
  const groups = [];
  for (const card of deck || []) {
    if (!card) continue;
    const key = handCardKey(card);
    const last = groups[groups.length - 1];
    if (last && last.key === key) last.count += 1;
    else groups.push({ key, card, count: 1 });
  }
  return groups;
}

function renderCombat() {
  const c = state.combat;
  // 卡包选择可能以叠加层形式出现在战斗中，此时 state.screen 仍是 COMBAT。
  // 优先只渲染卡包界面，避免误点战斗按钮。
  if ((Array.isArray(state.bundles) && state.bundles.length) || has('choose_bundle') || has('confirm_bundle')) {
    return renderBundleSelection();
  }
  if (!c) return renderFallback(state);
  const ending = !!endingTurn;
  const p = c.player || {};
  const readiness = c.action_readiness || {};
  const ready = readiness.can_use_combat_actions;
  const playReady = readiness.can_play_card != null
    ? !!readiness.can_play_card
    : !!ready;
  const hand = c.hand || [];
  const handSelection = c.hand_selection && typeof c.hand_selection === 'object' ? c.hand_selection : null;
  const selectingHand = !!handSelection;
  // 上一张牌的动画还在播放时，Mod 的 can_play_card 会因为 game_action_running 暂时变成 false，
  // 但游戏仍允许把后续手牌排入出牌队列（play_card 走 CanQueuePlayCard）。只放宽这一种动画占用状态，
  // 其余如暂停、选牌、已结束回合、玩家操作禁用等仍保持手牌锁定。
  const queueWhileAnimating = readiness.reason === 'game_action_running'
    && readiness.combat_in_progress !== false
    && readiness.combat_over_or_ending !== true
    && readiness.player_actions_disabled !== true
    && readiness.is_paused !== true
    && readiness.local_ready_to_end_turn !== true;
  const canPlay = !ending && !selectingHand && (readiness.can_play_card != null
    ? (playReady || queueWhileAnimating)
    : has('play_card') && !!ready);
  const visibleHand = selectingHand ? hand : hand.filter((card) => !isCardPendingPlay(card));
  const enemies = c.enemies || [];

  const enemiesHtml = enemies.map((e) => {
    const targetable = !selectingHand && !ending && pendingCard && (pendingCard.valid_target_indices || []).indexOf(e.index) >= 0;
    const preview = targetable ? enemyPreviewHtml(e.index) : '';
    const cls = ['enemy', e.is_alive ? '' : 'dead', targetable ? 'targetable' : ''].join(' ');
    const pct = Math.max(0, Math.round((e.current_hp / Math.max(1, e.max_hp)) * 100));
    const intent = (e.intents || []).map((i) => {
      const type = String(i.intent_type || '').toLowerCase();
      const isAttack = type.indexOf('attack') >= 0;
      const isDefend = type.indexOf('defend') >= 0;
      const ico = `<img class="intent-ico" src="${intentIcon(i)}" alt="" />`;
      const label = plain(i.label || i.total_damage || '');
      const body = isAttack && label
        ? `<span class="intent-dmg">${label}</span>`
        : label;
      const tipTitle = intentTitle(i);
      const tipDesc = intentDescription(i, !!(state.multiplayer));
      const tipAttrs = tipDesc ? ` tabindex="0" data-tip-title="${esc(tipTitle)}" data-tip-desc="${esc(tipDesc)}"` : '';
      return `<span class="intent-i${isAttack ? ' intent-atk' : ''}${isDefend ? ' intent-defend' : ''}"${tipAttrs}>${ico}${body}</span>`;
    }).join(' ');
    const targetPayload = targetable ? {
      action: 'play_card',
      card_index: pendingCard.index,
      target_index: e.index,
      ...(pendingCard.combat_card_id != null ? { card_cid: pendingCard.combat_card_id } : {}),
    } : null;
    const act = targetPayload ? `data-act='${esc(JSON.stringify(targetPayload))}'` : '';
    const ep = (e.powers || []).map((pw) => powerChip(pw, { name: e.name || '', isPlayer: false })).join('');
    return `
      <div class="${cls}" data-eindex="${e.index}" ${act}>
        <div class="enemy-top">
          <div class="name">${esc(e.name)}</div>
          <div class="intent">${intent || ''}</div>
        </div>
        <div class="enemy-bottom">
          ${e.block ? `<span class="enemy-block" data-tip-title="格挡 ${e.block}"><img src="${iconUrl('icons/icon_block.png')}" alt="" /><b>${e.block}</b></span>` : ''}
          <div class="bar" data-tip-title="生命 ${e.current_hp}/${e.max_hp}"><i style="width:${pct}%"></i><span class="bar-txt">${e.current_hp}/${e.max_hp}</span></div>
          <div class="enemy-preview-slot"${preview ? '' : ' hidden'}>${preview}</div>
        </div>
        ${ep ? `<div class="chips enemy-chips">${ep}</div>` : ''}
      </div>`;
  }).join('');

  // 战斗内选牌时按单张展示手牌（不合并同名牌），每张牌单独显示选中态并触发 select_hand_card。
  const handEntries = selectingHand
    ? visibleHand.map((card) => ({ card, indexes: [card.index], count: 1 }))
    : groupHandCards(visibleHand);
  const handHtml = handEntries.map(({ card, indexes, count }) => {
    const selected = ending ? false : (selectingHand ? !!card.selected : !!(pendingCard && indexes.indexOf(pendingCard.index) >= 0));
    // 合并后只显示一张；如果当前选中的是组里的第 2、3 张，就让它作为这一组的代表，
    // 这样 applyPendingCard() 的高亮和后续出牌用的索引不会对不上。
    const shown = !selectingHand && selected && pendingCard ? pendingCard : card;
    let disabled;
    let payload = null;
    if (selectingHand) {
      disabled = !(card.selectable || card.selected);
      if (!disabled) payload = { action: 'select_hand_card', option_index: shown.index };
    } else {
      disabled = ending || !canPlay || !card.playable;
      if (!disabled && !shown.requires_target) {
        payload = {
          action: 'play_card',
          card_index: shown.index,
          ...(shown.combat_card_id != null ? { card_cid: shown.combat_card_id } : {}),
        };
      }
    }
    const inner = cardHtml(shown, { disabled, selected, payload, pickable: !selectingHand && shown.requires_target });
    // 手牌高亮提示：对齐游戏 NHandCardHolder.UpdateCard / ShouldGlowGold / ShouldGlowRed。
    // 普通可打出为青色；红色优先于金色；红色可出现在不可打出的牌上（如缺少箭矢的射击牌）。
    let glowCls = '';
    if (!selectingHand && !ending && canPlay) {
      if (shown.glow_red) glowCls = ' glow-red';
      else if (shown.glow_gold && shown.playable) glowCls = ' glow-gold';
      else if (shown.playable) glowCls = ' glow-playable';
    }
    return `<div class="hand-card${count > 1 ? ' stacked' : ''}${glowCls}">${inner}${count > 1 ? `<span class="hand-count">×${count}</span>` : ''}</div>`;
  }).join('');

  const queueHtml = !selectingHand && pendingPlays.length
    ? `<div class="play-queue" aria-live="polite"><span class="play-queue-label">已排队</span>${pendingPlays.map((p, i) => `<span class="play-queue-item"><b>${i + 1}</b>${esc(p.name)}${p.targetName ? ` → ${esc(p.targetName)}` : ''}</span>`).join('')}</div>`
    : '';
  // 移动端手牌区在页面下方，排队提示放到敌人区上方，出牌入队后立即可见；桌面端放到战斗区下方
  const queueAboveEnemiesHtml = mobileUiMode() ? queueHtml : '';
  const queueBelowCombatHtml = mobileUiMode() ? '' : queueHtml;

  const threat = c.threat;
  const threatChips = [];
  if (threat) {
    if (threat.incoming != null) threatChips.push(`<span class="chip ${threat.unblocked > 0 ? 'hot' : ''}">来袭 ${threat.incoming}</span>`);
    if (threat.block_needed != null) threatChips.push(`<span class="chip">需格挡 ${threat.block_needed}</span>`);
    if (threat.hp_after != null) threatChips.push(`<span class="chip ${threat.lethal ? 'hot' : ''}">回合后 HP ${threat.hp_after}</span>`);
    if (threat.lethal) threatChips.push('<span class="chip hot">⚠ 直接结束会死</span>');
  }

  const powers = (p.powers || []).map((pw) => powerChip(pw, {
    name: (state.run && state.run.character_name) || p.name || '',
    isPlayer: true,
  })).join('');
  const pileBar = ['draw', 'exhaust']
    .filter(kind => kind !== 'exhaust' || pileTotal(pileGroups(kind)) > 0)
    .map(pileButtonHtml).join('');
  const discardPileBtn = pileButtonHtml('discard');
  const handSelectHead = selectingHand
    ? `<div class="selection-head hand-select-head">
        ${gameBannerHtml(rich(handSelection.prompt || '选择卡牌'), { html: true, tipKeywords: handSelection.prompt || '' })}
        ${handSelection.max_select > 1 ? `<span class="dim">${handSelection.selected_count || 0}/${handSelection.max_select}</span>` : ''}
      </div>`
    : '';
  const handSelectFooter = selectingHand
    ? `<div class="combat-endrow hand-select-endrow">
        ${has('cancel_selection') ? gameBackButtonHtml({ act: 'cancel_selection', label: '取消', disabled: busy }) : ''}
        <div class="pilebar">${pileBar}${discardPileBtn}</div>
        ${gameConfirmButtonHtml({ act: 'confirm_selection', label: '确认', disabled: busy || !has('confirm_selection') })}
      </div>`
    : `<div class="combat-endrow">
        ${has('undo_end_turn') && !ending ? actionBtn('undo_end_turn', '撤销结束回合', { cls: 'undoend' }) : ''}
        <div class="pilebar">${pileBar}</div>
        ${ending
          ? '<button type="button" class="endturn turn-ending" disabled aria-label="敌方行动中">敌方行动中…</button>'
          : ((has('end_turn') || !has('undo_end_turn')) ? actionBtn('end_turn', `结束第${state.turn}回合`, { disabled: !has('end_turn') || pendingPlays.length > 0, cls: 'endturn', tip: staticGameTipAttrs('END_TURN') }) : '')}
        ${discardPileBtn}
      </div>`;

  return `
    ${queueAboveEnemiesHtml}
    <div class="panel combat-enemies">
      <div class="enemies">${enemiesHtml || '<span class="empty">没有敌人</span>'}</div>
    </div>

    <div class="panel">
      <div class="combat-top">
        <div class="stats" id="combatStats">
          <span><img class="ico-inline" src="${iconUrl('icons/icon_hp.png')}" alt="生命" /> <span class="hpall">${p.current_hp}/${p.max_hp}</span></span>
          <span><img class="ico-inline" src="${iconUrl('icons/icon_block.png')}" alt="格挡" /> <span class="blk">${p.block || 0}</span></span>
          <span class="energy"><img class="ico-inline" src="${energyIcon()}" alt="费用" /><span class="ev">${p.energy}${p.stars ? ' ✦' + p.stars : ''}</span></span>
          ${combatArrowsHtml(p)}
          ${p.orbs && p.orbs.length ? `<span>充能球 <b>${p.orbs.length}</b></span>` : ''}
        </div>
        ${powers ? `<div class="chips combat-powers">${powers}</div>` : ''}
      </div>
      ${threatChips.length ? `<div class="chips" style="margin-bottom:8px">${threatChips.join('')}</div>` : ''}
      ${handSelectHead}
      <div class="combat-main">
        <div class="hand${originalArtEnabled() ? '' : ' flow-cards'}${selectingHand ? ' hand-selecting' : ''}${ending ? ' is-turn-ending' : ''}">${handHtml || '<span class="empty">手牌为空</span>'}</div>
      </div>
      ${handSelectFooter}
    </div>
    ${queueBelowCombatHtml}
    ${ending
      ? '<div class="hint combat-hint turn-ending-hint" role="status" aria-live="polite">回合结束 · 敌方行动中…</div>'
      : ((!selectingHand && !ready && !canPlay) ? '<div class="hint combat-hint">动画未结束，动作暂不可用…</div>' : '')}
  `;
}

const REWARD_META = {
  gold: { icon: 'icons/reward/reward_icon_money.png', label: '金币' },
  card: { icon: 'icons/reward/reward_icon_card.png', label: '卡牌' },
  potion: { icon: 'icons/reward/reward_icon_potion.png', label: '药水' },
  relic: { icon: 'icons/reward/reward_icon_shared_relic.png', label: '遗物' },
  removecard: { icon: 'icons/reward/reward_icon_card_removal.png', label: '移除卡牌' },
  cardremoval: { icon: 'icons/reward/reward_icon_card_removal.png', label: '移除卡牌' },
  upgradecard: { icon: 'icons/reward/reward_icon_card_upgrade.png', label: '升级卡牌' },
  cardupgrade: { icon: 'icons/reward/reward_icon_card_upgrade.png', label: '升级卡牌' },
  specialcard: { icon: 'icons/reward/reward_icon_special_card.png', label: '特殊卡牌' },
  linkedrewardset: { icon: 'icons/reward/reward_chain.png', label: '关联奖励' },
  none: { icon: 'icons/reward/reward_chain.png', label: '关联奖励' },
  goldreward: { icon: 'icons/reward/reward_icon_money.png', label: '金币' },
  cardreward: { icon: 'icons/reward/reward_icon_card.png', label: '卡牌' },
  potionreward: { icon: 'icons/reward/reward_icon_potion.png', label: '药水' },
  relicreward: { icon: 'icons/reward/reward_icon_shared_relic.png', label: '遗物' },
  specialcardreward: { icon: 'icons/reward/reward_icon_special_card.png', label: '特殊卡牌' },
};

function rewardTypeKey(r) {
  return String((r && r.reward_type) || '').toLowerCase().replace(/[^a-z]/g, '');
}

/* 药水本地化表是 POTION_ID.title → 中文名；按标题反查图标文件名。
   描述通常是“能量药水”，也可能带“获得”或富文本标记，所以按最长标题包含匹配。 */
let potionNameIndex = null;
function potionNameMap() {
  if (potionNameIndex) return potionNameIndex;
  potionNameIndex = Object.keys(POTION_LOCALE)
    .filter((key) => key.endsWith('.title'))
    .map((key) => ({
      id: key.slice(0, -'.title'.length).toLowerCase(),
      title: textOnly(POTION_LOCALE[key]),
    }))
    .filter((it) => it.id && it.title && !it.title.includes('{'))
    .sort((a, b) => b.title.length - a.title.length);
  return potionNameIndex;
}

function potionIdFromDescription(description) {
  const text = textOnly(description);
  if (!text) return '';
  const hit = potionNameMap().find((it) => text === it.title || text.includes(it.title));
  return hit ? hit.id : '';
}

/* 遗物奖励接口只给描述文字（如“锚”），用本地化遗物名反查遗物 ID 再取对应图标。
   先精确匹配，再按最长标题包含匹配，避免“锚？？？”之类的长名误命中。 */
let relicNameIndex = null;
function relicNameMap() {
  if (relicNameIndex) return relicNameIndex;
  relicNameIndex = Object.keys(RELIC_LOCALE)
    .filter((key) => key.endsWith('.title'))
    .map((key) => ({
      id: key.slice(0, -'.title'.length),
      title: textOnly(RELIC_LOCALE[key]),
    }))
    .filter((it) => it.id && it.title && !it.title.includes('{'))
    .sort((a, b) => b.title.length - a.title.length);
  return relicNameIndex;
}

function relicIdFromDescription(description) {
  const text = textOnly(description);
  if (!text) return '';
  const list = relicNameMap();
  const exact = list.find((it) => text === it.title);
  if (exact) return exact.id;
  const hit = list.find((it) => text.includes(it.title));
  return hit ? hit.id : '';
}

function rewardMeta(r) {
  const key = rewardTypeKey(r);
  return REWARD_META[key] || { icon: 'icons/reward/reward_icon_card.png', label: (r && r.reward_type) || '奖励' };
}

function rewardIcon(r) {
  const meta = rewardMeta(r);
  const metaIcon = iconUrl(meta.icon);
  const key = rewardTypeKey(r);
  if (key === 'relic' || key === 'relicreward') {
    const relicId = relicIdFromDescription(r && r.description);
    if (relicId) {
      const src = iconUrl(`icons/relics/${relicIconSlug(relicId)}.png`);
      return `<span class="opt-icon reward-icon"><img src="${src}" alt="" draggable="false" onerror="this.onerror=null;this.src='${metaIcon}'" /></span>`;
    }
  }
  const potionId = key === 'potion' || key === 'potionreward'
    ? potionIdFromDescription(r && r.description)
    : '';
  const src = potionId ? iconUrl(`icons/potions/${potionId}.png`) : metaIcon;
  const onerror = potionId
    ? `this.onerror=null;this.src='${iconUrl('icons/reward/reward_icon_potion.png')}'`
    : "this.closest('.opt-icon').style.display='none'";
  return `<span class="opt-icon reward-icon"><img src="${src}" alt="" draggable="false" onerror="${onerror}" /></span>`;
}

/* 遗物选项/奖励的悬停提示：用本地化标题和已解析占位符的描述。 */
function relicOptionTip(relicId, fallbackName) {
  const id = String(relicId || '').toUpperCase();
  if (!id) return null;
  const rawTitle = RELIC_LOCALE[id + '.title'] || '';
  const rawDesc = RELIC_LOCALE[id + '.description'] || '';
  const title = textOnly(rawTitle) || textOnly(fallbackName || '') || '遗物';
  const desc = rawDesc ? relicResolveDescription({ relic_id: id, name: title, description: rawDesc }) : '';
  return desc || title ? { title, desc, kind: 'relic', decl: 'relic:' + id } : null;
}

function rewardRelicTip(r) {
  const key = rewardTypeKey(r);
  if (key !== 'relic' && key !== 'relicreward') return null;
  const id = String((r && r.relic_id) || '').toUpperCase() || relicIdFromDescription(r && r.description);
  return id ? relicOptionTip(id, (r && (r.name || r.description)) || '') : null;
}

function rewardPotionTip(r) {
  const key = rewardTypeKey(r);
  if (key !== 'potion' && key !== 'potionreward') return null;
  const potionId = String((r && r.potion_id) || '').toLowerCase() || potionIdFromDescription(r && r.description);
  if (!potionId) return null;
  const upper = potionId.toUpperCase();
  const rawDesc = POTION_LOCALE[upper + '.description'] || '';
  const title = (r && (r.name || r.description)) || textOnly(POTION_LOCALE[upper + '.title'] || '') || '药水';
  const desc = potionResolveDescription({ potion_id: upper, description: rawDesc });
  return desc || title ? { title, desc, decl: 'potion:' + upper } : null;
}

function renderReward() {
  const rw = state.reward || {};
  const items = (rw.rewards || []).map((r) => {
    return optionHtml(
      r.index, r.description || r.reward_type,
      '',
      { action: 'claim_reward', option_index: r.index },
      r.claimable === false,
      rewardIcon(r),
      rewardPotionTip(r) || rewardRelicTip(r)
    );
  }).join('');

  const cards = (rw.card_options || []).map((c) => cardHtml(c, {
    payload: { action: 'choose_reward_card', option_index: c.index },
  })).join('');

  const rewardAlts = rw.alternatives || [];
  const alts = has('choose_reward_alternative') ? rewardAlts.map((a) => optionBtn('choose_reward_alternative', a.label || '选项', {
    payload: { action: 'choose_reward_alternative', option_index: a.index },
    disabled: a.enabled === false,
  })).join('') : '';

  // 奖励主界面的“全部跳过”直接跳过剩余全部奖励（不领取）；全部领完后同一个按钮显示“前进”。
  const canSkip = !!(rw.can_proceed && !rw.pending_card_choice);
  const hasRemainingRewards = (rw.rewards || []).some((r) => r && r.claimable !== false);
  const skipAllAvailable = has('skip_rewards');
  const proceedAction = hasRemainingRewards && skipAllAvailable ? 'skip_rewards' : (hasRemainingRewards ? 'resolve_rewards' : 'collect_rewards_and_proceed');
  const proceedLabel = hasRemainingRewards ? '全部跳过' : '前进';
  const proceedAct = hasRemainingRewards && !skipAllAvailable ? { action: 'resolve_rewards', option_index: -1 } : { action: proceedAction };
  // 移动端奖励主界面把“跳过/前进”做成普通选项（与选牌面板的“跳过”一致），并单独占一个面板边框，
  // 不再显示右下角前进箭头。
  const mobileActionOption = mobileUiMode() && canSkip && !cards && !alts
    ? optionBtn(proceedAction, hasRemainingRewards ? '跳过' : '前进', { payload: proceedAct })
    : '';
  const mobileActionPanel = mobileActionOption ? `<div class="panel"><div class="col">${mobileActionOption}</div></div>` : '';
  const footer = cards || !canSkip || mobileActionOption ? '' : gameProceedButtonHtml({
    act: proceedAct, label: proceedLabel, disabled: busy,
  });
  const cardSkipBtns = has('skip_reward_cards') && !alts ? optionBtn('skip_reward_cards', '跳过') : '';
  const cardPanel = (cards || alts) ? `<div class="panel">
    ${gameBannerHtml('选择一张牌')}
    ${cards ? cardPreviewContainerHtml(cards, { className: 'hand' }) : ''}
    <div class="col" style="margin-top:12px">${alts}${cardSkipBtns}</div></div>` : '';

  return `
    ${items ? `<div class="panel"><h3>${t('COMBAT_REWARD_HEADER_LOOT', '搜刮！')}</h3><div class="col">${items}</div></div>` : ''}
    ${mobileActionPanel}
    ${cardPanel}
    ${footer}
  `;
}

/* 先古之民的台词：由 Mod 的 /data/ancient-dialogues 从游戏本地化表整理。
   当前事件接口不返回台词，网页直接显示第一组（首次相遇）台词在标题下方。 */
let ancientDialogueData = null;
function ancientTalkHtml(ev) {
  const id = String((ev && ev.event_id) || '').toUpperCase();
  if (!id) return '';
  const byAncient = ancientDialogueData && ancientDialogueData[id];
  if (!byAncient) return '';
  const char = String((state.run && state.run.character_id) || '').toUpperCase();
  const groups = byAncient[char] || byAncient.ANY;
  const dialogue = groups && groups[0];
  if (!dialogue || !dialogue.length) return '';
  const lines = dialogue
    .filter((l) => l && l.text)
    .map((l) => `<p class="ancient-line ${l.speaker === 'char' ? 'char' : 'ancient'}">${esc(l.text)}</p>`)
    .join('');
  return lines ? `<div class="ancient-talk">${lines}</div>` : '';
}

function renderEvent() {
  const ev = state.event || {};
  const opts = (ev.options || []).map((o) => optionHtml(
    o.index, eventOptionTitle(o),
    eventOptionDescription(o),
    { action: 'choose_event_option', option_index: o.index },
    o.is_locked,
    eventOptionRelicIcon(o)
  )).join('');
  const evTitleRaw = eventTitle(ev);
  const evAvatar = ANCIENT_AVATAR_FILES[String((ev && ev.event_id) || '').toLowerCase()] || '';
  const evAvatarSrc = evAvatar ? iconUrl(evAvatar) : '';
  const evArt = originalArtEnabled() ? bannerArtHtml(eventArtResourceKey(ev), 'event-art') : '';
  return `
    <div class="panel event-panel">
      ${evArt}
      <h3 class="event-title">${evAvatarSrc ? `<img class="event-ancient-avatar" src="${esc(evAvatarSrc)}" alt="" draggable="false" />` : ''}<span data-tip-keywords="${esc(evTitleRaw)}">${rich(evTitleRaw)}</span></h3>
      ${ancientTalkHtml(ev)}
      ${ev.description ? `<p style="color:#c3cad6;margin:0 0 12px" data-tip-keywords="${esc(ev.description)}">${rich(ev.description)}</p>` : ''}
      <div class="col">${opts || '<span class="empty">没有可选选项</span>'}</div>
    </div>
    ${has('proceed') ? gameProceedButtonHtml({ act: 'proceed', label: t('PROCEED.title', '继续'), disabled: busy }) : ''}`;
}

function renderRest() {
  const rs = state.rest || {};
  const canGo = has('proceed');
  const opts = (rs.options || []).map((o) => optionHtml(
    o.index, o.title || o.option_id, o.description,
    { action: 'choose_rest_option', option_index: o.index }, !o.is_enabled
  )).join('');
  // 移动端休息处把“继续前进”做成普通选项，并单独占一个面板边框（与奖励界面的跳过/前进一致），
  // 不再显示右下角前进箭头；桌面端保持原样。
  const mobileProceedOption = mobileUiMode() && canGo
    ? optionBtn('proceed', t('PROCEED_BUTTON', '继续前进'), { payload: { action: 'proceed' } })
    : '';
  const mobileProceedPanel = mobileProceedOption ? `<div class="panel"><div class="col">${mobileProceedOption}</div></div>` : '';
  const footer = canGo && !mobileProceedOption
    ? gameProceedButtonHtml({ act: 'proceed', label: t('PROCEED_BUTTON', '继续前进'), disabled: busy })
    : '';
  const heading = canGo ? '' : `<h3>${t('PROMPT', '我该做什么呢？')}</h3>`;
  const body = opts ? `<div class="col">${opts}</div>` : (canGo ? '' : '<div class="col"><span class="empty">没有选项</span></div>');
  const optionsPanel = heading || body ? `<div class="panel">${heading}${body}</div>` : '';
  return `${optionsPanel}${mobileProceedPanel}${footer}`;
}

/* 遗物 ID → 图标文件名：默认取小写，个别遗物图标带角色后缀或特殊命名 */
function relicIconHtml(relicId) {
  const id = String(relicId || '').toUpperCase();
  if (!id) return '';
  let slug = id.toLowerCase().replace(/[^a-z0-9_]/g, '_');
  if (id === 'YUMMY_COOKIE') {
    const char = String((state && state.run && state.run.character_id) || '').toUpperCase();
    const charSlug = {
      IRONCLAD: 'ironclad', SILENT: 'silent', DEFECT: 'defect',
      NECROBINDER: 'necro', REGENT: 'regent', FOOL: 'fool',
    }[char] || 'ironclad';
    slug = `yummy_cookie_${charSlug}`;
  }
  return `<span class="opt-icon"><img src="${iconUrl(`icons/relics/${slug}.png`)}" alt="" draggable="false" onerror="this.closest('.opt-icon').style.display='none'" /></span>`;
}

function renderChest() {
  const ch = state.chest || {};
  const opened = !!ch.is_opened;
  // 未打开宝箱时游戏不显示横幅和遗物（CurrentRelics 在进房时就已生成，不能直接拿来渲染）；
  // 点「打开宝箱」进入 is_opened 后才显示标题「里面有什么？」和遗物选项；拿走遗物后两者都隐藏。
  const options = opened ? (ch.relic_options || []) : [];
  // Mod 的 has_relic_been_claimed 在未领取时也会是 true（它按 UI 按钮是否存在判断），
  // 以“宝箱里的遗物是否已经出现在已拥有遗物里”为准。
  const claimed = opened && !options.length;
  const relics = options.map((r) => optionHtml(
    r.index, r.name, '',
    { action: 'choose_treasure_relic', option_index: r.index },
    false,
    relicIconHtml(r.relic_id),
    relicOptionTip(r.relic_id, r.name)
  )).join('');
  // 拿走遗物后不再显示「里面有什么？」横幅，也不留空面板，只保留前进/跳过按钮。
  const contentPanel = !opened
    ? `<div class="panel"><div class="col">${optionBtn('open_chest', '打开宝箱')}</div></div>`
    : (relics
      ? `<div class="panel">
          ${gameBannerHtml(t('TREASURE_BANNER', '里面有什么？'))}
          <div class="col">${relics}</div>
        </div>`
      : '');
  return `${contentPanel}
    ${opened && has('proceed') ? gameProceedButtonHtml({ act: 'proceed', label: claimed ? t('PROCEED_BUTTON', '前进') : '跳过', disabled: busy }) : ''}`;
}

function renderRelicSelection() {
  const rs = state.relic_selection || {};
  const relics = (rs.relics || []).map((r) => optionHtml(
    r.index, r.name, r.description || '',
    { action: 'choose_relic_option', option_index: r.index },
    !has('choose_relic_option'),
    relicIconHtml(r.relic_id),
    relicOptionTip(r.relic_id, r.name)
  )).join('');
  return `
    <div class="panel">
      ${gameBannerHtml(rich(rs.prompt || '选择一件遗物'), { html: true })}
      ${relics ? `<div class="col">${relics}</div>` : '<span class="empty">没有可选遗物</span>'}
      ${has('skip_selection') ? `<div class="col" style="margin-top:12px">${optionBtn('skip_selection', '跳过')}</div>` : ''}
    </div>`;
}

function renderBundleSelection() {
  const bundles = Array.isArray(state.bundles) ? state.bundles : [];
  if (!bundles.length) {
    // 选中卡包后原生界面进入预览确认阶段，接口的 bundles 会变成 null，
    // 此时仍停留在 BUNDLE_SELECTION（或在战斗中叠加），靠 confirm_bundle / cancel_preview 动作判断。
    const confirming = has('confirm_bundle') || has('cancel_preview');
    const bundleBack = has('cancel_preview')
      ? gameBackButtonHtml({ act: 'cancel_preview', label: '取消预览', disabled: busy })
      : '';
    const bundleConfirm = has('confirm_bundle')
      ? gameConfirmButtonHtml({ act: 'confirm_bundle', label: '确认卡包', disabled: busy })
      : '';
    const bundleSkip = has('skip_selection') ? actionBtn('skip_selection', '跳过') : '';
    return `
      <div class="panel bundle-confirm">
        ${gameBannerHtml(confirming ? '确认卡包' : '选择一个卡包')}
        ${confirming ? '<p class="hint">已选择卡包，确认后生效，也可以取消重新选择。</p>' : '<span class="empty">当前没有可选卡包</span>'}
        ${(bundleBack || bundleConfirm || bundleSkip)
          ? `<div class="bundle-actions bundle-confirm-actions">
              <div class="game-action-left">${bundleBack}</div>
              <div class="game-action-mid">${bundleSkip}</div>
              <div class="game-action-right">${bundleConfirm}</div>
            </div>`
          : ''}
      </div>`;
  }
  const panels = bundles.map((b, i) => {
    const optIndex = b.index != null ? b.index : i;
    const cards = b.cards || [];
    const cardsHtml = cards.map((c) => cardHtml(c, {})).join('');
    return `
      <div class="bundle-option">
        <div class="bundle-head">
          <b>卡包 ${i + 1}</b>
          <span class="hint">${cards.length} 张牌</span>
        </div>
        ${cardPreviewContainerHtml(cardsHtml || '<span class="empty">空卡包</span>', { className: 'hand bundle-hand' })}
        <div class="bundle-actions">
          ${has('choose_bundle') ? actionBtn('choose_bundle', `选择卡包 ${i + 1}`, { primary: true, payload: { action: 'choose_bundle', option_index: optIndex } }) : ''}
        </div>
      </div>`;
  }).join('');
  return `
    <div class="panel">
      <div class="bundle-select-head">
        ${gameBannerHtml('选择一个卡包')}
        ${has('skip_selection') ? actionBtn('skip_selection', '跳过') : ''}
      </div>
      <div class="bundle-grid">${panels}</div>
    </div>`;
}

const CRYSTAL_ITEM_LABELS = {
  Gold: '金币',
  Relic: '遗物',
  Potion: '药水',
  CardReward: '卡牌',
  Card: '卡牌',
  Curse: '诅咒',
};

function renderCrystalSphere() {
  const cs = state.crystal_sphere || {};
  const w = Number(cs.grid_width) || 11;
  const h = Number(cs.grid_height) || 11;
  const hidden = new Set((cs.hidden_cells || []).map((c) => `${c[0]},${c[1]}`));
  const items = cs.items || [];
  const cellItem = new Map();
  items.forEach((it) => {
    (it.cells || []).forEach(([x, y]) => {
      const key = `${x},${y}`;
      if (!cellItem.has(key)) cellItem.set(key, { item: it, anchor: x === it.x && y === it.y });
    });
  });
  const finished = !!cs.is_finished;
  const left = cs.divinations_left;
  const noLeft = left != null && Number(left) <= 0;
  const canClear = has('crystal_clear_cell') && !finished && !noLeft;
  const tool = String(cs.tool || 'small').toLowerCase();
  const toolLabel = tool === 'big' ? '大占卜' : '小占卜';

  let cellsHtml = '';
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const key = `${x},${y}`;
      const isHidden = hidden.has(key);
      const rec = cellItem.get(key);
      const it = rec && rec.item;
      const cls = ['cs-cell'];
      let text = '';
      let inner = '';
      let tip = `(${x}, ${y})`;
      if (isHidden) {
        cls.push('cs-hidden');
        if (it) cls.push('cs-has-item');
      } else if (it) {
        if (it.revealed) {
          cls.push(it.is_good === false ? 'cs-bad' : 'cs-good');
          const label = CRYSTAL_ITEM_LABELS[it.kind] || it.kind || '物品';
          if (rec.anchor) {
            const artSrc = originalArtEnabled() ? crystalItemArtUrl(it.kind) : '';
            if (artSrc) {
              cls.push('cs-has-art');
              inner = `<img class="cs-art-img" src="${esc(artSrc)}" alt="${esc(label)}" draggable="false" loading="lazy" decoding="async" />`;
            } else {
              text = label;
            }
          }
          tip += ` · ${label}`;
        } else {
          cls.push('cs-partial');
        }
      } else {
        cls.push('cs-empty');
      }
      const payload = isHidden && canClear ? { action: 'crystal_clear_cell', x, y, tool } : null;
      const attr = payload ? ` data-act='${esc(JSON.stringify(payload))}'` : '';
      cellsHtml += `<button type="button" class="${cls.join(' ')}"${attr}${payload ? '' : ' disabled'} title="${esc(tip)}" aria-label="${esc(tip)}">${inner || esc(text)}</button>`;
    }
  }

  const crystalArt = originalArtEnabled()
    ? bannerArtHtml('images/events/crystal_sphere/crystal_sphere_minigame_bg', 'crystal-art')
    : '';
  return `
    <div class="panel crystal-panel">
      ${crystalArt}
      <div class="spread crystal-head">
        <h3>水晶球占卜</h3>
        <span class="hint">剩余占卜 <b>${left == null ? '?' : esc(String(left))}</b> 次</span>
      </div>
      <div class="crystal-tools">
        ${actionBtn('crystal_set_tool', '小占卜（1 格）', {
          primary: tool === 'small',
          disabled: !has('crystal_set_tool') || finished,
          payload: { action: 'crystal_set_tool', tool: 'small' },
        })}
        ${actionBtn('crystal_set_tool', '大占卜（3×3）', {
          primary: tool === 'big',
          disabled: !has('crystal_set_tool') || finished,
          payload: { action: 'crystal_set_tool', tool: 'big' },
        })}
        <span class="hint">当前：${esc(toolLabel)} · 点击未翻开的格子占卜</span>
      </div>
      <div class="crystal-board" style="grid-template-columns:repeat(${w},minmax(0,1fr))">
        ${cellsHtml}
      </div>
      <div class="crystal-legend hint">
        <span><i class="cs-dot cs-dot-hidden"></i>未翻开</span>
        <span><i class="cs-dot cs-dot-empty"></i>空格</span>
        <span><i class="cs-dot cs-dot-good"></i>奖励</span>
        <span><i class="cs-dot cs-dot-bad"></i>诅咒</span>
      </div>
    </div>
    ${has('proceed') ? gameProceedButtonHtml({ act: 'proceed', label: finished ? '继续' : '前进', disabled: busy }) : ''}`;
}

const TIMELINE_STATE_META = {
  obtained: { label: '待揭示', cls: 'obtained' },
  complete: { label: '已解读', cls: 'complete' },
  notobtained: { label: '未获得', cls: 'locked' },
  none: { label: '未解锁', cls: 'locked' },
};

function renderTimeline() {
  const tl = state.timeline || {};
  const unlockItems = (state.unlock && state.unlock.items) || [];
  const overlay = tl.tutorial_open ? 'tutorial'
    : tl.unlock_screen_open ? 'unlock'
    : tl.inspect_open ? 'inspect'
    : (tl.can_confirm_overlay || has('confirm_timeline_overlay') ? 'generic' : '');
  if (overlay) {
    const meta = {
      tutorial: { title: '时间线教学', text: '了解时间线后继续。', btn: '知道了' },
      unlock: { title: '解锁内容', text: '新的内容已在时间线中解锁。', btn: '确认' },
      inspect: { title: '纪元详情', text: '查看纪元故事。', btn: '关闭详情' },
      generic: { title: '时间线提示', text: '请确认当前提示。', btn: '确认' },
    }[overlay];
    return `
      <div class="panel timeline-overlay">
        <h3>${esc(meta.title)}</h3>
        <p class="hint">${esc(meta.text)}</p>
        ${overlay === 'unlock' && unlockItems.length
          ? `<ul class="unlock-list">${unlockItems.map((it) => `<li>${esc(String(it))}</li>`).join('')}</ul>`
          : ''}
        <div class="row" style="margin-top:12px">
          ${has('confirm_timeline_overlay') ? actionBtn('confirm_timeline_overlay', meta.btn, { primary: true }) : ''}
        </div>
      </div>`;
  }
  const slots = tl.slots || [];
  const canChoose = has('choose_timeline_epoch');
  const slotsHtml = slots.map((s, i) => {
    const st = String(s.state || 'none').toLowerCase();
    const meta = TIMELINE_STATE_META[st] || { label: st || '未知', cls: 'locked' };
    const idx = s.index != null ? s.index : i;
    const title = s.title || s.epoch_id || `纪元 ${idx + 1}`;
    const actionable = !!s.is_actionable && canChoose;
    const artSrc = timelineArtUrl(s);
    const artHtml = artSrc ? `<span class="tl-art"><img src="${esc(artSrc)}" alt="" draggable="false" loading="lazy" decoding="async" /></span>` : '';
    if (actionable) {
      return `<button type="button" class="timeline-slot state-${esc(meta.cls)} actionable" data-act='${esc(JSON.stringify({ action: 'choose_timeline_epoch', option_index: idx }))}'>
        ${artHtml}
        <span class="tl-title">${esc(String(title))}</span>
        <span class="tl-meta">${esc(meta.label)} <b>›</b></span>
      </button>`;
    }
    return `<div class="timeline-slot state-${esc(meta.cls)}${s.is_actionable ? ' pending-action' : ''}">
      ${artHtml}
      <span class="tl-title">${esc(String(title))}</span>
      <span class="tl-meta">${esc(meta.label)}${s.is_actionable ? ' · 不可选' : ''}</span>
    </div>`;
  }).join('');
  return `
    <div class="panel timeline-panel">
      <div class="spread">
        <h3>时间线</h3>
      </div>
      <p class="hint">选择状态为“待揭示”的纪元，查看故事并解锁内容。</p>
      ${slots.length ? `<div class="timeline-grid">${slotsHtml}</div>` : '<span class="empty">没有时间线槽位</span>'}
      ${has('close_main_menu_submenu') ? `<div class="game-action-bar game-action-bar-single timeline-actions">${gameBackButtonHtml({ act: 'close_main_menu_submenu', label: '返回', disabled: busy })}</div>` : ''}
    </div>`;
}

function renderUnlock() {
  const u = state.unlock || {};
  const items = Array.isArray(u.items) ? u.items : [];
  return `
    <div class="panel">
      ${gameBannerHtml('解锁新内容')}
      ${items.length
        ? `<ul class="unlock-list">${items.map((it) => `<li>${esc(String(it))}</li>`).join('')}</ul>`
        : '<p class="hint">新的内容已解锁。</p>'}
      ${u.unlock_type ? `<div class="hint unlock-type">${esc(String(u.unlock_type))}</div>` : ''}
      <div class="row" style="margin-top:12px">
        ${has('confirm_unlock') ? actionBtn('confirm_unlock', '确认', { primary: true }) : ''}
      </div>
    </div>`;
}

function renderCapstoneSelection() {
  const cp = state.capstone || {};
  const options = cp.options || [];
  const canChoose = has('choose_capstone_option');
  const html = options.map((o, i) => {
    const idx = o.index != null ? o.index : (o.i != null ? o.i : i);
    return optionHtml(
      idx,
      o.line || o.label || `选项 ${i + 1}`,
      '',
      { action: 'choose_capstone_option', option_index: idx },
      !canChoose
    );
  }).join('');
  return `
    <div class="panel capstone-panel">
      <h3>请选择</h3>
      ${html ? `<div class="col">${html}</div>` : '<span class="empty">没有可选选项</span>'}
    </div>`;
}

function shopPriceHtml(item, stateText, shortOverride) {
  if (!item || item.price == null) return '';
  const short = shortOverride != null ? !!shortOverride : item.enough_gold === false;
  const sold = item.is_stocked === false;
  return `<span class="shop-price ${short ? 'short' : ''} ${sold ? 'sold' : ''}"><img src="${iconUrl('icons/icon_gold.png')}" alt="" /><span class="sp-num">${esc(String(item.price))}</span>${item.on_sale ? '<em>特价</em>' : ''}${stateText ? `<i class="sp-state">${esc(stateText)}</i>` : ''}</span>`;
}

function potionSlotsFull() {
  const potions = (state && state.run && state.run.potions) || [];
  return potions.length > 0 && potions.every((p) => p && p.occupied);
}

function shopCardTipKeywords(card) {
  const raw = cardRawDescription(card) || String((card && (card.resolved_rules_text || card.rules_text)) || '');
  const resolved = String((card && (card.resolved_rules_text || card.rules_text)) || '');
  const extra = [...CARD_KEYWORD_BEFORE, ...CARD_KEYWORD_AFTER]
    .map(cardKeywordTitle)
    .filter((title) => title && resolved.includes(title));
  return [raw, ...extra.map((title) => `[gold]${title}[/gold]`)].filter(Boolean).join(' ');
}

function shopGoodTipKeywords(item, kind) {
  const isRelic = kind === 'relic';
  const id = String((isRelic ? item.relic_id : item.potion_id) || '').toUpperCase();
  const raw = String(item.description || item.rules_text
    || (id ? (isRelic ? RELIC_LOCALE : POTION_LOCALE)[id + '.description'] : '') || '');
  if (!raw) return '';
  if (isRelic) return relicResolveDescription(Object.assign({}, item, { relic_id: id, description: raw }));
  return potionResolveDescription(Object.assign({}, item, { potion_id: id, description: raw }));
}

/* 商店卡牌只做升级后预览：从 /data/cards 的 upgrade 元数据拼出预览卡，购买动作仍用原卡 index。 */
function shopDisplayCard(card) {
  if (!shopShowUpgraded || !card || card.upgraded) return card;
  const id = String(card.card_id || card.id || '').toUpperCase();
  const meta = cardMetaIndex && cardMetaIndex.get(id);
  const up = meta && meta.upgrade;
  if (!up || !up.description || (up.status && up.status !== 'available')) return card;
  const preview = upgradedCard(Object.assign({}, card, { upgrade: up }));
  if (!preview.card_type && meta.type) preview.card_type = meta.type;
  if (!preview.rarity && meta.rarity) preview.rarity = meta.rarity;
  return preview;
}

function shopCardHtml(card) {
  if (card.is_stocked === false) return '<div class="shop-card shop-card-empty" aria-hidden="true"></div>';
  const display = shopDisplayCard(card);
  const afford = card.enough_gold !== false;
  const disabled = busy || !afford || !has('buy_card');
  const stateText = !afford ? '金币不足' : '';
  const tipKeywords = shopCardTipKeywords(display);
  const payload = { action: 'buy_card', option_index: card.index };
  const shopCardId = String(card.card_id || card.id || '').toUpperCase();
  const shopMeta = cardMetaIndex && cardMetaIndex.get(shopCardId);
  const shopCardType = String(display.card_type || (shopMeta && shopMeta.type) || '');
  const shopRuntime = String(display.resolved_rules_text || display.rules_text || tipKeywords || '');
  return `<div class="shop-card ${disabled ? 'locked' : ''}" ${disabled
    ? 'aria-disabled="true"'
    : `data-act='${esc(JSON.stringify(payload))}'`}${shopCardId ? ` data-tip-decl="card:${esc(shopCardId)}"` : ''}${display.upgraded ? ' data-tip-upgraded="1"' : ''}${shopCardType ? ` data-tip-card-type="${esc(shopCardType)}"` : ''}${shopRuntime ? ` data-tip-runtime="${esc(shopRuntime)}"` : ''}${tipKeywords ? ` data-tip-keywords="${esc(tipKeywords)}"` : ''}>
    ${cardHtml(display, {})}
    ${shopPriceHtml(card, stateText)}
  </div>`;
}

function shopGoodHtml(item, kind, action) {
  if (item.is_stocked === false) return '<div class="shop-good shop-good-empty" aria-hidden="true"></div>';
  const isRelic = kind === 'relic';
  const id = isRelic ? item.relic_id : item.potion_id;
  const slug = String(id || '').toLowerCase().replace(/[^a-z0-9_]/g, '_');
  const icon = slug
    ? `<img src="${iconUrl(`icons/${isRelic ? 'relics' : 'potions'}/${slug}.png`)}" alt="" draggable="false" />`
    : `<span class="sg-letter">${esc((item.name || (isRelic ? '遗' : '药')).slice(0, 1))}</span>`;
  const isPotion = !isRelic;
  const potionFull = isPotion && potionSlotsFull();
  const price = Number(item.price);
  const gold = Number(state && state.run && state.run.gold);
  const shortGold = !isPotion
    ? item.enough_gold === false
    : (Number.isFinite(gold) && Number.isFinite(price) ? gold < price : item.enough_gold === false);
  const disabled = busy || potionFull || shortGold || !has(action);
  const stateText = [potionFull ? '药水栏已满' : '', shortGold ? '金币不足' : ''].filter(Boolean).join(' · ');
  const descId = String(id || '').toUpperCase();
  const rawDesc = String(item.description || item.rules_text
    || (descId ? (isRelic ? RELIC_LOCALE : POTION_LOCALE)[descId + '.description'] : '') || '');
  const resolvedDesc = isRelic
    ? relicResolveDescription(Object.assign({}, item, { relic_id: descId, description: rawDesc }))
    : potionResolveDescription(Object.assign({}, item, { potion_id: descId, description: rawDesc }));
  const tipKeywords = shopGoodTipKeywords(item, kind);
  const payload = { action, option_index: item.index };
  const shopDecl = id ? ` data-tip-decl="${isRelic ? 'relic' : 'potion'}:${esc(String(id).toUpperCase())}"` : '';
  return `<div class="shop-good ${disabled ? 'locked' : ''}" ${disabled
    ? 'aria-disabled="true"'
    : `data-act='${esc(JSON.stringify(payload))}'`}${shopDecl}${tipKeywords ? ` data-tip-keywords="${esc(tipKeywords)}"` : ''}>
    <span class="sg-icon">${icon}</span>
    <span class="sg-body">
      <span class="sg-name">${esc(item.name || id || '商品')}</span>
      ${resolvedDesc ? `<span class="sg-desc">${rich(resolvedDesc)}</span>` : ''}
      ${shopPriceHtml(item, stateText, isPotion ? shortGold : undefined)}
    </span>
  </div>`;
}

/* 快速模式（Blitz）商店选项图标：游戏原版 packed/blitz/entry_<snake>.png（800×800）。
   Mod 给的 entry_type 是枚举名（如 CardUpgrade），文件名是 snake_case。
   原画模式用 800×800 原图；图标模式用缩到 96px 的小图标（icons/blitz/entry_<snake>.png，
   由 tools/make_blitz_icons.py 生成）。 */
function blitzEntryIconUrl(entry) {
  const snake = String((entry && entry.entry_type) || '')
    .replace(/([a-z0-9])([A-Z])/g, '$1_$2')
    .replace(/([A-Z]+)([A-Z][a-z])/g, '$1_$2')
    .toLowerCase()
    .replace(/[^a-z0-9_]/g, '');
  if (!snake) return '';
  if (originalArtEnabled()) return artResourceUrl(`images/packed/blitz/entry_${snake}`) || iconUrl(`blitz/entry_${snake}`);
  return iconUrl(`blitz/entry_${snake}`);
}

function shopBlitzEntryHtml(entry) {
  if (!entry) return '';
  const disabled = busy || entry.is_stocked !== true || !has('buy_blitz_entry');
  const status = String(entry.status || '');
  const stateText = entry.is_stocked
    ? '可选择'
    : (status === 'used' ? '已选择' : '不可用');
  const badge = entry.is_cursed ? '诅咒' : (entry.is_rare ? '稀有' : '');
  const payload = { action: 'buy_blitz_entry', option_index: entry.index };
  const name = entry.name || entry.entry_type || '选项';
  const desc = String(entry.description || '');
  const icon = blitzEntryIconUrl(entry);
  // 图标加载失败（未知类型/文件缺失）时退回首字占位
  const iconHtml = icon
    ? `<span class="sg-letter" style="display:none">${esc(name.slice(0, 1))}</span><img src="${esc(icon)}" alt="" draggable="false" onerror="this.previousElementSibling.style.display='flex';this.remove()">`
    : `<span class="sg-letter">${esc(name.slice(0, 1))}</span>`;
  return `<div class="shop-good shop-blitz-entry${entry.is_cursed ? ' cursed' : ''}${disabled ? ' locked' : ''}" ${disabled
    ? 'aria-disabled="true"'
    : `data-act='${esc(JSON.stringify(payload))}'`}${desc ? ` data-tip-keywords="${esc(desc)}"` : ''}>
    <span class="sg-icon">${iconHtml}</span>
    <span class="sg-body">
      <span class="sg-name">${esc(name)}${badge ? `<span class="sg-tag">${esc(badge)}</span>` : ''}</span>
      ${desc ? `<span class="sg-desc">${rich(desc)}</span>` : ''}
      <span class="shop-price${entry.is_stocked ? '' : ' sold'}"><span class="sp-num">${esc(stateText)}</span></span>
    </span>
  </div>`;
}

function shopRemovalHtml(removal) {
  const available = !!removal.available;
  const disabled = busy || !available || removal.enough_gold === false || !has('remove_card_at_shop');
  const stateText = removal.used ? '已使用' : (!available ? '不可用' : (removal.enough_gold === false ? '金币不足' : ''));
  const removalName = t('MERCHANT.cardRemovalService.title', '卡牌移除服务');
  const tipKeywords = t('MERCHANT.cardRemovalService.description', '');
  const payload = { action: 'remove_card_at_shop' };
  const icon = iconUrl(removal.used ? 'icons/card_removal_used.png' : 'icons/card_removal.png');
  return `<div class="shop-good shop-removal ${disabled ? 'locked' : ''}" ${disabled
    ? 'aria-disabled="true"'
    : `data-act='${esc(JSON.stringify(payload))}'`}${tipKeywords ? ` data-tip-keywords="${esc(tipKeywords)}"` : ''}>
    <span class="sg-icon"><img src="${icon}" alt="" draggable="false" /></span>
    <span class="sg-body">
      <span class="sg-name">${esc(removalName)}</span>
      ${shopPriceHtml(removal, stateText)}
    </span>
  </div>`;
}

/* 局部同步 DOM：保留已有节点（尤其 <img>），只改变化的属性/文字/子节点，避免整页重建导致图标闪烁。 */
function morphDom(oldNode, newNode) {
  if (oldNode.nodeType !== newNode.nodeType) return newNode.cloneNode(true);
  if (oldNode.nodeType === Node.TEXT_NODE) {
    if (oldNode.nodeValue !== newNode.nodeValue) oldNode.nodeValue = newNode.nodeValue;
    return oldNode;
  }
  if (oldNode.nodeType !== Node.ELEMENT_NODE) return oldNode;
  if (oldNode.tagName !== newNode.tagName) return newNode.cloneNode(true);
  for (const a of [...oldNode.attributes]) {
    if (!newNode.hasAttribute(a.name)) oldNode.removeAttribute(a.name);
  }
  for (const a of [...newNode.attributes]) {
    if (oldNode.getAttribute(a.name) !== a.value) oldNode.setAttribute(a.name, a.value);
  }
  const nextKids = [...newNode.childNodes];
  for (let i = 0; i < nextKids.length; i++) {
    const cur = oldNode.childNodes[i];
    if (!cur) {
      oldNode.appendChild(nextKids[i].cloneNode(true));
      continue;
    }
    const merged = morphDom(cur, nextKids[i]);
    if (merged !== cur) oldNode.replaceChild(merged, cur);
  }
  while (oldNode.childNodes.length > nextKids.length) oldNode.removeChild(oldNode.lastChild);
  return oldNode;
}

/* 把一段 HTML 增量合并进已有容器：相同节点原地更新，<img> 节点不重建，避免整块 innerHTML 重绘导致图标闪烁。 */
function morphInnerHtml(el, html) {
  const tpl = document.createElement('template');
  tpl.innerHTML = html;
  const nextKids = [...tpl.content.childNodes];
  for (let i = 0; i < nextKids.length; i++) {
    const cur = el.childNodes[i];
    if (!cur) {
      el.appendChild(nextKids[i].cloneNode(true));
      continue;
    }
    const merged = morphDom(cur, nextKids[i]);
    if (merged !== cur) el.replaceChild(merged, cur);
  }
  while (el.childNodes.length > nextKids.length) el.removeChild(el.lastChild);
}

function patchShopPreview(html) {
  const cur = app.querySelector(':scope > .panel');
  if (!cur) return false;
  const tpl = document.createElement('template');
  tpl.innerHTML = html;
  const next = tpl.content.querySelector('.panel');
  if (!next) return false;
  morphDom(cur, next);
  return true;
}

function shopRoomHtml() {
  const canOpen = has('open_shop_inventory');
  return `
    <div class="panel shop-room">
      <div class="spread">
        <h3 style="margin:0">商店</h3>
      </div>
      <div class="col shop-room-actions">
        ${optionHtml(0, '打开货架', '', { action: 'open_shop_inventory' }, busy || !canOpen)}
      </div>
    </div>
    ${has('proceed') ? gameProceedButtonHtml({ act: 'proceed', label: t('PROCEED_BUTTON', '前进'), disabled: busy, pulse: false }) : ''}`;
}

function renderShop() {
  const sh = state.shop || {};
  // 和游戏一致：进店先停留在商人房间，点「打开货架」后才显示货架；
  // 货架打开期间不能直接离开，必须先「关闭货架」回到房间，再点「前进」。
  if (!sh.is_open) return shopRoomHtml();
  const section = (arr, renderOne, cls = '') => {
    if (!arr || !arr.length) return '';
    return `<div class="shop-grid${cls ? ' ' + cls : ''}">${arr.map(renderOne).join('')}</div>`;
  };
  const hasCards = !!(Array.isArray(sh.cards) && sh.cards.some((c) => c && c.is_stocked !== false));
  let blitzNotice = '';
  if (sh.is_blitz) {
    const left = sh.blitz_choices_remaining;
    const leftText = left != null ? String(left) : '?';
    const noticeTpl = left != null && Number(left) <= 0
      ? t('MERCHANT.blitzSelection.none', '[red]你无法再选择更多货物了。[/red]')
      : t('MERCHANT.blitzSelection.remaining', '你还可以选择[blue]{Amount}[/blue]件货物。').replace('{Amount}', leftText);
    blitzNotice = `<div class="hint shop-notice">${rich(noticeTpl)}</div>`;
  }
  return `
    <div class="panel">
      <div class="spread">
        <h3 style="margin:0">商店</h3>
        ${hasCards ? `<div class="row">
          <button class="ghost shop-upgrade-toggle${shopShowUpgraded ? ' active' : ''}" data-shop-upgrade-preview="1" aria-pressed="${shopShowUpgraded ? 'true' : 'false'}" ${busy ? 'disabled' : ''}>查看升级</button>
        </div>` : ''}
      </div>
      ${blitzNotice}
      ${section(sh.blitz_entries, shopBlitzEntryHtml)}
      ${section(sh.cards, shopCardHtml, 'cards')}
      ${section(sh.relics, (x) => shopGoodHtml(x, 'relic', 'buy_relic'))}
      ${section(sh.potions, (x) => shopGoodHtml(x, 'potion', 'buy_potion'))}
      ${sh.card_removal ? `<div class="shop-grid">${shopRemovalHtml(sh.card_removal)}</div>` : ''}
      <div class="game-action-bar game-action-bar-single shop-room-actions">
        ${gameBackButtonHtml({ act: 'close_shop_inventory', label: '关闭货架', disabled: busy || !has('close_shop_inventory') })}
      </div>
    </div>`;
}

function canUpgradeCard(card) {
  return !!(card && card.upgrade && card.upgrade.status === 'available');
}

function upgradedCard(card) {
  const u = card.upgrade || {};
  return Object.assign({}, card, {
    upgraded: true,
    energy_cost: u.cost != null ? u.cost : card.energy_cost,
    star_cost: u.star_cost != null ? u.star_cost : card.star_cost,
    resolved_rules_text: u.description || card.resolved_rules_text || card.rules_text || '',
    rules_text: u.description || card.rules_text || '',
  });
}

function renderSelection() {
  const sel = state.selection || {};
  const upgradeMode = sel.kind === 'deck_upgrade_select';
  const cards = (sel.cards || []).map((c) => (upgradeMode
    ? cardHtml(c, {
      selected: c.selected,
      disabled: !canUpgradeCard(c),
      upgradeCard: canUpgradeCard(c) ? c.index : null,
    })
    : cardHtml(c, {
      selected: c.selected,
      payload: { action: 'select_deck_card', option_index: c.index },
    }))).join('');
  const head = sel.prompt || sel.title || '选择卡牌';
  // 单选屏（max_select=1）把 0/1 当噪音去掉；多选才显示进度
  const cnt = sel.max_select > 1 ? `<span class="dim">${sel.selected_count || 0}/${sel.max_select}</span>` : '';
  // 预览态下任务栈最上层是取消预览（对应游戏 PreviewCancel），其次才是关闭选择界面（Close）
  const backBtn = has('cancel_preview')
    ? gameBackButtonHtml({ act: 'cancel_preview', label: '取消预览', disabled: busy })
    : has('cancel_selection')
      ? gameBackButtonHtml({ act: 'cancel_selection', label: '取消', disabled: busy })
      : '';
  const midBtns = [
    has('skip_selection') ? actionBtn('skip_selection', '跳过') : '',
    has('proceed') ? actionBtn('proceed', t('PROCEED.title', '继续'), { primary: true }) : '',
  ].filter(Boolean).join('');
  const confirmBtn = has('confirm_selection')
    ? gameConfirmButtonHtml({ act: 'confirm_selection', label: '确认', disabled: busy })
    : '';
  const actions = (backBtn || midBtns || confirmBtn)
    ? `<div class="game-action-bar selection-actions">
        <div class="game-action-left">${backBtn}</div>
        <div class="game-action-mid">${midBtns}</div>
        <div class="game-action-right">${confirmBtn}</div>
      </div>`
    : '';
  return `
    <div class="panel">
      <div class="selection-head">
        ${gameBannerHtml(rich(head), { html: true, tipKeywords: head })}
        ${cnt}
      </div>
      ${cardPreviewContainerHtml(cards || '<span class="empty">没有卡牌</span>', { className: 'hand flow-cards selection-cards', style: 'margin-top:10px' })}
      ${actions}
    </div>`;
}

function openUpgradePreview(index) {
  const sel = (state && state.selection) || {};
  const card = (sel.cards || []).find((c) => Number(c.index) === Number(index));
  if (!canUpgradeCard(card)) return;
  upgradePreview = { card, after: upgradedCard(card) };
  lastUpgradeHtml = null;
  renderUpgradeModal();
}

function closeUpgradePreview() {
  upgradePreview = null;
  lastUpgradeHtml = null;
  const el = document.getElementById('upgradeModal');
  if (el) {
    el.hidden = true;
    el.innerHTML = '';
  }
  syncOverlayStack();
}

function renderUpgradeModal() {
  const el = document.getElementById('upgradeModal');
  if (!el) return;
  if (!upgradePreview) {
    el.hidden = true;
    el.innerHTML = '';
    syncOverlayStack();
    return;
  }
  const sel = (state && state.selection) || {};
  const card = (sel.cards || []).find((c) => Number(c.index) === Number(upgradePreview.card.index));
  if (sel.kind !== 'deck_upgrade_select' || !canUpgradeCard(card)) {
    closeUpgradePreview();
    return;
  }
  upgradePreview.card = card;
  upgradePreview.after = upgradedCard(card);
  const html = `<div class="upgrademodal-panel game-dialog" role="dialog" aria-modal="true" aria-label="升级预览">
      <div class="upgrademodal-head">
        <h3>升级预览</h3>
        <button class="ghost upgrademodal-x" data-upgrade-cancel="1" aria-label="关闭">✕</button>
      </div>
      <div class="upgrade-compare">
        <div class="upgrade-col">
          <div class="upgrade-label">升级前</div>
          ${cardHtml(card, {})}
        </div>
        <div class="upgrade-col">
          <div class="upgrade-label">升级后</div>
          ${cardHtml(upgradePreview.after, {})}
        </div>
      </div>
      <div class="game-action-bar upgrademodal-actions">
        <div class="game-action-left">${gameBackButtonHtml({ attrs: 'data-upgrade-cancel="1"', label: '取消' })}</div>
        <div class="game-action-right">${gameConfirmButtonHtml({ attrs: 'data-upgrade-confirm="1"', label: '确定升级', disabled: busy })}</div>
      </div>
    </div>`;
  if (html !== lastUpgradeHtml) {
    lastUpgradeHtml = html;
    morphInnerHtml(el, html);
  }
  el.hidden = false;
  syncOverlayStack();
}

function renderCardsView() {
  const sel = state.selection || {};
  const cards = (sel.cards || state.cards || []).map((c) => cardHtml(c, {})).join('');
  return `
    <div class="panel">
      <div class="spread">
        <h3 style="margin:0">牌堆 ${(sel.cards || state.cards || []).length}</h3>
        ${has('close_cards_view') ? actionBtn('close_cards_view', '关闭') : ''}
      </div>
      ${cardPreviewContainerHtml(cards || '<span class="empty">空</span>', { className: 'hand', style: 'margin-top:10px' })}
    </div>`;
}

function renderModal() {
  const m = state.modal || {};
  return `
    <div class="panel">
      <h3>弹窗 · ${esc(m.type_name || '')}</h3>
      <p style="color:#c3cad6">游戏里弹出了一个阻塞窗口，这里只能点确认或关闭。</p>
      <div class="row">
        ${m.can_confirm ? actionBtn('confirm_modal', '确认') : ''}
        ${m.can_dismiss ? actionBtn('dismiss_modal', '关闭', { ghost: true }) : ''}
      </div>
    </div>`;
}

/* ---------------- 药水：点顶栏药水槽，中间弹窗选择使用 / 丢弃 ---------------- */

function potionAt(index) {
  const list = (state && state.run && state.run.potions) || [];
  return list.find((p, i) => {
    if (!p || !p.occupied) return false;
    return Number(p.index) === Number(index) || (p.index == null && i === Number(index));
  }) || null;
}

/* 药水需要目标时，把 valid_target_indices 翻成可点的敌人 / 队友 */
function potionTargets(p) {
  const idxs = (p && p.valid_target_indices) || [];
  if (!idxs.length) return [];
  const space = p.target_index_space;
  let pool = [];
  if (space === 'enemies') pool = (state.combat && state.combat.enemies) || [];
  else if (space === 'players') pool = (state.combat && state.combat.players) || (state.run && state.run.players) || [];
  const byIndex = new Map();
  pool.forEach((x, i) => {
    if (!x) return;
    if (x.index != null) byIndex.set(Number(x.index), x);
    if (x.slot_index != null) byIndex.set(Number(x.slot_index), x);
    if (!byIndex.has(i)) byIndex.set(i, x);
  });
  return idxs.map((idx) => {
    const x = byIndex.get(Number(idx));
    if (!x) return { index: idx, name: `目标 ${Number(idx) + 1}`, hp: '' };
    const hp = x.current_hp != null && x.max_hp != null ? `${x.current_hp}/${x.max_hp}` : '';
    return { index: idx, name: x.name || x.character_name || x.player_name || `目标 ${Number(idx) + 1}`, hp };
  });
}

function openPotion(index) {
  if (busy) return;
  const p = potionAt(index);
  if (!p) return;
  potionOpen = { index: p.index != null ? p.index : index, step: 'actions' };
  lastPotionHtml = null;
  renderPotionModal();
}

function closePotion() {
  potionOpen = null;
  lastPotionHtml = null;
  const el = document.getElementById('potionModal');
  if (el) { el.hidden = true; el.innerHTML = ''; }
  syncOverlayStack();
}

function renderPotionModal() {
  const el = document.getElementById('potionModal');
  if (!el || !potionOpen) return;
  const p = potionAt(potionOpen.index);
  if (!p) { closePotion(); return; }
  if (potionOpen.step === 'target' && (!p.requires_target || !p.can_use)) potionOpen.step = 'actions';

  const pname = esc(p.name || '药水');
  const pid = String(p.potion_id || '').toLowerCase();
  const icon = pid ? `<img src="${iconUrl(`icons/potions/${pid}.png`)}" alt="" />` : '';
  const pdesc = potionResolveDescription(p);
  const pidUpper = String(p.potion_id || '').toUpperCase();
  const desc = pdesc ? `<div class="potionmodal-desc" data-tip-keywords="${esc(pdesc)}"${pidUpper ? ` data-tip-decl="potion:${esc(pidUpper)}"` : ''}>${rich(pdesc)}</div>` : '';
  let body;
  if (potionOpen.step === 'target') {
    const targets = potionTargets(p);
    body = `<div class="potionmodal-targets" aria-label="选择目标">${targets.map((t) =>
      `<button class="ghost potionmodal-target" data-potion-target="${t.index}">
        <span>${esc(t.name)}</span>${t.hp ? `<span class="dim">${esc(t.hp)}</span>` : ''}
      </button>`).join('') || '<div class="potionmodal-empty">没有可选目标</div>'}</div>
      ${gameBackButtonHtml({ attrs: 'data-potion-back="1"', label: '返回' })}`;
  } else {
    const canUse = !!p.can_use && has('use_potion') && (!p.requires_target || (p.valid_target_indices || []).length > 0);
    const canDiscard = !!p.can_discard && has('discard_potion');
    body = `${desc}
      <div class="potionmodal-actions">
        <button data-potion-use="1" ${canUse && !busy ? '' : 'disabled'}>使用</button>
        <button class="danger" data-potion-discard="1" ${canDiscard && !busy ? '' : 'disabled'}>丢弃</button>
      </div>`;
  }

  const html = `<div class="potionmodal-panel game-dialog" role="dialog" aria-modal="true" aria-label="${pname}">
      <div class="potionmodal-head">
        ${icon}
        <h3>${pname}</h3>
        <button class="ghost potionmodal-x" data-potion-close="1" aria-label="关闭">✕</button>
      </div>
      <div class="potionmodal-body">${body}</div>
    </div>`;
  if (html !== lastPotionHtml) {
    lastPotionHtml = html;
    morphInnerHtml(el, html);
  }
  el.hidden = false;
  syncOverlayStack();
}

function potionAct(payload) {
  if (busy) return;
  closePotion();
  act(payload);
}

function renderGameOver() {
  const go = state.game_over || {};
  const victory = go.is_victory != null ? go.is_victory : go.victory;
  const bannerText = victory === true ? '胜利' : victory === false ? '被击败' : '结算';
  return `
    <div class="panel">
      ${gameBannerHtml(bannerText)}
      <div class="stats">
        ${victory != null ? `<span>结果 <b>${victory ? '胜利' : '失败'}</b></span>` : ''}
        ${go.floor != null ? `<span>层数 <b>${go.floor}</b></span>` : ''}
        ${go.character_id ? `<span>角色 <b>${esc(String(go.character_id))}</b></span>` : ''}
      </div>
      ${go.waiting_for_other_players ? '<p class="hint" style="margin-top:10px">正在等待其他玩家完成结算。</p>' : ''}
      ${go.save_status === 'error' && go.save_error ? `<p class="hint" style="margin-top:10px">存档核对失败：${esc(String(go.save_error))}</p>` : ''}
      <div class="row" style="margin-top:12px">
        ${has('continue_game_over') ? actionBtn('continue_game_over', '继续', { primary: true }) : ''}
        ${has('dismiss_game_over_wait') ? actionBtn('dismiss_game_over_wait', '跳过等待') : ''}
        ${has('return_to_main_menu') ? actionBtn('return_to_main_menu', '返回主菜单') : ''}
      </div>
    </div>`;
}

function renderFallback() {
  const btns = actionNamesOf(state).map((a) => actionBtn(a, a)).join('');
  const dump = esc(JSON.stringify({
    screen: state.screen,
    turn: state.turn,
    actions: state.actions,
  }, null, 2));
  return `
    <div class="panel">
      <h3>未适配的界面：${esc(state.screen)}</h3>
      <div class="row">${btns || '<span class="empty">没有可用动作</span>'}</div>
      <pre style="color:#8d97a8;font-size:12px;overflow:auto;margin-top:12px">${dump}</pre>
    </div>`;
}

/* ---------------- 弹层：随时看地图 / 牌组 ---------------- */

function openSheet(kind) {
  if (kind === 'map' && (isBlitzRun() || !sheetMap())) return;
  if (kind === 'deck' && !(state && state.run && (state.run.deck || []).length)) return;
  if (PILE_META[kind] && !(state && state.combat)) return;
  sheetOpen = kind;
  lastSheetHtml = '';
  renderSheet();
}

function closeSheet() {
  sheetOpen = '';
  lastSheetHtml = '';
  lastSheetMap = null;
  const el = document.getElementById('sheet');
  if (el) { el.hidden = true; el.innerHTML = ''; }
  syncOverlayStack();
}

function toggleSheet(kind) {
  if (sheetOpen === kind) closeSheet();
  else openSheet(kind);
}

/* 日志弹窗：由顶栏「日志」按钮打开 */
function toggleLog(show) {
  const el = document.getElementById('logModal');
  if (!el) return;
  const open = show === undefined ? el.hidden : !!show;
  el.hidden = !open;
  if (open) {
    renderLog();
    requestAnimationFrame(() => { logEl.scrollTop = logEl.scrollHeight; });
  }
  syncOverlayStack();
}

function renderSheet() {
  const el = document.getElementById('sheet');
  if (!el) return;
  if (!sheetOpen) {
    if (!el.hidden) { el.hidden = true; el.innerHTML = ''; }
    syncOverlayStack();
    return;
  }
  // 快速模式地图常驻顶栏，不弹普通地图弹层（切模式/状态下残留下来的也收起）
  if (sheetOpen === 'map' && isBlitzRun()) {
    closeSheet();
    return;
  }

  let title = '', sub = '', body = '';
  if (sheetOpen === 'map') {
    const d = sheetMap();
    if (!d) {
      title = '地图';
      body = '<div class="empty">还没有地图数据。切到地图界面停留一下，之后就能随时打开。</div>';
    } else {
      // 旧缓存没存幕名；只要还是本局，就用当前 run 现算，不用等重新进地图界面
      title = mapTitle(d.floor, d.act || (d.stale ? '' : actName(state.run)));
      sub = d.stale ? '不是本局' : '';
      lastSheetMap = d.map;
      body = mapBoard(d.map, d.live);
    }
  } else if (sheetOpen === 'deck') {
    const deck = (state && state.run && state.run.deck) || [];
    const types = {};
    let upgraded = 0;
    deck.forEach((c) => {
      const t = c.card_type || '其他';
      types[t] = (types[t] || 0) + 1;
      if (c.upgraded) upgraded++;
    });
    title = '牌组 · ' + deck.length + ' 张';
    sub = Object.keys(types).map((k) => k + ' ' + types[k]).join(' · ') + (upgraded ? ' · 已升级 ' + upgraded : '');
    const groups = groupAdjacentDeckCards(deck);
    body = deck.length
      ? '<div class="hand sheet-deck' + (originalArtEnabled() ? '' : ' flow-cards') + '">' + groups.map(({ card, count }) => {
        const inner = cardHtml(card, {});
        return count > 1
          ? `<div class="hand-card deck-stack stacked">${inner}<span class="hand-count">×${count}</span></div>`
          : inner;
      }).join('') + '</div>'
      : '<div class="empty">还没有牌组数据。</div>';
  } else if (PILE_META[sheetOpen]) {
    const groups = pileGroups(sheetOpen);
    const total = pileTotal(groups);
    title = PILE_META[sheetOpen].title + ' · ' + total + ' 张';
    body = groups.length
      ? '<div class="pile-grid' + (originalArtEnabled() ? '' : ' flow-cards') + '">' + groups.map((g) => pileCardHtml(g)).join('') + '</div>'
      : '<div class="empty">这一堆是空的。</div>';
  }

  const titleCls = sheetOpen === 'map' ? ' class="center"' : '';
  const html = `<div class="sheet-panel game-dialog" role="dialog" aria-modal="true">
      <div class="sheet-head">
        <h3${titleCls}>${esc(title)}</h3>
        <span class="sub">${esc(sub)}</span>
        <button class="ghost sheet-x" data-sheet-close="1" aria-label="关闭">✕</button>
      </div>
      <div class="sheet-body">${body}</div>
    </div>`;
  const changed = html !== lastSheetHtml;
  if (changed) { lastSheetHtml = html; morphInnerHtml(el, html); }
  el.hidden = false;
  if (changed && !originalArtEnabled()) {
    const flow = el.querySelector('.flow-cards');
    if (flow) {
      layoutFlowCards(flow);
      if (document.fonts && document.fonts.ready) {
        document.fonts.ready.then(() => { if (flow.isConnected) layoutFlowCards(flow); });
      }
    }
  }
  if (changed && sheetOpen === 'map' && lastSheetMap) {
    requestAnimationFrame(() => drawMapEdges(el.querySelector('.map'), lastSheetMap, 'sheet'));
  }
  syncOverlayStack();
}

/* 图标模式的牌组/牌堆/手牌列表：所有卡等高（描述固定三行），宽度在文字放得下的前提下尽量收窄。
   纯 CSS 无法反推宽度，所以渲染后量一次：
   1) 描述区 CSS min-height 固定三行；单行自然宽下量得的三行高度作为统一高度；
   2) 每张卡在 [标题行最小宽, 单行自然宽] 上二分，找到仍不超过三行高度的最窄宽度。 */
function layoutFlowCards(root) {
  if (!root || originalArtEnabled()) return;
  const cards = Array.from(root.querySelectorAll('.card'));
  if (!cards.length) return;
  const boxes = cards.map((el) => (el.parentElement && el.parentElement.classList.contains('hand-card') ? el.parentElement : null));
  const MIN_W = 64;
  const titleMin = cards.map((el) => {
    const title = el.querySelector('.title');
    if (!title) return MIN_W;
    title.style.width = 'max-content';
    const tw = title.getBoundingClientRect().width;
    title.style.width = '';
    const cs = getComputedStyle(el);
    const extra = parseFloat(cs.paddingLeft) + parseFloat(cs.paddingRight)
      + parseFloat(cs.borderLeftWidth) + parseFloat(cs.borderRightWidth);
    return Math.max(MIN_W, Math.ceil(tw + extra));
  });
  cards.forEach((el, i) => {
    el.style.transition = 'none';
    el.style.height = 'auto';
    el.style.width = 'max-content';
    if (boxes[i]) boxes[i].style.width = '';
  });
  const natW = cards.map((el) => el.getBoundingClientRect().width);
  const H = Math.ceil(Math.max(...cards.map((el) => el.getBoundingClientRect().height)));
  root.style.setProperty('--fh', H + 'px');
  cards.forEach((el, i) => {
    let lo = titleMin[i];
    let hi = Math.max(lo, Math.ceil(natW[i]));
    while (lo < hi) {
      const mid = Math.floor((lo + hi) / 2);
      el.style.width = mid + 'px';
      if (boxes[i]) boxes[i].style.width = mid + 'px';
      if (el.getBoundingClientRect().height <= H + 0.01) hi = mid;
      else lo = mid + 1;
    }
    el.style.width = lo + 'px';
    if (boxes[i]) boxes[i].style.width = lo + 'px';
  });
  cards.forEach((el) => { el.style.height = ''; el.style.transition = ''; });
}

function redrawMaps() {
  drawMapEdges(app.querySelector('.map'), state && state.map, 'main');
  if (sheetOpen === 'map') {
    const el = document.getElementById('sheet');
    if (el && lastSheetMap) drawMapEdges(el.querySelector('.map'), lastSheetMap, 'sheet');
  }
}

/* ---------------- 交互 ---------------- */

function afterRender() {
  // 选中卡牌后自动进入目标选择：本轮渲染已把 require_target 的牌标成 selected
  drawMapEdges(app.querySelector('.map'), state && state.map, 'main');
  if (!originalArtEnabled()) {
    app.querySelectorAll('.flow-cards').forEach((el) => layoutFlowCards(el));
  }
  layoutCardPreviewContainers(app);
  syncGameBanners(app);
  syncGameScrollbars(app);
  scheduleGameScrollSync();
}

// 顶栏药水槽：点有药的槽打开使用 / 丢弃弹窗
hudEl.addEventListener('click', (e) => {
  const slot = e.target.closest('[data-potion-index]');
  if (slot) openPotion(Number(slot.getAttribute('data-potion-index')));
});
// 遗物栏：点击遗物图标打开遗物详情弹窗
relicbarEl.addEventListener('click', (e) => {
  const item = e.target.closest('[data-relic-index]');
  if (item) openRelic(Number(item.getAttribute('data-relic-index')));
});
relicbarEl.addEventListener('keydown', (e) => {
  if (e.key !== 'Enter' && e.key !== ' ') return;
  const item = e.target.closest('[data-relic-index]');
  if (!item) return;
  e.preventDefault();
  openRelic(Number(item.getAttribute('data-relic-index')));
});
hudEl.addEventListener('click', (e) => {
  const prof = e.target.closest('[data-profile-open]');
  if (prof) openProfileModal();
});
hudEl.addEventListener('keydown', (e) => {
  if (e.key !== 'Enter' && e.key !== ' ') return;
  const slot = e.target.closest('[data-potion-index]');
  if (!slot) return;
  e.preventDefault();
  openPotion(Number(slot.getAttribute('data-potion-index')));
});

// 手机底栏的药水槽
bottombarEl.addEventListener('click', (e) => {
  const slot = e.target.closest('[data-potion-index]');
  if (slot) openPotion(Number(slot.getAttribute('data-potion-index')));
});
bottombarEl.addEventListener('keydown', (e) => {
  if (e.key !== 'Enter' && e.key !== ' ') return;
  const slot = e.target.closest('[data-potion-index]');
  if (!slot) return;
  e.preventDefault();
  openPotion(Number(slot.getAttribute('data-potion-index')));
});

app.addEventListener('click', (e) => {
  const modInstallBtn = e.target.closest('[data-mod-install]');
  if (modInstallBtn) {
    if (!modInstallBtn.hasAttribute('disabled')) installMod();
    return;
  }
  const mainSettings = e.target.closest('[data-open-settings]');
  if (mainSettings) {
    settingsOpen = true;
    renderGameBar();
    return;
  }
  // 主菜单选项区的「存档」行：顶栏只在对局内显示，存档切换入口挪到了这里
  if (e.target.closest('[data-profile-open]')) {
    openProfileModal();
    return;
  }
  const shopUpgradeToggle = e.target.closest('[data-shop-upgrade-preview]');
  if (shopUpgradeToggle) {
    if (shopUpgradeToggle.hasAttribute('disabled')) return;
    hideHoverTip();
    shopShowUpgraded = !shopShowUpgraded;
    const html = renderShop();
    if (!patchShopPreview(html)) {
      lastHtml = null;
      render();
    } else {
      lastHtml = html;
      try { sessionStorage.setItem(APP_CACHE_KEY, html); } catch (e) { /* 忽略 */ }
    }
    return;
  }
  const pileBtn = e.target.closest('[data-pile]');
  if (pileBtn) {
    toggleSheet(pileBtn.getAttribute('data-pile'));
    return;
  }
  // 1) 升级候选：先弹预览，不直接提交选择
  const upCard = e.target.closest('[data-upgrade-card]');
  if (upCard && state && state.selection && state.selection.kind === 'deck_upgrade_select') {
    openUpgradePreview(Number(upCard.getAttribute('data-upgrade-card')));
    return;
  }
  // 2) 需要目标的牌：先选中，再等点敌人
  const cardEl = e.target.closest('[data-card]');
  if (cardEl && state && state.screen === 'COMBAT') {
    if (busy || endingTurn) return;
    const idx = Number(cardEl.getAttribute('data-card'));
    const card = ((state.combat && state.combat.hand) || []).find((c) => c.index === idx && !isCardPendingPlay(c));
    if (card) {
      pendingCard = pendingCard && pendingCard.index === idx ? null : card;
      applyPendingCard();
    }
    return;
  }
  // 3) 普通动作
  const el = e.target.closest('[data-act]');
  if (!el) return;
  let payload;
  try { payload = JSON.parse(el.getAttribute('data-act')); } catch { return; }
  if (payload && payload.action === 'game_launch') {
    if (!gameBusy) gameCmd('launch');
    return;
  }
  if (payload && payload.action === 'play_card') {
    queuePlayCard(payload);
    return;
  }
  if (payload && payload.action === 'choose_map_node') {
    chooseMapNode(payload, el);
    return;
  }
  act(payload);
});

document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') {
    if (closeTopOverlay()) return;
    // 商店货架打开时按 Esc 等价于游戏里返回键：先关闭货架回到商人房间
    if (state && state.screen === 'SHOP' && state.shop && state.shop.is_open) {
      if (!busy && has('close_shop_inventory')) act({ action: 'close_shop_inventory' });
      return;
    }
    pendingCard = null; applyPendingCard();
  }
  if (potionOpen || relicOpen) return;
  if ((e.key === 'e' || e.key === 'E') && state && state.screen === 'COMBAT' && has('end_turn')) {
    if (!busy && !endingTurn) act({ action: 'end_turn' });
  }
});

// 进程控制条：地图 / 牌组 / 设置（日志、图标开关、启动关闭游戏都收进设置菜单）
function onGameBarClick(e) {
  if (e.target.closest('[data-settings]')) {
    // 对局内齿轮还原游戏行为：打开暂停菜单；旧 Mod 没有该动作时才退回本地设置弹窗
    if (state && has('open_pause_menu')) {
      settingsOpen = false;
      if (!busy) act({ action: 'open_pause_menu' });
      return;
    }
    settingsOpen = !settingsOpen;
    renderGameBar();
    return;
  }
  const quickLoadBtn = e.target.closest('[data-quickload]');
  if (quickLoadBtn) {
    if (!quickLoadBtn.hasAttribute('disabled')) quickLoad();
    return;
  }
  if (e.target.closest('[data-open-agent]')) {
    window.location.href = './agent.html';
    return;
  }
  if (e.target.closest('[data-window-toggle]')) {
    if (!busy && !gameBusy) {
      const hidden = !!(state && state.window && (state.window.hidden || state.window.visible === false));
      act({ action: hidden ? 'show_game_window' : 'hide_game_window' });
    }
    return;
  }
  const modeBtn = e.target.closest('.modeswitch button[data-ui-mode]');
  if (modeBtn) { setUiMode(modeBtn.getAttribute('data-ui-mode')); return; }
  const compactBtn = e.target.closest('[data-card-compact]');
  if (compactBtn) { setCardCompact(!cardCompactOn); return; }
  if (settingsOpen) {
    settingsOpen = false;
    renderGameBar();
  }
  if (e.target.closest('[data-log]')) { toggleLog(); return; }
  const sheetBtn = e.target.closest('[data-sheet]');
  if (sheetBtn && !sheetBtn.hasAttribute('disabled')) {
    toggleSheet(sheetBtn.getAttribute('data-sheet'));
    return;
  }
  const btn = e.target.closest('[data-game]');
  if (!btn || btn.hasAttribute('disabled')) return;
  gameCmd(btn.getAttribute('data-game'));
}

document.getElementById('gamebar').addEventListener('click', onGameBarClick);
document.getElementById('settingsMenu').addEventListener('click', onGameBarClick);
bottombarEl.addEventListener('click', onGameBarClick);

/* 暂停菜单交互：按钮 / 左下返回 / 放弃确认弹窗 / 百科大全子页 */
function onPauseMenuClick(e) {
  if (!pauseMenuActive()) return;
  const compClear = e.target.closest('[data-comp-clear]');
  if (compClear) {
    const input = pauseMenuEl.querySelector('[data-comp-search]');
    if (input) {
      input.focus();
      if (input.value.trim() !== '') {
        input.value = '';
        compendiumQuery = '';
        applyCompendiumFilter();
      }
    }
    return;
  }
  if (e.target.closest('[data-pause-action="back"]')) {
    if (state.screen === 'MODAL') return;
    if (pausePage === 'compendium') {
      pausePage = null; compendiumQuery = ''; lastPauseHtml = '';
      renderPauseMenu();
      return;
    }
    if (!busy && has('close_pause_menu')) act({ action: 'close_pause_menu' });
    return;
  }
  const tabBtn = e.target.closest('[data-comp-tab]');
  if (tabBtn) {
    const tab = tabBtn.getAttribute('data-comp-tab');
    if (tab && tab !== compendiumTab) {
      compendiumTab = tab; compendiumQuery = '';
      ensureCompendiumData();
      lastPauseHtml = '';
      renderPauseMenu();
    }
    return;
  }
  if (e.target.closest('[data-comp-retry]')) {
    delete compendiumErrors[compendiumTab];
    compendiumLoading[compendiumTab] = false;
    ensureCompendiumData();
    lastPauseHtml = '';
    renderPauseMenu();
    return;
  }
  const btn = e.target.closest('[data-pause-action]');
  if (!btn || btn.disabled || btn.hasAttribute('disabled')) return;
  const action = btn.getAttribute('data-pause-action');
  switch (action) {
    case 'resume':
      if (!busy && has('close_pause_menu')) act({ action: 'close_pause_menu' });
      break;
    case 'settings':
      settingsOpen = true;
      renderGameBar();
      break;
    case 'compendium':
      pausePage = 'compendium'; compendiumTab = 'cards'; compendiumQuery = '';
      ensureCompendiumData();
      lastPauseHtml = '';
      renderPauseMenu();
      break;
    case 'give_up':
      if (!busy) act({ action: 'abandon_run' });
      break;
    case 'save_and_quit':
      if (!busy) act({ action: 'save_and_quit' });
      break;
    case 'quick_sl':
      if (!busy && !quickLoadBusy) quickLoad();
      break;
    case 'confirm_modal':
      if (!busy) act({ action: 'confirm_modal' });
      break;
    case 'dismiss_modal':
      if (!busy) act({ action: 'dismiss_modal' });
      break;
  }
}
pauseMenuEl.addEventListener('click', onPauseMenuClick);
pauseMenuEl.addEventListener('input', (e) => {
  if (e.target && e.target.matches && e.target.matches('[data-comp-search]')) {
    compendiumQuery = e.target.value || '';
    applyCompendiumFilter();
  }
});

// 点设置菜单以外的地方收起菜单
document.addEventListener('click', (e) => {
  if (!settingsOpen) return;
  // 注意：点设置后 gamebar 会整体重绘，target 已经脱离 #gamebar，
  // 但仍留在旧的 .settings-wrap 里，所以按 wrap 判断。
  if (e.target.closest('#gamebar') || e.target.closest('#bottombar') || e.target.closest('.settings-wrap') || e.target.closest('.settings-menu') || e.target.closest('#pauseMenu') || e.target.closest('[data-open-settings]')) return;
  settingsOpen = false;
  renderGameBar();
});

// 弹层：点右上角 ✕ 或点遮罩空白处关闭，点面板内部不关
document.getElementById('sheet').addEventListener('click', (e) => {
  if (e.target.closest('[data-sheet-close]') || e.target.id === 'sheet') closeSheet();
});

document.getElementById('logModal').addEventListener('click', (e) => {
  if (e.target.closest('[data-log-close]') || e.target.id === 'logModal') toggleLog(false);
});

document.getElementById('relicModal').addEventListener('click', (e) => {
  if (e.target.closest('[data-relic-close]') || e.target.id === 'relicModal') closeRelicModal();
});

document.getElementById('potionModal').addEventListener('click', (e) => {
  if (e.target.closest('[data-potion-close]') || e.target.id === 'potionModal') { closePotion(); return; }
  if (!potionOpen) return;
  if (e.target.closest('[data-potion-back]')) {
    potionOpen.step = 'actions';
    lastPotionHtml = null;
    renderPotionModal();
    return;
  }
  const p = potionAt(potionOpen.index);
  if (!p) { closePotion(); return; }
  if (e.target.closest('[data-potion-discard]')) {
    if (!p.can_discard || !has('discard_potion')) return;
    potionAct({ action: 'discard_potion', option_index: p.index });
    return;
  }
  if (e.target.closest('[data-potion-use]')) {
    if (!p.can_use || !has('use_potion')) return;
    if (p.requires_target) {
      if (!(p.valid_target_indices || []).length) return;
      potionOpen.step = 'target';
      lastPotionHtml = null;
      renderPotionModal();
      return;
    }
    potionAct({ action: 'use_potion', option_index: p.index });
    return;
  }
  const target = e.target.closest('[data-potion-target]');
  if (target) {
    if (!p.can_use || !has('use_potion')) return;
    const ti = Number(target.getAttribute('data-potion-target'));
    if (!(p.valid_target_indices || []).map(Number).includes(ti)) return;
    potionAct({ action: 'use_potion', option_index: p.index, target_index: ti });
  }
});

document.getElementById('profileModal').addEventListener('click', (e) => {
  if (e.target.closest('[data-profile-close]') || e.target.id === 'profileModal') {
    closeProfileModal();
    return;
  }
  const slot = e.target.closest('[data-profile-slot]');
  if (!slot) return;
  const idx = Number(slot.getAttribute('data-profile-slot'));
  if (!idx || idx === (Number(state && state.native_profile_id) || 1)) return;
  closeProfileModal();
  act({ action: 'switch_profile', option_index: idx });
});
document.getElementById('profileModal').addEventListener('keydown', (e) => {
  if (e.key !== 'Enter' && e.key !== ' ') return;
  const slot = e.target.closest('[data-profile-slot]');
  if (!slot) return;
  e.preventDefault();
  const idx = Number(slot.getAttribute('data-profile-slot'));
  if (!idx || idx === (Number(state && state.native_profile_id) || 1)) return;
  closeProfileModal();
  act({ action: 'switch_profile', option_index: idx });
});

document.getElementById('upgradeModal').addEventListener('click', (e) => {
  if (e.target.closest('[data-upgrade-cancel]') || e.target.id === 'upgradeModal') {
    closeUpgradePreview();
    return;
  }
  if (!e.target.closest('[data-upgrade-confirm]') || !upgradePreview || busy) return;
  const index = upgradePreview.card.index;
  closeUpgradePreview();
  act({ action: 'select_deck_card', option_index: index });
});

/* 所有 data-tip / 关键词元素的悬停/聚焦提示 */
const HOVER_TIP_SEL = '[data-tip-title], [data-tip-desc], [data-tip-keywords], [data-kw], [data-tip-history]';
function hoverTipElementFrom(target) {
  if (!target || !target.closest) return null;
  /* 关键词不再单独抢占：只要在带悬停提示的整块元素内，统一由整块元素触发提示 */
  const kwEl = target.closest('[data-kw]');
  if (kwEl) {
    const whole = target.closest('[data-tip-title], [data-tip-desc], [data-tip-keywords]');
    if (whole) return whole;
    return kwEl;
  }
  return target.closest(HOVER_TIP_SEL);
}
function clearRefreshHover() {
  if (app.classList.contains('hover-reset')) app.classList.remove('hover-reset');
}
document.addEventListener('pointermove', clearRefreshHover, { capture: true, passive: true });
document.addEventListener('pointerdown', clearRefreshHover, { capture: true, passive: true });
document.addEventListener('touchstart', clearRefreshHover, { capture: true, passive: true });
document.addEventListener('mouseover', (e) => {
  const el = hoverTipElementFrom(e.target);
  if (el && hoverTipTarget !== el) showHoverTip(el);
});
document.addEventListener('mouseout', (e) => {
  const el = hoverTipElementFrom(e.target);
  if (!el || hoverTipTarget !== el) return;
  if (e.relatedTarget && el.contains(e.relatedTarget)) return;
  hideHoverTip();
});
document.addEventListener('focusin', (e) => {
  const el = hoverTipElementFrom(e.target);
  if (el) showHoverTip(el);
});
document.addEventListener('focusout', (e) => {
  const el = e.target.closest && e.target.closest(HOVER_TIP_SEL);
  if (el && hoverTipTarget === el) hideHoverTip();
});
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && hoverTipTarget) hideHoverTip();
});
window.addEventListener('scroll', repositionHoverTips, true);
window.addEventListener('resize', repositionHoverTips);

/* ---------------- 返回/确认键拖出移回状态机 ----------------
   对齐游戏 NBackButton 修复后的交互逻辑：
   - 按下进入 armed + pressed；按住拖出按钮时只恢复未按下外观（is-pressed 移除），保留 armed；
   - 按住移回按钮时跳过 hover 放大/金边（is-armed 屏蔽 :hover），重新进入 pressed；
   - 在按钮内松开走原生 click 正常触发一次；在按钮外松开只清理状态，再移回就是普通 hover。 */
const gameButtonPresses = new Map(); // pointerId -> { el, inside }
function clearGameButtonPress(pointerId) {
  const st = gameButtonPresses.get(pointerId);
  if (!st) return;
  st.el.classList.remove('is-armed', 'is-pressed');
  gameButtonPresses.delete(pointerId);
}
function clearAllGameButtonPresses() {
  for (const id of [...gameButtonPresses.keys()]) clearGameButtonPress(id);
}
function gameButtonHitTest(el, x, y) {
  const hit = document.elementFromPoint(x, y);
  return !!hit && (hit === el || el.contains(hit));
}
document.addEventListener('pointerdown', (e) => {
  if (e.button !== 0 || !e.target || !e.target.closest) return;
  const el = e.target.closest('button.game-btn, button.game-back, button.game-confirm, button.game-proceed');
  if (!el || el.disabled) return;
  for (const [id, st] of [...gameButtonPresses]) {
    if (st.el === el) clearGameButtonPress(id);
  }
  gameButtonPresses.set(e.pointerId, { el, inside: true });
  el.classList.add('is-armed', 'is-pressed');
}, true);
window.addEventListener('pointermove', (e) => {
  const st = gameButtonPresses.get(e.pointerId);
  if (!st) return;
  if (!st.el.isConnected) { clearGameButtonPress(e.pointerId); return; }
  // 鼠标已在页面外松开导致漏掉 pointerup 时，用 buttons 兜底清理
  if (e.pointerType === 'mouse' && (e.buttons & 1) === 0) {
    clearGameButtonPress(e.pointerId);
    return;
  }
  const inside = gameButtonHitTest(st.el, e.clientX, e.clientY);
  if (inside === st.inside) return;
  st.inside = inside;
  st.el.classList.toggle('is-pressed', inside);
}, true);
function finishGameButtonPointer(e) {
  if (gameButtonPresses.has(e.pointerId)) clearGameButtonPress(e.pointerId);
}
window.addEventListener('pointerup', finishGameButtonPointer, true);
window.addEventListener('pointercancel', finishGameButtonPointer, true);
window.addEventListener('blur', clearAllGameButtonPresses);
document.addEventListener('visibilitychange', () => {
  if (document.hidden) clearAllGameButtonPresses();
});

/* ---------------- 入口优化：页面不跳，只把数据通道切到家宽 IPv6 ---------------- */
/* 和后台 optimizeEntry 同一套思路：先探一下直连可达性，通就把 API 基址换过去，
   页面本身留在原来的源站，所以没有刷新、没有闪屏、选择到哪一局都不中断。
   跨域带不了 cookie，改用 /sts2/link 发的两小时票据（X-Sts2-Key 头），过期或断线会自动退回中转。 */

const ENTRY_OPT_KEY = 'sts2_entry_opt';
const ENTRY_OPT_TTL = 10 * 60 * 1000;   // 直连地址缓存 10 分钟，刷新页面不重复探测

/* 顶栏入口标记：直连还是中转，方便一眼确认走的是哪条路 */
function markEntry() {
  const el = document.getElementById('entryTag');
  if (!el) return;
  const host = location.hostname;
  const local = host === 'localhost' || host === '127.0.0.1';
  const direct = !!API_BASE || local || host.includes(':');
  el.textContent = local ? '本机' : (direct ? '直连' : '中转');
  el.classList.toggle('direct', direct);
  el.setAttribute('data-tip-title', local ? ('本机直连 ' + host) : (direct ? ('数据直连 ' + (API_BASE || host)) : ('经腾讯云中转 ' + host)));
  el.removeAttribute('title');
}

async function refreshDirect(force) {
  const host = location.hostname;
  // 本来就是直连入口（IPv6 字面量）或本机，不用换
  if (host.includes(':') || host === 'localhost' || host === '127.0.0.1') { markEntry(); return; }

  if (!force) {
    try {
      const c = JSON.parse(sessionStorage.getItem(ENTRY_OPT_KEY) || 'null');
      if (c && c.base && c.key && Date.now() - c.at < ENTRY_OPT_TTL) {
        API_BASE = c.base; API_KEY = c.key; markEntry();
        return;
      }
    } catch (e) { }
  }

  try {
    const r = await fetch('./link', { cache: 'no-store' });
    if (!r.ok) { markEntry(); return; }
    const j = await r.json();
    if (!j || !j.base || !j.key || !j.probe) { markEntry(); return; }

    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), 900);
    try {
      // no-cors：只判断"连得上"，不读响应
      await fetch(j.probe, { mode: 'no-cors', cache: 'no-store', signal: ctl.signal });
    } catch (e) {
      clearTimeout(timer);
      markEntry();
      return;
    }
    clearTimeout(timer);

    API_BASE = j.base;
    API_KEY = j.key;
    try { sessionStorage.setItem(ENTRY_OPT_KEY, JSON.stringify({ base: j.base, key: j.key, at: Date.now() })); } catch (e) { }
    markEntry();
  } catch (e) { /* 探测异常：保持中转 */ }
}

async function waitBootFonts() {
  if (!document.fonts || !document.fonts.ready) return;
  // 先强制一次排版，触发当前界面实际用到的字体请求
  void document.body.offsetHeight;
  let settled = false;
  const ready = document.fonts.ready.then(() => { settled = true; });
  await Promise.race([ready, new Promise((r) => setTimeout(r, 500))]);
  // 弱网/首次打开时字体可能几秒后才下完，直接用系统字体兜底，避免稍后字体替换导致文字重排闪烁
  if (!settled || document.fonts.status !== 'loaded') {
    document.documentElement.classList.add('font-fallback');
  }
}

async function waitBootAncient(maxMs = 1500) {
  if (!ancientIconPending || !ancientIconPromise) return;
  await Promise.race([
    ancientIconPromise.catch(() => {}),
    new Promise((resolve) => setTimeout(resolve, maxMs)),
  ]);
}

function bootVisibleImages() {
  const roots = ['topbar', 'relicbar', 'bottombar', 'app']
    .map((id) => document.getElementById(id))
    .filter(Boolean);
  if (!roots.length) return [];
  const out = [];
  for (const img of document.images) {
    if (!img.getAttribute('src')) continue;
    if (!roots.some((root) => root.contains(img))) continue;
    const rect = img.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) continue;
    if (rect.bottom <= 0 || rect.right <= 0 || rect.top >= window.innerHeight || rect.left >= window.innerWidth) continue;
    out.push(img);
  }
  return out;
}

async function waitBootImages(maxMs = 1600) {
  const deadline = performance.now() + maxMs;
  while (performance.now() < deadline) {
    const left = deadline - performance.now();
    if (left <= 0) break;
    const imgs = bootVisibleImages();
    if (!imgs.length) return;
    const pending = imgs.filter((img) => !img.complete);
    if (pending.length) {
      await new Promise((resolve) => {
        let remaining = pending.length;
        let done = false;
        const finish = () => {
          if (done) return;
          done = true;
          clearTimeout(timer);
          resolve();
        };
        const timer = setTimeout(finish, Math.min(left, 150));
        for (const img of pending) {
          const onSettle = () => {
            img.removeEventListener('load', onSettle);
            img.removeEventListener('error', onSettle);
            if (--remaining <= 0) finish();
          };
          img.addEventListener('load', onSettle);
          img.addEventListener('error', onSettle);
        }
      });
      continue;
    }
    const decodes = imgs
      .filter((img) => img.naturalWidth > 0 && typeof img.decode === 'function')
      .map((img) => img.decode().catch(() => {}));
    if (decodes.length) {
      const timeout = Math.min(Math.max(0, deadline - performance.now()), 200);
      await Promise.race([
        Promise.all(decodes),
        new Promise((resolve) => setTimeout(resolve, timeout)),
      ]);
    }
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    const now = bootVisibleImages();
    if (now.length === 0 || now.every((img) => img.complete)) return;
  }
}

function revealBoot() {
  const splash = document.getElementById('bootSplash');
  if (!splash || splash.classList.contains('hide')) return;
  splash.classList.add('hide');
  syncGameButtonEntrance(true); // 启动遮罩淡出时让当前屏的返回/确认键补播一次滑入
  setTimeout(() => splash.remove(), 900);
}

(async () => {
  bindGameScrollGlobal();
  document.body.classList.toggle('mobile-ui', mobileUiMode());
  markEntry();
  if (originalArtEnabled()) ensureOriginalArt();
  // 先用上次缓存的图标清单垫上，避免等 /data/assets 回来前先渲染占位块；
  // 清单请求与游戏状态、本地化并行发出，回来后立即替换并重绘。
  loadCachedAssetManifest();
  const assetReady = fetchDataCollection('data/assets')
    .then((data) => { applyAssetData(data); return data; })
    .catch((e) => { console.warn('[data] assets 加载失败', e); return null; });
  const localeReady = loadLocale();
  if (!game) await refreshGame();
  // 游戏未启动/Mod 未就绪时先直接显示离线页，不要把整个启动流程卡在会超时的 /api/state、/api/data 上
  if (!(game && game.running && game.api_ready)) {
    bootStatePending = false;
    if (!ASSET_MANIFEST) loadAssetManifest({});
    bootReady = true;
    render();
    await Promise.all([waitBootFonts(), waitBootAncient()]);
    await waitBootImages();
    revealBoot();
    refreshDirect(false);
    await localeReady;
    loadCardEnergyColors();
    startStream();
    scheduleFallback();
    return;
  }
  refreshDirect(false);
  const statePromise = refreshState();
  await localeReady;
  await Promise.all([statePromise, loadStaticData(assetReady), loadPowerMeta(), loadCardMeta(), loadCardEnergyColors()]);
  bootStatePending = false;
  bootReady = true;
  render();
  await Promise.all([waitBootFonts(), waitBootAncient()]);
  await waitBootImages();
  revealBoot();
  startStream();
  scheduleFallback();
})();

