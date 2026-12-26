/* STS2 Agent 文本控制台
   独立于 app.js 的纯文本桌面界面；复用现有 /api/state、/api/action、/api/events/stream。
   不使用图片、不输出任何彩色，所有信息以命令行文本呈现。 */
(() => {
  'use strict';

  const ENTRY_OPT_KEY = 'sts2.agent_entry_opt';
  const ENTRY_OPT_TTL = 10 * 60 * 1000;
  const LOG_KEY = 'sts2.agent.log.v1';
  const POLL_OK = 5000;
  const POLL_BAD = 1200;

  let state = null;
  let locale = Object.create(null);
  let ancientDialogues = null;
  let commands = [];
  let activity = [];
  let logRunKey = null;
  let busy = false;
  let pendingCard = null;
  let pendingPotion = null;
  let API_BASE = '';
  let API_KEY = '';
  let streamConnected = false;
  let streamCtl = null;
  let pollTimer = 0;
  let refreshTimer = 0;
  let lastFeedHtml = '';
  let lastLeftHtml = '';
  let lastRightHtml = '';
  let lastTopText = '';
  let lastChipsHtml = '';
  let agentSettingsOpen = false;
  let scrollToBottomNext = true;

  const el = (id) => document.getElementById(id);

  function esc(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  /* 游戏文本是 BBCode 风格。Agent 版不需要样式，只还原内容文字。 */
  function cleanText(s) {
    let t = String(s == null ? '' : s);
    t = t.replace(/\[lb\]/gi, '[').replace(/\[rb\]/gi, ']');
    t = t.replace(/\[\/?(?:b|i|s|u|center|indent|sine|jitter|shake|rainbow|thinky(?:_dots)?|fly_in|fade_in|scramble|font_size(?:=[^\]]*)?|gold|blue|red|purple|green|orange|aqua|pink|yellow)\]/gi, '');
    return t;
  }

  function resolveVars(text, values) {
    let t = cleanText(text);
    t = t.replace(/\{([A-Za-z0-9_]+)(?::([^}]*))?\}/g, (m, k, fmt) => {
      let v = null;
      if (values && typeof values === 'object') {
        const raw = values[k];
        if (raw != null && typeof raw !== 'object') v = String(raw);
      }
      if (v == null) return '';
      const f = String(fmt || '');
      if (/\benergyIcons\s*\(/.test(f)) return v + '点能量';
      if (/\bstarIcons\s*\(/.test(f)) return v + '点星';
      return v;
    });
    return t.trim();
  }

  function formatTime(ts) {
    try {
      return new Date(ts || Date.now()).toLocaleTimeString('zh-CN', {
        hour12: false, hour: '2-digit', minute: '2-digit', second: '2-digit',
      });
    } catch (e) {
      return '';
    }
  }

  function actionNamesOf(st) {
    return ((st && st.actions) || []).map((a) => (typeof a === 'string' ? a : a && a.name)).filter(Boolean);
  }

  function has(name) {
    return actionNamesOf(state).includes(name);
  }

  function runKeyOf(st) {
    if (!st) return 'none';
    const rid = st.run_id || (st.run && (st.run.run_id || st.run.id));
    if (rid != null) return 'RUN:' + rid;
    return 'SCREEN:' + String(st.screen || 'UNKNOWN');
  }

  function screenTitle(screen) {
    const map = {
      MAIN_MENU: '主菜单',
      SINGLEPLAYER_MENU: '单人模式',
      CHARACTER_SELECT: '角色选择',
      MAP: '地图',
      COMBAT: '战斗',
      REWARD: '战斗奖励',
      EVENT: '事件',
      REST: '休息处',
      SHOP: '商店',
      CHEST: '宝箱',
      SELECTION: '选择卡牌',
      CARD_SELECTION: '选择卡牌',
      CARDS_VIEW: '查看牌堆',
      CARD_PILE: '牌堆',
      RELIC_SELECTION: '选择遗物',
      BUNDLE_SELECTION: '选择卡包',
      CRYSTAL_SPHERE: '水晶球占卜',
      TIMELINE: '时间线',
      UNLOCK: '解锁内容',
      CAPSTONE_SELECTION: '选择',
      MODAL: '弹窗',
      GAME_OVER: '结算',
    };
    return map[String(screen || '')] || String(screen || '未知界面');
  }

  function cardTypeCN(type) {
    const map = {
      ATTACK: '攻击', SKILL: '技能', POWER: '能力', STATUS: '状态', CURSE: '诅咒',
      QUEST: '任务', STRIKE: '攻击', DEFEND: '技能', SUMMON: '召唤',
      Attack: '攻击', Skill: '技能', Power: '能力', Status: '状态', Curse: '诅咒',
    };
    return map[type] || (type ? String(type) : '卡牌');
  }

  function nodeCN(type) {
    const map = {
      Ancient: '先古之民', Neow: '先古之民', Monster: '敌人', Elite: '精英',
      Shop: '商店', Treasure: '宝箱', Chest: '宝箱', Rest: '休息处', RestSite: '休息处',
      Event: '事件', Unknown: '未知', Boss: '首领',
    };
    return map[type] || String(type || '节点');
  }

  function asciiBar(cur, max, width) {
    const c = Number(cur);
    const m = Number(max);
    if (!Number.isFinite(c) || !Number.isFinite(m) || m <= 0) return '';
    const w = width || 16;
    const n = Math.max(0, Math.min(w, Math.round((c / m) * w)));
    return '[' + '#'.repeat(n) + '-'.repeat(w - n) + ']';
  }

  /* ---------------- 活动记录 ---------------- */

  function saveLog() {
    try {
      sessionStorage.setItem(LOG_KEY, JSON.stringify({ runKey: logRunKey, entries: activity.slice(-180) }));
    } catch (e) { /* ignore */ }
  }

  function initLogForRun(key) {
    if (logRunKey === key) return;
    logRunKey = key;
    activity = [];
    try {
      const j = JSON.parse(sessionStorage.getItem(LOG_KEY) || 'null');
      if (j && j.runKey === key && Array.isArray(j.entries)) {
        activity = j.entries.filter((e) => e && e.role && typeof e.text === 'string').slice(-180);
      }
    } catch (e) { /* ignore */ }
    saveLog();
  }

  function pushLog(role, text) {
    activity.push({ role, text: String(text == null ? '' : text), at: Date.now() });
    if (activity.length > 180) activity = activity.slice(-180);
    saveLog();
    scrollToBottomNext = true;
  }

  function logEntryHtml(e, idx) {
    const roleLabel = e.role === 'user' ? '你' : (e.role === 'agent' ? 'Agent' : (e.role === 'tool' ? '工具' : (e.role === 'system' ? '系统' : e.role)));
    return `<div class="log-entry role-${esc(e.role)}" data-log-idx="${idx}">
      <div class="log-meta"><span>${esc(roleLabel)}</span><span>${esc(formatTime(e.at))}</span></div>
      <div class="log-text">${esc(e.text)}</div>
    </div>`;
  }

  /* ---------------- API ---------------- */

  function newActionRequestId() {
    return 'agent-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 9);
  }

  function markEntry() {
    // 保留入口切换占位；当前 Agent 页面不需要顶部入口按钮
  }

  async function refreshDirect(force) {
    const host = location.hostname;
    if (host.includes(':') || host === 'localhost' || host === '127.0.0.1') { markEntry(); return; }
    if (!force) {
      try {
        const c = JSON.parse(sessionStorage.getItem(ENTRY_OPT_KEY) || 'null');
        if (c && c.base && c.key && Date.now() - c.at < ENTRY_OPT_TTL) {
          API_BASE = c.base; API_KEY = c.key; markEntry();
          return;
        }
      } catch (e) { /* ignore */ }
    }
    try {
      const r = await fetch('./link', { cache: 'no-store' });
      if (!r.ok) { markEntry(); return; }
      const j = await r.json();
      if (!j || !j.base || !j.key || !j.probe) { markEntry(); return; }
      const ctl = new AbortController();
      const timer = setTimeout(() => ctl.abort(), 900);
      try {
        await fetch(j.probe, { mode: 'no-cors', cache: 'no-store', signal: ctl.signal });
      } catch (e) {
        clearTimeout(timer);
        markEntry();
        return;
      }
      clearTimeout(timer);
      API_BASE = j.base;
      API_KEY = j.key;
      try { sessionStorage.setItem(ENTRY_OPT_KEY, JSON.stringify({ base: j.base, key: j.key, at: Date.now() })); } catch (e) { /* ignore */ }
      markEntry();
    } catch (e) { /* ignore */ }
  }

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
        API_BASE = ''; API_KEY = '';
        refreshDirect(true);
        return await send('', '');
      }
      return r;
    } catch (e) {
      if (!API_BASE) throw e;
      API_BASE = ''; API_KEY = '';
      try { sessionStorage.removeItem(ENTRY_OPT_KEY); } catch (err) { /* ignore */ }
      return await send('', '');
    }
  }

  async function getState() {
    const r = await apiFetch('state');
    if (!r.ok) throw new Error('HTTP ' + r.status);
    const j = await r.json();
    if (!j || !j.ok) throw new Error((j && j.error && j.error.message) || 'state 返回失败');
    return j.data;
  }

  async function fetchDataCollection(path) {
    const r = await apiFetch(path);
    if (!r.ok) throw new Error('HTTP ' + r.status);
    const body = await r.json();
    if (!body || !body.ok) throw new Error((body && body.error && body.error.message) || 'data 返回失败');
    return body.data;
  }

  /* ---------------- 本地化与静态数据 ---------------- */

  function pickTable(tables, name) {
    const table = tables && tables[name];
    return table && typeof table === 'object' ? Object.assign(Object.create(null), table) : Object.create(null);
  }

  async function loadLocale() {
    try {
      const data = await fetchDataCollection('data/localization');
      const tables = (data && data.tables) || {};
      locale = Object.assign(
        Object.create(null),
        pickTable(tables, 'events'), pickTable(tables, 'ancients'), pickTable(tables, 'gameplay_ui'),
        pickTable(tables, 'map'), pickTable(tables, 'main_menu_ui'), pickTable(tables, 'static_hover_tips'),
        pickTable(tables, 'rest_site_ui'), pickTable(tables, 'merchant_room'), pickTable(tables, 'intents'),
        pickTable(tables, 'run_history')
      );
      return;
    } catch (e) {
      console.warn('[agent] locale load failed', e);
    }
    locale = Object.create(null);
  }

  async function loadAncientDialogues() {
    try {
      ancientDialogues = await fetchDataCollection('data/ancient-dialogues');
    } catch (e) {
      ancientDialogues = null;
    }
  }

  function t(key, fallback) {
    const v = key ? locale[key] : '';
    return typeof v === 'string' && v ? v : (fallback == null ? key : fallback);
  }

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
    if (o && (o.is_proceed || key === 'PROCEED' || /\.PROCEED$/i.test(String(key || '')))) {
      return t('PROCEED.title', '继续');
    }
    if (o && o.title) return o.title;
    const fallback = key === 'PROCEED' ? '继续' : ((o && (o.title || key)) || '');
    return keyText(key, '.title', fallback);
  }

  function eventOptionDescription(o) {
    if (o && o.description) return o.description;
    return keyText(o && o.text_key, '.description', '');
  }

  function relicDescription(r) {
    const id = String((r && r.relic_id) || '').toUpperCase();
    const vals = window.RELIC_VALUES && window.RELIC_VALUES[id];
    return resolveVars((r && (r.description || r.text || '')) || '', vals);
  }

  function potionDescription(p) {
    const id = String((p && p.potion_id) || '').toUpperCase();
    const vals = window.POTION_VALUES && window.POTION_VALUES[id];
    return resolveVars((p && (p.description || p.text || '')) || '', vals);
  }

  function cardDescription(c) {
    return cleanText((c && (c.resolved_rules_text || c.rules_text || c.description || '')) || '').trim();
  }

  function cardCost(c) {
    const v = c && (c.energy_cost != null ? c.energy_cost : (c.cost != null ? c.cost : null));
    return v == null ? '-' : String(v);
  }

  /* ---------------- 动作文案和通用按钮 ---------------- */

  const ACTION_LABEL = {
    open_shop_inventory: '打开货架',
    close_shop_inventory: '关闭货架',
    proceed: '前进',
    choose_map_node: '选择地图节点',
    play_card: '出牌',
    end_turn: '结束回合',
    undo_end_turn: '撤回结束回合',
    claim_reward: '领取奖励',
    choose_reward_card: '选择奖励牌',
    choose_reward_alternative: '选择其他奖励',
    skip_rewards: '跳过全部奖励',
    resolve_rewards: '结算奖励',
    collect_rewards_and_proceed: '领取并继续',
    skip_reward_cards: '跳过卡牌奖励',
    choose_event_option: '选择事件选项',
    choose_rest_option: '选择休息选项',
    open_chest: '打开宝箱',
    choose_treasure_relic: '选择宝箱遗物',
    choose_relic_option: '选择遗物',
    skip_selection: '跳过',
    confirm_selection: '确认选择',
    cancel_selection: '取消选择',
    cancel_preview: '取消预览',
    confirm_bundle: '确认卡包',
    choose_bundle: '选择卡包',
    select_deck_card: '选择牌组卡牌',
    buy_card: '购买卡牌',
    buy_relic: '购买遗物',
    buy_potion: '购买药水',
    remove_card_at_shop: '移除卡牌',
    buy_blitz_entry: '选择货物',
    use_potion: '使用药水',
    discard_potion: '丢弃药水',
    open_singleplayer_menu: '单人模式',
    open_character_select: '选择角色 / 开始新的一局',
    continue_run: '继续当前局',
    abandon_run: '放弃当前局',
    open_timeline: '时间线',
    invite_ai_teammate: '邀请 AI 队友',
    continue_ai_teammate: '继续联机存档',
    close_main_menu_submenu: '返回',
    switch_profile: '切换存档',
    choose_singleplayer_mode: '选择模式',
    select_character: '选择角色',
    embark: '确认出发',
    unready: '取消准备',
    confirm_timeline_overlay: '确认',
    choose_timeline_epoch: '选择纪元',
    confirm_unlock: '确认',
    choose_capstone_option: '选择',
    confirm_modal: '确认',
    dismiss_modal: '关闭',
    continue_game_over: '继续',
    return_to_main_menu: '返回主菜单',
    dismiss_game_over_wait: '跳过等待',
    crystal_clear_cell: '占卜格子',
    crystal_set_tool: '切换占卜工具',
    save_and_quit: '保存并退出',
    quick_sl: '快速 SL',
    hide_game_window: '隐藏游戏窗口',
    show_game_window: '显示游戏窗口',
    toggle_game_window: '切换游戏窗口',
    close_cards_view: '关闭牌堆',
  };

  const PARAM_ACTIONS = new Set([
    'play_card', 'choose_map_node', 'choose_event_option', 'choose_rest_option', 'choose_reward_card',
    'claim_reward', 'choose_reward_alternative', 'choose_relic_option', 'choose_treasure_relic',
    'choose_bundle', 'buy_card', 'buy_relic', 'buy_potion', 'remove_card_at_shop', 'buy_blitz_entry',
    'use_potion', 'discard_potion', 'select_deck_card', 'select_character', 'choose_singleplayer_mode',
    'choose_timeline_epoch', 'choose_capstone_option', 'switch_profile', 'crystal_clear_cell',
    'crystal_set_tool',
  ]);

  const MAIN_MENU_ORDER = [
    'open_singleplayer_menu', 'open_character_select', 'continue_run', 'abandon_run', 'open_timeline',
    'invite_ai_teammate', 'continue_ai_teammate', 'close_main_menu_submenu',
  ];

  const MAIN_MENU_ACTION = {
    continue_run: { key: 'CONTINUE', label: '继续当前局', desc: '读取上次存档，回到上次进度' },
    open_singleplayer_menu: { key: 'SINGLE_PLAYER', label: '单人模式', desc: '选择标准 / 每日 / 极速 / 恐惧 / 自定模式' },
    open_character_select: { key: 'SINGLE_PLAYER', label: '开始新的一局', desc: '选择角色和模式，进入新对局' },
    switch_profile: { key: 'OPEN_PROFILE_SCREEN.title', label: '存档{Id}', desc: '' },
    open_timeline: { key: 'TIMELINE', label: '时间线', desc: '查看并选择时间线纪元' },
    invite_ai_teammate: { label: '邀请 AI 队友', desc: '启动第二个游戏实例作为 AI 队友' },
    continue_ai_teammate: { label: '继续联机存档', desc: '读取联机存档并重新拉起 AI 队友' },
    abandon_run: { key: 'ABANDON_RUN', label: '放弃当前局', desc: '放弃当前存档中的这一局' },
    close_main_menu_submenu: { label: '返回', desc: '关闭当前主菜单子页面' },
  };

  function actionLabel(name) {
    return ACTION_LABEL[name] || String(name || '').replace(/_/g, ' ');
  }

  function proceedLabel() {
    return cleanText(t('PROCEED_BUTTON', t('PROCEED.title', '前进'))) || '前进';
  }

  function pushCommand(label, exec) {
    const clean = cleanText(label);
    commands.push({ label: clean, exec });
    return commands.length;
  }

  function cmdBtn(label, exec, opts) {
    const o = opts || {};
    const clean = cleanText(label);
    const disabled = busy || !!o.disabled;
    if (disabled) {
      return `<button type="button" class="cmd${o.selected ? ' selected' : ''}${o.primary ? ' primary' : ''}" disabled>${esc(clean)}</button>`;
    }
    const n = pushCommand(clean, exec);
    return `<button type="button" class="cmd${o.selected ? ' selected' : ''}${o.primary ? ' primary' : ''}" data-cmd="${n}">${esc('[' + n + '] ' + clean)}</button>`;
  }

  function rawBtn(payload, label, opts) {
    const o = opts || {};
    const disabled = busy || !!o.disabled;
    const attrs = disabled ? 'disabled' : `data-payload='${esc(JSON.stringify(payload))}'`;
    return `<button type="button" class="mini-btn" ${attrs}>${esc(cleanText(label))}</button>`;
  }

  function optList(html, compact) {
    if (!html) return '';
    return `<div class="opt-list${compact ? ' compact' : ''}">${html}</div>`;
  }

  function remainingActionsHtml(handled) {
    const skip = new Set(handled || []);
    const acts = actionNamesOf(state).filter((a) => !skip.has(a) && !PARAM_ACTIONS.has(a) && a !== 'quick_sl' && a !== 'save_and_quit'
      && a !== 'hide_game_window' && a !== 'show_game_window' && a !== 'toggle_game_window');
    return acts.map((a) => cmdBtn(actionLabel(a), () => runAction({ action: a }, actionLabel(a)))).join('');
  }

  /* ---------------- 状态与动作 ---------------- */

  async function runAction(payload, displayLabel) {
    if (busy || !payload || !payload.action) return;
    pendingCard = null;
    pendingPotion = null;
    const label = cleanText(displayLabel || actionLabel(payload.action));
    const details = [];
    if (payload.option_index != null) details.push('#' + payload.option_index);
    if (payload.target_index != null) details.push('target=' + payload.target_index);
    pushLog('user', `${label}  <${payload.action}${details.length ? ' ' + details.join(' ') : ''}>`);
    busy = true;
    render();
    try {
      const r = await apiFetch('action', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(Object.assign({ client_request_id: newActionRequestId() }, payload)),
      });
      let j = null;
      try { j = await r.json(); } catch (e) { /* ignore */ }
      if (!r.ok || !j || !j.ok) {
        const msg = (j && j.error && j.error.message) || ('HTTP ' + r.status);
        pushLog('tool', `action failed: ${payload.action} — ${cleanText(msg)}`);
      } else {
        const d = j.data || {};
        const st = d.status || 'ok';
        const extra = d.message ? ' :: ' + cleanText(d.message) : '';
        pushLog('tool', `${payload.action} -> ${st}${extra}`);
      }
    } catch (e) {
      pushLog('tool', `request error: ${payload.action} — ${e.message}`);
    }
    busy = false;
    await refreshState({ fromAction: true });
    schedulePoll();
  }

  function noteStateChange(prev, next) {
    if (!next) return;
    const run = next.run || {};
    if (!prev) {
      let line = `已连接 · screen=${next.screen || 'UNKNOWN'} (${screenTitle(next.screen)})`;
      if (run.character_name || run.character_id) line += ` · 角色 ${run.character_name || run.character_id}`;
      if (run.floor != null) line += ` · 第 ${run.floor} 层`;
      pushLog('system', line);
      return;
    }
    const msgs = [];
    if (prev.screen !== next.screen) {
      msgs.push(`界面切换: ${prev.screen || '?'} -> ${next.screen || '?'} (${screenTitle(next.screen)})`);
    }
    const pr = prev.run || {};
    if (pr.floor != null && run.floor != null && pr.floor !== run.floor) msgs.push(`楼层: ${pr.floor} -> ${run.floor}`);
    if (prev.screen === 'COMBAT' && next.screen === 'COMBAT' && prev.turn !== next.turn && next.turn != null) {
      msgs.push(`回合: ${prev.turn == null ? '?' : prev.turn} -> ${next.turn}`);
    }
    if (prev.screen === 'SHOP' && next.screen === 'SHOP') {
      const a = prev.shop && !!prev.shop.is_open;
      const b = next.shop && !!next.shop.is_open;
      if (a !== b) msgs.push(b ? '货架已打开' : '货架已关闭');
    }
    if (pr.current_hp != null && run.current_hp != null && pr.current_hp !== run.current_hp) {
      msgs.push(`生命值: ${pr.current_hp} -> ${run.current_hp}/${run.max_hp != null ? run.max_hp : '?'}`);
    }
    if (pr.gold != null && run.gold != null && pr.gold !== run.gold) {
      msgs.push(`金币: ${pr.gold} -> ${run.gold}`);
    }
    msgs.forEach((m) => pushLog('system', m));
  }

  function samePendingCard(a, b) {
    if (!a || !b) return false;
    if (a.combat_card_id != null && b.combat_card_id != null) return Number(a.combat_card_id) === Number(b.combat_card_id);
    return Number(a.index) === Number(b.index);
  }

  function potionByIndex(index) {
    const list = (state && state.run && state.run.potions) || [];
    return list.find((p, i) => p && p.occupied !== false && (Number(p.index) === Number(index) || (p.index == null && i === Number(index)))) || null;
  }

  function reconcilePending() {
    if (pendingCard) {
      const hand = (state && state.combat && state.combat.hand) || [];
      const cur = hand.find((c) => samePendingCard(c, pendingCard));
      if (!state || state.screen !== 'COMBAT' || !cur || !cur.playable) pendingCard = null;
      else pendingCard = cur;
    }
    if (pendingPotion) {
      const p = potionByIndex(pendingPotion.index);
      if (!p || !p.can_use) pendingPotion = null;
      else pendingPotion = p;
    }
  }

  function setConn(mode, text) {
    const node = el('connState');
    if (node) {
      node.dataset.state = mode || '';
      node.textContent = text || mode || '';
    }
  }

  async function refreshState(opts) {
    try {
      const st = await getState();
      if (!st) throw new Error('空状态');
      const prev = state;
      state = st;
      const rk = runKeyOf(st);
      if (logRunKey !== rk) initLogForRun(rk);
      noteStateChange(prev, st);
      reconcilePending();
      if (opts && opts.fromAction) scrollToBottomNext = true;
      setConn(streamConnected ? 'online' : 'poll', streamConnected ? 'live · sse' : 'polling');
      render();
    } catch (e) {
      setConn('offline', 'offline');
      if (!state) renderOffline(e);
    }
  }

  /* ---------------- 左栏 ---------------- */

  function currentMapSummary() {
    const m = state.map || {};
    const nodes = m.nodes || [];
    if (!nodes.length) return '<span class="faint">暂无地图数据</span>';
    const byRow = new Map();
    nodes.forEach((n) => {
      if (!byRow.has(n.row)) byRow.set(n.row, []);
      byRow.get(n.row).push(n);
    });
    const avail = m.available_nodes || [];
    const availByPos = new Map(avail.filter((n) => n && n.row != null).map((n) => [`${n.row}:${n.col}`, n]));
    const availByIdx = new Map(avail.filter((n) => n && n.index != null).map((n) => [n.index, n]));
    const rows = Array.from(byRow.keys()).sort((a, b) => b - a);
    return `<div class="map-text">${rows.map((r) => {
      const rowNodes = byRow.get(r).slice().sort((a, b) => a.col - b.col);
      const isCurRow = rowNodes.some((n) => n.is_current);
      const line = rowNodes.map((n) => {
        const hit = availByPos.get(`${n.row}:${n.col}`) || (n.index != null ? availByIdx.get(n.index) : null);
        let mark = ' ';
        if (n.is_current) mark = '>';
        else if (n.visited) mark = 'x';
        else if (hit) mark = '!';
        return `C${n.col}[${mark}]${nodeCN(n.node_type)}`;
      }).join('  ');
      return `<div class="map-row${isCurRow ? ' current' : ''}"><span class="row-idx">L${String(r).padStart(2, '0')}</span> ${esc(line)}</div>`;
    }).join('')}</div>`;
  }

  function sidebarSettingsHtml(extraHtml) {
    return `<div class="sidebar-settings${agentSettingsOpen ? ' open' : ''}">
        <div class="sidebar-settings-menu" role="menu"${agentSettingsOpen ? '' : ' hidden'}>
          <a class="settings-item" role="menuitem" href="./">经典界面</a>
          ${extraHtml || ''}
        </div>
        <button type="button" class="settings-trigger" data-agent-settings="1" aria-haspopup="menu" aria-expanded="${agentSettingsOpen ? 'true' : 'false'}">
          <span>设置</span><span class="settings-caret">${agentSettingsOpen ? '▾' : '▴'}</span>
        </button>
      </div>`;
  }

  function syncAgentSettingsUi() {
    const wrap = document.querySelector('#leftPane .sidebar-settings');
    if (!wrap) return;
    wrap.classList.toggle('open', agentSettingsOpen);
    const menu = wrap.querySelector('.sidebar-settings-menu');
    if (menu) menu.hidden = !agentSettingsOpen;
    const btn = wrap.querySelector('[data-agent-settings]');
    if (btn) btn.setAttribute('aria-expanded', agentSettingsOpen ? 'true' : 'false');
    const caret = wrap.querySelector('.settings-caret');
    if (caret) caret.textContent = agentSettingsOpen ? '▾' : '▴';
  }

  function renderLeft() {
    const run = (state && state.run) || {};
    const session = (state && state.session) || {};
    const relicCount = (run.relics || []).length;
    const deckCount = (run.deck || []).length;
    const potionCount = (run.potions || []).filter((p) => p && p.occupied !== false).length;
    const hpText = run.current_hp != null ? `${run.current_hp}/${run.max_hp != null ? run.max_hp : '?'}` : '-';
    const hpBar = run.current_hp != null ? ` ${asciiBar(run.current_hp, run.max_hp, 12)}` : '';
    const modeLabel = run.game_mode === 'blitz' ? '快速模式' : (run.game_mode || '标准模式');
    const screenName = state ? screenTitle(state.screen) : '未连接';
    const who = run.character_name || run.character_id || '';
    const sessionTitle = (who || run.floor != null)
      ? `${who || '对局'} · ${run.floor != null ? '第 ' + run.floor + ' 层' : '大厅'}`
      : `杀戮尖塔 2 · ${screenName}`;
    const sessionSub = state
      ? `${screenName} · A${run.ascension != null ? run.ascension : '-'} · ${modeLabel}`
      : '等待连接';
    const links = [
      ['deck', '牌组', deckCount],
      ['relics', '遗物', relicCount],
      ['potions', '药水', potionCount],
      ['map', '地图', state && state.map && state.map.nodes ? state.map.nodes.length + ' 点' : ''],
    ].map(([key, label, count]) => `<button type="button" class="side-link" data-open-inspector="${key}"><span>${esc(label)}</span><span class="side-count">${esc(String(count))}</span></button>`).join('');

    const roleLabel = (r) => r === 'user' ? '你' : (r === 'agent' ? 'Agent' : (r === 'tool' ? '工具' : (r === 'system' ? '系统' : r)));
    const historyItems = [];
    for (let i = activity.length - 1; i >= 0 && historyItems.length < 16; i--) {
      const e = activity[i] || {};
      const raw = String(e.text || '').replace(/\s+/g, ' ').trim();
      const short = raw.length > 34 ? raw.slice(0, 33) + '…' : (raw || '(空)');
      historyItems.push(`<button type="button" class="history-item" data-history-idx="${i}" title="${esc(raw)}"><span class="history-role">${esc(roleLabel(e.role))}</span><span class="history-text">${esc(short)}</span></button>`);
    }

    const tools = [];
    const windowHidden = !!(state && state.window && (state.window.hidden || state.window.visible === false));
    tools.push(rawBtn({ action: windowHidden ? 'show_game_window' : 'hide_game_window' }, windowHidden ? '显示游戏窗口' : '隐藏游戏窗口'));
    if (has('quick_sl')) tools.push(rawBtn({ action: 'quick_sl' }, '快速 SL'));
    if (has('save_and_quit')) tools.push(rawBtn({ action: 'save_and_quit' }, '保存并退出'));

    const html = `
      <div class="sidebar-head">
        <div class="sidebar-brand">sts2 // agent</div>
        <div class="sidebar-sub">杀戮尖塔 2 文本控制台</div>
      </div>
      <div class="sidebar-scroll">
        <div class="side-section">
          <div class="side-label">当前会话</div>
          <div class="session-item active">
            <div class="session-title">${esc(sessionTitle)}</div>
            <div class="session-sub">${esc(sessionSub)}</div>
          </div>
        </div>
        <div class="side-section">
          <div class="side-label">检查器</div>
          <div class="side-links">${links}</div>
        </div>
        <div class="side-section">
          <div class="side-label">会话记录</div>
          <div class="history-list">${historyItems.join('') || '<div class="faint">暂无操作记录</div>'}</div>
        </div>
      </div>
      <div class="sidebar-footer">
        <div class="sidebar-run">HP ${esc(hpText)}${esc(hpBar)}</div>
        <div class="sidebar-run">G ${run.gold != null ? esc(String(run.gold)) : '-'} · 牌组 ${deckCount} · 遗物 ${relicCount} · 药水 ${potionCount}</div>
        <div class="sidebar-run">${esc(screenName)} · ${esc(session.phase || '-')}</div>
        ${sidebarSettingsHtml(tools.join(''))}
      </div>`;
    if (html !== lastLeftHtml) {
      el('leftPane').innerHTML = html;
      lastLeftHtml = html;
    }
  }

  /* ---------------- 右栏 ---------------- */

  function renderRight() {
    const run = (state && state.run) || {};
    const deck = run.deck || [];
    const relics = run.relics || [];
    const potions = (run.potions || []).filter((p) => p && p.occupied !== false);

    const groupMap = new Map();
    deck.forEach((c) => {
      const name = `${c.name || c.card_id || '未知'}${c.upgraded ? '+' : ''}`;
      groupMap.set(name, (groupMap.get(name) || 0) + 1);
    });
    const summary = Array.from(groupMap.entries()).map(([n, c]) => `${n} x${c}`).join('  ·  ') || '空牌组';

    const deckItems = deck.map((c, i) => `
      <li>
        <div class="item-title">${String(i + 1).padStart(2, '0')} [${esc(cardCost(c))}] ${esc(c.name || c.card_id || '未知')}${c.upgraded ? '+' : ''} <span class="item-meta">${esc(cardTypeCN(c.card_type))}</span></div>
        ${cardDescription(c) ? `<div class="item-desc">${esc(cardDescription(c))}</div>` : ''}
      </li>`).join('');

    const relicItems = relics.map((r, i) => {
      const desc = relicDescription(r);
      const stack = r.stack != null && Number(r.stack) !== 1 ? ` x${r.stack}` : '';
      return `<li>
        <div class="item-title">${String(i + 1).padStart(2, '0')} ${esc(r.name || r.relic_id || '未知遗物')}${esc(stack)}</div>
        ${desc ? `<div class="item-desc">${esc(desc)}</div>` : ''}
      </li>`;
    }).join('');

    const potionItems = potions.map((p, i) => {
      const desc = potionDescription(p);
      const canUseBase = !!p.can_use && has('use_potion');
      const requiresTarget = !!p.requires_target;
      const validTargets = (p.valid_target_indices || []).length;
      const canUse = canUseBase && (!requiresTarget || validTargets > 0);
      const canDiscard = !!p.can_discard && has('discard_potion');
      const selected = pendingPotion && Number(pendingPotion.index) === Number(p.index);
      const idx = p.index != null ? p.index : i;
      const btns = [];
      if (canUse) {
        if (requiresTarget) {
          btns.push(rawBtn({ __ui: 'select_potion', option_index: idx }, selected ? '取消选择目标' : '选择目标'));
        } else {
          btns.push(rawBtn({ action: 'use_potion', option_index: idx }, '使用'));
        }
      }
      if (canDiscard) btns.push(rawBtn({ action: 'discard_potion', option_index: idx }, '丢弃'));
      return `<li>
        <div class="item-title">${String(i + 1).padStart(2, '0')} ${esc(p.name || p.potion_id || '未知药水')}${selected ? ' [已选择]' : ''}</div>
        ${desc ? `<div class="item-desc">${esc(desc)}</div>` : ''}
        <div>${btns.join('') || '<span class="faint">当前不可使用</span>'}</div>
      </li>`;
    }).join('');

    const html = `
      <div class="pane-head"><span>INSPECTOR</span><span class="pane-meta">plain text</span></div>
      <div class="pane-body">
        <details class="fold" id="inspector-map" data-inspector-section="map" open>
          <summary>MAP</summary>
          ${currentMapSummary()}
        </details>

        <details class="fold" id="inspector-deck" data-inspector-section="deck" ${deck.length ? 'open' : ''}>
          <summary>DECK · ${deck.length}</summary>
          <div class="deck-summary">${esc(summary)}</div>
          ${deck.length ? `<details class="subfold"><summary>展开全部 ${deck.length} 张牌</summary><ul class="inspect-list">${deckItems}</ul></details>` : '<span class="faint">空牌组</span>'}
        </details>

        <details class="fold" id="inspector-relics" data-inspector-section="relics" open>
          <summary>RELICS · ${relics.length}</summary>
          ${relicItems ? `<ul class="inspect-list">${relicItems}</ul>` : '<span class="faint">没有遗物</span>'}
        </details>

        <details class="fold" id="inspector-potions" data-inspector-section="potions" open>
          <summary>POTIONS · ${potions.length}</summary>
          ${potionItems ? `<ul class="inspect-list">${potionItems}</ul>` : '<span class="faint">没有药水</span>'}
        </details>

        <details class="fold" id="inspector-state" data-inspector-section="state">
          <summary>STATE</summary>
          <dl class="kv">
            <dt>screen</dt><dd>${esc(state && state.screen || '-')}</dd>
            <dt>in_combat</dt><dd>${state && state.in_combat ? 'true' : 'false'}</dd>
            <dt>run_id</dt><dd>${esc(state && state.run_id || '-')}</dd>
            <dt>run key</dt><dd>${esc(String(runKeyOf(state)).slice(0, 26))}</dd>
            <dt>actions</dt><dd>${actionNamesOf(state).length}</dd>
            <dt>commands</dt><dd>${commands.length}</dd>
            <dt>profile</dt><dd>${state && state.native_profile_id != null ? esc(String(state.native_profile_id)) : '-'}</dd>
            <dt>phase</dt><dd>${esc(state && state.session && state.session.phase || '-')}</dd>
          </dl>
        </details>
      </div>`;
    if (html !== lastRightHtml) {
      el('rightPane').innerHTML = html;
      lastRightHtml = html;
    }
  }

  /* ---------------- 顶栏 ---------------- */

  function renderTop() {
    const titleEl = el('chatTitle');
    if (titleEl && titleEl.textContent !== '杀戮尖塔 2') titleEl.textContent = '杀戮尖塔 2';
    if (!state) {
      const txt = 'waiting for state...';
      if (txt !== lastTopText) { el('topStatus').textContent = txt; lastTopText = txt; }
      return;
    }
    const run = state.run || {};
    const parts = [];
    if (run.character_name || run.character_id) parts.push(run.character_name || run.character_id);
    if (run.game_mode === 'blitz') parts.push('快速模式');
    if (run.ascension != null) parts.push(`A${run.ascension}`);
    if (run.floor != null) parts.push(`第 ${run.floor} 层`);
    if (run.current_hp != null) parts.push(`HP ${run.current_hp}/${run.max_hp != null ? run.max_hp : '?'}`);
    if (run.gold != null) parts.push(`G ${run.gold}`);
    if (state.screen) parts.push(screenTitle(state.screen) + (state.screen !== screenTitle(state.screen) ? ` (${state.screen})` : ''));
    if (state.turn != null && state.screen === 'COMBAT') parts.push(`turn ${state.turn}`);
    const txt = parts.join('  ·  ') || screenTitle(state.screen);
    if (txt !== lastTopText) { el('topStatus').textContent = txt; lastTopText = txt; }
  }

  /* ---------------- 房间渲染 ---------------- */

  function heading(title, sub) {
    return `<div class="room-head"><h2 class="room-title">${esc(cleanText(title))}</h2>${sub ? `<p class="room-sub">${esc(cleanText(sub))}</p>` : ''}</div>`;
  }

  function block(title, body) {
    return `<div class="block${title ? ' has-title' : ''}">${title ? `<h3>${esc(cleanText(title))}</h3>` : ''}${body}</div>`;
  }

  function itemLine(title, desc, buttons) {
    return `<div class="card-line">
      <div class="card-title">${esc(cleanText(title))}</div>
      ${desc ? `<div class="item-desc">${esc(cleanText(desc))}</div>` : ''}
      ${buttons ? `<div class="opt-list compact">${buttons}</div>` : ''}
    </div>`;
  }

  function renderTargetBox() {
    if (!pendingPotion) return '';
    const p = pendingPotion;
    const valid = (p.valid_target_indices || []).map(Number);
    const space = p.target_index_space;
    let pool = [];
    if (space === 'enemies') pool = (state.combat && state.combat.enemies) || [];
    else if (space === 'players') pool = (state.combat && state.combat.players) || (state.run && state.run.players) || [];
    else pool = ((state.combat && state.combat.enemies) || []).concat((state.run && state.run.players) || []);
    const byIndex = new Map();
    pool.forEach((x, i) => {
      if (!x) return;
      if (x.index != null) byIndex.set(Number(x.index), x);
      if (x.slot_index != null) byIndex.set(Number(x.slot_index), x);
      if (!byIndex.has(i)) byIndex.set(i, x);
    });
    const targets = (valid.length ? valid : Array.from(byIndex.keys())).map((idx) => {
      const x = byIndex.get(Number(idx));
      if (!x) return { index: idx, name: `目标 ${Number(idx) + 1}`, hp: '' };
      const hp = x.current_hp != null && x.max_hp != null ? ` ${x.current_hp}/${x.max_hp}` : '';
      return { index: idx, name: x.name || x.character_name || x.player_name || `目标 ${Number(idx) + 1}`, hp };
    });
    const buttons = targets.map((tg) => cmdBtn(
      `药水目标 → ${tg.name}${tg.hp}`,
      () => usePotion(p, tg.index),
      { primary: true }
    )).join('') + cmdBtn('取消选择目标', () => { pendingPotion = null; render(); });
    return `<div class="target-box">
      <div class="sec-title">[POTION TARGET]</div>
      <div class="item-desc">选择 ${cleanText(p.name || '药水')} 的使用目标</div>
      ${optList(buttons, true)}
    </div>`;
  }

  function renderShop() {
    const sh = state.shop || {};
    const run = state.run || {};
    if (!sh.is_open) {
      const btns = [];
      if (has('open_shop_inventory')) btns.push(cmdBtn('打开货架', () => runAction({ action: 'open_shop_inventory' }, '打开货架'), { primary: true }));
      if (has('proceed')) btns.push(cmdBtn(proceedLabel(), () => runAction({ action: 'proceed' }, proceedLabel()), { primary: true }));
      btns.push(remainingActionsHtml(new Set(['open_shop_inventory', 'proceed', 'close_shop_inventory'])));
      return `${heading('商店', `金币 ${run.gold != null ? run.gold : '?'}`)}
        ${block('', '<p>房间内可以与商人互动。</p>' + optList(btns.join('')))}
        ${btns.join('') ? '' : '<div class="empty">当前没有可用动作</div>'}`;
    }

    const rem = Number(sh.blitz_choices_remaining != null ? sh.blitz_choices_remaining : 0);
    const noticeRaw = sh.is_blitz
      ? t(rem > 0 ? 'MERCHANT.blitzSelection.remaining' : 'MERCHANT.blitzSelection.none',
          rem > 0 ? `你还可以选择[blue]{Amount}[/blue]件货物。` : '[red]你无法再选择更多货物了。[/red]')
          .replace(/\{Amount\}/g, String(rem)).replace(/\{amount\}/g, String(rem))
      : '';
    const notice = noticeRaw ? cleanText(noticeRaw) : '';
    const handled = new Set(['close_shop_inventory', 'proceed', 'buy_blitz_entry', 'buy_card', 'buy_relic', 'buy_potion', 'remove_card_at_shop']);

    const sections = [];

    if (sh.is_blitz) {
      const statusCN = (raw) => {
        const s = String(raw || '').toLowerCase();
        if (!s || s === 'available' || s === 'stocked') return '';
        if (s === 'sold' || s === 'purchased' || s === 'out') return '已选购';
        if (s === 'locked') return '未解锁';
        if (s === 'unavailable') return '不可用';
        return cleanText(raw);
      };
      const entries = (sh.blitz_entries || []).map((it, i) => {
        const sold = it.is_stocked === false || /^(sold|purchased|out)$/i.test(String(it.status || ''));
        const statusText = statusCN(it.status);
        const tags = [
          it.is_rare ? '稀有' : '',
          it.is_cursed ? '诅咒' : '',
          statusText,
          sold && !statusText ? '已选购' : '',
        ].filter(Boolean).join(' · ');
        const btn = (!sold && has('buy_blitz_entry'))
          ? cmdBtn(`选择 · ${it.name || it.entry_type || ('货物 ' + (i + 1))}`, () => runAction({ action: 'buy_blitz_entry', option_index: it.index != null ? it.index : i }, `选择货物: ${it.name || it.entry_type || i + 1}`), { disabled: sold, selected: false })
          : '';
        return `<div class="card-line${sold ? ' sold' : ''}">
          <div class="card-title">${esc(it.name || it.entry_type || ('货物 ' + (i + 1)))}${tags ? ` <span class="tag">${esc(tags)}</span>` : ''}</div>
          ${it.description ? `<div class="item-desc">${esc(cleanText(it.description))}</div>` : ''}
          ${btn ? `<div class="opt-list compact">${btn}</div>` : (sold ? '<div class="faint">已选购</div>' : '')}
        </div>`;
      }).join('');
      sections.push(block(`货物 · ${rem > 0 ? '还可选择 ' + rem + ' 件' : '选择已满'}`, entries || '<span class="faint">没有货物</span>'));
    }

    if ((sh.cards || []).length) {
      const cards = sh.cards.map((c, i) => {
        const sold = c.is_stocked === false;
        const short = c.enough_gold === false;
        const title = `[${cardCost(c)}] ${c.name || c.card_id || '卡牌'}${c.upgraded ? '+' : ''} · ${cardTypeCN(c.card_type)}${c.price != null ? ` · ${c.price}G` : ''}${c.on_sale ? ' · 特价' : ''}`;
        const desc = cardDescription(c);
        const tags = [sold ? '已售出' : '', short ? '金币不足' : ''].filter(Boolean).join(' · ');
        const btn = (!sold && has('buy_card'))
          ? cmdBtn(`购买 · ${c.name || c.card_id || '卡牌'}`, () => runAction({ action: 'buy_card', option_index: c.index != null ? c.index : i }, `购买卡牌: ${c.name || c.card_id || i + 1}`), { disabled: short })
          : '';
        return `<div class="card-line${sold ? ' sold' : ''}">
          <div class="card-title">${esc(title)}${tags ? ` <span class="tag">${esc(tags)}</span>` : ''}</div>
          ${desc ? `<div class="item-desc">${esc(desc)}</div>` : ''}
          ${btn ? `<div class="opt-list compact">${btn}</div>` : ''}
        </div>`;
      }).join('');
      sections.push(block('卡牌', cards));
    }

    if ((sh.relics || []).length) {
      const relics = sh.relics.map((r, i) => {
        const sold = r.is_stocked === false;
        const short = r.enough_gold === false;
        const title = `${r.name || r.relic_id || '遗物'}${r.price != null ? ` · ${r.price}G` : ''}${r.on_sale ? ' · 特价' : ''}`;
        const desc = relicDescription(r) || cleanText(r.description || '');
        const tags = [sold ? '已售出' : '', short ? '金币不足' : ''].filter(Boolean).join(' · ');
        const btn = (!sold && has('buy_relic'))
          ? cmdBtn(`购买 · ${r.name || r.relic_id || '遗物'}`, () => runAction({ action: 'buy_relic', option_index: r.index != null ? r.index : i }, `购买遗物: ${r.name || r.relic_id || i + 1}`), { disabled: short })
          : '';
        return `<div class="card-line${sold ? ' sold' : ''}">
          <div class="card-title">${esc(title)}${tags ? ` <span class="tag">${esc(tags)}</span>` : ''}</div>
          ${desc ? `<div class="item-desc">${esc(desc)}</div>` : ''}
          ${btn ? `<div class="opt-list compact">${btn}</div>` : ''}
        </div>`;
      }).join('');
      sections.push(block('遗物', relics));
    }

    if ((sh.potions || []).length) {
      const potions = sh.potions.map((p, i) => {
        const sold = p.is_stocked === false;
        const short = p.enough_gold === false;
        const title = `${p.name || p.potion_id || '药水'}${p.price != null ? ` · ${p.price}G` : ''}${p.on_sale ? ' · 特价' : ''}`;
        const desc = potionDescription(p) || cleanText(p.description || '');
        const tags = [sold ? '已售出' : '', short ? '金币不足' : ''].filter(Boolean).join(' · ');
        const btn = (!sold && has('buy_potion'))
          ? cmdBtn(`购买 · ${p.name || p.potion_id || '药水'}`, () => runAction({ action: 'buy_potion', option_index: p.index != null ? p.index : i }, `购买药水: ${p.name || p.potion_id || i + 1}`), { disabled: short })
          : '';
        return `<div class="card-line${sold ? ' sold' : ''}">
          <div class="card-title">${esc(title)}${tags ? ` <span class="tag">${esc(tags)}</span>` : ''}</div>
          ${desc ? `<div class="item-desc">${esc(desc)}</div>` : ''}
          ${btn ? `<div class="opt-list compact">${btn}</div>` : ''}
        </div>`;
      }).join('');
      sections.push(block('药水', potions));
    }

    if (sh.card_removal) {
      const cr = sh.card_removal;
      const sold = cr.is_stocked === false || cr.is_available === false || cr.available === false || !!cr.used;
      const short = cr.enough_gold === false;
      const price = cr.price != null ? ` · ${cr.price}G` : '';
      const desc = cleanText(cr.description || '移除牌组中的一张卡牌。');
      const btn = (!sold && has('remove_card_at_shop'))
        ? cmdBtn('移除一张牌', () => runAction({ action: 'remove_card_at_shop' }, '商店移除卡牌'), { disabled: short })
        : '';
      sections.push(block('卡牌移除服务', itemLine(`移除卡牌${price}${sold ? ' · 已使用' : ''}${short ? ' · 金币不足' : ''}`, desc, btn)));
    }

    const bottom = [];
    if (has('close_shop_inventory')) bottom.push(cmdBtn('关闭货架', () => runAction({ action: 'close_shop_inventory' }, '关闭货架')));
    if (has('proceed')) bottom.push(cmdBtn(proceedLabel(), () => runAction({ action: 'proceed' }, proceedLabel()), { primary: true }));
    bottom.push(remainingActionsHtml(handled));

    return `${heading('商店 / 货架', `金币 ${run.gold != null ? run.gold : '?'}`)}
      ${notice ? `<div class="notice">${esc(notice)}</div>` : ''}
      ${sections.join('') || block('货架', '<p>货架当前是空的。</p>')}
      ${block('选项', optList(bottom.join('')) || '<span class="empty">当前没有可用动作</span>')}`;
  }

  function pileGroups(kind) {
    const av = state && state.view;
    const groups = (av && av.combat && av.combat[kind])
      || (av && av.run && av.run.piles && av.run.piles[kind])
      || (state.combat && state.combat[kind])
      || [];
    return Array.isArray(groups) ? groups : [];
  }

  function pileGroupCount(g) {
    const m = String((g && g.line) || '').match(/\*(\d+)/);
    return m ? Number(m[1]) : 1;
  }

  function pileCount(kind) {
    return pileGroups(kind).reduce((n, g) => n + pileGroupCount(g), 0);
  }

  function powerText(p) {
    if (!p) return '';
    if (typeof p === 'string') return p;
    const name = p.name || p.power_id || p.id || '';
    const amount = p.amount != null ? ` ${p.amount}` : (p.stacks != null ? ` ${p.stacks}` : '');
    return cleanText(String(name) + amount);
  }

  function intentsText(list) {
    if (!Array.isArray(list) || !list.length) return '';
    return list.map((it) => {
      if (!it) return '';
      if (typeof it === 'string') return cleanText(it);
      const parts = [];
      if (it.label) parts.push(it.label);
      else if (it.title) parts.push(it.title);
      else if (it.intent_type) parts.push(it.intent_type);
      else if (it.type) parts.push(it.type);
      if (it.total_damage != null) parts.push(`伤害 ${it.total_damage}`);
      else if (it.damage != null) parts.push(`伤害 ${it.damage}`);
      if (it.hits != null && Number(it.hits) > 1) parts.push(`x${it.hits}`);
      if (it.description) parts.push(it.description);
      if (!parts.length) parts.push(JSON.stringify(it));
      return cleanText(parts.join(' · '));
    }).filter(Boolean).join(' / ');
  }

  function renderCombat() {
    if ((Array.isArray(state.bundles) && state.bundles.length) || has('confirm_bundle') || has('cancel_preview')) {
      return renderBundles();
    }
    const cb = state.combat || {};
    const player = cb.player || {};
    const enemies = cb.enemies || [];
    const hand = cb.hand || [];
    const readiness = cb.action_readiness || {};
    const canUseCombat = readiness.can_use_combat_actions !== false;
    const canPlay = has('play_card') && readiness.can_play_card !== false && canUseCombat;

    const playerParts = [];
    if (player.current_hp != null) playerParts.push(`HP ${player.current_hp}/${player.max_hp != null ? player.max_hp : '?'} ${asciiBar(player.current_hp, player.max_hp, 14)}`);
    if (player.block != null) playerParts.push(`格挡 ${player.block}`);
    if (player.energy != null) playerParts.push(`能量 ${player.energy}${cb.max_energy != null ? '/' + cb.max_energy : (player.max_energy != null ? '/' + player.max_energy : '')}`);
    if (player.stars != null) playerParts.push(`星 ${player.stars}`);
    if (player.orbs && Array.isArray(player.orbs) && player.orbs.length) playerParts.push(`充能球 ${player.orbs.map((o) => (typeof o === 'string' ? o : (o.name || o.orb_id || ''))).join(', ')}`);
    const playerPowers = (player.powers || []).map(powerText).filter(Boolean);
    const threat = cb.threat || {};
    const threatParts = [];
    if (threat.incoming != null) threatParts.push(`来袭 ${threat.incoming}`);
    if (threat.block_needed != null) threatParts.push(`需要格挡 ${threat.block_needed}`);
    if (threat.hp_after != null) threatParts.push(`预计 HP ${threat.hp_after}`);
    if (threat.lethal) threatParts.push('致命');
    if (!canUseCombat) threatParts.push('动作队列处理中，暂时不能继续出牌');

    const enemyHtml = enemies.map((e, i) => {
      if (!e) return '';
      const alive = e.is_alive !== false;
      const hp = e.current_hp != null ? `HP ${e.current_hp}/${e.max_hp != null ? e.max_hp : '?'}` : '';
      const bar = e.current_hp != null && e.max_hp ? ` ${asciiBar(e.current_hp, e.max_hp, 12)}` : '';
      const intents = intentsText(e.intents);
      const powers = (e.powers || []).map(powerText).filter(Boolean).join(', ');
      let btns = '';
      if (pendingCard && alive) {
        const valid = (pendingCard.valid_target_indices || []).map(Number);
        const idx = e.index != null ? Number(e.index) : i;
        if (!valid.length || valid.includes(idx)) {
          btns += cmdBtn(
            `选择目标 → E${idx} ${e.name || '敌人'}`,
            () => playCard(pendingCard, idx),
            { primary: true }
          );
        }
      }
      return `<div class="card-line${alive ? '' : ' sold'}">
        <div class="card-title">E${e.index != null ? e.index : i} ${esc(e.name || '敌人')} <span class="item-meta">${esc(hp + bar)}${e.block != null ? ` · 格挡 ${esc(String(e.block))}` : ''}${alive ? '' : ' · 已倒下'}</span></div>
        ${intents ? `<div class="item-desc">意图: ${esc(intents)}</div>` : ''}
        ${powers ? `<div class="item-desc">状态: ${esc(powers)}</div>` : ''}
        ${btns ? `<div class="opt-list compact">${btns}</div>` : ''}
      </div>`;
    }).join('');

    const handHtml = hand.map((c, i) => {
      if (!c) return '';
      const idx = c.index != null ? c.index : i;
      const playable = !!c.playable && canPlay;
      const selected = pendingCard && samePendingCard(c, pendingCard);
      const title = `[${cardCost(c)}] ${c.name || c.card_id || '手牌'}${c.upgraded ? '+' : ''} · ${cardTypeCN(c.card_type)}`;
      const desc = cardDescription(c);
      let btn = '';
      if (has('play_card')) {
        if (c.requires_target) {
          btn = cmdBtn(
            `${playable ? '选择并指定目标' : '不可打出'} · ${c.name || c.card_id || '手牌'}`,
            () => {
              pendingCard = selected ? null : c;
              pendingPotion = null;
              render();
            },
            { disabled: !playable, selected }
          );
        } else {
          btn = cmdBtn(
            `打出 · ${c.name || c.card_id || '手牌'}`,
            () => playCard(c),
            { disabled: !playable }
          );
        }
      }
      return `<div class="card-line${selected ? ' is-selected' : ''}${playable ? '' : ' is-disabled'}">
        <div class="card-title">${esc(title)}</div>
        ${desc ? `<div class="item-desc">${esc(desc)}</div>` : ''}
        ${btn ? `<div class="opt-list compact">${btn}</div>` : ''}
      </div>`;
    }).join('');

    const pileDetail = ['draw', 'discard', 'exhaust'].map((kind) => {
      const title = { draw: '抽牌堆', discard: '弃牌堆', exhaust: '消耗堆' }[kind];
      const groups = pileGroups(kind);
      const lines = groups.map((g) => cleanText(g && g.line || ''));
      return `<div class="subfold"><div class="sec-title">[${title} · ${pileCount(kind)}]</div>${lines.length ? `<div class="item-desc">${esc(lines.join('\n'))}</div>` : '<span class="faint">空</span>'}</div>`;
    }).join('');

    const endBtns = [];
    if (has('end_turn')) endBtns.push(cmdBtn('结束回合', () => runAction({ action: 'end_turn' }, '结束回合'), { primary: true, disabled: !canUseCombat }));
    if (has('undo_end_turn')) endBtns.push(cmdBtn('撤回结束回合', () => runAction({ action: 'undo_end_turn' }, '撤回结束回合'), { disabled: !canUseCombat }));
    endBtns.push(remainingActionsHtml(new Set(['play_card', 'end_turn', 'undo_end_turn', 'close_cards_view'])));
    if (has('close_cards_view')) endBtns.push(cmdBtn(actionLabel('close_cards_view'), () => runAction({ action: 'close_cards_view' }, actionLabel('close_cards_view'))));

    return `${heading('战斗', `第 ${state.turn != null ? state.turn : '?'} 回合`)}
      ${block('PLAYER', `
        <div class="mono-line">${esc(playerParts.join('  |  ') || '玩家状态未知')}</div>
        ${playerPowers.length ? `<div class="item-desc">状态: ${esc(playerPowers.join(', '))}</div>` : ''}
        ${threatParts.length ? `<div class="item-desc">${esc(threatParts.join('  |  '))}</div>` : ''}
      `)}
      ${block(`敌人 · ${enemies.length}`, enemyHtml || '<span class="faint">没有敌人</span>')}
      ${block(`手牌 · ${hand.length}`, handHtml || '<span class="faint">没有手牌</span>')}
      ${block('牌堆', `<div class="mono-line">抽牌堆 ${pileCount('draw')}  |  弃牌堆 ${pileCount('discard')}  |  消耗堆 ${pileCount('exhaust')}</div><details class="subfold"><summary>展开牌堆明细</summary>${pileDetail}</details>`)}
      ${block('选项', optList(endBtns.join(''))) }`;
  }

  function playCard(card, targetIndex) {
    if (!card) return;
    const payload = { action: 'play_card', card_index: card.index };
    if (targetIndex != null) payload.target_index = Number(targetIndex);
    if (card.combat_card_id != null) payload.card_cid = card.combat_card_id;
    pendingCard = null;
    runAction(payload, `出牌: ${card.name || card.card_id || card.index}${targetIndex != null ? ' -> 目标 ' + targetIndex : ''}`);
  }

  function usePotion(p, targetIndex) {
    if (!p) return;
    const payload = { action: 'use_potion', option_index: p.index };
    if (targetIndex != null) payload.target_index = Number(targetIndex);
    pendingPotion = null;
    runAction(payload, `使用药水: ${p.name || p.potion_id || p.index}`);
  }

  function renderMap() {
    const m = state.map || {};
    const avail = m.available_nodes || [];
    const nodes = m.nodes || [];
    const cur = m.current_node || nodes.find((n) => n.is_current);
    const curText = cur ? ` · 当前 L${cur.row} C${cur.col}` : '';
    const btns = [];
    if (has('choose_map_node')) {
      avail.forEach((n, i) => {
        if (!n) return;
        const opt = n.index != null ? n.index : i;
        const full = nodes.find((x) => x && x.row === n.row && x.col === n.col) || n;
        const label = `前往 ${nodeCN(n.node_type || full.node_type)} · L${n.row} C${n.col}`;
        btns.push(cmdBtn(label, () => runAction({ action: 'choose_map_node', option_index: opt }, label), { primary: i === 0 }));
      });
    }
    btns.push(remainingActionsHtml(new Set(['choose_map_node'])));
    return `${heading('地图', `第 ${state.run && state.run.floor != null ? state.run.floor : '?'} 层${curText}`)}
      ${block('可选节点', optList(btns.join('')) || '<span class="faint">当前没有可前往的节点</span>')}
      ${block('地图概览', currentMapSummary())}`;
  }

  function ancientTalkHtml(ev) {
    const id = String((ev && ev.event_id) || '').toUpperCase();
    const by = ancientDialogues && ancientDialogues[id];
    if (!by) return '';
    const char = String((state.run && state.run.character_id) || '').toUpperCase();
    const groups = by[char] || by.ANY;
    const lines = groups && groups[0];
    if (!Array.isArray(lines) || !lines.length) return '';
    return `<div class="item-desc">${lines.filter((l) => l && l.text).slice(0, 8).map((l) => {
      const speaker = l.speaker === 'char' ? '你' : '先古之民';
      return esc(`[${speaker}] ${cleanText(l.text)}`);
    }).join('\n')}</div>`;
  }

  function renderEvent() {
    const ev = state.event || {};
    const opts = (ev.options || []).map((o, i) => {
      const title = eventOptionTitle(o) || `选项 ${i + 1}`;
      const desc = eventOptionDescription(o);
      const idx = o.index != null ? o.index : i;
      const disabled = !!o.is_locked || !has('choose_event_option');
      return `<div class="card-line${disabled ? ' is-disabled' : ''}">
        <div class="card-title">${esc(cleanText(title))}${o.is_locked ? ' <span class="tag">未解锁</span>' : ''}</div>
        ${desc ? `<div class="item-desc">${esc(cleanText(desc))}</div>` : ''}
        <div class="opt-list compact">${cmdBtn(`选择 · ${title}`, () => runAction({ action: 'choose_event_option', option_index: idx }, `事件选项: ${title}`), { disabled })}</div>
      </div>`;
    }).join('');
    const proceed = has('proceed') ? cmdBtn(t('PROCEED.title', '继续'), () => runAction({ action: 'proceed' }, t('PROCEED.title', '继续'))) : '';
    const extras = remainingActionsHtml(new Set(['choose_event_option', 'proceed']));
    return `${heading(eventTitle(ev), `event_id=${ev.event_id || '?'}`)}
      ${ev.description ? block('', `<p>${esc(cleanText(ev.description))}</p>${ancientTalkHtml(ev)}`) : (ancientTalkHtml(ev) ? block('', ancientTalkHtml(ev)) : '')}
      ${block('选项', opts ? `<div>${opts}</div>${optList([proceed, extras].join(''))}` : (optList([proceed, extras].join('')) || '<span class="faint">没有可选选项</span>'))}`;
  }

  function renderRest() {
    const rs = state.rest || {};
    const opts = (rs.options || []).map((o, i) => {
      const idx = o.index != null ? o.index : i;
      const title = o.title || o.option_id || `选项 ${i + 1}`;
      const disabled = o.is_enabled === false || !has('choose_rest_option');
      return `<div class="card-line${disabled ? ' is-disabled' : ''}">
        <div class="card-title">${esc(cleanText(title))}</div>
        ${o.description ? `<div class="item-desc">${esc(cleanText(o.description))}</div>` : ''}
        <div class="opt-list compact">${cmdBtn(`选择 · ${title}`, () => runAction({ action: 'choose_rest_option', option_index: idx }, `休息选项: ${title}`), { disabled })}</div>
      </div>`;
    }).join('');
    const btns = [];
    if (has('proceed')) btns.push(cmdBtn(t('PROCEED_BUTTON', '继续前进'), () => runAction({ action: 'proceed' }, t('PROCEED_BUTTON', '继续前进')), { primary: true }));
    btns.push(remainingActionsHtml(new Set(['choose_rest_option', 'proceed'])));
    return `${heading('休息处', t('PROMPT', '我该做什么呢？'))}
      ${block('选项', `${opts ? `<div>${opts}</div>` : '<span class="faint">没有可选休息选项</span>'}${optList(btns.join(''))}`)}`;
  }

  function renderReward() {
    const rw = state.reward || {};
    const handled = new Set([
      'claim_reward', 'choose_reward_card', 'choose_reward_alternative', 'skip_rewards',
      'resolve_rewards', 'collect_rewards_and_proceed', 'skip_reward_cards',
    ]);
    const rewards = (rw.rewards || []).map((r, i) => {
      const idx = r.index != null ? r.index : i;
      const label = r.description || r.reward_type || `奖励 ${i + 1}`;
      const disabled = r.claimable === false || !has('claim_reward');
      return `<div class="card-line${disabled ? ' is-disabled' : ''}">
        <div class="card-title">${esc(cleanText(label))}</div>
        <div class="opt-list compact">${cmdBtn(`领取 · ${label}`, () => runAction({ action: 'claim_reward', option_index: idx }, `领取奖励: ${label}`), { disabled })}</div>
      </div>`;
    }).join('');

    const cards = (rw.card_options || []).map((c, i) => {
      const idx = c.index != null ? c.index : i;
      const title = `[${cardCost(c)}] ${c.name || c.card_id || '卡牌'}${c.upgraded ? '+' : ''} · ${cardTypeCN(c.card_type)}`;
      const desc = cardDescription(c);
      const disabled = !has('choose_reward_card');
      return itemLine(title, desc, cmdBtn(`选择奖励牌 · ${c.name || c.card_id || '卡牌'}`, () => runAction({ action: 'choose_reward_card', option_index: idx }, `选择奖励牌: ${c.name || c.card_id || idx}`), { disabled }));
    }).join('');

    const alts = (rw.alternatives || []).map((a, i) => {
      const idx = a.index != null ? a.index : i;
      const label = a.label || `选项 ${i + 1}`;
      const disabled = a.enabled === false || !has('choose_reward_alternative');
      return cmdBtn(`其他奖励 · ${label}`, () => runAction({ action: 'choose_reward_alternative', option_index: idx }, `其他奖励: ${label}`), { disabled });
    }).join('');

    const footer = [];
    const hasRemaining = (rw.rewards || []).some((r) => r && r.claimable !== false);
    if (!cards) {
      if (rw.can_proceed && !rw.pending_card_choice) {
        if (hasRemaining && has('skip_rewards')) {
          footer.push(cmdBtn('全部跳过', () => runAction({ action: 'skip_rewards' }, '全部跳过')));
        } else if (hasRemaining && has('resolve_rewards')) {
          footer.push(cmdBtn('全部跳过', () => runAction({ action: 'resolve_rewards', option_index: -1 }, '全部跳过')));
        } else if (!hasRemaining && has('collect_rewards_and_proceed')) {
          footer.push(cmdBtn('前进', () => runAction({ action: 'collect_rewards_and_proceed' }, '领取并继续'), { primary: true }));
        }
      }
    }
    if (has('skip_reward_cards')) footer.push(cmdBtn('跳过卡牌奖励', () => runAction({ action: 'skip_reward_cards' }, '跳过卡牌奖励')));
    footer.push(remainingActionsHtml(handled));
    return `${heading('战斗奖励', rw.pending_card_choice ? '等待选择卡牌' : '')}
      ${rewards ? block(t('COMBAT_REWARD_HEADER_LOOT', '搜刮！'), rewards) : ''}
      ${(cards || alts || has('skip_reward_cards')) ? block('选择一张牌', `${cards ? `<div>${cards}</div>` : ''}${optList(alts + (has('skip_reward_cards') ? cmdBtn('跳过', () => runAction({ action: 'skip_reward_cards' }, '跳过卡牌奖励')) : ''))}`) : ''}
      ${block('选项', optList(footer.join('')) || '<span class="faint">当前没有可用动作</span>')}`;
  }

  function renderChest() {
    const ch = state.chest || {};
    const btns = [];
    if (!ch.is_opened) {
      if (has('open_chest')) btns.push(cmdBtn('打开宝箱', () => runAction({ action: 'open_chest' }, '打开宝箱'), { primary: true }));
      btns.push(remainingActionsHtml(new Set(['open_chest', 'choose_treasure_relic', 'proceed'])));
      return `${heading('宝箱', '尚未打开')}${block('选项', optList(btns.join('')) || '<span class="faint">没有可用动作</span>')}`;
    }
    const relicOptions = (ch.relic_options || []).map((r, i) => {
      const idx = r.index != null ? r.index : i;
      const desc = r.description || relicDescription(r);
      const disabled = !has('choose_treasure_relic');
      return itemLine(r.name || r.relic_id || `遗物 ${i + 1}`, desc, cmdBtn(`选择 · ${r.name || r.relic_id || '遗物'}`, () => runAction({ action: 'choose_treasure_relic', option_index: idx }, `选择宝箱遗物: ${r.name || r.relic_id || idx}`), { disabled }));
    }).join('');
    if (has('proceed')) btns.push(cmdBtn(proceedLabel(), () => runAction({ action: 'proceed' }, proceedLabel()), { primary: true }));
    btns.push(remainingActionsHtml(new Set(['open_chest', 'choose_treasure_relic', 'proceed'])));
    return `${heading('宝箱', '已打开')}
      ${relicOptions ? block('遗物', relicOptions) : ''}
      ${block('选项', optList(btns.join('')) || '<span class="faint">没有可用动作</span>')}`;
  }

  function canUpgradeCard(c) {
    return !!(c && c.upgrade && c.upgrade.status === 'available');
  }

  function renderSelection() {
    const sel = state.selection || {};
    const cards = sel.cards || [];
    const max = sel.max_select != null ? sel.max_select : null;
    const picked = sel.selected_count != null ? sel.selected_count : cards.filter((c) => c.selected).length;
    const kind = String(sel.kind || '');
    const items = cards.map((c, i) => {
      const idx = c.index != null ? c.index : i;
      const title = `[${cardCost(c)}] ${c.name || c.card_id || '卡牌'}${c.upgraded ? '+' : ''} · ${cardTypeCN(c.card_type)}${c.selected ? ' [已选]' : ''}`;
      let desc = cardDescription(c);
      if (c.upgrade && c.upgrade.description) desc += (desc ? '\n' : '') + cleanText(c.upgrade.description);
      const upgradeMode = kind === 'deck_upgrade_select';
      let btn = '';
      if (has('select_deck_card')) {
        if (upgradeMode) {
          const ok = canUpgradeCard(c);
          btn = cmdBtn(ok ? `升级 · ${c.name || c.card_id || '卡牌'}` : '不可升级', () => runAction({ action: 'select_deck_card', option_index: idx }, `升级卡牌: ${c.name || c.card_id || idx}`), { disabled: !ok });
        } else {
          btn = cmdBtn(`选择 · ${c.name || c.card_id || '卡牌'}`, () => runAction({ action: 'select_deck_card', option_index: idx }, `选择卡牌: ${c.name || c.card_id || idx}`), { disabled: c.selectable === false || c.is_selectable === false });
        }
      }
      return `<div class="card-line${c.selected ? ' is-selected' : ''}">
        <div class="card-title">${esc(title)}</div>
        ${desc ? `<div class="item-desc">${esc(desc)}</div>` : ''}
        ${btn ? `<div class="opt-list compact">${btn}</div>` : ''}
      </div>`;
    }).join('');
    const handled = new Set(['select_deck_card', 'confirm_selection', 'cancel_selection', 'skip_selection', 'cancel_preview', 'proceed']);
    const btns = [];
    if (has('confirm_selection')) btns.push(cmdBtn(actionLabel('confirm_selection'), () => runAction({ action: 'confirm_selection' }, actionLabel('confirm_selection')), { primary: true }));
    if (has('cancel_selection')) btns.push(cmdBtn(actionLabel('cancel_selection'), () => runAction({ action: 'cancel_selection' }, actionLabel('cancel_selection'))));
    if (has('cancel_preview')) btns.push(cmdBtn(actionLabel('cancel_preview'), () => runAction({ action: 'cancel_preview' }, actionLabel('cancel_preview'))));
    if (has('skip_selection')) btns.push(cmdBtn(actionLabel('skip_selection'), () => runAction({ action: 'skip_selection' }, actionLabel('skip_selection'))));
    if (has('proceed')) btns.push(cmdBtn(proceedLabel(), () => runAction({ action: 'proceed' }, proceedLabel()), { primary: true }));
    btns.push(remainingActionsHtml(handled));
    return `${heading(sel.prompt || sel.title || '选择卡牌', `${max != null ? `已选 ${picked} / ${max}` : `共 ${cards.length} 张`}${kind ? ` · ${kind}` : ''}`)}
      ${block(`卡牌 · ${cards.length}`, items || '<span class="faint">没有可选卡牌</span>')}
      ${block('选项', optList(btns.join('')) || '<span class="faint">当前没有可用动作</span>')}`;
  }

  function renderCardsView() {
    const sel = state.selection || {};
    const cards = sel.cards || state.cards || [];
    const items = cards.map((c, i) => {
      const title = `[${cardCost(c)}] ${c.name || c.card_id || '卡牌'}${c.upgraded ? '+' : ''} · ${cardTypeCN(c.card_type)}`;
      const desc = cardDescription(c);
      return itemLine(title, desc, '');
    }).join('');
    const btns = [];
    if (has('close_cards_view')) btns.push(cmdBtn('关闭', () => runAction({ action: 'close_cards_view' }, '关闭牌堆'), { primary: true }));
    btns.push(remainingActionsHtml(new Set(['close_cards_view'])));
    return `${heading(`牌堆 · ${cards.length}`, sel.prompt || sel.title || '')}
      ${block('卡牌', items || '<span class="faint">空</span>')}
      ${block('选项', optList(btns.join('')) || '<span class="faint">没有可用动作</span>')}`;
  }

  function renderRelicSelection() {
    const rs = state.relic_selection || {};
    const relics = rs.relics || [];
    const items = relics.map((r, i) => {
      const idx = r.index != null ? r.index : i;
      const desc = r.description || relicDescription(r);
      const disabled = !has('choose_relic_option');
      return itemLine(r.name || r.relic_id || `遗物 ${i + 1}`, desc, cmdBtn(`选择 · ${r.name || r.relic_id || '遗物'}`, () => runAction({ action: 'choose_relic_option', option_index: idx }, `选择遗物: ${r.name || r.relic_id || idx}`), { disabled }));
    }).join('');
    const btns = [];
    if (has('skip_selection')) btns.push(cmdBtn('跳过', () => runAction({ action: 'skip_selection' }, '跳过遗物选择')));
    btns.push(remainingActionsHtml(new Set(['choose_relic_option', 'skip_selection'])));
    return `${heading(rs.prompt || '选择一个遗物', '')}
      ${block('遗物', items || '<span class="faint">没有可选遗物</span>')}
      ${block('选项', optList(btns.join('')) || '<span class="faint">没有可用动作</span>')}`;
  }

  function renderBundles() {
    const bundles = Array.isArray(state.bundles) ? state.bundles : [];
    if (!bundles.length) {
      const confirming = has('confirm_bundle') || has('cancel_preview');
      const btns = [];
      if (has('confirm_bundle')) btns.push(cmdBtn('确认卡包', () => runAction({ action: 'confirm_bundle' }, '确认卡包'), { primary: true }));
      if (has('cancel_preview')) btns.push(cmdBtn('取消预览', () => runAction({ action: 'cancel_preview' }, '取消预览')));
      if (has('skip_selection')) btns.push(cmdBtn('跳过', () => runAction({ action: 'skip_selection' }, '跳过')));
      btns.push(remainingActionsHtml(new Set(['confirm_bundle', 'cancel_preview', 'skip_selection', 'choose_bundle'])));
      return `${heading(confirming ? '确认卡包' : '选择一个卡包', confirming ? '已选择卡包，确认后生效，也可以取消重新选择。' : '')}
        ${block('选项', optList(btns.join('')) || '<span class="faint">当前没有可用动作</span>')}`;
    }
    const list = bundles.map((b, i) => {
      const idx = b.index != null ? b.index : i;
      const cards = (b.cards || []).map((c, j) => {
        const title = `  ${String(j + 1).padStart(2, '0')} [${cardCost(c)}] ${c.name || c.card_id || '卡牌'}${c.upgraded ? '+' : ''} · ${cardTypeCN(c.card_type)}`;
        const desc = cardDescription(c);
        return `<li>${esc(title)}${desc ? `<div class="item-desc">${esc(desc)}</div>` : ''}</li>`;
      }).join('');
      const btn = has('choose_bundle')
        ? cmdBtn(`选择卡包 ${i + 1}`, () => runAction({ action: 'choose_bundle', option_index: idx }, `选择卡包 ${i + 1}`), { primary: true })
        : '';
      return block(`卡包 ${i + 1} · ${(b.cards || []).length} 张牌`, `${cards ? `<ul class="strip-list">${cards}</ul>` : '<span class="faint">空卡包</span>'}${optList(btn)}`);
    }).join('');
    const btns = [];
    if (has('skip_selection')) btns.push(cmdBtn('跳过', () => runAction({ action: 'skip_selection' }, '跳过卡包选择')));
    return `${heading('选择一个卡包', '')}${list}${btns.length ? block('选项', optList(btns.join(''))) : ''}`;
  }

  function renderCrystal() {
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
    const itemShort = (it) => {
      const map = {
        Gold: '金', Relic: '遗', Potion: '药', CardReward: '牌', Card: '牌', Curse: '诅',
        Enemy: '敌', Trap: '陷', Key: '钥', Chest: '箱', Event: '事',
      };
      const raw = it && (it.type || it.kind || it.item_type || it.label || it.name || '');
      const s = String(raw);
      if (map[s]) return map[s];
      return cleanText(s).slice(0, 1) || '?';
    };
    let grid = '';
    for (let y = 0; y < h; y++) {
      let row = `<div class="cs-row"><span class="cs-row-label">y=${String(y).padStart(2, '0')}</span>`;
      for (let x = 0; x < w; x++) {
        const key = `${x},${y}`;
        const rec = cellItem.get(key);
        if (hidden.has(key)) {
          const attrs = canClear ? `data-payload='${esc(JSON.stringify({ action: 'crystal_clear_cell', x, y, tool }))}'` : 'disabled';
          row += `<button type="button" class="cs-cell" title="x=${x} y=${y}" ${attrs}>??</button>`;
        } else if (rec) {
          row += `<span class="cs-cell known${rec.anchor ? ' item' : ''}" title="${esc(rec.anchor ? '物品' : '占用')}">${esc(itemShort(rec.item))}</span>`;
        } else {
          row += '<span class="cs-cell known">.</span>';
        }
      }
      row += '</div>';
      grid += row;
    }
    const btns = [];
    if (has('crystal_set_tool')) {
      btns.push(cmdBtn(`小占卜${tool === 'small' ? ' [当前]' : ''}`, () => runAction({ action: 'crystal_set_tool', tool: 'small' }, '切换占卜工具: 小占卜'), { selected: tool === 'small' }));
      btns.push(cmdBtn(`大占卜${tool === 'big' ? ' [当前]' : ''}`, () => runAction({ action: 'crystal_set_tool', tool: 'big' }, '切换占卜工具: 大占卜'), { selected: tool === 'big' }));
    }
    if (has('proceed')) btns.push(cmdBtn(proceedLabel(), () => runAction({ action: 'proceed' }, proceedLabel()), { primary: true }));
    btns.push(remainingActionsHtml(new Set(['crystal_clear_cell', 'crystal_set_tool', 'proceed'])));
    const status = finished ? '占卜完成' : (noLeft ? '占卜次数已用完' : `剩余占卜次数 ${left != null ? left : '?'} · 当前工具 ${tool === 'big' ? '大占卜' : '小占卜'}`);
    return `${heading('水晶球占卜', status)}
      ${block('网格', `<div class="dim">?? 未揭示可点击  |  字母 已揭示物品/占用  |  . 空白</div><div class="cs-grid">${grid}</div>`)}
      ${block('选项', optList(btns.join('')) || '<span class="faint">当前没有可用动作</span>')}`;
  }

  function renderMainMenu() {
    // open_character_select 是直通选角的 API 快捷动作，和「单人模式」子菜单入口重复，首页只保留后者
    const acts = actionNamesOf(state).filter((a) => a !== 'switch_profile' && a !== 'open_character_select');
    const ordered = MAIN_MENU_ORDER.filter((a) => acts.includes(a)).concat(acts.filter((a) => !MAIN_MENU_ORDER.includes(a) && !PARAM_ACTIONS.has(a)));
    const profileId = Math.min(3, Math.max(1, Number(state.native_profile_id) || 1));
    const btns = [];
    if (has('switch_profile')) {
      const next = profileId >= 3 ? 1 : profileId + 1;
      btns.push(cmdBtn(`切换到存档位 ${next}（当前 ${profileId}）`, () => runAction({ action: 'switch_profile', option_index: next }, `切换存档位 -> ${next}`)));
    }
    ordered.forEach((a) => {
      const meta = MAIN_MENU_ACTION[a] || { label: actionLabel(a), desc: '' };
      let label = meta.key ? t(meta.key, meta.label) : meta.label;
      if (a === 'switch_profile') label = label.replace('{Id}', String(profileId));
      const desc = meta.desc ? `\n${meta.desc}` : '';
      const payload = a === 'switch_profile'
        ? { action: a, option_index: profileId >= 3 ? 1 : profileId + 1 }
        : { action: a };
      btns.push(cmdBtn(label + desc, () => runAction(payload, label), { primary: a === 'continue_run' || a === 'open_singleplayer_menu' }));
    });
    const extra = remainingActionsHtml(new Set(['switch_profile', ...MAIN_MENU_ORDER]));
    if (extra) btns.push(extra);
    const run = state.run || null;
    const lastRun = run ? `<dl class="kv"><dt>上一个存档</dt><dd>${esc(run.character_name || run.character_id || '-')} · 第 ${run.floor != null ? run.floor : '?'} 层 · HP ${run.current_hp != null ? run.current_hp : '?'}/${run.max_hp != null ? run.max_hp : '?'}</dd></dl>` : '';
    return `${heading('杀戮尖塔 2', '主菜单 · 纯文本 Agent 视图')}
      ${block('主菜单', optList(btns.join('')) || '<span class="faint">当前没有可用动作</span>')}
      ${lastRun ? block('上一局', lastRun) : ''}`;
  }

  function renderSingleplayerMenu() {
    const sm = state.singleplayer_menu || {};
    const modes = (sm.modes || []).filter((m) => m && m.is_visible !== false);
    const btns = modes.map((m, i) => {
      const idx = m.index != null ? m.index : i;
      const title = m.title || m.label || `模式 ${i + 1}`;
      const disabled = m.is_locked || m.is_supported === false || !has('choose_singleplayer_mode');
      const sub = [m.description || '', m.is_locked ? '[未解锁]' : '', m.is_supported === false ? '[不支持]' : ''].filter(Boolean).join('\n');
      return cmdBtn(sub ? `${title}\n${sub}` : title, () => runAction({ action: 'choose_singleplayer_mode', option_index: idx }, `选择模式: ${title}`), { disabled });
    });
    if (has('close_main_menu_submenu')) btns.push(cmdBtn('返回', () => runAction({ action: 'close_main_menu_submenu' }, '返回')));
    btns.push(remainingActionsHtml(new Set(['choose_singleplayer_mode', 'close_main_menu_submenu'])));
    return `${heading(t('SINGLE_PLAYER', '单人模式'), '')}${block('模式', optList(btns.join('')) || '<span class="faint">没有可选模式</span>')}`;
  }

  function renderCharacterSelect() {
    const cs = state.character_select || {};
    const chars = cs.characters || [];
    const selected = chars.find((c) => c.is_selected) || chars.find((c) => String(c.character_id || '').toUpperCase() === String(cs.selected_character_id || '').toUpperCase()) || null;
    const info = selected
      ? `已选角色: ${selected.name || selected.character_id || '?'}${selected.is_locked ? ' [锁定]' : ''}${cs.ascension != null ? ` · 进阶 ${cs.ascension}` : ''}`
      : '尚未选择角色';
    const btns = chars.map((c, i) => {
      const idx = c.index != null ? c.index : i;
      const title = `${c.name || c.character_id || `角色 ${i + 1}`}${c.is_locked ? ' [锁定]' : ''}${c.is_selected ? ' [已选]' : ''}`;
      const disabled = c.is_locked || !has('select_character');
      return cmdBtn(`选择角色 · ${title}`, () => runAction({ action: 'select_character', option_index: idx }, `选择角色: ${c.name || c.character_id || idx}`), { disabled, selected: !!c.is_selected });
    });
    const handled = new Set(['select_character']);
    ['embark', 'unready', 'close_main_menu_submenu'].forEach((a) => {
      if (has(a)) {
        const label = a === 'embark' ? '确认出发' : (a === 'unready' ? '取消准备' : '返回');
        btns.push(cmdBtn(label, () => runAction({ action: a }, label), { primary: a === 'embark' }));
        handled.add(a);
      }
    });
    const extras = remainingActionsHtml(handled);
    if (extras) btns.push(extras);
    return `${heading('角色选择', info)}
      ${block('角色', optList(btns.join('')) || '<span class="faint">没有可选角色</span>')}`;
  }

  function renderGameOver() {
    const go = state.game_over || {};
    const victory = go.is_victory != null ? go.is_victory : go.victory;
    const lines = [];
    if (victory != null) lines.push(`结果: ${victory ? '胜利' : '失败'}`);
    if (go.floor != null) lines.push(`层数: ${go.floor}`);
    if (go.character_id) lines.push(`角色: ${go.character_id}`);
    if (go.waiting_for_other_players) lines.push('正在等待其他玩家完成结算。');
    if (go.save_status === 'error' && go.save_error) lines.push('存档核对失败: ' + cleanText(go.save_error));
    const btns = [];
    if (has('continue_game_over')) btns.push(cmdBtn('继续', () => runAction({ action: 'continue_game_over' }, '继续'), { primary: true }));
    if (has('dismiss_game_over_wait')) btns.push(cmdBtn('跳过等待', () => runAction({ action: 'dismiss_game_over_wait' }, '跳过等待')));
    if (has('return_to_main_menu')) btns.push(cmdBtn('返回主菜单', () => runAction({ action: 'return_to_main_menu' }, '返回主菜单')));
    btns.push(remainingActionsHtml(new Set(['continue_game_over', 'dismiss_game_over_wait', 'return_to_main_menu'])));
    return `${heading('结算', lines.join(' · '))}${block('选项', optList(btns.join('')) || '<span class="faint">没有可用动作</span>')}`;
  }

  function renderModal() {
    const m = state.modal || {};
    const lines = [];
    if (m.type_name) lines.push(`type: ${m.type_name}`);
    if (m.title) lines.push(cleanText(m.title));
    if (m.message) lines.push(cleanText(m.message));
    if (m.description) lines.push(cleanText(m.description));
    const btns = [];
    if (m.can_confirm !== false && has('confirm_modal')) btns.push(cmdBtn('确认', () => runAction({ action: 'confirm_modal' }, '确认弹窗'), { primary: true }));
    if (m.can_dismiss !== false && has('dismiss_modal')) btns.push(cmdBtn('关闭', () => runAction({ action: 'dismiss_modal' }, '关闭弹窗')));
    btns.push(remainingActionsHtml(new Set(['confirm_modal', 'dismiss_modal'])));
    return `${heading('弹窗', lines.join('\n'))}${block('选项', optList(btns.join('')) || '<span class="faint">没有可用动作</span>')}`;
  }

  function renderUnlock() {
    const u = state.unlock || {};
    const items = Array.isArray(u.items) ? u.items : [];
    const body = items.length ? `<ul class="strip-list">${items.map((it) => `<li>- ${esc(cleanText(String(it)))}</li>`).join('')}</ul>` : '<p>新的内容已解锁。</p>';
    const btns = [];
    if (has('confirm_unlock')) btns.push(cmdBtn('确认', () => runAction({ action: 'confirm_unlock' }, '确认解锁'), { primary: true }));
    btns.push(remainingActionsHtml(new Set(['confirm_unlock'])));
    return `${heading('解锁新内容', u.unlock_type ? String(u.unlock_type) : '')}${block('', body)}${block('选项', optList(btns.join('')) || '<span class="faint">没有可用动作</span>')}`;
  }

  function renderTimeline() {
    const tl = state.timeline || {};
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
      const unlockItems = (state.unlock && state.unlock.items) || [];
      const btns = [];
      if (has('confirm_timeline_overlay')) btns.push(cmdBtn(meta.btn, () => runAction({ action: 'confirm_timeline_overlay' }, meta.btn), { primary: true }));
      btns.push(remainingActionsHtml(new Set(['confirm_timeline_overlay'])));
      return `${heading(meta.title, meta.text)}
        ${overlay === 'unlock' && unlockItems.length ? block('解锁内容', `<ul class="strip-list">${unlockItems.map((it) => `<li>- ${esc(cleanText(String(it)))}</li>`).join('')}</ul>`) : ''}
        ${block('选项', optList(btns.join('')) || '<span class="faint">没有可用动作</span>')}`;
    }
    const slots = tl.slots || [];
    const canChoose = has('choose_timeline_epoch');
    const items = slots.map((s, i) => {
      const idx = s.index != null ? s.index : i;
      const title = s.title || s.epoch_id || `纪元 ${idx + 1}`;
      const actionable = !!s.is_actionable && canChoose;
      const sub = `状态: ${s.state || 'none'}${actionable ? ' · 可选择' : (s.is_actionable ? ' · 暂不可选' : '')}`;
      return itemLine(title, sub, actionable ? cmdBtn(`选择纪元 · ${title}`, () => runAction({ action: 'choose_timeline_epoch', option_index: idx }, `选择纪元: ${title}`), { primary: true }) : '');
    }).join('');
    const btns = [];
    if (has('close_main_menu_submenu')) btns.push(cmdBtn('返回', () => runAction({ action: 'close_main_menu_submenu' }, '返回')));
    btns.push(remainingActionsHtml(new Set(['choose_timeline_epoch', 'close_main_menu_submenu', 'confirm_timeline_overlay'])));
    return `${heading('时间线', '选择状态为“待揭示”的纪元')}${block('纪元', items || '<span class="faint">没有时间线槽位</span>')}${block('选项', optList(btns.join('')) || '<span class="faint">没有可用动作</span>')}`;
  }

  function renderCapstone() {
    const cp = state.capstone || {};
    const options = cp.options || [];
    const canChoose = has('choose_capstone_option');
    const btns = options.map((o, i) => {
      const idx = o.index != null ? o.index : (o.i != null ? o.i : i);
      const label = o.line || o.label || o.title || `选项 ${i + 1}`;
      const desc = o.description || o.desc || '';
      const text = desc ? `${label}\n${desc}` : label;
      return cmdBtn(text, () => runAction({ action: 'choose_capstone_option', option_index: idx }, `选择: ${label}`), { disabled: !canChoose });
    });
    btns.push(remainingActionsHtml(new Set(['choose_capstone_option'])));
    return `${heading('请选择', cp.prompt || cp.title || '')}${block('选项', optList(btns.join('')) || '<span class="faint">没有可选选项</span>')}`;
  }

  function renderFallback() {
    const acts = actionNamesOf(state);
    const btns = acts.map((a) => cmdBtn(actionLabel(a), () => runAction({ action: a }, actionLabel(a))));
    let extra = {};
    try {
      Object.keys(state).forEach((k) => {
        if (['view', 'run', 'map', 'combat', 'shop', 'selection', 'reward', 'event', 'rest', 'chest', 'timeline', 'character_select', 'singleplayer_menu', 'unlock', 'crystal_sphere', 'bundles', 'modal', 'game_over', 'session'].includes(k)) return;
        extra[k] = state[k];
      });
      extra = JSON.parse(JSON.stringify(extra));
    } catch (e) { extra = { screen: state.screen, actions: acts }; }
    return `${heading(`未适配界面: ${state.screen || 'UNKNOWN'}`, '该界面尚无专用纯文本布局，下面显示可用动作与原始状态。')}
      ${block('选项', optList(btns.join('')) || '<span class="faint">没有可用动作</span>')}
      ${block('STATE DUMP', `<div class="item-desc">${esc(JSON.stringify(extra, null, 2))}</div>`)}`;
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
    SHOP: renderShop,
    CHEST: renderChest,
    SELECTION: renderSelection,
    CARD_SELECTION: renderSelection,
    CARDS_VIEW: renderCardsView,
    CARD_PILE: renderCardsView,
    RELIC_SELECTION: renderRelicSelection,
    BUNDLE_SELECTION: renderBundles,
    CRYSTAL_SPHERE: renderCrystal,
    TIMELINE: renderTimeline,
    UNLOCK: renderUnlock,
    CAPSTONE_SELECTION: renderCapstone,
    MODAL: renderModal,
    GAME_OVER: renderGameOver,
  };

  function renderCurrentStack() {
    if (!state) return '<div class="empty">暂无状态</div>';
    const screen = String(state.screen || '');
    if (screen === 'COMBAT' && ((Array.isArray(state.bundles) && state.bundles.length) || has('confirm_bundle') || has('cancel_preview'))) {
      return renderBundles();
    }
    const fn = RENDERERS[screen] || renderFallback;
    return fn();
  }

  function shortCommandLabel(label) {
    const first = String(label == null ? '' : label).split(/\r?\n/)[0].trim();
    return first.length > 26 ? first.slice(0, 25) + '…' : first;
  }

  function renderQuickChips() {
    const box = el('quickChips');
    if (!box) return;
    const html = commands.length
      ? commands.slice(0, 7).map((c, i) => `<button type="button" class="chip" data-cmd="${i + 1}" title="${esc(c.label)}">[${i + 1}] ${esc(shortCommandLabel(c.label))}</button>`).join('')
      : `<span class="chip-hint">${state ? (busy ? '执行中…' : '当前没有可用动作') : '等待连接'}</span>`;
    if (html !== lastChipsHtml) {
      box.innerHTML = html;
      lastChipsHtml = html;
    }
  }

  function renderCenter() {
    commands = [];
    const targetHtml = renderTargetBox();
    const roomHtml = renderCurrentStack();

    const logs = activity.map((e, idx) => logEntryHtml(e, idx)).join('');
    const room = `<div class="log-entry role-agent room-entry">
      <div class="log-meta"><span>Agent</span><span>${esc(state ? screenTitle(state.screen) : '-')}${state && state.screen ? ' · ' + esc(state.screen) : ''}</span></div>
      <div class="room-body">${targetHtml}${roomHtml}</div>
    </div>`;
    const html = logs + room;
    const sc = el('feedScroll');
    if (html !== lastFeedHtml) {
      const nearBottom = sc && (sc.scrollHeight - sc.scrollTop - sc.clientHeight < 140);
      const prevTop = sc ? sc.scrollTop : 0;
      el('feed').innerHTML = html;
      lastFeedHtml = html;
      const shouldScroll = scrollToBottomNext || nearBottom;
      scrollToBottomNext = false;
      requestAnimationFrame(() => {
        if (!sc) return;
        if (shouldScroll) sc.scrollTop = sc.scrollHeight;
        else sc.scrollTop = prevTop;
      });
    }
    const meta = el('feedMeta');
    if (meta) meta.textContent = `${state ? state.screen || '-' : '-'} · actions ${actionNamesOf(state).length} · commands ${commands.length}`;
    renderQuickChips();
    const sendBtn = el('sendBtn');
    if (sendBtn) sendBtn.disabled = !!busy;
  }

  function renderOffline(err) {
    setConn('offline', 'offline');
    el('leftPane').innerHTML = `
      <div class="sidebar-head">
        <div class="sidebar-brand">sts2 // agent</div>
        <div class="sidebar-sub">杀戮尖塔 2 文本控制台</div>
      </div>
      <div class="sidebar-scroll">
        <div class="side-section">
          <div class="side-label">当前会话</div>
          <div class="session-item active">
            <div class="session-title">未连接</div>
            <div class="session-sub">等待 /api/state …</div>
          </div>
        </div>
      </div>
      <div class="sidebar-footer">
        <div class="sidebar-run">offline</div>
        ${sidebarSettingsHtml('')}
      </div>`;
    el('rightPane').innerHTML = `<div class="pane-head"><span>INSPECTOR</span><span class="pane-meta">offline</span></div><div class="pane-body"><div class="empty">等待 /api/state …</div></div>`;
    el('feed').innerHTML = `<div class="log-entry role-system" data-log-idx="0"><div class="log-meta"><span>系统</span><span>${esc(formatTime(Date.now()))}</span></div><div class="log-text">${esc('连接游戏失败: ' + ((err && err.message) || '未知错误') + '\n正在重试，请确认游戏与 GSS 服务已启动。')}</div></div>`;
    const box = el('quickChips');
    if (box) box.innerHTML = '<span class="chip-hint">等待连接</span>';
    lastFeedHtml = '';
    lastLeftHtml = '';
    lastRightHtml = '';
    lastChipsHtml = '';
  }

  function render() {
    if (!state) {
      renderTop();
      return;
    }
    renderTop();
    renderCenter();
    renderRight();
    renderLeft();
  }

  /* ---------------- 事件绑定 ---------------- */

  function executeCommandNumber(n) {
    if (busy) return;
    const c = commands[Number(n) - 1];
    if (!c) {
      pushLog('system', `没有编号为 [${n}] 的选项`);
      render();
      return;
    }
    try { c.exec(); } catch (e) { pushLog('system', '命令执行异常: ' + e.message); render(); }
  }

  function handleUiPayload(p) {
    if (!p || !p.__ui) return false;
    if (p.__ui === 'select_potion') {
      const ptn = potionByIndex(p.option_index);
      if (!ptn) return true;
      pendingPotion = pendingPotion && Number(pendingPotion.index) === Number(ptn.index) ? null : ptn;
      pendingCard = null;
      render();
      return true;
    }
    return false;
  }

  function handleCommandInput(raw) {
    const text = String(raw || '').trim();
    if (!text || busy) return;
    if (/^\d+$/.test(text)) {
      executeCommandNumber(Number(text));
      return;
    }
    if (text === 'help' || text === '?') {
      pushLog('system', '输入选项编号执行；输入动作名直接发送（如 end_turn、proceed、quick_sl）；输入 clear 清空记录。');
      render();
      return;
    }
    if (text === 'clear') {
      activity = [];
      saveLog();
      scrollToBottomNext = true;
      render();
      return;
    }
    const acts = actionNamesOf(state);
    if (acts.includes(text)) {
      if (PARAM_ACTIONS.has(text)) {
        pushLog('system', `${text} 需要参数，请使用界面里的对应选项按钮。`);
        render();
      } else {
        runAction({ action: text }, actionLabel(text));
      }
      return;
    }
    const hit = commands.find((c) => c.label === text || c.label.toLowerCase() === text.toLowerCase());
    if (hit) { hit.exec(); return; }
    pushLog('system', `未知动作或编号: ${text}`);
    render();
  }

  function setInspectorOpen(open, section) {
    const shell = el('agentShell');
    const drawer = el('rightPane');
    const toggle = el('inspectorToggle');
    if (shell) shell.classList.toggle('inspector-open', !!open);
    if (toggle) {
      toggle.setAttribute('aria-expanded', open ? 'true' : 'false');
      toggle.textContent = open ? '收起检查器' : '检查器';
    }
    if (drawer) drawer.setAttribute('aria-hidden', open ? 'false' : 'true');
    if (open && section && drawer) {
      const key = String(section).replace(/[^a-z0-9_-]/gi, '');
      const target = drawer.querySelector(`[data-inspector-section="${key}"]`);
      if (target) {
        if (target.tagName === 'DETAILS') target.open = true;
        requestAnimationFrame(() => {
          try { target.scrollIntoView({ block: 'start' }); } catch (e) { /* ignore */ }
        });
      }
    }
  }

  function bindEvents() {
    const input = el('commandInput');
    if (input) {
      input.addEventListener('keydown', (e) => {
        if (e.key !== 'Enter') return;
        e.preventDefault();
        const v = input.value;
        input.value = '';
        handleCommandInput(v);
      });
    }
    const sendBtn = el('sendBtn');
    if (sendBtn) {
      sendBtn.addEventListener('click', () => {
        if (!input || busy) return;
        const v = input.value;
        if (!String(v).trim()) { input.focus(); return; }
        input.value = '';
        input.focus();
        handleCommandInput(v);
      });
    }
    const inspectorToggle = el('inspectorToggle');
    if (inspectorToggle) {
      inspectorToggle.addEventListener('click', () => {
        const shell = el('agentShell');
        setInspectorOpen(!(shell && shell.classList.contains('inspector-open')));
      });
    }
    const backdrop = el('drawerBackdrop');
    if (backdrop) backdrop.addEventListener('click', () => setInspectorOpen(false));
    document.addEventListener('keydown', (e) => {
      if (e.key !== 'Escape') return;
      if (agentSettingsOpen) {
        agentSettingsOpen = false;
        syncAgentSettingsUi();
      }
      const shell = el('agentShell');
      if (shell && shell.classList.contains('inspector-open')) setInspectorOpen(false);
    });
    document.addEventListener('click', (e) => {
      const agentSettingsBtn = e.target.closest('[data-agent-settings]');
      if (agentSettingsBtn) {
        agentSettingsOpen = !agentSettingsOpen;
        syncAgentSettingsUi();
        return;
      }
      if (agentSettingsOpen && !e.target.closest('.sidebar-settings')) {
        agentSettingsOpen = false;
        syncAgentSettingsUi();
      }
      const openInsp = e.target.closest('[data-open-inspector]');
      if (openInsp) {
        setInspectorOpen(true, openInsp.getAttribute('data-open-inspector'));
        return;
      }
      const histEl = e.target.closest('[data-history-idx]');
      if (histEl) {
        const idx = histEl.getAttribute('data-history-idx');
        const entry = document.querySelector(`#feed [data-log-idx="${idx}"]`);
        if (entry) {
          try { entry.scrollIntoView({ block: 'center', behavior: 'smooth' }); } catch (err) { entry.scrollIntoView(); }
        }
        return;
      }
      const cmdEl = e.target.closest('[data-cmd]');
      if (cmdEl) {
        if (cmdEl.disabled) return;
        executeCommandNumber(Number(cmdEl.getAttribute('data-cmd')));
        return;
      }
      const payloadEl = e.target.closest('[data-payload]');
      if (payloadEl) {
        if (payloadEl.disabled) return;
        let p = null;
        try { p = JSON.parse(payloadEl.getAttribute('data-payload')); } catch (err) { return; }
        if (p && handleUiPayload(p)) return;
        if (busy) return;
        if (payloadEl.closest('.sidebar-settings')) {
          agentSettingsOpen = false;
          syncAgentSettingsUi();
        }
        if (p && p.action) runAction(p);
      }
    });
  }

  /* ---------------- SSE / 轮询 ---------------- */

  function scheduleRefresh(delay) {
    if (refreshTimer) clearTimeout(refreshTimer);
    refreshTimer = setTimeout(() => {
      refreshTimer = 0;
      refreshState();
    }, delay == null ? 120 : delay);
  }

  function handleSseChunk(chunk) {
    if (!chunk || /^\s*:/.test(chunk)) return;
    let event = 'message';
    const data = [];
    chunk.split(/\r?\n/).forEach((line) => {
      if (!line || line.startsWith(':')) return;
      if (line.startsWith('event:')) event = line.slice(6).trim();
      else if (line.startsWith('data:')) data.push(line.slice(5).trim());
    });
    const joined = data.join('\n');
    if (event === 'debug_churn' || joined === 'debug_churn') return;
    scheduleRefresh(120);
  }

  async function startStream() {
    if (streamCtl) { try { streamCtl.abort(); } catch (e) { /* ignore */ } }
    const ctl = new AbortController();
    streamCtl = ctl;
    try {
      const res = await apiFetch('events/stream', {
        signal: ctl.signal,
        headers: { accept: 'text/event-stream' },
      });
      if (!res.ok || !res.body) throw new Error('stream HTTP ' + res.status);
      streamConnected = true;
      setConn('online', 'live · sse');
      const reader = res.body.getReader();
      const dec = new TextDecoder();
      let buf = '';
      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        buf += dec.decode(value, { stream: true });
        let idx;
        while ((idx = buf.indexOf('\n\n')) >= 0) {
          const chunk = buf.slice(0, idx).replace(/\r/g, '');
          buf = buf.slice(idx + 2);
          handleSseChunk(chunk);
        }
        if (buf.length > 200000) buf = '';
      }
    } catch (e) {
      if (e && e.name !== 'AbortError') {
        streamConnected = false;
        if (state) setConn('poll', 'polling');
        else setConn('offline', 'offline');
      }
    }
    if (!ctl.signal.aborted) {
      streamConnected = false;
      setTimeout(startStream, 2000);
    }
  }

  function schedulePoll() {
    if (pollTimer) clearTimeout(pollTimer);
    pollTimer = setTimeout(async () => {
      pollTimer = 0;
      await refreshState();
      schedulePoll();
    }, streamConnected ? POLL_OK : POLL_BAD);
  }

  async function boot() {
    bindEvents();
    renderOffline(null);
    await refreshDirect(false);
    const localeReady = loadLocale();
    const dialogueReady = loadAncientDialogues();
    await refreshState();
    startStream();
    schedulePoll();
    await Promise.all([localeReady, dialogueReady]);
    if (state) render();
    document.addEventListener('visibilitychange', () => {
      if (!document.hidden) {
        refreshState();
        if (!streamConnected) startStream();
      }
    });
  }

  boot();
})();