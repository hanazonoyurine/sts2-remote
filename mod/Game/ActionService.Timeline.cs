using Godot;
using MegaCrit.Sts2.Core.Nodes.GodotExtensions;
using MegaCrit.Sts2.Core.Nodes.Screens;
using MegaCrit.Sts2.Core.Nodes.Screens.MainMenu;
using MegaCrit.Sts2.Core.Nodes.Screens.ScreenContext;
using MegaCrit.Sts2.Core.Nodes.Screens.Timeline;
using MegaCrit.Sts2.Core.Nodes.Screens.Timeline.UnlockScreens;
using MegaCrit.Sts2.Core.Timeline;
using Sts2Remote.Core;

namespace Sts2Remote.Game;

internal static partial class ActionService
{
    private static async Task<ActionOutcome> ExecuteOpenTimelineAsync()
    {
        var currentScreen = ActiveScreenContext.Instance.GetCurrentScreen();
        var screen = GameStateReader.ResolveScreen(currentScreen);
        if (currentScreen is not NMainMenu mainMenu || !GameStateReader.CanOpenTimeline(currentScreen))
        {
            throw new ApiException(409, "invalid_action", "Action is not available in the current state.", new
            {
                action = "open_timeline",
                screen
            });
        }

        mainMenu.SubmenuStack.PushSubmenuType<NTimelineScreen>();
        var stable = await WaitForConditionAsync(
            () => GameStateReader.GetTimelineScreen(ActiveScreenContext.Instance.GetCurrentScreen()) != null,
            TimeSpan.FromSeconds(10));
        return stable ? ActionOutcome.Completed() : ActionOutcome.Pending();
    }

    private static async Task<ActionOutcome> ExecuteChooseTimelineEpochAsync(ActionRequest request)
    {
        var currentScreen = ActiveScreenContext.Instance.GetCurrentScreen();
        var screen = GameStateReader.ResolveScreen(currentScreen);
        if (!GameStateReader.CanChooseTimelineEpoch(currentScreen))
        {
            throw new ApiException(409, "invalid_action", "Action is not available in the current state.", new
            {
                action = "choose_timeline_epoch",
                screen
            });
        }

        RequireIndex(request, "choose_timeline_epoch");
        var slots = GameStateReader.GetTimelineSlots(currentScreen);
        var optionIndex = request.OptionIndex!.Value;
        if (optionIndex < 0 || optionIndex >= slots.Count)
        {
            throw new ApiException(409, "invalid_target", "option_index is out of range for timeline.slots[].", new
            {
                action = "choose_timeline_epoch",
                option_index = optionIndex,
                option_index_space = "timeline.slots[].index",
                slot_count = slots.Count
            });
        }

        var slot = slots[optionIndex];
        if (slot.State is not (EpochSlotState.Obtained or EpochSlotState.Complete))
        {
            throw new ApiException(409, "invalid_target", "The requested timeline slot is not actionable in the current state.", new
            {
                action = "choose_timeline_epoch",
                option_index = optionIndex,
                slot_state = slot.State.ToString().ToLowerInvariant(),
                is_actionable = false
            });
        }

        var previousState = slot.State;
        slot.ForceClick();

        var deadline = DateTime.UtcNow + TimeSpan.FromSeconds(15);
        var stable = false;
        while (DateTime.UtcNow < deadline)
        {
            await GameThread.WaitForFrameAsync();
            var liveScreen = ActiveScreenContext.Instance.GetCurrentScreen();
            if (liveScreen is not NTimelineScreen)
            {
                stable = true;
                break;
            }
            if (GameStateReader.CanConfirmTimelineOverlay(liveScreen))
            {
                stable = true;
                break;
            }
            if (GameStateReader.GetTimelineInspectScreen(liveScreen) != null ||
                GameStateReader.GetTimelineUnlockScreen(liveScreen) != null)
            {
                continue;
            }
            if (!GodotObject.IsInstanceValid(slot) || slot.State != previousState)
            {
                stable = true;
                break;
            }
        }

        return stable ? ActionOutcome.Completed() : ActionOutcome.Pending();
    }

    private static async Task<ActionOutcome> ExecuteConfirmTimelineOverlayAsync()
    {
        var currentScreen = ActiveScreenContext.Instance.GetCurrentScreen();
        var screen = GameStateReader.ResolveScreen(currentScreen);
        if (!GameStateReader.CanConfirmTimelineOverlay(currentScreen))
        {
            throw new ApiException(409, "invalid_action", "Action is not available in the current state.", new
            {
                action = "confirm_timeline_overlay",
                screen
            });
        }

        var tutorial = GameStateReader.GetTimelineTutorial(currentScreen);
        if (tutorial != null)
        {
            var buttonDeadline = DateTime.UtcNow + TimeSpan.FromSeconds(5);
            NButton? tutorialButton = null;
            while (DateTime.UtcNow < buttonDeadline)
            {
                tutorialButton = GameStateReader.GetTimelineTutorialAcknowledgeButton(currentScreen);
                if (GameStateReader.IsUsableButton(tutorialButton))
                {
                    break;
                }
                await GameThread.WaitForFrameAsync();
            }

            tutorialButton = GameStateReader.GetTimelineTutorialAcknowledgeButton(currentScreen);
            if (!GameStateReader.IsUsableButton(tutorialButton))
            {
                throw new ApiException(503, "state_unavailable", "Timeline tutorial acknowledge button is unavailable.", new
                {
                    action = "confirm_timeline_overlay",
                    screen
                }, retryable: true);
            }

            tutorialButton!.ForceClick();
            var tutorialGone = await WaitForConditionAsync(() =>
            {
                var live = ActiveScreenContext.Instance.GetCurrentScreen();
                return GameStateReader.GetTimelineTutorial(live) == null ||
                       !GodotObject.IsInstanceValid(tutorial) ||
                       !tutorial.IsVisibleInTree() ||
                       GameStateReader.CanChooseTimelineEpoch(live) ||
                       GameStateReader.GetTimelineUnlockScreen(live) != null;
            }, TimeSpan.FromSeconds(15));
            return tutorialGone ? ActionOutcome.Completed() : ActionOutcome.Pending();
        }

        var unlockScreen = GameStateReader.GetTimelineUnlockScreen(currentScreen);
        if (unlockScreen != null)
        {
            var confirmButton = GameStateReader.GetTimelineUnlockConfirmButton(currentScreen);
            if (!GameStateReader.IsUsableButton(confirmButton))
            {
                throw new ApiException(503, "state_unavailable", "Timeline unlock confirm button is unavailable.", new
                {
                    action = "confirm_timeline_overlay",
                    screen
                }, retryable: true);
            }

            confirmButton!.ForceClick();
            var unlockType = unlockScreen.GetType();
            var stable = await WaitForConditionAsync(() =>
            {
                var live = ActiveScreenContext.Instance.GetCurrentScreen();
                if (live is not NTimelineScreen)
                {
                    return true;
                }
                var liveUnlock = GameStateReader.GetTimelineUnlockScreen(live);
                return liveUnlock == null || liveUnlock.GetType() != unlockType;
            }, TimeSpan.FromSeconds(10));
            return stable ? ActionOutcome.Completed() : ActionOutcome.Pending();
        }

        var inspectScreen = GameStateReader.GetTimelineInspectScreen(currentScreen);
        var closeButton = GameStateReader.GetTimelineInspectCloseButton(currentScreen);
        if (!GameStateReader.IsUsableButton(closeButton))
        {
            throw new ApiException(503, "state_unavailable", "Timeline inspect close button is unavailable.", new
            {
                action = "confirm_timeline_overlay",
                screen
            }, retryable: true);
        }

        closeButton!.ForceClick();
        var stableInspect = await WaitForConditionAsync(() =>
        {
            var live = ActiveScreenContext.Instance.GetCurrentScreen();
            if (live is not NTimelineScreen)
            {
                return true;
            }
            var currentInspect = GameStateReader.GetTimelineInspectScreen(live);
            if (currentInspect == null || (inspectScreen != null && !ReferenceEquals(currentInspect, inspectScreen)))
            {
                return true;
            }
            return GameStateReader.GetTimelineUnlockScreen(live) != null;
        }, TimeSpan.FromSeconds(10));
        return stableInspect ? ActionOutcome.Completed() : ActionOutcome.Pending();
    }

    private static async Task<ActionOutcome> ExecuteConfirmUnlockAsync()
    {
        var currentScreen = ActiveScreenContext.Instance.GetCurrentScreen();
        var screen = GameStateReader.ResolveScreen(currentScreen);
        var unlockScreen = GameStateReader.GetActiveUnlockScreen(currentScreen);
        if (unlockScreen == null)
        {
            throw new ApiException(409, "invalid_action", "Action is not available in the current state.", new
            {
                action = "confirm_unlock",
                screen
            });
        }

        var confirmButton = GameStateReader.GetUnlockConfirmButton(currentScreen);
        if (!GameStateReader.IsUsableButton(confirmButton))
        {
            throw new ApiException(503, "state_unavailable", "Unlock confirm button is unavailable.", new
            {
                action = "confirm_unlock",
                screen
            }, retryable: true);
        }

        confirmButton!.ForceClick();
        var stable = await WaitForConditionAsync(
            () => !GodotObject.IsInstanceValid(unlockScreen) || !unlockScreen.IsVisibleInTree(),
            TimeSpan.FromSeconds(10));
        return stable ? ActionOutcome.Completed() : ActionOutcome.Pending();
    }
}