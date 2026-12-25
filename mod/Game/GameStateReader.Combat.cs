using System.Reflection;
using Godot;
using MegaCrit.Sts2.Core.Combat;
using MegaCrit.Sts2.Core.Context;
using MegaCrit.Sts2.Core.Entities.Cards;
using MegaCrit.Sts2.Core.Entities.Creatures;
using MegaCrit.Sts2.Core.Entities.Players;
using MegaCrit.Sts2.Core.Entities.Powers;
using MegaCrit.Sts2.Core.Models;
using MegaCrit.Sts2.Core.Models.Powers;
using MegaCrit.Sts2.Core.MonsterMoves.Intents;
using MegaCrit.Sts2.Core.Nodes.Combat;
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
            ["orbs"] = BuildOrbs(meState)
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
        var lethalRisks = BuildLethalRisks(me.Creature, enemyPayloads);

        return new Dictionary<string, object?>(StringComparer.Ordinal)
        {
            ["action_readiness"] = readiness,
            ["player"] = playerPayload,
            ["players"] = GetOrderedCombatPlayers(combatState).Select(BuildPlayerSummary).ToArray(),
            ["hand"] = handPayloads,
            ["enemies"] = enemyPayloads,
            ["end_turn_will_kill_player"] = lethalRisks.Any(risk => risk is Dictionary<string, object?> dict && dict["will_kill_player"] is true),
            ["lethal_risks"] = lethalRisks
        };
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
                    ["description"] = TryRead(() => power.Description.GetFormattedText(), "")
                });
            }
        }
        catch
        {
            // ignore powers that cannot be read while combat is transitioning
        }
        return result.ToArray();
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