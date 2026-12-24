using Godot;
using MegaCrit.Sts2.Core.Nodes;
using MegaCrit.Sts2.Core.Nodes.GodotExtensions;
using MegaCrit.Sts2.Core.Nodes.Screens;
using MegaCrit.Sts2.Core.Nodes.Screens.Capstones;
using MegaCrit.Sts2.Core.Nodes.Screens.GameOverScreen;
using MegaCrit.Sts2.Core.Nodes.Screens.MainMenu;
using MegaCrit.Sts2.Core.Nodes.Screens.PauseMenu;
using MegaCrit.Sts2.Core.Nodes.Screens.ScreenContext;
using MegaCrit.Sts2.Core.Nodes.TopBar;
using MegaCrit.Sts2.Core.Runs;
using Sts2Remote.Core;

namespace Sts2Remote.Game;

internal static partial class GameStateReader
{
    private const string PauseMenuSceneType = "NPauseMenu";

    public static bool CanOpenPauseMenu(IScreenContext? currentScreen, RunState? runState)
    {
        if (currentScreen == null || runState == null || GetOpenModal() != null)
        {
            return false;
        }

        var runManager = RunManager.Instance;
        if (runManager == null || !runManager.IsInProgress || runManager.HasRunEnded)
        {
            return false;
        }

        if (TryRead(() => runState.IsGameOver, true))
        {
            return false;
        }

        if (currentScreen is NMainMenu or NGameOverScreen)
        {
            return false;
        }

        if (GetPauseMenuStack() != null || NCapstoneContainer.Instance?.CurrentCapstoneScreen != null)
        {
            return false;
        }

        var pauseButton = GetTopBarPauseButton();
        return pauseButton != null &&
               GodotObject.IsInstanceValid(pauseButton) &&
               pauseButton.IsVisibleInTree();
    }

    public static NTopBarPauseButton? GetTopBarPauseButton()
    {
        return TryRead<NTopBarPauseButton?>(() => NRun.Instance?.GlobalUi?.TopBar?.Pause, null);
    }

    public static NCapstoneSubmenuStack? GetPauseMenuStack()
    {
        if (NCapstoneContainer.Instance?.CurrentCapstoneScreen is not NCapstoneSubmenuStack stack)
        {
            return null;
        }

        return TryRead(() => stack.Type == CapstoneSubmenuType.PauseMenu, false) ? stack : null;
    }

    public static bool IsPauseMenuOpen(IScreenContext? currentScreen)
    {
        if (currentScreen is NCapstoneSubmenuStack stack)
        {
            return TryRead(() => stack.Type == CapstoneSubmenuType.PauseMenu, false);
        }

        return GetPauseMenuStack() != null;
    }

    public static NPauseMenu? GetPauseMenuNode(NCapstoneSubmenuStack? stack = null)
    {
        stack ??= GetPauseMenuStack();
        if (stack == null)
        {
            return null;
        }

        return FindDescendants<NPauseMenu>((Node)stack)
            .FirstOrDefault(node => GodotObject.IsInstanceValid(node));
    }

    public static NPauseMenuButton? FindPauseMenuButton(NPauseMenu? menu, string buttonName)
    {
        if (menu == null || !GodotObject.IsInstanceValid(menu))
        {
            return null;
        }

        var container = menu.GetNodeOrNull<Control>("%ButtonContainer");
        return container?.GetNodeOrNull<NPauseMenuButton>(buttonName);
    }

    public static bool IsPauseMenuButtonUsable(NPauseMenuButton? button)
    {
        return button != null &&
               GodotObject.IsInstanceValid(button) &&
               button.IsVisibleInTree() &&
               button.IsEnabled;
    }

    private static string? GetPauseMenuPageType(NCapstoneSubmenuStack stack)
    {
        return TryRead<string?>(() => stack.Stack?.Peek()?.GetType().Name, null);
    }

    private static string NormalizePausePage(string? pageType)
    {
        return pageType switch
        {
            null or PauseMenuSceneType => "pause",
            "NSettingsScreen" => "settings",
            "NCompendiumSubmenu" or "NCardLibrary" or "NRelicCollection" or "NPotionLab" or "NBestiary" or "NRunHistory" or "NStatsScreen" => "compendium",
            _ => pageType
        };
    }

    public static Dictionary<string, object?>? BuildPauseMenuPayload()
    {
        var stack = GetPauseMenuStack();
        if (stack == null)
        {
            return null;
        }

        var menu = GetPauseMenuNode(stack);
        if (menu == null)
        {
            return null;
        }

        var pageType = GetPauseMenuPageType(stack);
        var isRoot = pageType == PauseMenuSceneType;
        var buttons = new List<object>();
        var byId = new Dictionary<string, Dictionary<string, object?>>(StringComparer.Ordinal);
        var container = menu.GetNodeOrNull<Control>("%ButtonContainer");
        if (container != null)
        {
            foreach (var child in container.GetChildren())
            {
                if (child is not NPauseMenuButton button || !GodotObject.IsInstanceValid(button))
                {
                    continue;
                }

                var nodeName = button.Name.ToString();
                if (nodeName == "Disconnect" || !button.IsVisibleInTree())
                {
                    continue;
                }

                var id = nodeName switch
                {
                    "Resume" => "resume",
                    "Settings" => "settings",
                    "Compendium" => "compendium",
                    "GiveUp" => "give_up",
                    "SaveAndQuit" => "save_and_quit",
                    "QuickReload" => "quick_sl",
                    _ => nodeName.ToLowerInvariant()
                };
                var label = TryRead<string?>(() => button.GetNodeOrNull<Label>("Label")?.Text, null) ?? nodeName;
                var entry = new Dictionary<string, object?>(StringComparer.Ordinal)
                {
                    ["id"] = id,
                    ["node_name"] = nodeName,
                    ["label"] = label,
                    ["enabled"] = button.IsEnabled,
                    ["danger"] = id == "give_up"
                };
                buttons.Add(entry);
                byId[id] = entry;
            }
        }

        bool IsEnabled(string id) => byId.TryGetValue(id, out var entry) && entry["enabled"] is true;

        var title = TryRead<string?>(() => menu.GetNodeOrNull<Label>("%PausedText/Label")?.Text, null) ?? "已暂停";
        var backButton = TryRead<Control?>(() => menu.GetNodeOrNull<Control>("%BackButton"), null);
        return new Dictionary<string, object?>(StringComparer.Ordinal)
        {
            ["open"] = true,
            ["title"] = title,
            ["page"] = NormalizePausePage(pageType),
            ["page_type"] = pageType,
            ["is_root"] = isRoot,
            ["can_resume"] = isRoot,
            ["can_settings"] = IsEnabled("settings"),
            ["can_compendium"] = IsEnabled("compendium"),
            ["can_give_up"] = IsEnabled("give_up"),
            ["can_save_and_quit"] = IsEnabled("save_and_quit"),
            ["can_quick_sl"] = IsEnabled("quick_sl"),
            ["can_back"] = backButton != null,
            ["buttons"] = buttons.ToArray()
        };
    }
}