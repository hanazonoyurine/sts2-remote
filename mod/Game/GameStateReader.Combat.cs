using System.Reflection;
using Godot;
using MegaCrit.Sts2.Core.CardSelection;
using MegaCrit.Sts2.Core.Combat;
using MegaCrit.Sts2.Core.Commands;
using MegaCrit.Sts2.Core.Context;
using MegaCrit.Sts2.Core.Entities.Cards;
using MegaCrit.Sts2.Core.Entities.Creatures;
using MegaCrit.Sts2.Core.Entities.Players;
using MegaCrit.Sts2.Core.Entities.Powers;
using MegaCrit.Sts2.Core.HoverTips;
using MegaCrit.Sts2.Core.Models;
using MegaCrit.Sts2.Core.Models.Powers;
using MegaCrit.Sts2.Core.MonsterMoves.Intents;
using MegaCrit.Sts2.Core.Nodes;
using MegaCrit.Sts2.Core.Nodes.Cards.Holders;
using MegaCrit.Sts2.Core.Nodes.Combat;
using MegaCrit.Sts2.Core.Nodes.CommonUi;
using MegaCrit.Sts2.Core.Nodes.GodotExtensions;
using MegaCrit.Sts2.Core.Nodes.Rooms;
using MegaCrit.Sts2.Core.Nodes.Screens.Timeline.UnlockScreens;
using MegaCrit.Sts2.Core.Runs;
using Sts2Remote.Core;

namespace Sts2Remote.Game;

internal static partial class GameStateReader
{
    public static Player? GetLocalPlayer(CombatState? combatState)
    {
        return combatState == null ? null : LocalContext.GetMe((ICombatState)combatState);
    }

    public static IReadOnlyList<Player> GetOrderedCombatPlayers(CombatState combatState)
    {
        return combatState.Players
            .OrderBy(player => combatState.RunState is RunState runState ? runState.GetPlayerSlotIndex(player) : 0)
            .ToArray();
    }

    // 战斗内牌堆：网页端抽牌堆/弃牌堆/消耗堆按钮与弹层直接展示这些卡牌。
    // 抽牌堆按原版 NCardPileScreen 的展示顺序按稀有度排序，弃牌/消耗堆保持牌堆顺序。
    private static object[] BuildPileCards(CardPile pile, bool sortByRarity)
    {
        try
        {
            IEnumerable<CardModel> cards = pile.Cards;
            if (sortByRarity)
            {
                cards = cards.OrderBy(card => TryRead(() => (int)card.Rarity, 0));
            }
            return cards.Select(CardPayloads.Build).ToArray();
        }
        catch
        {
            return Array.Empty<object>();
        }
    }

    private static Dictionary<string, object?>? BuildPilesPayload(CombatState? combatState)
    {
        var me = GetLocalPlayer(combatState);
        var meState = me?.PlayerCombatState;
        if (meState == null)
        {
            return null;
        }

        return new Dictionary<string, object?>(StringComparer.Ordinal)
        {
            ["draw"] = BuildPileCards(meState.DrawPile, true),
            ["discard"] = BuildPileCards(meState.DiscardPile, false),
            ["exhaust"] = BuildPileCards(meState.ExhaustPile, false),
            ["play"] = BuildPileCards(meState.PlayPile, false)
        };
    }

    private static Dictionary<string, object?>? BuildCombatPayload(
        MegaCrit.Sts2.Core.Nodes.Screens.ScreenContext.IScreenContext? screenContext,
        CombatState? combatState,
        bool inCombat)
    {
        if (!inCombat || combatState == null)
        {
            return null;
        }

        var me = GetLocalPlayer(combatState);
        var meState = me?.PlayerCombatState;
        if (me == null || meState == null)
        {
            return null;
        }

        var hand = meState.Hand.Cards.ToList();
        var enemies = combatState.Enemies.ToList();
        var enemyPayloads = enemies.Select((enemy, index) => BuildEnemyPayload(enemy, index)).ToArray();
        var canUse = ComputeCombatActionsUsable(screenContext, combatState, me, out var readinessReason);
        var canPlay = canUse && hand.Any(CanPlayCard);

        var playerPayload = new Dictionary<string, object?>(StringComparer.Ordinal)
        {
            ["current_hp"] = TryRead(() => me.Creature.CurrentHp, 0),
            ["max_hp"] = TryRead(() => me.Creature.MaxHp, 0),
            ["block"] = TryRead(() => me.Creature.Block, 0),
            ["energy"] = TryRead(() => meState.Energy, 0),
            ["stars"] = TryRead(() => meState.Stars, 0),
            ["focus"] = TryRead(() => me.Creature.GetPowerAmount<FocusPower>(), 0),
            ["powers"] = BuildCreaturePowers(me.Creature),
            ["base_orb_slots"] = TryRead(() => me.BaseOrbSlotCount, 0),
            ["orb_capacity"] = TryRead(() => meState.OrbQueue.Capacity, 0),
            ["orbs"] = BuildOrbs(meState),
            ["arrows"] = BuildFoolArrows(meState),
            ["melody"] = BuildFoolMelody(me)
        };

        var readiness = new Dictionary<string, object?>(StringComparer.Ordinal)
        {
            ["can_use_combat_actions"] = canUse,
            ["reason"] = readinessReason,
            ["can_play_card"] = canPlay,
            ["actions_settled"] = canUse,
            ["player_actions_disabled"] = TryRead(() => CombatManager.Instance.PlayerActionsDisabled, false),
            ["is_paused"] = TryRead(() => CombatManager.Instance.IsPaused, false),
            ["local_ready_to_end_turn"] = TryRead(() => CombatManager.Instance.IsPlayerReadyToEndTurn(me), false),
            ["combat_in_progress"] = TryRead(() => CombatManager.Instance.IsInProgress, false),
            ["combat_over_or_ending"] = TryRead(() => CombatManager.Instance.IsOverOrEnding, false),
            ["turn_ready"] = true
        };

        var handPayloads = hand.Select((card, index) => BuildHandCard(combatState, card, index)).ToArray();
        TargetDamagePreview.Populate(hand, handPayloads, enemies);
        var handSelection = BuildHandSelectionPayload(hand, handPayloads);
        var lethalRisks = BuildLethalRisks(me.Creature, enemyPayloads);
        var piles = BuildPilesPayload(combatState);

        return new Dictionary<string, object?>(StringComparer.Ordinal)
        {
            ["action_readiness"] = readiness,
            ["player"] = playerPayload,
            ["players"] = GetOrderedCombatPlayers(combatState).Select(BuildPlayerSummary).ToArray(),
            ["hand"] = handPayloads,
            ["hand_selection"] = handSelection,
            ["draw"] = piles?["draw"] ?? Array.Empty<object>(),
            ["discard"] = piles?["discard"] ?? Array.Empty<object>(),
            ["exhaust"] = piles?["exhaust"] ?? Array.Empty<object>(),
            ["play"] = piles?["play"] ?? Array.Empty<object>(),
            ["enemies"] = enemyPayloads,
            ["end_turn_will_kill_player"] = lethalRisks.Any(risk => risk is Dictionary<string, object?> dict && dict["will_kill_player"] is true),
            ["lethal_risks"] = lethalRisks
        };
    }

    // 战斗内的选牌（熵/弃牌/升级等）不是在独立屏幕上进行的，而是 NPlayerHand 进入
    // SimpleSelect / UpgradeSelect 模式，screen 仍是 COMBAT。这里把这层状态暴露给网页端，
    // 并给手牌标出 selected/selectable，避免网页误判成“动画未结束”。
    private static Dictionary<string, object?>? BuildHandSelectionPayload(
        IReadOnlyList<CardModel> hand,
        Dictionary<string, object?>[] handPayloads)
    {
        if (!TryGetHandSelectionInfo(out var prefs, out var selectedCards))
        {
            return null;
        }

        var handNode = GetActiveCombatHand();
        if (handNode == null)
        {
            return null;
        }

        var rawMode = TryRead(() => handNode.CurrentMode.ToString(), "SimpleSelect");
        var selectionMode = string.Equals(rawMode, "UpgradeSelect", StringComparison.Ordinal)
            ? "upgrade_select"
            : "simple_select";
        var selectedSet = new HashSet<CardModel>(selectedCards);
        var selectedIndices = new List<int>();
        var selectableIndices = new List<int>();

        for (var i = 0; i < hand.Count; i++)
        {
            var card = hand[i];
            var isSelected = selectedSet.Contains(card);
            NCardHolder? holder = null;
            try
            {
                holder = handNode.GetCardHolder(card);
            }
            catch
            {
                holder = null;
            }
            var holderVisible = holder != null &&
                GodotObject.IsInstanceValid(holder) &&
                TryRead(() => holder.IsVisibleInTree(), false);
            // SimpleSelect 点击已选牌可以取消；UpgradeSelect 点击另一张会替换预览，
            // 已选牌本身没有可点击的 Holder。
            var selectable = selectionMode == "simple_select"
                ? (isSelected || holderVisible)
                : holderVisible;
            handPayloads[i]["selected"] = isSelected;
            handPayloads[i]["selectable"] = selectable;
            if (isSelected)
            {
                selectedIndices.Add(i);
            }
            if (selectable)
            {
                selectableIndices.Add(i);
            }
        }

        var prompt = TryRead(() => prefs.Prompt.GetFormattedText(), string.Empty) ?? string.Empty;
        if (string.IsNullOrWhiteSpace(prompt))
        {
            prompt = "选择卡牌";
        }

        return new Dictionary<string, object?>(StringComparer.Ordinal)
        {
            ["kind"] = "hand_card_select",
            ["mode"] = selectionMode,
            ["prompt"] = prompt.Trim(),
            ["min_select"] = prefs.MinSelect,
            ["max_select"] = prefs.MaxSelect,
            ["selected_count"] = selectedIndices.Count,
            ["selected_indices"] = selectedIndices.ToArray(),
            ["selectable_indices"] = selectableIndices.ToArray(),
            ["requires_confirmation"] = true,
            ["can_confirm"] = CanConfirmHandSelection(),
            ["can_skip"] = false,
            ["can_cancel"] = false
        };
    }

    public static NPlayerHand? GetActiveCombatHand()
    {
        try
        {
            return NCombatRoom.Instance?.Ui?.Hand;
        }
        catch
        {
            return null;
        }
    }

    private static bool TryGetHandSelectionInfo(out CardSelectorPrefs prefs, out List<CardModel> selectedCards)
    {
        prefs = default;
        selectedCards = new List<CardModel>();
        var hand = GetActiveCombatHand();
        if (hand == null || !TryRead(() => hand.IsInCardSelection, false))
        {
            return false;
        }
        if (TryReadMember(hand, "_prefs") is not CardSelectorPrefs typedPrefs)
        {
            return false;
        }
        prefs = typedPrefs;
        if (TryReadMember(hand, "_selectedCards") is System.Collections.IEnumerable selected)
        {
            foreach (var item in selected)
            {
                if (item is CardModel card)
                {
                    selectedCards.Add(card);
                }
            }
        }
        return true;
    }

    public static bool IsHandSelectionActive()
    {
        return TryGetHandSelectionInfo(out _, out _);
    }

    public static List<CardModel> GetHandSelectionSelectedCards()
    {
        return TryGetHandSelectionInfo(out _, out var selectedCards)
            ? selectedCards
            : new List<CardModel>();
    }

    public static CardModel? GetLocalHandCardByIndex(int index)
    {
        try
        {
            var combatState = CombatManager.Instance.DebugOnlyGetState();
            var me = GetLocalPlayer(combatState);
            var cards = me?.PlayerCombatState?.Hand?.Cards;
            if (cards == null || index < 0 || index >= cards.Count)
            {
                return null;
            }
            return cards[index];
        }
        catch
        {
            return null;
        }
    }

    public static bool HasSelectableHandSelectionCards()
    {
        if (!TryGetHandSelectionInfo(out _, out var selectedCards))
        {
            return false;
        }
        var hand = GetActiveCombatHand();
        if (hand == null)
        {
            return false;
        }
        var rawMode = TryRead(() => hand.CurrentMode.ToString(), "SimpleSelect");
        var selectionMode = string.Equals(rawMode, "UpgradeSelect", StringComparison.Ordinal)
            ? "upgrade_select"
            : "simple_select";
        if (selectionMode == "simple_select" && selectedCards.Count > 0)
        {
            return true;
        }
        var cards = GetLocalPlayer(CombatManager.Instance.DebugOnlyGetState())?.PlayerCombatState?.Hand?.Cards;
        if (cards == null)
        {
            return false;
        }
        foreach (var card in cards)
        {
            var holder = TryRead(() => hand.GetCardHolder(card), (NCardHolder?)null);
            if (holder != null && GodotObject.IsInstanceValid(holder) && TryRead(() => holder.IsVisibleInTree(), false))
            {
                return true;
            }
        }
        return false;
    }

    public static NButton? GetHandSelectionConfirmButton(NPlayerHand? hand = null)
    {
        hand ??= GetActiveCombatHand();
        if (hand == null || !GodotObject.IsInstanceValid(hand))
        {
            return null;
        }
        return TryReadMember(hand, "_selectModeConfirmButton") as NButton
            ?? hand.GetNodeOrNull<NButton>("%SelectModeConfirmButton");
    }

    public static bool CanConfirmHandSelection()
    {
        var hand = GetActiveCombatHand();
        if (hand == null || !TryGetHandSelectionInfo(out _, out _))
        {
            return false;
        }
        var confirm = GetHandSelectionConfirmButton(hand);
        return confirm != null &&
            GodotObject.IsInstanceValid(confirm) &&
            TryRead(() => confirm.IsVisibleInTree() && confirm.IsEnabled, false);
    }

    private static object[] BuildFoolArrows(PlayerCombatState state)
    {
        return TryRead<object[]>(() => state.Arrows
            .Select(slot => (object)new Dictionary<string, object?>(StringComparer.Ordinal)
            {
                ["status"] = slot.Status.ToString().ToLowerInvariant(),
                ["available"] = slot.IsAvailable
            })
            .ToArray(), Array.Empty<object>());
    }

    private static Dictionary<string, object?> BuildFoolMelody(Player player)
    {
        return TryRead<Dictionary<string, object?>>(() => new Dictionary<string, object?>(StringComparer.Ordinal)
        {
            ["wah_played"] = MelodyCmd.HasMelody(player, CardTag.Wah),
            ["cho_played"] = MelodyCmd.HasMelody(player, CardTag.Cho),
            ["ki_played"] = MelodyCmd.HasMelody(player, CardTag.Ki)
        }, new Dictionary<string, object?>(StringComparer.Ordinal)
        {
            ["wah_played"] = false,
            ["cho_played"] = false,
            ["ki_played"] = false
        });
    }

    private static Dictionary<string, object?> BuildPlayerSummary(Player player)
    {
        return new Dictionary<string, object?>(StringComparer.Ordinal)
        {
            ["player_id"] = TryRead(() => player.NetId.ToString(), ""),
            ["is_local"] = TryRead(() => player.NetId == LocalPlayerNetId(), false),
            ["character_id"] = TryRead(() => player.Character.Id.Entry, ""),
            ["character_name"] = TryRead(() => player.Character.Title.GetFormattedText(), ""),
            ["current_hp"] = TryRead(() => player.Creature.CurrentHp, 0),
            ["max_hp"] = TryRead(() => player.Creature.MaxHp, 0),
            ["block"] = TryRead(() => player.Creature.Block, 0),
            ["energy"] = TryRead(() => player.PlayerCombatState?.Energy ?? 0, 0),
            ["stars"] = TryRead(() => player.PlayerCombatState?.Stars ?? 0, 0),
            ["is_alive"] = TryRead(() => player.Creature.IsAlive, false)
        };
    }

    private static ulong LocalPlayerNetId()
    {
        var runState = RunManager.Instance.DebugOnlyGetState();
        var me = runState == null ? null : LocalContext.GetMe((IPlayerCollection)runState);
        return me?.NetId ?? 0;
    }

    private static Dictionary<string, object?> BuildHandCard(CombatState combatState, CardModel card, int index)
    {
        var canPlay = false;
        var reason = UnplayableReason.None;
        try
        {
            canPlay = card.CanPlay(out reason, out _);
        }
        catch
        {
            // keep conservative defaults
        }

        var targetSupported = IsCardTargetSupported(card);
        var payload = CardPayloads.Build(card);
        payload["index"] = index;
        payload["combat_card_id"] = TryGetCombatCardId(card);
        payload["target_type"] = TryRead(() => card.TargetType.ToString(), "");
        payload["requires_target"] = CardRequiresTarget(card);
        payload["target_index_space"] = CardTargetIndexSpace(card);
        payload["valid_target_indices"] = GetCardTargetIndices(combatState, card);
        payload["playable"] = targetSupported && canPlay;
        payload["can_play_result"] = canPlay;
        payload["unplayable_reason"] = targetSupported ? GetUnplayableReasonCode(reason) : "unsupported_target_type";
        // 手牌高亮提示：对应游戏 NHandCardHolder 的金色（条件加成）/红色（限制或警告）光效
        payload["glow_gold"] = TryRead(() => card.ShouldGlowGold, false);
        payload["glow_red"] = TryRead(() => card.ShouldGlowRed, false);
        return payload;
    }

    public static uint? TryGetCombatCardId(CardModel card)
    {
        try
        {
            return MegaCrit.Sts2.Core.GameActions.Multiplayer.NetCombatCardDb.Instance.TryGetCardId(card, out var id) ? id : null;
        }
        catch
        {
            return null;
        }
    }

    private static Dictionary<string, object?> BuildEnemyPayload(Creature enemy, int index)
    {
        var moveId = TryRead(() => enemy.Monster?.NextMove?.Id, null);
        return new Dictionary<string, object?>(StringComparer.Ordinal)
        {
            ["index"] = index,
            ["enemy_id"] = TryRead(() => enemy.ModelId.Entry, ""),
            ["name"] = TryRead(() => enemy.Name, ""),
            ["current_hp"] = TryRead(() => enemy.CurrentHp, 0),
            ["max_hp"] = TryRead(() => enemy.MaxHp, 0),
            ["base_max_hp"] = TryRead(() => enemy.MonsterMaxHpBeforeModification, TryRead(() => enemy.MaxHp, 0)),
            ["block"] = TryRead(() => enemy.Block, 0),
            ["is_alive"] = TryRead(() => enemy.IsAlive, false),
            ["is_hittable"] = TryRead(() => enemy.IsHittable, false),
            ["powers"] = BuildCreaturePowers(enemy),
            ["intent"] = moveId,
            ["move_id"] = moveId,
            ["intents"] = BuildEnemyIntents(enemy)
        };
    }

    private static object[] BuildCreaturePowers(Creature creature)
    {
        var result = new List<object>();
        try
        {
            var index = 0;
            foreach (var power in creature.Powers)
            {
                if (power == null)
                {
                    continue;
                }
                result.Add(new Dictionary<string, object?>(StringComparer.Ordinal)
                {
                    ["index"] = index++,
                    ["power_id"] = TryRead(() => power.Id.Entry, "unknown_power"),
                    ["name"] = TryRead(() => power.Title.GetFormattedText(), ""),
                    ["amount"] = TryRead(() => (int?)power.Amount, null),
                    ["display_amount"] = TryRead(() => (int?)power.DisplayAmount, null),
                    ["is_debuff"] = TryRead(() => power.TypeForCurrentAmount == PowerType.Debuff, false),
                    ["description"] = ReadCreaturePowerDescription(power)
                });
            }
        }
        catch
        {
            // ignore powers that cannot be read while combat is transitioning
        }
        return result.ToArray();
    }

    // 能力挂在生物身上时，游戏 NPower 的悬停提示使用 PowerModel.HoverTips：
    // 有 smartDescription 的能力会填入实时 Amount / OwnerName 等变量；直接读 Description 只是静态通用文案
    // （例如 PLOW_POWER 写死 150，进阶加成后实际 Amount 为 160）。这里复用同一套 HoverTips，保证与游戏内一致。
    private static string ReadCreaturePowerDescription(PowerModel power)
    {
        try
        {
            foreach (var hoverTip in power.HoverTips)
            {
                if (hoverTip is HoverTip tip && !string.IsNullOrEmpty(tip.Description))
                {
                    return tip.Description;
                }
            }
        }
        catch
        {
            // fall back to the static description below
        }
        return TryRead(() => power.Description.GetFormattedText(), "");
    }

    private static object[] BuildEnemyIntents(Creature enemy)
    {
        var result = new List<object>();
        try
        {
            var nextMove = enemy.Monster?.NextMove;
            if (nextMove == null)
            {
                return Array.Empty<object>();
            }
            var targets = enemy.CombatState?.Players.Select(player => player.Creature).ToArray() ?? Array.Empty<Creature>();
            var index = 0;
            foreach (var intent in nextMove.Intents)
            {
                int? damage = null;
                int? hits = null;
                int? totalDamage = null;
                int? statusCards = null;
                if (intent is AttackIntent attack)
                {
                    damage = TryRead(() => (int?)attack.GetSingleDamage(targets, enemy), null);
                    hits = TryRead(() => (int?)Math.Max(1, attack.Repeats), null);
                    totalDamage = TryRead(() => (int?)attack.GetTotalDamage(targets, enemy), null);
                }
                if (intent is StatusIntent status)
                {
                    statusCards = TryRead(() => (int?)status.CardCount, null);
                }
                var label = TryRead(() => intent.GetIntentLabel(targets, enemy).GetFormattedText(), string.Empty);
                result.Add(new Dictionary<string, object?>(StringComparer.Ordinal)
                {
                    ["index"] = index++,
                    ["intent_type"] = TryRead(() => intent.IntentType.ToString(), ""),
                    ["label"] = string.IsNullOrWhiteSpace(label) ? null : label,
                    ["damage"] = damage,
                    ["hits"] = hits,
                    ["total_damage"] = totalDamage,
                    ["status_card_count"] = statusCards
                });
            }
        }
        catch
        {
            // ignore intent read errors during transitions
        }
        return result.ToArray();
    }

    private static object[] BuildOrbs(PlayerCombatState state)
    {
        var result = new List<object>();
        try
        {
            var orbs = state.OrbQueue.Orbs.ToList();
            for (var index = 0; index < orbs.Count; index++)
            {
                var orb = orbs[index];
                result.Add(new Dictionary<string, object?>(StringComparer.Ordinal)
                {
                    ["slot_index"] = index,
                    ["orb_id"] = TryRead(() => orb.Id.Entry, ""),
                    ["name"] = TryRead(() => orb.Title.GetFormattedText(), ""),
                    ["passive_value"] = TryRead(() => orb.PassiveVal, 0),
                    ["evoke_value"] = TryRead(() => orb.EvokeVal, 0),
                    ["is_front"] = index == 0
                });
            }
        }
        catch
        {
            // ignore orb read errors
        }
        return result.ToArray();
    }

    private static object[] BuildLethalRisks(Creature player, object[] enemyPayloads)
    {
        var incoming = 0;
        foreach (var payload in enemyPayloads)
        {
            if (payload is not Dictionary<string, object?> enemy)
            {
                continue;
            }
            if (enemy["is_alive"] is not true)
            {
                continue;
            }
            var intents = enemy["intents"] as object[];
            if (intents == null)
            {
                continue;
            }
            foreach (var item in intents)
            {
                if (item is Dictionary<string, object?> intent && intent["total_damage"] is int total && total > 0)
                {
                    incoming += total;
                }
            }
        }

        var hp = TryRead(() => player.CurrentHp, 0);
        var block = TryRead(() => player.Block, 0);
        var damage = Math.Max(0, incoming - block);
        var risks = new List<object>();
        if (incoming > 0)
        {
            risks.Add(new Dictionary<string, object?>(StringComparer.Ordinal)
            {
                ["source"] = "incoming_attack",
                ["damage"] = incoming,
                ["damage_after_block"] = damage,
                ["will_kill_player"] = damage >= hp
            });
        }
        return risks.ToArray();
    }

    public static bool CanQueuePlayCard(
        MegaCrit.Sts2.Core.Nodes.Screens.ScreenContext.IScreenContext? screenContext,
        CombatState? combatState)
    {
        if (screenContext is not NCombatRoom || combatState == null || !TryRead(() => CombatManager.Instance.IsInProgress, false))
        {
            return false;
        }
        if (TryRead(() => CombatManager.Instance.IsOverOrEnding, false) || TryRead(() => CombatManager.Instance.PlayerActionsDisabled, false))
        {
            return false;
        }
        var me = GetLocalPlayer(combatState);
        if (me?.PlayerCombatState == null)
        {
            return false;
        }
        if (TryRead(() => CombatManager.Instance.IsPlayerReadyToEndTurn(me), false))
        {
            return false;
        }
        return true;
    }

    public static bool ComputeCombatActionsUsable(
        MegaCrit.Sts2.Core.Nodes.Screens.ScreenContext.IScreenContext? screenContext,
        CombatState? combatState,
        Player? me,
        out string? reason)
    {
        reason = null;
        if (combatState == null || me?.PlayerCombatState == null || !TryRead(() => CombatManager.Instance.IsInProgress, false))
        {
            reason = "not_in_combat";
            return false;
        }
        if (TryRead(() => CombatManager.Instance.IsOverOrEnding, false))
        {
            reason = "combat_over_or_ending";
            return false;
        }
        if (TryRead(() => CombatManager.Instance.IsPaused, false))
        {
            reason = "paused";
            return false;
        }
        if (TryRead(() => CombatManager.Instance.PlayerActionsDisabled, false))
        {
            reason = "player_actions_disabled";
            return false;
        }
        if (TryRead(() => CombatManager.Instance.IsPlayerReadyToEndTurn(me), false))
        {
            reason = "already_ended_turn";
            return false;
        }
        if (screenContext is not NCombatRoom)
        {
            reason = "not_in_combat_room";
            return false;
        }
        if (IsHandSelectionActive())
        {
            reason = "hand_selection";
            return false;
        }
        if (ActionService.HasRecentActivity(TimeSpan.FromMilliseconds(250)))
        {
            reason = "game_action_running";
            return false;
        }
        try
        {
            if (RunManager.Instance.ActionExecutor?.CurrentlyRunningAction != null)
            {
                reason = "game_action_running";
                return false;
            }
            if (RunManager.Instance.ActionQueueSet?.GetReadyAction() != null)
            {
                reason = "game_action_running";
                return false;
            }
        }
        catch
        {
            reason = "game_action_running";
            return false;
        }

        return true;
    }

    public static bool CanPlayCard(CardModel card)
    {
        if (!IsCardTargetSupported(card))
        {
            return false;
        }
        try
        {
            return card.CanPlay(out _, out _);
        }
        catch
        {
            return false;
        }
    }

    public static bool CardRequiresTarget(CardModel card) =>
        card.TargetType == TargetType.AnyEnemy || card.TargetType == TargetType.AnyAlly;

    public static bool IsCardTargetSupported(CardModel card)
    {
        return card.TargetType is TargetType.None
            or TargetType.Self
            or TargetType.AnyEnemy
            or TargetType.AllEnemies
            or TargetType.RandomEnemy
            or TargetType.AnyAlly
            or TargetType.AllAllies;
    }

    public static string? CardTargetIndexSpace(CardModel card) => card.TargetType switch
    {
        TargetType.AnyEnemy => "enemies",
        TargetType.AnyAlly => "players",
        _ => null
    };

    public static int[] GetCardTargetIndices(CombatState combatState, CardModel card) => card.TargetType switch
    {
        TargetType.AnyEnemy => GetTargetableEnemyIndices(combatState),
        TargetType.AnyAlly => GetTargetablePlayerIndices(combatState, card.Owner, allowSelf: false),
        _ => Array.Empty<int>()
    };

    public static int[] GetTargetableEnemyIndices(CombatState? combatState)
    {
        if (combatState == null)
        {
            return Array.Empty<int>();
        }
        return combatState.Enemies
            .Select((enemy, index) => new { enemy, index })
            .Where(item => item.enemy.IsAlive && item.enemy.IsHittable)
            .Select(item => item.index)
            .ToArray();
    }

    public static int[] GetTargetablePlayerIndices(CombatState? combatState, Player? owner, bool allowSelf)
    {
        if (combatState == null)
        {
            return Array.Empty<int>();
        }
        return GetOrderedCombatPlayers(combatState)
            .Select((player, index) => new { player, index })
            .Where(item => item.player.Creature.IsAlive)
            .Where(item => allowSelf || owner == null || item.player.NetId != owner.NetId)
            .Select(item => item.index)
            .ToArray();
    }

    public static Creature? ResolveEnemyTarget(CombatState combatState, int targetIndex)
    {
        var enemies = combatState.Enemies.ToList();
        if (targetIndex < 0 || targetIndex >= enemies.Count)
        {
            return null;
        }
        var enemy = enemies[targetIndex];
        return enemy.IsAlive && enemy.IsHittable ? enemy : null;
    }

    public static Creature? ResolvePlayerTarget(CombatState combatState, int targetIndex)
    {
        var players = GetOrderedCombatPlayers(combatState);
        if (targetIndex < 0 || targetIndex >= players.Count)
        {
            return null;
        }
        var player = players[targetIndex];
        return player.Creature.IsAlive ? player.Creature : null;
    }

    public static string? GetUnplayableReasonCode(UnplayableReason reason)
    {
        if (reason == UnplayableReason.None)
        {
            return null;
        }
        if (reason.HasFlag(UnplayableReason.EnergyCostTooHigh))
        {
            return "not_enough_energy";
        }
        if (reason.HasFlag(UnplayableReason.StarCostTooHigh))
        {
            return "not_enough_stars";
        }
        if (reason.HasFlag(UnplayableReason.NoLivingAllies))
        {
            return "no_living_allies";
        }
        if (reason.HasFlag(UnplayableReason.BlockedByHook))
        {
            return "blocked_by_hook";
        }
        if (reason.HasFlag(UnplayableReason.HasUnplayableKeyword) || reason.HasFlag(UnplayableReason.BlockedByCardLogic))
        {
            return "unplayable";
        }
        return reason.ToString();
    }

    public static NEndTurnButton? GetEndTurnButton(MegaCrit.Sts2.Core.Nodes.Screens.ScreenContext.IScreenContext? currentScreen)
    {
        if (currentScreen is not NCombatRoom combatRoom || !GodotObject.IsInstanceValid(combatRoom))
        {
            return null;
        }

        NEndTurnButton? button = null;
        try
        {
            button = combatRoom.Ui?.EndTurnButton;
        }
        catch
        {
        }
        button ??= FindDescendants<NEndTurnButton>((Node)combatRoom).FirstOrDefault(GodotObject.IsInstanceValid);
        return button != null && GodotObject.IsInstanceValid(button) ? button : null;
    }

    public static bool IsEndTurnButtonReady(NEndTurnButton? button)
    {
        if (button == null || !GodotObject.IsInstanceValid(button) || !button.IsEnabled)
        {
            return false;
        }

        var property = typeof(NEndTurnButton).GetProperty("CanTurnBeEnded", BindingFlags.Instance | BindingFlags.Public | BindingFlags.NonPublic);
        return TryRead<bool?>(() => property?.GetValue(button) is bool value ? value : null, null) is not bool canTurnBeEnded || canTurnBeEnded;
    }

    public static bool CanUndoEndTurn(
        MegaCrit.Sts2.Core.Nodes.Screens.ScreenContext.IScreenContext? currentScreen,
        CombatState? combatState)
    {
        if (combatState == null ||
            !TryRead(() => CombatManager.Instance.IsInProgress, false) ||
            TryRead(() => CombatManager.Instance.IsOverOrEnding, false) ||
            combatState.CurrentSide != CombatSide.Player)
        {
            return false;
        }

        if (GetOpenModal() != null || IsCapstonePageOverlay(currentScreen) || currentScreen is NUnlockScreen)
        {
            return false;
        }

        var me = GetLocalPlayer(combatState);
        if (me == null || !me.Creature.IsAlive)
        {
            return false;
        }

        if (!TryRead(() => CombatManager.Instance.IsPlayerReadyToEndTurn(me), false) ||
            TryRead(() => CombatManager.Instance.AllPlayersReadyToEndTurn(), false) ||
            !TryRead(() => CombatManager.Instance.CanUnEndTurn(me), false))
        {
            return false;
        }

        return IsEndTurnButtonReady(GetEndTurnButton(currentScreen));
    }
}