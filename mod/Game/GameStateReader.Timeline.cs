using System.Collections;
using System.Reflection;
using Godot;
using MegaCrit.Sts2.Core.Models;
using MegaCrit.Sts2.Core.Nodes.GodotExtensions;
using MegaCrit.Sts2.Core.Nodes.Screens.MainMenu;
using MegaCrit.Sts2.Core.Nodes.Screens.ScreenContext;
using MegaCrit.Sts2.Core.Nodes.Screens.Timeline;
using MegaCrit.Sts2.Core.Nodes.Screens.Timeline.UnlockScreens;
using MegaCrit.Sts2.Core.Timeline;

namespace Sts2Remote.Game;

internal static partial class GameStateReader
{
    private static readonly (Type ScreenType, string FieldName)[] UnlockItemFieldSpecs =
    {
        (typeof(NUnlockRelicsScreen), "_relics"),
        (typeof(NUnlockCardsScreen), "_cards"),
        (typeof(NUnlockPotionsScreen), "_potions"),
        (typeof(NUnlockTimelineScreen), "_erasToUnlock"),
        (typeof(NUnlockCharacterScreen), "_character"),
        (typeof(NUnlockCharacterScreen), "_epoch")
    };

    public static bool CanOpenTimeline(IScreenContext? currentScreen)
    {
        if (currentScreen is not NMainMenu mainMenu || !GodotObject.IsInstanceValid(mainMenu) || !mainMenu.IsVisibleInTree())
        {
            return false;
        }
        if (mainMenu.SubmenuStack?.SubmenusOpen == true)
        {
            return false;
        }
        var timelineButton = GetMainMenuTimelineButton(mainMenu);
        return timelineButton != null &&
               GodotObject.IsInstanceValid(timelineButton) &&
               timelineButton.IsVisibleInTree() &&
               timelineButton.IsEnabled;
    }

    public static bool CanChooseTimelineEpoch(IScreenContext? currentScreen)
    {
        return GetTimelineSlots(currentScreen)
            .Any(slot => slot.State is EpochSlotState.Obtained or EpochSlotState.Complete);
    }

    public static bool CanConfirmTimelineOverlay(IScreenContext? currentScreen)
    {
        if (GetTimelineTutorial(currentScreen) != null)
        {
            return true;
        }

        var unlockConfirmButton = GetTimelineUnlockConfirmButton(currentScreen);
        if (unlockConfirmButton != null && unlockConfirmButton.IsVisibleInTree() && unlockConfirmButton.IsEnabled)
        {
            return true;
        }

        var inspectCloseButton = GetTimelineInspectCloseButton(currentScreen);
        return inspectCloseButton != null && inspectCloseButton.IsVisibleInTree() && inspectCloseButton.IsEnabled;
    }

    public static bool CanConfirmUnlock(IScreenContext? currentScreen)
    {
        return GetActiveUnlockScreen(currentScreen) != null;
    }

    public static Dictionary<string, object?>? BuildTimelinePayload(IScreenContext? currentScreen)
    {
        var timelineScreen = GetTimelineScreen(currentScreen);
        if (timelineScreen == null)
        {
            return null;
        }

        var slots = GetTimelineSlots(currentScreen)
            .Select((slot, index) => (object)new Dictionary<string, object?>(StringComparer.Ordinal)
            {
                ["index"] = index,
                ["epoch_id"] = TryRead(() => slot.model.Id, string.Empty),
                ["title"] = TryRead(() => slot.model.Title.GetFormattedText() ?? slot.model.Id, string.Empty),
                ["state"] = TryRead(() => slot.State.ToString().ToLowerInvariant(), "none"),
                ["is_actionable"] = TryRead(() => slot.State is EpochSlotState.Obtained or EpochSlotState.Complete, false)
            })
            .ToArray();

        return new Dictionary<string, object?>(StringComparer.Ordinal)
        {
            ["back_enabled"] = GetTimelineBackButton(currentScreen)?.IsEnabled == true,
            ["inspect_open"] = GetTimelineInspectScreen(currentScreen)?.Visible == true,
            ["unlock_screen_open"] = GetTimelineUnlockScreen(currentScreen) != null,
            ["tutorial_open"] = GetTimelineTutorial(currentScreen) != null,
            ["can_choose_epoch"] = CanChooseTimelineEpoch(currentScreen),
            ["can_confirm_overlay"] = CanConfirmTimelineOverlay(currentScreen),
            ["slots"] = slots
        };
    }

    public static Dictionary<string, object?>? BuildUnlockPayload(IScreenContext? currentScreen)
    {
        var unlockScreen = GetActiveUnlockScreen(currentScreen);
        if (unlockScreen == null)
        {
            return null;
        }

        return new Dictionary<string, object?>(StringComparer.Ordinal)
        {
            ["unlock_type"] = unlockScreen.GetType().Name,
            ["items"] = GetUnlockItemNames(unlockScreen),
            ["can_confirm"] = CanConfirmUnlock(currentScreen)
        };
    }

    public static NTimelineScreen? GetTimelineScreen(IScreenContext? currentScreen)
    {
        if (currentScreen is NTimelineScreen currentTimeline &&
            GodotObject.IsInstanceValid(currentTimeline) &&
            currentTimeline.IsVisibleInTree())
        {
            return currentTimeline;
        }

        try
        {
            var instance = NTimelineScreen.Instance;
            if (instance != null && GodotObject.IsInstanceValid(instance) && instance.IsVisibleInTree())
            {
                return instance;
            }
        }
        catch
        {
        }

        if (currentScreen is Node node)
        {
            return FindDescendants<NTimelineScreen>(node)
                .FirstOrDefault(screen => GodotObject.IsInstanceValid(screen) && screen.IsVisibleInTree());
        }

        return null;
    }

    public static NTimelineTutorial? GetTimelineTutorial(IScreenContext? currentScreen)
    {
        var timelineScreen = GetTimelineScreen(currentScreen);
        if (timelineScreen == null)
        {
            return null;
        }

        return FindDescendants<NTimelineTutorial>(timelineScreen)
            .FirstOrDefault(tutorial => GodotObject.IsInstanceValid(tutorial) && tutorial.IsVisibleInTree());
    }

    public static NButton? GetTimelineTutorialAcknowledgeButton(IScreenContext? currentScreen)
    {
        var tutorial = GetTimelineTutorial(currentScreen);
        if (tutorial == null)
        {
            return null;
        }

        var named = tutorial.GetNodeOrNull<NButton>("%AcknowledgeButton");
        if (named != null && GodotObject.IsInstanceValid(named))
        {
            return named;
        }

        return FindDescendants<NButton>(tutorial).FirstOrDefault(button =>
            GodotObject.IsInstanceValid(button) && button.IsVisibleInTree());
    }

    public static IReadOnlyList<NEpochSlot> GetTimelineSlots(IScreenContext? currentScreen)
    {
        var timelineScreen = GetTimelineScreen(currentScreen);
        if (timelineScreen == null)
        {
            return Array.Empty<NEpochSlot>();
        }

        return FindDescendants<NEpochSlot>(timelineScreen)
            .Where(slot => GodotObject.IsInstanceValid(slot) &&
                           slot.IsVisibleInTree() &&
                           slot.model != null &&
                           slot.State != EpochSlotState.NotObtained)
            .OrderBy(slot => slot.GlobalPosition.X)
            .ThenBy(slot => slot.GlobalPosition.Y)
            .ToArray();
    }

    public static NEpochInspectScreen? GetTimelineInspectScreen(IScreenContext? currentScreen)
    {
        var timelineScreen = GetTimelineScreen(currentScreen);
        var inspectScreen = timelineScreen?.GetNodeOrNull<NEpochInspectScreen>("%EpochInspectScreen");
        return inspectScreen?.Visible == true ? inspectScreen : null;
    }

    public static NUnlockScreen? GetTimelineUnlockScreen(IScreenContext? currentScreen)
    {
        var timelineScreen = GetTimelineScreen(currentScreen);
        if (timelineScreen == null)
        {
            return null;
        }

        return FindDescendants<NUnlockScreen>(timelineScreen)
            .FirstOrDefault(screen => GodotObject.IsInstanceValid(screen) && screen.IsVisibleInTree());
    }

    public static NUnlockScreen? GetActiveUnlockScreen(IScreenContext? currentScreen)
    {
        var unlockScreen = currentScreen as NUnlockScreen;
        return unlockScreen != null && GodotObject.IsInstanceValid(unlockScreen) && unlockScreen.IsVisibleInTree()
            ? unlockScreen
            : null;
    }

    public static NButton? GetUnlockConfirmButton(IScreenContext? currentScreen)
    {
        var unlockScreen = GetActiveUnlockScreen(currentScreen);
        if (unlockScreen == null)
        {
            return null;
        }

        try
        {
            var field = typeof(NUnlockScreen).GetField("_unlockConfirmButton", BindingFlags.Instance | BindingFlags.NonPublic | BindingFlags.Public);
            if (field?.GetValue(unlockScreen) is NButton reflected && IsUsableButton(reflected))
            {
                return reflected;
            }
        }
        catch
        {
        }

        return FindDescendants<NUnlockConfirmButton>(unlockScreen).Cast<NButton>().FirstOrDefault(IsUsableButton);
    }

    public static bool IsUsableButton(NButton? button)
    {
        return button != null &&
               GodotObject.IsInstanceValid(button) &&
               button.IsVisibleInTree() &&
               button.IsEnabled;
    }

    private static string[] GetUnlockItemNames(NUnlockScreen unlockScreen)
    {
        var names = new List<string>();
        foreach (var (screenType, fieldName) in UnlockItemFieldSpecs)
        {
            if (!screenType.IsInstanceOfType(unlockScreen))
            {
                continue;
            }

            var field = screenType.GetField(fieldName, BindingFlags.Instance | BindingFlags.NonPublic | BindingFlags.Public);
            var value = TryRead(() => field?.GetValue(unlockScreen), null);
            switch (value)
            {
                case null:
                    continue;
                case AbstractModel model:
                    names.Add(SafeModelTitle(model));
                    break;
                case IEnumerable items:
                    foreach (var item in items)
                    {
                        if (item is AbstractModel itemModel)
                        {
                            names.Add(SafeModelTitle(itemModel));
                        }
                        else if (item is EpochSlotData slotData && slotData.Model != null)
                        {
                            names.Add(TryRead(() => slotData.Model.Title.GetFormattedText() ?? slotData.Model.Id, string.Empty));
                        }
                        else if (item != null)
                        {
                            names.Add(item.ToString() ?? string.Empty);
                        }
                    }
                    break;
            }
        }

        return names.Where(name => !string.IsNullOrWhiteSpace(name)).ToArray();
    }

    private static string SafeModelTitle(AbstractModel model)
    {
        try
        {
            var value = model.GetType().GetProperty("Title")?.GetValue(model);
            if (value is string title && !string.IsNullOrWhiteSpace(title))
            {
                return title;
            }
            if (value is MegaCrit.Sts2.Core.Localization.LocString loc)
            {
                var text = loc.GetFormattedText();
                if (!string.IsNullOrWhiteSpace(text))
                {
                    return text;
                }
            }
        }
        catch
        {
        }
        return TryRead(() => model.Id.Entry, string.Empty);
    }

    public static NButton? GetTimelineBackButton(IScreenContext? currentScreen)
    {
        return GetTimelineScreen(currentScreen)?.GetNodeOrNull<NButton>("BackButton");
    }

    public static NButton? GetTimelineInspectCloseButton(IScreenContext? currentScreen)
    {
        return GetTimelineInspectScreen(currentScreen)?.GetNodeOrNull<NButton>("%CloseButton");
    }

    public static NButton? GetTimelineUnlockConfirmButton(IScreenContext? currentScreen)
    {
        return GetTimelineUnlockScreen(currentScreen)?.GetNodeOrNull<NButton>("ConfirmButton");
    }
}