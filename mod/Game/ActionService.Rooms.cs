using Godot;
using MegaCrit.Sts2.Core.CardSelection;
using MegaCrit.Sts2.Core.Entities.Players;
using MegaCrit.Sts2.Core.Nodes;
using MegaCrit.Sts2.Core.Nodes.Cards.Holders;
using MegaCrit.Sts2.Core.Nodes.GodotExtensions;
using MegaCrit.Sts2.Core.Nodes.CommonUi;
using MegaCrit.Sts2.Core.Nodes.Relics;
using MegaCrit.Sts2.Core.Nodes.Rewards;
using MegaCrit.Sts2.Core.Nodes.Rooms;
using MegaCrit.Sts2.Core.Nodes.Screens;
using MegaCrit.Sts2.Core.Nodes.Screens.CardSelection;
using MegaCrit.Sts2.Core.Nodes.Screens.Map;
using MegaCrit.Sts2.Core.Nodes.Screens.ScreenContext;
using MegaCrit.Sts2.Core.Runs;
using Sts2Remote.Core;

namespace Sts2Remote.Game;

internal static partial class ActionService
{
    private static async Task<ActionOutcome> ExecuteChooseEventOptionAsync(ActionRequest request)
    {
        var currentScreen = ActiveScreenContext.Instance.GetCurrentScreen();
        var screen = GameStateReader.ResolveScreen(currentScreen);
        if (currentScreen is not NEventRoom)
        {
            throw new ApiException(409, "invalid_action", "Action is not available in the current state.", new { action = "choose_event_option", screen });
        }
        RequireIndex(request, "choose_event_option");
        var eventModel = RunManager.Instance.EventSynchronizer.GetLocalEvent();
        if (eventModel == null)
        {
            throw new ApiException(503, "state_unavailable", "Event state is unavailable.", new { action = "choose_event_option", screen }, retryable: true);
        }

        var index = request.OptionIndex!.Value;
        if (eventModel.IsFinished)
        {
            if (index != 0)
            {
                throw new ApiException(409, "invalid_target", "Event is finished. Only option_index 0 (proceed) is valid.", new
                {
                    action = "choose_event_option",
                    option_index = index,
                    is_finished = true
                });
            }
            if (NMapScreen.Instance == null)
            {
                throw new ApiException(503, "state_unavailable", "Map screen is not ready yet.", new { action = "choose_event_option", screen }, retryable: true);
            }
            var proceedTask = NEventRoom.Proceed();
            var stableEvent = await WaitForConditionAsync(
                () => ActiveScreenContext.Instance.GetCurrentScreen() is not NEventRoom,
                TimeSpan.FromSeconds(8));
            if (!proceedTask.IsCompleted)
            {
                ObserveBackgroundTask(proceedTask, "choose_event_option.proceed");
            }
            return stableEvent ? ActionOutcome.Completed() : ActionOutcome.Pending();
        }

        var options = eventModel.CurrentOptions;
        if (index < 0 || index >= options.Count)
        {
            throw new ApiException(409, "invalid_target", "option_index is out of range.", new
            {
                action = "choose_event_option",
                option_index = index,
                option_count = options.Count
            });
        }
        if (options[index].IsLocked)
        {
            throw new ApiException(409, "invalid_target", "The selected event option is locked.", new
            {
                action = "choose_event_option",
                option_index = index
            });
        }

        var previousEventId = eventModel.Id?.Entry;
        var previousCount = options.Count;
        RunManager.Instance.EventSynchronizer.ChooseLocalOption(index);
        var stable = await WaitForConditionAsync(
            () =>
            {
                if (ActiveScreenContext.Instance.GetCurrentScreen() is not NEventRoom)
                {
                    return true;
                }
                var now = RunManager.Instance.EventSynchronizer.GetLocalEvent();
                return now == null || now.Id?.Entry != previousEventId || now.IsFinished || now.CurrentOptions.Count != previousCount;
            },
            TimeSpan.FromSeconds(8));
        return stable ? ActionOutcome.Completed() : ActionOutcome.Pending();
    }

    private static async Task<ActionOutcome> ExecuteChooseRestOptionAsync(ActionRequest request)
    {
        var currentScreen = ActiveScreenContext.Instance.GetCurrentScreen();
        var screen = GameStateReader.ResolveScreen(currentScreen);
        if (currentScreen is not NRestSiteRoom)
        {
            throw new ApiException(409, "invalid_action", "Action is not available in the current state.", new { action = "choose_rest_option", screen });
        }
        RequireIndex(request, "choose_rest_option");
        var options = RunManager.Instance.RestSiteSynchronizer.GetLocalOptions();
        var index = request.OptionIndex!.Value;
        if (options == null || index < 0 || index >= options.Count)
        {
            throw new ApiException(409, "invalid_target", "option_index is out of range.", new
            {
                action = "choose_rest_option",
                option_index = index,
                option_count = options?.Count ?? 0
            });
        }
        var option = options[index];
        if (!option.IsEnabled)
        {
            throw new ApiException(409, "invalid_target", "The selected rest option is disabled.", new
            {
                action = "choose_rest_option",
                option_index = index
            });
        }

        var room = (NRestSiteRoom)currentScreen;
        var button = room.GetButtonForOption(option);
        if (button == null || !GodotObject.IsInstanceValid(button))
        {
            throw new ApiException(409, "invalid_action", "Rest option button is not available in the current state.", new
            {
                action = "choose_rest_option",
                option_index = index,
                option_id = option.OptionId
            });
        }

        // 走游戏自己的按钮释放流程（NRestSiteButton.SelectOption），不要直接调用
        // RestSiteSynchronizer.ChooseLocalOption：后者只推进逻辑状态，不会触发
        // NRestSiteRoom.AfterSelectingOption，隐藏选项/播放休息特效/启用继续按钮都不会发生。
        button.ForceClick();
        var stable = await WaitForConditionAsync(
            () =>
            {
                if (!ReferenceEquals(ActiveScreenContext.Instance.GetCurrentScreen(), currentScreen))
                {
                    return true;
                }
                var nowOptions = RunManager.Instance.RestSiteSynchronizer.GetLocalOptions();
                if (nowOptions == null || !nowOptions.Any(item => Equals(item, option)))
                {
                    return true;
                }
                return GameStateReader.IsProceedButtonUsable(room.ProceedButton);
            },
            TimeSpan.FromSeconds(10));
        return stable ? ActionOutcome.Completed() : ActionOutcome.Pending();
    }

    private static async Task<ActionOutcome> ExecuteOpenChestAsync()
    {
        var currentScreen = ActiveScreenContext.Instance.GetCurrentScreen();
        var screen = GameStateReader.ResolveScreen(currentScreen);
        if (currentScreen is not NTreasureRoom treasureRoom)
        {
            throw new ApiException(409, "invalid_action", "Action is not available in the current state.", new { action = "open_chest", screen });
        }
        var chestButton = treasureRoom.GetNodeOrNull<NButton>("%Chest");
        if (chestButton == null || !GodotObject.IsInstanceValid(chestButton) || !chestButton.IsEnabled)
        {
            throw new ApiException(409, "invalid_action", "Action is not available in the current state.", new { action = "open_chest", screen });
        }
        chestButton.ForceClick();
        var stable = await WaitForConditionAsync(
            () =>
            {
                var payload = GameStateReader.BuildChestPayloadPublic(ActiveScreenContext.Instance.GetCurrentScreen());
                return payload != null && payload["is_opened"] is true;
            },
            TimeSpan.FromSeconds(8));
        return stable ? ActionOutcome.Completed() : ActionOutcome.Pending();
    }

    private static async Task<ActionOutcome> ExecuteChooseTreasureRelicAsync(ActionRequest request)
    {
        var currentScreen = ActiveScreenContext.Instance.GetCurrentScreen();
        var screen = GameStateReader.ResolveScreen(currentScreen);
        if (currentScreen is not NTreasureRoom)
        {
            throw new ApiException(409, "invalid_action", "Action is not available in the current state.", new { action = "choose_treasure_relic", screen });
        }
        RequireIndex(request, "choose_treasure_relic");
        var relics = RunManager.Instance.TreasureRoomRelicSynchronizer.CurrentRelics;
        var index = request.OptionIndex!.Value;
        if (relics == null || index < 0 || index >= relics.Count)
        {
            throw new ApiException(409, "invalid_target", "option_index is out of range.", new
            {
                action = "choose_treasure_relic",
                option_index = index,
                relic_count = relics?.Count ?? 0
            });
        }
        RunManager.Instance.TreasureRoomRelicSynchronizer.PickRelicLocally(index);
        var stable = await WaitForConditionAsync(
            () =>
            {
                var payload = GameStateReader.BuildChestPayloadPublic(ActiveScreenContext.Instance.GetCurrentScreen());
                return payload != null && payload["has_relic_been_claimed"] is true;
            },
            TimeSpan.FromSeconds(8));
        return stable ? ActionOutcome.Completed() : ActionOutcome.Pending();
    }

    private static async Task<ActionOutcome> ExecuteChooseRelicOptionAsync(ActionRequest request)
    {
        var currentScreen = ActiveScreenContext.Instance.GetCurrentScreen();
        var screen = GameStateReader.ResolveScreen(currentScreen);
        if (currentScreen is not NChooseARelicSelection relicScreen)
        {
            throw new ApiException(409, "invalid_action", "Action is not available in the current state.", new { action = "choose_relic_option", screen });
        }
        RequireIndex(request, "choose_relic_option");
        var relicRow = relicScreen.GetNodeOrNull<Control>("RelicRow");
        var holders = relicRow?.GetChildren().OfType<NRelicBasicHolder>()
            .Where(holder => GodotObject.IsInstanceValid(holder) && holder.IsVisibleInTree())
            .ToArray() ?? Array.Empty<NRelicBasicHolder>();
        var index = request.OptionIndex!.Value;
        if (index < 0 || index >= holders.Length)
        {
            throw new ApiException(409, "invalid_target", "option_index is out of range.", new
            {
                action = "choose_relic_option",
                option_index = index,
                option_count = holders.Length
            });
        }
        holders[index].ForceClick();
        var stable = await WaitForConditionAsync(
            () => ActiveScreenContext.Instance.GetCurrentScreen() is not NChooseARelicSelection,
            TimeSpan.FromSeconds(8));
        return stable ? ActionOutcome.Completed() : ActionOutcome.Pending();
    }

    private static async Task<ActionOutcome> ExecuteClaimRewardAsync(ActionRequest request)
    {
        var currentScreen = ActiveScreenContext.Instance.GetCurrentScreen();
        var screen = GameStateReader.ResolveScreen(currentScreen);
        if (currentScreen is not NRewardsScreen rewardsScreen)
        {
            throw new ApiException(409, "invalid_action", "Action is not available in the current state.", new { action = "claim_reward", screen });
        }
        RequireIndex(request, "claim_reward");
        var buttons = GameStateReader.GetRewardButtonsPublic(rewardsScreen);
        var index = request.OptionIndex!.Value;
        if (index < 0 || index >= buttons.Count)
        {
            throw new ApiException(409, "invalid_target", "option_index is out of range.", new
            {
                action = "claim_reward",
                option_index = index,
                option_count = buttons.Count
            });
        }
        var button = buttons[index];
        if (!button.IsEnabled || !GameStateReader.IsRewardButtonClaimablePublic(button))
        {
            throw new ApiException(409, "invalid_target", "The selected reward cannot be claimed.", new
            {
                action = "claim_reward",
                option_index = index
            });
        }
        button.ForceClick();
        var stable = await WaitForConditionAsync(
            () =>
            {
                var nowScreen = ActiveScreenContext.Instance.GetCurrentScreen();
                if (!ReferenceEquals(nowScreen, rewardsScreen))
                {
                    return true;
                }
                var nowButtons = GameStateReader.GetRewardButtonsPublic(rewardsScreen);
                // 领取后按钮会从界面移除，后面的按钮索引整体前移；不能用原 index 去检查新列表中
                // 同位置的按钮，否则会把下一项可领奖励当成“仍在等待”而空等到 6 秒超时。
                return !nowButtons.Any(item => ReferenceEquals(item, button)) || !button.IsEnabled;
            },
            TimeSpan.FromSeconds(6));
        return stable ? ActionOutcome.Completed() : ActionOutcome.Pending();
    }

    private static async Task<ActionOutcome> ExecuteChooseRewardCardAsync(ActionRequest request)
    {
        var currentScreen = ActiveScreenContext.Instance.GetCurrentScreen();
        var screen = GameStateReader.ResolveScreen(currentScreen);
        if (currentScreen is not NCardRewardSelectionScreen cardScreen)
        {
            throw new ApiException(409, "invalid_action", "Action is not available in the current state.", new { action = "choose_reward_card", screen });
        }
        RequireIndex(request, "choose_reward_card");
        var holders = GameStateReader.GetCardRewardHoldersPublic(cardScreen);
        var index = request.OptionIndex!.Value;
        if (index < 0 || index >= holders.Count)
        {
            throw new ApiException(409, "invalid_target", "option_index is out of range.", new
            {
                action = "choose_reward_card",
                option_index = index,
                option_count = holders.Count
            });
        }
        holders[index].EmitSignal(NCardHolder.SignalName.Pressed, holders[index]);
        var stable = await WaitForConditionAsync(
            () => !ReferenceEquals(ActiveScreenContext.Instance.GetCurrentScreen(), cardScreen) ||
                  !GodotObject.IsInstanceValid(cardScreen),
            TimeSpan.FromSeconds(6));
        return stable ? ActionOutcome.Completed() : ActionOutcome.Pending();
    }

    private static async Task<ActionOutcome> ExecuteSkipRewardCardsAsync()
    {
        var currentScreen = ActiveScreenContext.Instance.GetCurrentScreen();
        var screen = GameStateReader.ResolveScreen(currentScreen);
        if (currentScreen is not NCardRewardSelectionScreen cardScreen)
        {
            throw new ApiException(409, "invalid_action", "Action is not available in the current state.", new { action = "skip_reward_cards", screen });
        }
        var skipButton = GameStateReader.FindCardRewardSkipButton(cardScreen);
        if (skipButton == null)
        {
            throw new ApiException(409, "invalid_action", "Action is not available in the current state.", new { action = "skip_reward_cards", screen });
        }
        skipButton.ForceClick();
        var stable = await WaitForConditionAsync(
            () => !ReferenceEquals(ActiveScreenContext.Instance.GetCurrentScreen(), cardScreen) ||
                  !GodotObject.IsInstanceValid(cardScreen),
            TimeSpan.FromSeconds(6));
        return stable ? ActionOutcome.Completed() : ActionOutcome.Pending();
    }

    private static async Task<ActionOutcome> ExecuteSkipRewardsAsync()
    {
        var currentScreen = ActiveScreenContext.Instance.GetCurrentScreen();
        var screen = GameStateReader.ResolveScreen(currentScreen);
        var proceed = GameStateReader.FindUsableProceedButton(currentScreen);
        if (proceed == null)
        {
            throw new ApiException(409, "invalid_action", "Action is not available in the current state.", new { action = "skip_rewards", screen });
        }
        if (!proceed.IsSkip)
        {
            throw new ApiException(409, "invalid_action", "Rewards still have claimable items; claim or resolve them first.", new { action = "skip_rewards", screen });
        }
        proceed.ForceClick();
        var stable = await WaitForConditionAsync(
            () => !ReferenceEquals(ActiveScreenContext.Instance.GetCurrentScreen(), currentScreen),
            TimeSpan.FromSeconds(6));
        return stable ? ActionOutcome.Completed() : ActionOutcome.Pending();
    }

    private static async Task<ActionOutcome> ExecuteCollectRewardsAndProceedAsync()
    {
        var currentScreen = ActiveScreenContext.Instance.GetCurrentScreen();
        var screen = GameStateReader.ResolveScreen(currentScreen);
        if (currentScreen is not NRewardsScreen rewardsScreen)
        {
            throw new ApiException(409, "invalid_action", "Action is not available in the current state.", new { action = "collect_rewards_and_proceed", screen });
        }

        var clicked = 0;
        var deadline = DateTime.UtcNow + TimeSpan.FromSeconds(8);
        while (DateTime.UtcNow < deadline)
        {
            currentScreen = ActiveScreenContext.Instance.GetCurrentScreen();
            if (!ReferenceEquals(currentScreen, rewardsScreen))
            {
                return clicked > 0 ? ActionOutcome.Pending("Claimed rewards and opened follow-up screen.") : ActionOutcome.Pending();
            }
            var button = GameStateReader.GetRewardButtonsPublic(rewardsScreen)
                .FirstOrDefault(item => item.IsEnabled && GameStateReader.IsRewardButtonClaimablePublic(item));
            if (button == null)
            {
                break;
            }
            button.ForceClick();
            clicked++;
            await GameThread.WaitForFrameAsync();
            await GameThread.WaitForFrameAsync();
        }

        currentScreen = ActiveScreenContext.Instance.GetCurrentScreen();
        if (ReferenceEquals(currentScreen, rewardsScreen))
        {
            var proceed = GameStateReader.FindUsableProceedButton(rewardsScreen);
            if (proceed != null && proceed.IsEnabled)
            {
                proceed.ForceClick();
                var stable = await WaitForConditionAsync(
                    () => !ReferenceEquals(ActiveScreenContext.Instance.GetCurrentScreen(), rewardsScreen),
                    TimeSpan.FromSeconds(6));
                return stable ? ActionOutcome.Completed() : ActionOutcome.Pending();
            }
        }
        return ActionOutcome.Pending();
    }

    private static async Task<ActionOutcome> ExecuteResolveRewardsAsync(ActionRequest request)
    {
        if (request.OptionIndex != null)
        {
            return await ExecuteClaimRewardAsync(request);
        }

        var currentScreen = ActiveScreenContext.Instance.GetCurrentScreen();
        var screen = GameStateReader.ResolveScreen(currentScreen);
        if (currentScreen is not NRewardsScreen rewardsScreen)
        {
            throw new ApiException(409, "invalid_action", "Action is not available in the current state.", new { action = "resolve_rewards", screen });
        }

        var claimed = 0;
        var deadline = DateTime.UtcNow + TimeSpan.FromSeconds(8);
        while (DateTime.UtcNow < deadline)
        {
            var now = ActiveScreenContext.Instance.GetCurrentScreen();
            if (!ReferenceEquals(now, rewardsScreen))
            {
                return ActionOutcome.Pending("Rewards resolved; a follow-up screen is open.");
            }
            var button = GameStateReader.GetRewardButtonsPublic(rewardsScreen)
                .FirstOrDefault(item => item.IsEnabled && GameStateReader.IsRewardButtonClaimablePublic(item));
            if (button == null)
            {
                break;
            }
            button.ForceClick();
            claimed++;
            await GameThread.WaitForFrameAsync();
            await GameThread.WaitForFrameAsync();
        }
        return claimed > 0 ? ActionOutcome.Completed() : ActionOutcome.Completed("No claimable rewards left.");
    }

    private static async Task<ActionOutcome> ExecuteSelectDeckCardAsync(ActionRequest request)
    {
        var currentScreen = ActiveScreenContext.Instance.GetCurrentScreen();
        var screen = GameStateReader.ResolveScreen(currentScreen);
        if (currentScreen is not NCardGridSelectionScreen && currentScreen is not NChooseACardSelectionScreen)
        {
            throw new ApiException(409, "invalid_action", "Action is not available in the current state.", new { action = "select_deck_card", screen });
        }
        RequireIndex(request, "select_deck_card");
        var cards = GameStateReader.GetSelectionCards(currentScreen);
        var index = request.OptionIndex!.Value;
        if (index < 0 || index >= cards.Length)
        {
            throw new ApiException(409, "invalid_target", "option_index is out of range.", new
            {
                action = "select_deck_card",
                option_index = index,
                option_count = cards.Length
            });
        }

        var card = cards[index];
        var holder = GameStateReader.FindSelectionHolder(currentScreen, card);
        if (holder == null)
        {
            throw new ApiException(409, "invalid_target", "The selected card is not clickable on the current screen.", new
            {
                action = "select_deck_card",
                option_index = index
            });
        }

        var previousSelected = GameStateReader.GetSelectedSelectionCount(currentScreen);
        holder.EmitSignal(NCardHolder.SignalName.Pressed, holder);
        var deadline = DateTime.UtcNow + TimeSpan.FromSeconds(8);
        var selectionChanged = false;
        while (DateTime.UtcNow < deadline)
        {
            await GameThread.WaitForFrameAsync();
            var nowScreen = ActiveScreenContext.Instance.GetCurrentScreen();
            if (!ReferenceEquals(nowScreen, currentScreen))
            {
                return ActionOutcome.Completed();
            }
            var selected = GameStateReader.GetSelectedSelectionCount(currentScreen);
            if (selected != previousSelected)
            {
                selectionChanged = true;
            }
            if (currentScreen is NCardGridSelectionScreen gridScreen)
            {
                var maxSelect = GameStateReader.GetSelectionMaxSelect(currentScreen);
                if (maxSelect > 0 && selected >= maxSelect)
                {
                    var closed = await ConfirmDeckSelectionFlowAsync(gridScreen, deadline);
                    if (closed)
                    {
                        return ActionOutcome.Completed();
                    }
                }
            }
            if (selectionChanged && !GameStateReader.HasSelectionPreviewOpen(currentScreen))
            {
                break;
            }
        }
        return selectionChanged ? ActionOutcome.Completed() : ActionOutcome.Pending();
    }

    private static async Task<ActionOutcome> ExecuteSelectHandCardAsync(ActionRequest request)
    {
        RequireIndex(request, "select_hand_card");
        var screen = GameStateReader.ResolveCurrentScreen();
        var hand = GameStateReader.GetActiveCombatHand();
        if (hand == null || !GameStateReader.IsHandSelectionActive())
        {
            throw new ApiException(409, "invalid_action", "Action is not available in the current state.", new { action = "select_hand_card", screen });
        }

        var index = request.OptionIndex!.Value;
        var card = GameStateReader.GetLocalHandCardByIndex(index);
        if (card == null)
        {
            throw new ApiException(409, "invalid_target", "option_index is out of range.", new
            {
                action = "select_hand_card",
                option_index = index
            });
        }

        var selectedBefore = GameStateReader.GetHandSelectionSelectedCards();
        var wasSelected = selectedBefore.Any(selected => ReferenceEquals(selected, card));
        NCardHolder? holder = null;
        try
        {
            holder = hand.GetCardHolder(card);
        }
        catch
        {
            holder = null;
        }
        var holderVisible = holder != null &&
            GodotObject.IsInstanceValid(holder) &&
            holder.IsVisibleInTree();
        if (!wasSelected && !holderVisible)
        {
            throw new ApiException(409, "invalid_target", "The selected card is not selectable during the current selection.", new
            {
                action = "select_hand_card",
                option_index = index
            });
        }
        if (holder == null || !GodotObject.IsInstanceValid(holder))
        {
            throw new ApiException(409, "invalid_target", "The selected card is not clickable in the hand selection.", new
            {
                action = "select_hand_card",
                option_index = index
            });
        }

        holder.EmitSignal(NCardHolder.SignalName.Pressed, holder);
        var changed = await WaitForConditionAsync(() =>
        {
            if (!GameStateReader.IsHandSelectionActive())
            {
                return true;
            }
            var now = GameStateReader.GetHandSelectionSelectedCards();
            if (now.Count != selectedBefore.Count)
            {
                return true;
            }
            for (var i = 0; i < now.Count; i++)
            {
                if (!ReferenceEquals(now[i], selectedBefore[i]))
                {
                    return true;
                }
            }
            return false;
        }, TimeSpan.FromSeconds(5));
        return changed
            ? ActionOutcome.Completed()
            : ActionOutcome.Pending("Hand selection state did not change.");
    }

    private static async Task<ActionOutcome> ExecuteConfirmSelectionAsync()
    {
        if (GameStateReader.IsHandSelectionActive())
        {
            var hand = GameStateReader.GetActiveCombatHand();
            var confirm = GameStateReader.GetHandSelectionConfirmButton(hand);
            if (hand == null ||
                confirm == null ||
                !GodotObject.IsInstanceValid(confirm) ||
                !confirm.IsVisibleInTree() ||
                !confirm.IsEnabled)
            {
                throw new ApiException(409, "invalid_action", "Action is not available in the current state.", new
                {
                    action = "confirm_selection",
                    screen = GameStateReader.ResolveCurrentScreen()
                });
            }
            confirm.ForceClick();
            var stable = await WaitForConditionAsync(
                () => !GodotObject.IsInstanceValid(hand) || !GameStateReader.IsHandSelectionActive(),
                TimeSpan.FromSeconds(8));
            return stable ? ActionOutcome.Completed("Hand selection confirmed.") : ActionOutcome.Pending();
        }

        var currentScreen = ActiveScreenContext.Instance.GetCurrentScreen();
        var screen = GameStateReader.ResolveScreen(currentScreen);
        if (currentScreen is not NCardGridSelectionScreen gridScreen || !GameStateReader.CanConfirmSelection(currentScreen))
        {
            throw new ApiException(409, "invalid_action", "Action is not available in the current state.", new { action = "confirm_selection", screen });
        }
        var stableSelection = await ConfirmDeckSelectionFlowAsync(gridScreen, DateTime.UtcNow + TimeSpan.FromSeconds(8));
        return stableSelection ? ActionOutcome.Completed() : ActionOutcome.Pending();
    }

    private static async Task<bool> ConfirmDeckSelectionFlowAsync(NCardGridSelectionScreen screen, DateTime deadline)
    {
        var confirmClicks = 0;
        var cooldown = 0;
        while (DateTime.UtcNow < deadline)
        {
            await GameThread.WaitForFrameAsync();
            if (!GodotObject.IsInstanceValid(screen) || ActiveScreenContext.Instance.GetCurrentScreen() is not NCardGridSelectionScreen)
            {
                return true;
            }
            if (cooldown > 0)
            {
                cooldown--;
            }
            var previewContainer = GameStateReader.GetSelectionPreviewContainer(screen);
            var previewConfirm = GameStateReader.GetSelectionPreviewConfirmButton(screen);
            if (previewContainer?.Visible == true && previewConfirm != null && GodotObject.IsInstanceValid(previewConfirm) && previewConfirm.IsEnabled)
            {
                previewConfirm.ForceClick();
                var closed = await WaitForConditionAsync(
                    () => !GodotObject.IsInstanceValid(screen) || ActiveScreenContext.Instance.GetCurrentScreen() is not NCardGridSelectionScreen,
                    TimeSpan.FromSeconds(5));
                return closed;
            }
            var confirm = GameStateReader.GetSelectionConfirmButton(screen);
            if (confirm != null && GodotObject.IsInstanceValid(confirm) && confirm.IsVisibleInTree() && confirm.IsEnabled && confirmClicks < 2 && cooldown == 0)
            {
                confirmClicks++;
                cooldown = 5;
                confirm.ForceClick();
                continue;
            }
            // If the screen is still showing the card grid with a full selection, some subclasses
            // only open the preview from their confirm button; click it if present.
            if (confirmClicks == 0 && cooldown == 0)
            {
                var fallbackConfirm = GameStateReader.GetSelectionConfirmButton(screen);
                if (fallbackConfirm == null)
                {
                    // Try any enabled confirm-like button in the screen as a last resort.
                    var anyConfirm = FindDescendantByTypeName<NButton>((Node)screen, "Confirm");
                    if (anyConfirm != null && anyConfirm.IsEnabled && anyConfirm.IsVisibleInTree())
                    {
                        confirmClicks++;
                        cooldown = 5;
                        anyConfirm.ForceClick();
                        continue;
                    }
                }
            }
        }
        return false;
    }

    private static async Task<ActionOutcome> ExecuteSkipSelectionAsync()
    {
        var currentScreen = ActiveScreenContext.Instance.GetCurrentScreen();
        var screen = GameStateReader.ResolveScreen(currentScreen);
        NButton? button = currentScreen switch
        {
            NChooseARelicSelection relicScreen => relicScreen.GetNodeOrNull<NButton>("SkipButton"),
            NChooseACardSelectionScreen chooseScreen => chooseScreen.GetNodeOrNull<NButton>("SkipButton"),
            _ => null
        };
        if (button == null || !GodotObject.IsInstanceValid(button) || !button.IsEnabled)
        {
            throw new ApiException(409, "invalid_action", "Action is not available in the current state.", new { action = "skip_selection", screen });
        }
        var before = currentScreen;
        button.ForceClick();
        var stable = await WaitForConditionAsync(
            () => !ReferenceEquals(ActiveScreenContext.Instance.GetCurrentScreen(), before),
            TimeSpan.FromSeconds(8));
        return stable ? ActionOutcome.Completed() : ActionOutcome.Pending();
    }

    private static async Task<ActionOutcome> ExecuteCancelSelectionAsync()
    {
        var currentScreen = ActiveScreenContext.Instance.GetCurrentScreen();
        var screen = GameStateReader.ResolveScreen(currentScreen);
        if (currentScreen is not NCardGridSelectionScreen gridScreen)
        {
            throw new ApiException(409, "invalid_action", "Action is not available in the current state.", new { action = "cancel_selection", screen });
        }
        var close = GameStateReader.GetSelectionCloseButton(gridScreen);
        if (close == null || !GodotObject.IsInstanceValid(close) || !close.IsEnabled)
        {
            throw new ApiException(409, "invalid_action", "Action is not available in the current state.", new { action = "cancel_selection", screen });
        }
        close.ForceClick();
        var stable = await WaitForConditionAsync(
            () => !GodotObject.IsInstanceValid(gridScreen) || ActiveScreenContext.Instance.GetCurrentScreen() is not NCardGridSelectionScreen,
            TimeSpan.FromSeconds(8));
        return stable ? ActionOutcome.Completed() : ActionOutcome.Pending();
    }
}