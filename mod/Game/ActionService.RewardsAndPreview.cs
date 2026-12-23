using Godot;
using MegaCrit.Sts2.Core.Nodes.GodotExtensions;
using MegaCrit.Sts2.Core.Nodes.Screens;
using MegaCrit.Sts2.Core.Nodes.Screens.CardSelection;
using MegaCrit.Sts2.Core.Nodes.Screens.InspectScreens;
using MegaCrit.Sts2.Core.Nodes.Screens.ScreenContext;
using Sts2Remote.Core;

namespace Sts2Remote.Game;

internal static partial class ActionService
{
    private static async Task<ActionOutcome> ExecuteChooseRewardAlternativeAsync(ActionRequest request)
    {
        var currentScreen = ActiveScreenContext.Instance.GetCurrentScreen();
        var screen = GameStateReader.ResolveScreen(currentScreen);
        if (currentScreen is not NCardRewardSelectionScreen cardScreen)
        {
            throw new ApiException(409, "invalid_action", "Action is not available in the current state.", new
            {
                action = "choose_reward_alternative",
                screen
            });
        }

        var alternatives = GameStateReader.GetCardRewardAlternativeButtons(currentScreen);
        if (alternatives.Count == 0)
        {
            throw new ApiException(409, "invalid_action", "Action is not available in the current state.", new
            {
                action = "choose_reward_alternative",
                screen
            });
        }

        RequireIndex(request, "choose_reward_alternative");
        var optionIndex = request.OptionIndex!.Value;
        if (optionIndex < 0 || optionIndex >= alternatives.Count)
        {
            throw new ApiException(409, "invalid_target", "option_index is out of range.", new
            {
                action = "choose_reward_alternative",
                option_index = optionIndex,
                option_count = alternatives.Count
            });
        }

        var selected = alternatives[optionIndex];
        if (!selected.IsEnabled)
        {
            throw new ApiException(409, "invalid_target", "The selected reward alternative is disabled.", new
            {
                action = "choose_reward_alternative",
                option_index = optionIndex
            });
        }

        var previousOptions = GameStateReader.GetCardRewardHoldersPublic(cardScreen)
            .Select(holder => holder.CardModel!)
            .ToArray();
        selected.ForceClick();

        var stable = await WaitForConditionAsync(() =>
        {
            var live = ActiveScreenContext.Instance.GetCurrentScreen();
            if (!ReferenceEquals(live, currentScreen))
            {
                return true;
            }
            if (!GodotObject.IsInstanceValid(selected))
            {
                return true;
            }
            var currentOptions = GameStateReader.GetCardRewardHoldersPublic(cardScreen);
            if (currentOptions.Count != previousOptions.Length)
            {
                return true;
            }
            for (var i = 0; i < currentOptions.Count; i++)
            {
                if (!ReferenceEquals(currentOptions[i].CardModel, previousOptions[i]))
                {
                    return true;
                }
            }
            return false;
        }, TimeSpan.FromSeconds(10));
        return stable ? ActionOutcome.Completed() : ActionOutcome.Pending();
    }

    private static async Task<ActionOutcome> ExecuteCloseCardsViewAsync()
    {
        var currentScreen = ActiveScreenContext.Instance.GetCurrentScreen();
        var screen = GameStateReader.ResolveScreen(currentScreen);
        if (!GameStateReader.CanCloseCardsView(currentScreen))
        {
            throw new ApiException(409, "invalid_action", "Action is not available in the current state.", new
            {
                action = "close_cards_view",
                screen
            });
        }

        if (currentScreen is NInspectCardScreen inspectCard)
        {
            inspectCard.Close();
        }
        else if (currentScreen is NInspectRelicScreen inspectRelic)
        {
            inspectRelic.Close();
        }
        else
        {
            var backButton = GameStateReader.GetCardsViewBackButton(currentScreen)
                ?? throw new ApiException(503, "state_unavailable", "Cards view back button is unavailable.", new
                {
                    action = "close_cards_view",
                    screen
                }, retryable: true);
            backButton.ForceClick();
        }

        var stable = await WaitForConditionAsync(() =>
        {
            var live = ActiveScreenContext.Instance.GetCurrentScreen();
            if (currentScreen is NInspectCardScreen or NInspectRelicScreen)
            {
                return !ReferenceEquals(live, currentScreen);
            }
            return live is not NCardsViewScreen && live is not NCardPileScreen;
        }, TimeSpan.FromSeconds(10));
        return stable ? ActionOutcome.Completed() : ActionOutcome.Pending();
    }

    private static async Task<ActionOutcome> ExecuteCancelPreviewAsync()
    {
        var currentScreen = ActiveScreenContext.Instance.GetCurrentScreen();
        var screen = GameStateReader.ResolveScreen(currentScreen);
        var cancelButton = GameStateReader.GetPreviewCancelButton(currentScreen);
        if (cancelButton == null || currentScreen is not Node currentScreenNode)
        {
            throw new ApiException(409, "invalid_action", "Action is not available in the current state.", new
            {
                action = "cancel_preview",
                screen
            });
        }

        cancelButton.ForceClick();
        var stable = await WaitForConditionAsync(() =>
        {
            var live = ActiveScreenContext.Instance.GetCurrentScreen();
            return !GodotObject.IsInstanceValid(currentScreenNode) ||
                   !ReferenceEquals(live, currentScreen) ||
                   !GameStateReader.CanCancelPreview(live);
        }, TimeSpan.FromSeconds(5));
        return stable ? ActionOutcome.Completed() : ActionOutcome.Pending();
    }
}