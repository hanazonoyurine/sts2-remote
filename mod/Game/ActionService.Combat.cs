using MegaCrit.Sts2.Core.Combat;
using MegaCrit.Sts2.Core.Context;
using MegaCrit.Sts2.Core.Entities.Cards;
using MegaCrit.Sts2.Core.Entities.Creatures;
using MegaCrit.Sts2.Core.Entities.Players;
using MegaCrit.Sts2.Core.Entities.Potions;
using MegaCrit.Sts2.Core.GameActions;
using MegaCrit.Sts2.Core.Models;
using MegaCrit.Sts2.Core.Nodes;
using MegaCrit.Sts2.Core.Nodes.Combat;
using MegaCrit.Sts2.Core.Nodes.CommonUi;
using MegaCrit.Sts2.Core.Nodes.Rooms;
using MegaCrit.Sts2.Core.Nodes.Screens.ScreenContext;
using MegaCrit.Sts2.Core.Runs;
using Sts2Remote.Core;

namespace Sts2Remote.Game;

internal static partial class ActionService
{
    private static async Task<ActionOutcome> ExecutePlayCardAsync(ActionRequest request)
    {
        var currentScreen = ActiveScreenContext.Instance.GetCurrentScreen();
        var combatState = CombatManager.Instance.DebugOnlyGetState();
        var screen = GameStateReader.ResolveScreen(currentScreen);
        if (!GameStateReader.CanQueuePlayCard(currentScreen, combatState))
        {
            throw new ApiException(409, "invalid_action", "Action is not available in the current state.", new { action = "play_card", screen });
        }
        if (request.CardIndex == null)
        {
            throw new ApiException(400, "invalid_request", "play_card requires card_index.", new { action = "play_card" });
        }
        var me = GameStateReader.GetLocalPlayer(combatState);
        var hand = me?.PlayerCombatState?.Hand.Cards.ToList();
        if (me == null || hand == null)
        {
            throw new ApiException(503, "state_unavailable", "Combat hand is unavailable.", new { action = "play_card", screen }, retryable: true);
        }
        var index = request.CardIndex!.Value;
        if (index < 0 || index >= hand.Count)
        {
            throw new ApiException(409, "invalid_target", "card_index is out of range.", new
            {
                action = "play_card",
                card_index = index,
                hand_count = hand.Count
            });
        }
        var card = hand[index];
        if (request.CardCid != null)
        {
            var requested = request.CardCid.Value;
            if (requested < 0)
            {
                throw new ApiException(400, "invalid_request", "card_cid is out of range.", new { action = "play_card", card_index = index, card_cid = requested });
            }
            var actual = GameStateReader.TryGetCombatCardId(card);
            if (actual == null || actual.Value != (uint)requested)
            {
                throw new ApiException(409, "invalid_target", "The card at card_index is no longer the card named by card_cid; read the state again.", new
                {
                    action = "play_card",
                    screen,
                    card_index = index,
                    card_cid = requested,
                    actual_card_cid = actual,
                    stale = true
                });
            }
        }
        if (!GameStateReader.IsCardTargetSupported(card))
        {
            throw new ApiException(409, "invalid_action", "This target type is not supported by the API.", new
            {
                action = "play_card",
                card_index = index,
                card_id = card.Id.Entry,
                target_type = card.TargetType.ToString(),
                screen
            });
        }
        var target = ResolveCardTarget(combatState!, request, card);
        if (!card.TryManualPlay(target))
        {
            throw new ApiException(409, "invalid_action", "Card cannot be played in the current state.", new
            {
                action = "play_card",
                card_index = index,
                target_index = request.TargetIndex,
                card_id = card.Id.Entry,
                screen
            });
        }
        return ActionOutcome.Pending("Card queued.");
    }

    private static Creature? ResolveCardTarget(CombatState combatState, ActionRequest request, CardModel card)
    {
        if (!GameStateReader.CardRequiresTarget(card))
        {
            return null;
        }
        if (request.TargetIndex == null)
        {
            throw new ApiException(409, "invalid_target", "This card requires target_index.", new
            {
                action = "play_card",
                card_id = card.Id.Entry,
                target_type = card.TargetType.ToString(),
                target_index_space = card.TargetType == TargetType.AnyEnemy ? "enemies" : "players"
            });
        }
        if (card.TargetType == TargetType.AnyEnemy)
        {
            var enemy = GameStateReader.ResolveEnemyTarget(combatState, request.TargetIndex.Value);
            if (enemy == null)
            {
                throw new ApiException(409, "invalid_target", "target_index is out of range for combat.enemies[].", new
                {
                    action = "play_card",
                    card_id = card.Id.Entry,
                    target_index = request.TargetIndex,
                    target_index_space = "enemies"
                });
            }
            return enemy;
        }
        if (card.TargetType == TargetType.AnyAlly)
        {
            var valid = GameStateReader.GetTargetablePlayerIndices(combatState, card.Owner, allowSelf: false);
            if (!valid.Contains(request.TargetIndex.Value))
            {
                throw new ApiException(409, "invalid_target", "target_index is out of range for combat.players[].", new
                {
                    action = "play_card",
                    card_id = card.Id.Entry,
                    target_index = request.TargetIndex,
                    target_index_space = "players"
                });
            }
            return GameStateReader.ResolvePlayerTarget(combatState, request.TargetIndex.Value);
        }
        return null;
    }

    private static async Task<ActionOutcome> ExecuteEndTurnAsync()
    {
        var currentScreen = ActiveScreenContext.Instance.GetCurrentScreen();
        var screen = GameStateReader.ResolveScreen(currentScreen);
        var combatState = CombatManager.Instance.DebugOnlyGetState();
        var me = GameStateReader.GetLocalPlayer(combatState);
        if (currentScreen is not NCombatRoom || combatState == null || me == null)
        {
            throw new ApiException(409, "invalid_action", "Action is not available in the current state.", new { action = "end_turn", screen });
        }
        if (CombatManager.Instance.IsPlayerReadyToEndTurn(me))
        {
            throw new ApiException(409, "invalid_action", "Local player has already ended their turn.", new { action = "end_turn", screen });
        }
        if (CombatManager.Instance.IsPaused)
        {
            CombatManager.Instance.Unpause();
        }
        var endTurnButton = FindDescendant<NEndTurnButton>((Godot.Node)currentScreen);
        if (endTurnButton == null)
        {
            throw new ApiException(503, "state_unavailable", "End turn button is unavailable.", new { action = "end_turn", screen }, retryable: true);
        }
        var previousRound = combatState.RoundNumber;
        endTurnButton.DebugPress();
        await Task.Delay(600);
        endTurnButton.CallReleaseLogic();
        endTurnButton.DebugRelease();
        if (CombatManager.Instance.IsPaused)
        {
            CombatManager.Instance.Unpause();
        }
        var settled = await WaitForConditionAsync(
            () =>
            {
                var state = CombatManager.Instance.DebugOnlyGetState();
                if (state == null)
                {
                    return false;
                }
                if (!CombatManager.Instance.IsInProgress || GameStateReader.ResolveScreen(ActiveScreenContext.Instance.GetCurrentScreen()) != "COMBAT")
                {
                    return true;
                }
                return state.RoundNumber != previousRound;
            },
            TimeSpan.FromSeconds(8));
        if (!settled)
        {
            return ActionOutcome.Pending();
        }
        var inCombatNow = CombatManager.Instance.IsInProgress
            && GameStateReader.ResolveScreen(ActiveScreenContext.Instance.GetCurrentScreen()) == "COMBAT";
        if (inCombatNow)
        {
            await WaitForCombatSettledAsync(TimeSpan.FromSeconds(5));
        }
        return ActionOutcome.Completed();
    }

    private static async Task<ActionOutcome> ExecuteUsePotionAsync(ActionRequest request)
    {
        var currentScreen = ActiveScreenContext.Instance.GetCurrentScreen();
        var screen = GameStateReader.ResolveScreen(currentScreen);
        var runState = RunManager.Instance.DebugOnlyGetState();
        if (runState == null)
        {
            throw new ApiException(409, "invalid_action", "No run is active.", new { action = "use_potion", screen });
        }
        RequireIndex(request, "use_potion");
        var player = LocalContext.GetMe((IPlayerCollection)runState);
        if (player == null)
        {
            throw new ApiException(503, "state_unavailable", "Local player is unavailable.", new { action = "use_potion", screen }, retryable: true);
        }
        var index = request.OptionIndex!.Value;
        if (index < 0 || index >= player.PotionSlots.Count)
        {
            throw new ApiException(409, "invalid_target", "option_index is out of range.", new
            {
                action = "use_potion",
                option_index = index,
                option_count = player.PotionSlots.Count
            });
        }
        var potion = player.PotionSlots[index];
        if (potion == null)
        {
            throw new ApiException(409, "invalid_target", "The selected potion slot is empty.", new { action = "use_potion", option_index = index });
        }
        var combatState = CombatManager.Instance.DebugOnlyGetState();
        var target = ResolvePotionTarget(request, combatState, potion);
        potion.EnqueueManualUse(target);
        var stable = await WaitForConditionAsync(
            () => !ReferenceEquals(player.PotionSlots[index], potion),
            TimeSpan.FromSeconds(8));
        return stable ? ActionOutcome.Completed() : ActionOutcome.Pending();
    }

    private static Creature? ResolvePotionTarget(ActionRequest request, CombatState? combatState, PotionModel potion)
    {
        switch (potion.TargetType)
        {
            case TargetType.AnyEnemy:
                if (combatState == null)
                {
                    throw new ApiException(503, "state_unavailable", "Combat state is unavailable.", new { action = "use_potion", potion_id = potion.Id.Entry }, retryable: true);
                }
                if (request.TargetIndex == null)
                {
                    throw new ApiException(409, "invalid_target", "This potion requires target_index.", new
                    {
                        action = "use_potion",
                        potion_id = potion.Id.Entry,
                        target_type = potion.TargetType.ToString(),
                        target_index_space = "enemies"
                    });
                }
                var enemy = GameStateReader.ResolveEnemyTarget(combatState, request.TargetIndex.Value);
                if (enemy == null)
                {
                    throw new ApiException(409, "invalid_target", "target_index is out of range for combat.enemies[].", new
                    {
                        action = "use_potion",
                        potion_id = potion.Id.Entry,
                        target_index = request.TargetIndex
                    });
                }
                return enemy;
            case TargetType.AnyAlly:
                return ResolvePotionPlayerTarget(request, combatState, potion, allowSelf: false);
            case TargetType.AnyPlayer:
                if (combatState != null && combatState.PlayerCreatures.Count > 1)
                {
                    return ResolvePotionPlayerTarget(request, combatState, potion, allowSelf: true);
                }
                return potion.Owner.Creature;
            case TargetType.AllEnemies:
            case TargetType.AllAllies:
            case TargetType.RandomEnemy:
            case TargetType.TargetedNoCreature:
                return null;
            default:
                return potion.Owner.Creature;
        }
    }

    private static Creature ResolvePotionPlayerTarget(ActionRequest request, CombatState? combatState, PotionModel potion, bool allowSelf)
    {
        if (combatState == null)
        {
            throw new ApiException(503, "state_unavailable", "Combat state is unavailable.", new { action = "use_potion", potion_id = potion.Id.Entry }, retryable: true);
        }
        if (request.TargetIndex == null)
        {
            throw new ApiException(409, "invalid_target", "This potion requires target_index.", new
            {
                action = "use_potion",
                potion_id = potion.Id.Entry,
                target_index_space = "players"
            });
        }
        var valid = GameStateReader.GetTargetablePlayerIndices(combatState, potion.Owner, allowSelf);
        if (!valid.Contains(request.TargetIndex.Value))
        {
            throw new ApiException(409, "invalid_target", "target_index is out of range for combat.players[].", new
            {
                action = "use_potion",
                potion_id = potion.Id.Entry,
                target_index = request.TargetIndex,
                target_index_space = "players"
            });
        }
        var target = GameStateReader.ResolvePlayerTarget(combatState, request.TargetIndex.Value);
        if (target == null)
        {
            throw new ApiException(409, "invalid_target", "target_index is out of range for combat.players[].", new
            {
                action = "use_potion",
                potion_id = potion.Id.Entry,
                target_index = request.TargetIndex
            });
        }
        return target;
    }

    private static async Task<ActionOutcome> ExecuteDiscardPotionAsync(ActionRequest request)
    {
        var currentScreen = ActiveScreenContext.Instance.GetCurrentScreen();
        var screen = GameStateReader.ResolveScreen(currentScreen);
        var runState = RunManager.Instance.DebugOnlyGetState();
        if (runState == null)
        {
            throw new ApiException(409, "invalid_action", "No run is active.", new { action = "discard_potion", screen });
        }
        RequireIndex(request, "discard_potion");
        var player = LocalContext.GetMe((IPlayerCollection)runState);
        if (player == null)
        {
            throw new ApiException(503, "state_unavailable", "Local player is unavailable.", new { action = "discard_potion", screen }, retryable: true);
        }
        var index = request.OptionIndex!.Value;
        if (index < 0 || index >= player.PotionSlots.Count)
        {
            throw new ApiException(409, "invalid_target", "option_index is out of range.", new
            {
                action = "discard_potion",
                option_index = index,
                option_count = player.PotionSlots.Count
            });
        }
        var potion = player.PotionSlots[index];
        if (potion == null)
        {
            throw new ApiException(409, "invalid_target", "The selected potion slot is empty.", new { action = "discard_potion", option_index = index });
        }
        RunManager.Instance.ActionQueueSynchronizer.RequestEnqueue(new DiscardPotionGameAction(
            player,
            (uint)index,
            CombatManager.Instance.IsInProgress));
        var stable = await WaitForConditionAsync(
            () => !ReferenceEquals(player.PotionSlots[index], potion),
            TimeSpan.FromSeconds(8));
        return stable ? ActionOutcome.Completed() : ActionOutcome.Pending();
    }

    private static T? FindDescendantByTypeName<T>(Godot.Node root, string nameContains) where T : Godot.Node
    {
        foreach (var child in root.GetChildren())
        {
            if (child is T match && child.Name.ToString().Contains(nameContains, StringComparison.OrdinalIgnoreCase))
            {
                return match;
            }
            var nested = FindDescendantByTypeName<T>(child, nameContains);
            if (nested != null)
            {
                return nested;
            }
        }
        return null;
    }

    private static T? FindDescendant<T>(Godot.Node root) where T : Godot.Node
    {
        foreach (var child in root.GetChildren())
        {
            if (child is T match)
            {
                return match;
            }
            var nested = FindDescendant<T>(child);
            if (nested != null)
            {
                return nested;
            }
        }
        return null;
    }
}