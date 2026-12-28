using Godot;
using MegaCrit.Sts2.Core.Combat;
using MegaCrit.Sts2.Core.Entities.Players;
using MegaCrit.Sts2.Core.Nodes.CommonUi;
using MegaCrit.Sts2.Core.Nodes.Rooms;
using MegaCrit.Sts2.Core.Nodes.Screens;
using MegaCrit.Sts2.Core.Nodes.Screens.CardSelection;
using MegaCrit.Sts2.Core.Nodes.Screens.MainMenu;
using MegaCrit.Sts2.Core.Nodes.Screens.ScreenContext;
using MegaCrit.Sts2.Core.Nodes.Screens.Timeline.UnlockScreens;
using MegaCrit.Sts2.Core.Runs;
using Sts2Remote.Core;

namespace Sts2Remote.Game;

internal static partial class GameStateReader
{
    private static Dictionary<string, object?>[] BuildActionDescriptors(
        IScreenContext? screenContext,
        string screen,
        RunState? runState,
        CombatState? combatState,
        bool inCombat,
        Dictionary<string, object?>? shop,
        Dictionary<string, object?>? rest,
        Dictionary<string, object?>? eventPayload,
        Dictionary<string, object?>? reward,
        Dictionary<string, object?>? selection,
        Dictionary<string, object?>? relicSelection,
        Dictionary<string, object?>? chest)
    {
        var actions = new List<Dictionary<string, object?>>();
        actions.Add(Descriptor(WindowVisibilityService.IsHidden ? "show_game_window" : "hide_game_window"));

        if (GetOpenModal() != null)
        {
            if (GetModalConfirmButton() != null)
            {
                actions.Add(Descriptor("confirm_modal"));
            }
            if (GetModalCancelButton() != null)
            {
                actions.Add(Descriptor("dismiss_modal"));
            }
            return actions.ToArray();
        }

        if (IsPauseMenuOpen(screenContext))
        {
            var pausePayload = BuildPauseMenuPayload();
            if (pausePayload != null && pausePayload["is_root"] is true)
            {
                actions.Add(Descriptor("close_pause_menu"));
                if (pausePayload["can_give_up"] is true)
                {
                    actions.Add(Descriptor("abandon_run"));
                }
                if (CanSaveAndQuit(screenContext, runState))
                {
                    actions.Add(Descriptor("save_and_quit"));
                }
                if (CanQuickSl(screenContext, runState))
                {
                    actions.Add(Descriptor("quick_sl"));
                }
            }
            else
            {
                if (CanCloseMainMenuSubmenu(screenContext))
                {
                    actions.Add(Descriptor("close_main_menu_submenu"));
                }
                actions.Add(Descriptor("close_pause_menu"));
            }
            return actions.ToArray();
        }

        if (CanOpenPauseMenu(screenContext, runState))
        {
            actions.Add(Descriptor("open_pause_menu"));
        }

        if (screenContext is NUnlockScreen)
        {
            if (CanConfirmUnlock(screenContext))
            {
                actions.Add(Descriptor("confirm_unlock"));
            }
            return actions.ToArray();
        }

        if (IsCapstonePageOverlay(screenContext))
        {
            if (CanCloseMainMenuSubmenu(screenContext))
            {
                actions.Add(Descriptor("close_main_menu_submenu"));
            }
            return actions.ToArray();
        }

        if (CanOpenTimeline(screenContext))
        {
            actions.Add(Descriptor("open_timeline"));
        }

        if (CanChooseTimelineEpoch(screenContext))
        {
            actions.Add(Descriptor("choose_timeline_epoch", requiresIndex: true));
        }

        if (CanConfirmTimelineOverlay(screenContext))
        {
            actions.Add(Descriptor("confirm_timeline_overlay"));
        }

        if (CanChooseCapstoneOption(screenContext))
        {
            actions.Add(Descriptor("choose_capstone_option", requiresIndex: true));
        }

        if (CanPlayCrystalSphere(screenContext))
        {
            actions.Add(Descriptor("crystal_set_tool", requiresTool: true));
            actions.Add(Descriptor("crystal_clear_cell", requiresCoordinates: true));
        }

        if (CanChooseBundle(screenContext))
        {
            actions.Add(Descriptor("choose_bundle", requiresIndex: true));
        }

        if (CanConfirmBundle(screenContext))
        {
            actions.Add(Descriptor("confirm_bundle"));
        }

        if (CanCloseCardsView(screenContext))
        {
            actions.Add(Descriptor("close_cards_view"));
        }

        if (CanCancelPreview(screenContext))
        {
            actions.Add(Descriptor("cancel_preview"));
        }

        if (CanOpenSingleplayerMenu(screenContext))
        {
            actions.Add(Descriptor("open_singleplayer_menu"));
        }

        if (CanChooseSingleplayerMode(screenContext))
        {
            actions.Add(Descriptor("choose_singleplayer_mode", requiresIndex: true));
        }

        if (screen == "MAIN_MENU" && CanOpenCharacterSelect(screenContext))
        {
            actions.Add(Descriptor("open_character_select"));
        }

        if (CanCloseMainMenuSubmenu(screenContext))
        {
            actions.Add(Descriptor("close_main_menu_submenu"));
        }

        if (CanSelectCharacter(screenContext))
        {
            actions.Add(Descriptor("select_character", requiresIndex: true));
        }

        if (CanEmbark(screenContext))
        {
            actions.Add(Descriptor("embark"));
        }

        if (CanUnready(screenContext))
        {
            actions.Add(Descriptor("unready"));
        }

        if (CanIncreaseAscension(screenContext))
        {
            actions.Add(Descriptor("increase_ascension"));
        }

        if (CanDecreaseAscension(screenContext))
        {
            actions.Add(Descriptor("decrease_ascension"));
        }

        if (CanSwitchProfile(screenContext))
        {
            actions.Add(Descriptor("switch_profile", requiresIndex: true));
        }

        var gameOver = BuildGameOverPayload(screenContext, runState);
        if (gameOver != null)
        {
            if (gameOver["waiting_for_other_players"] is true)
            {
                actions.Add(Descriptor("dismiss_game_over_wait"));
            }
            if (CanReturnToMainMenu(screenContext))
            {
                actions.Add(Descriptor("return_to_main_menu"));
            }
            if ((gameOver["can_continue"] is true || GetGameOverContinueButton(screenContext) != null) &&
                !CanReturnToMainMenu(screenContext))
            {
                actions.Add(Descriptor("continue_game_over"));
            }
        }

        if (CanSaveAndQuit(screenContext, runState))
        {
            actions.Add(Descriptor("save_and_quit"));
        }

        if (CanQuickSl(screenContext, runState))
        {
            actions.Add(Descriptor("quick_sl"));
        }

        switch (screen)
        {
            case "MAIN_MENU":
                if (screenContext is NMainMenu mainMenu)
                {
                    var continueButton = mainMenu.GetNodeOrNull<NMainMenuTextButton>("MainMenuTextButtons/ContinueButton");
                    if (continueButton != null && GodotObject.IsInstanceValid(continueButton) && continueButton.IsVisibleInTree() && continueButton.IsEnabled)
                    {
                        actions.Add(Descriptor("continue_run"));
                    }
                    var abandonButton = mainMenu.GetNodeOrNull<NMainMenuTextButton>("MainMenuTextButtons/AbandonRunButton");
                    if (abandonButton != null && GodotObject.IsInstanceValid(abandonButton) && abandonButton.IsVisibleInTree() && abandonButton.IsEnabled)
                    {
                        actions.Add(Descriptor("abandon_run"));
                    }
                }
                break;
            case "SHOP":
                if (shop != null)
                {
                    if (shop["can_open"] is true)
                    {
                        actions.Add(Descriptor("open_shop_inventory"));
                    }
                    if (shop["is_open"] is true)
                    {
                        actions.Add(Descriptor("close_shop_inventory"));
                        if (HasItems(shop, "cards"))
                        {
                            actions.Add(Descriptor("buy_card", requiresIndex: true));
                        }
                        if (HasItems(shop, "relics"))
                        {
                            actions.Add(Descriptor("buy_relic", requiresIndex: true));
                        }
                        if (HasItems(shop, "potions"))
                        {
                            actions.Add(Descriptor("buy_potion", requiresIndex: true));
                        }
                        if (shop["is_blitz"] is true && HasItems(shop, "blitz_entries"))
                        {
                            actions.Add(Descriptor("buy_blitz_entry", requiresIndex: true));
                        }
                        if (shop["card_removal"] is Dictionary<string, object?> removal &&
                            removal["available"] is true && removal["enough_gold"] is true)
                        {
                            actions.Add(Descriptor("remove_card_at_shop"));
                        }
                    }
                }
                break;
            case "COMBAT":
                if (combatState != null && inCombat)
                {
                    if (IsHandSelectionActive())
                    {
                        if (HasSelectableHandSelectionCards())
                        {
                            actions.Add(Descriptor("select_hand_card", requiresIndex: true));
                        }
                        if (CanConfirmHandSelection())
                        {
                            actions.Add(Descriptor("confirm_selection"));
                        }
                        break;
                    }
                    var me = GetLocalPlayer(combatState);
                    var usable = ComputeCombatActionsUsable(screenContext, combatState, me, out _);
                    if (me?.PlayerCombatState != null)
                    {
                        if (me.PlayerCombatState.Hand.Cards.Any(CanPlayCard))
                        {
                            actions.Add(Descriptor("play_card", requiresIndex: true, requiresTarget: true));
                        }
                        if (me.PotionSlots.Any(slot => slot != null))
                        {
                            actions.Add(Descriptor("use_potion", requiresIndex: true, requiresTarget: true));
                            actions.Add(Descriptor("discard_potion", requiresIndex: true));
                        }
                    }
                    if (CanUndoEndTurn(screenContext, combatState))
                    {
                        actions.Add(Descriptor("undo_end_turn"));
                    }
                    if (usable)
                    {
                        actions.Add(Descriptor("end_turn"));
                    }
                }
                break;
            case "MAP":
                var mapPayload = BuildMap(runState, true);
                if (mapPayload != null && HasItems(mapPayload, "available_nodes"))
                {
                    actions.Add(Descriptor("choose_map_node", requiresIndex: true));
                }
                break;
            case "REST":
                if (rest != null && HasItems(rest, "options"))
                {
                    actions.Add(Descriptor("choose_rest_option", requiresIndex: true, requiresTarget: true));
                }
                break;
            case "EVENT":
                if (eventPayload != null && HasItems(eventPayload, "options"))
                {
                    actions.Add(Descriptor("choose_event_option", requiresIndex: true));
                }
                break;
            case "REWARD":
                if (reward != null)
                {
                    if (reward["pending_card_choice"] is true)
                    {
                        if (HasItems(reward, "card_options"))
                        {
                            actions.Add(Descriptor("choose_reward_card", requiresIndex: true));
                        }
                        if (CanChooseRewardAlternative(screenContext))
                        {
                            actions.Add(Descriptor("choose_reward_alternative", requiresIndex: true));
                        }
                        actions.Add(Descriptor("skip_reward_cards"));
                    }
                    else
                    {
                        if (HasItems(reward, "rewards"))
                        {
                            actions.Add(Descriptor("claim_reward", requiresIndex: true));
                        }
                        actions.Add(Descriptor("resolve_rewards"));
                        actions.Add(Descriptor("skip_rewards"));
                        actions.Add(Descriptor("collect_rewards_and_proceed"));
                    }
                }
                break;
            case "CARD_SELECTION":
                if (selection != null && HasItems(selection, "cards"))
                {
                    actions.Add(Descriptor("select_deck_card", requiresIndex: true));
                    if (selection["can_confirm"] is true)
                    {
                        actions.Add(Descriptor("confirm_selection"));
                    }
                    if (selection["can_skip"] is true)
                    {
                        actions.Add(Descriptor("skip_selection"));
                    }
                    if (selection["can_cancel"] is true)
                    {
                        actions.Add(Descriptor("cancel_selection"));
                    }
                }
                break;
            case "RELIC_SELECTION":
                if (relicSelection != null && HasItems(relicSelection, "relics"))
                {
                    actions.Add(Descriptor("choose_relic_option", requiresIndex: true));
                }
                break;
            case "CHEST":
                if (chest != null)
                {
                    if (chest["is_opened"] is false)
                    {
                        actions.Add(Descriptor("open_chest"));
                    }
                    if (HasItems(chest, "relic_options") && chest["has_relic_been_claimed"] is false)
                    {
                        actions.Add(Descriptor("choose_treasure_relic", requiresIndex: true));
                    }
                }
                break;
        }

        if ((screen is "EVENT" or "REST" or "SHOP" or "CHEST" or "REWARD") &&
            screenContext is Node node &&
            FindDescendants<NProceedButton>(node).Any(IsProceedButtonUsable))
        {
            actions.Add(Descriptor("proceed"));
        }

        return actions.ToArray();
    }

    private static Dictionary<string, object?> Descriptor(
        string name,
        bool requiresTarget = false,
        bool requiresIndex = false,
        bool requiresCoordinates = false,
        bool requiresTool = false)
    {
        return new Dictionary<string, object?>(StringComparer.Ordinal)
        {
            ["name"] = name,
            ["requires_target"] = requiresTarget,
            ["requires_index"] = requiresIndex,
            ["requires_coordinates"] = requiresCoordinates,
            ["requires_tool"] = requiresTool
        };
    }

    private static bool HasItems(Dictionary<string, object?> payload, string key)
    {
        if (!payload.TryGetValue(key, out var value) || value == null)
        {
            return false;
        }
        return value is Array array && array.Length > 0;
    }

    public static NProceedButton? FindUsableProceedButton(IScreenContext? screenContext)
    {
        if (screenContext is not Node node)
        {
            return null;
        }
        return FindDescendants<NProceedButton>(node).FirstOrDefault(IsProceedButtonUsable);
    }

    public static bool IsProceedButtonUsable(NProceedButton? button)
    {
        return button != null && GodotObject.IsInstanceValid(button) && button.IsVisibleInTree() && button.IsEnabled;
    }

    public static Dictionary<string, object?>[] BuildActionDescriptorList()
    {
        var screenContext = ActiveScreenContext.Instance.GetCurrentScreen();
        var screen = ResolveScreen(screenContext);
        var runState = RunManager.Instance.DebugOnlyGetState();
        var combatState = CombatManager.Instance.DebugOnlyGetState();
        var inCombat = CombatManager.Instance.IsInProgress;
        var shop = BuildShopPayload(screenContext);
        var rest = BuildRestPayload(screenContext, runState);
        var eventPayload = BuildEventPayload(screenContext);
        var reward = BuildRewardPayload(screenContext);
        var selection = BuildSelectionPayload(screenContext);
        var relicSelection = BuildRelicSelectionPayload(screenContext);
        var chest = BuildChestPayload(screenContext);
        return BuildActionDescriptors(screenContext, screen, runState, combatState, inCombat, shop, rest, eventPayload, reward, selection, relicSelection, chest);
    }
}