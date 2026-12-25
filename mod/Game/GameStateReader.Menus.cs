using System.Reflection;
using Godot;
using MegaCrit.Sts2.Core.Helpers;
using MegaCrit.Sts2.Core.Multiplayer.Game;
using MegaCrit.Sts2.Core.Multiplayer.Game.Lobby;
using MegaCrit.Sts2.Core.Nodes;
using MegaCrit.Sts2.Core.Nodes.CommonUi;
using MegaCrit.Sts2.Core.Nodes.GodotExtensions;
using MegaCrit.Sts2.Core.Nodes.Screens;
using MegaCrit.Sts2.Core.Nodes.Screens.CharacterSelect;
using MegaCrit.Sts2.Core.Nodes.Screens.CustomRun;
using MegaCrit.Sts2.Core.Nodes.Screens.MainMenu;
using MegaCrit.Sts2.Core.Nodes.Screens.ScreenContext;
using MegaCrit.Sts2.Core.Runs;
using MegaCrit.Sts2.Core.Saves;
using MegaCrit.Sts2.addons.mega_text;
using Sts2Remote.Core;

namespace Sts2Remote.Game;

internal static partial class GameStateReader
{
    private static readonly Type? BlitzScreenType =
        typeof(RunState).Assembly.GetType("MegaCrit.Sts2.Core.Nodes.Screens.Blitz.NBlitzScreen");
    private static readonly Type? DreadScreenType =
        typeof(RunState).Assembly.GetType("MegaCrit.Sts2.Core.Nodes.Screens.Dread.NDreadScreen");
    private static readonly PropertyInfo? BlitzLobbyProperty = BlitzScreenType?.GetProperty("Lobby");
    private static readonly PropertyInfo? DreadLobbyProperty = DreadScreenType?.GetProperty("Lobby");
    private static readonly FieldInfo? MainMenuReadRunSaveResultField =
        typeof(NMainMenu).GetField("_readRunSaveResult", BindingFlags.Instance | BindingFlags.NonPublic);

    private static readonly (string Mode, string NodePath)[] SingleplayerModeButtonPaths =
    {
        ("standard", "%StandardButton"),
        ("daily", "%DailyButton"),
        ("blitz", "%BlitzButton"),
        ("dread", "%DreadButton"),
        ("custom", "%CustomRunButton")
    };

    public static NMainMenuTextButton? GetMainMenuSingleplayerButton(NMainMenu mainMenu)
    {
        return mainMenu.GetNodeOrNull<NMainMenuTextButton>("MainMenuTextButtons/SingleplayerButton");
    }

    public static NMainMenuTextButton? GetMainMenuTimelineButton(NMainMenu mainMenu)
    {
        return mainMenu.GetNodeOrNull<NMainMenuTextButton>("MainMenuTextButtons/TimelineButton");
    }

    public static bool CanSwitchProfile(IScreenContext? currentScreen)
    {
        return currentScreen is NMainMenu mainMenu &&
               GodotObject.IsInstanceValid(mainMenu) &&
               mainMenu.IsVisibleInTree() &&
               mainMenu.SubmenuStack?.SubmenusOpen != true;
    }

    public static bool CanOpenSingleplayerMenu(IScreenContext? currentScreen)
    {
        if (currentScreen is not NMainMenu mainMenu || !GodotObject.IsInstanceValid(mainMenu) || !mainMenu.IsVisibleInTree())
        {
            return false;
        }
        if (mainMenu.SubmenuStack?.SubmenusOpen == true)
        {
            return false;
        }
        var singleplayerButton = GetMainMenuSingleplayerButton(mainMenu);
        if (singleplayerButton != null && singleplayerButton.IsVisibleInTree() && singleplayerButton.IsEnabled)
        {
            return true;
        }
        return !IsMainMenuContinueAvailable(mainMenu) && !IsMainMenuAbandonAvailable(mainMenu);
    }

    private static bool IsMainMenuContinueAvailable(NMainMenu mainMenu)
    {
        var button = mainMenu.GetNodeOrNull<NMainMenuTextButton>("MainMenuTextButtons/ContinueButton");
        return button != null && GodotObject.IsInstanceValid(button) && button.IsVisibleInTree() && button.IsEnabled;
    }

    private static bool IsMainMenuAbandonAvailable(NMainMenu mainMenu)
    {
        var button = mainMenu.GetNodeOrNull<NMainMenuTextButton>("MainMenuTextButtons/AbandonRunButton");
        return button != null && GodotObject.IsInstanceValid(button) && button.IsVisibleInTree() && button.IsEnabled;
    }

    public static bool CanChooseSingleplayerMode(IScreenContext? currentScreen)
    {
        return currentScreen is NSingleplayerSubmenu submenu &&
               GodotObject.IsInstanceValid(submenu) &&
               submenu.IsInsideTree() &&
               submenu.IsVisibleInTree();
    }

    public static bool CanOpenCharacterSelect(IScreenContext? currentScreen)
    {
        if (currentScreen is NSingleplayerSubmenu submenu && GodotObject.IsInstanceValid(submenu) && submenu.IsVisibleInTree())
        {
            return true;
        }
        if (currentScreen is not NMainMenu mainMenu || !GodotObject.IsInstanceValid(mainMenu) || !mainMenu.IsVisibleInTree())
        {
            return false;
        }
        if (mainMenu.SubmenuStack?.SubmenusOpen == true)
        {
            return false;
        }
        var singleplayerButton = GetMainMenuSingleplayerButton(mainMenu);
        if (singleplayerButton != null && singleplayerButton.IsVisibleInTree() && singleplayerButton.IsEnabled)
        {
            return true;
        }
        return !IsMainMenuContinueAvailable(mainMenu) && !IsMainMenuAbandonAvailable(mainMenu);
    }

    public static IReadOnlyList<(int Index, string Mode, NSubmenuButton? Button)> GetSingleplayerSubmenuButtons(NSingleplayerSubmenu submenu)
    {
        var buttons = new List<(int, string, NSubmenuButton?)>(SingleplayerModeButtonPaths.Length);
        for (var i = 0; i < SingleplayerModeButtonPaths.Length; i++)
        {
            var (mode, nodePath) = SingleplayerModeButtonPaths[i];
            var button = submenu.GetNodeOrNull<NSubmenuButton>(nodePath);
            if (button != null && !GodotObject.IsInstanceValid(button))
            {
                button = null;
            }
            if (button == null && mode == "standard")
            {
                button = TryRead(() =>
                {
                    var field = typeof(NSingleplayerSubmenu).GetField("_standardButton", BindingFlags.Instance | BindingFlags.NonPublic);
                    return field?.GetValue(submenu) as NSubmenuButton;
                }, null);
                if (button != null && !GodotObject.IsInstanceValid(button))
                {
                    button = null;
                }
            }
            buttons.Add((i, mode, button));
        }
        return buttons;
    }

    public static NButton? GetSingleplayerModeButton(NSingleplayerSubmenu submenu, string mode)
    {
        var button = mode switch
        {
            "blitz" => submenu.GetNodeOrNull<NButton>("%BlitzButton"),
            "dread" => submenu.GetNodeOrNull<NButton>("%DreadButton"),
            "custom" => submenu.GetNodeOrNull<NButton>("%CustomRunButton") ?? submenu.GetNodeOrNull<NButton>("CustomRunButton"),
            _ => submenu.GetNodeOrNull<NButton>("%StandardButton") ?? submenu.GetNodeOrNull<NButton>("StandardButton")
        };
        return button != null && GodotObject.IsInstanceValid(button) && button.IsEnabled && button.IsVisibleInTree() ? button : null;
    }

    /// <summary>
    /// 主菜单没有进行中的 RunState（回主菜单时 RunManager 已 CleanUp），
    /// 从主菜单缓存的存档读取结果里补出上次存档的角色，供网页端读档转场选择角色专用过渡图。
    /// </summary>
    public static Dictionary<string, object?>? BuildSavedRunPayload(IScreenContext? currentScreen)
    {
        if (currentScreen is not NMainMenu mainMenu || !GodotObject.IsInstanceValid(mainMenu) || !mainMenu.IsVisibleInTree())
        {
            return null;
        }
        try
        {
            var readResult = MainMenuReadRunSaveResultField?.GetValue(mainMenu);
            if (readResult == null)
            {
                return null;
            }
            var success = readResult.GetType().GetProperty("Success")?.GetValue(readResult) is true;
            var saveData = readResult.GetType().GetProperty("SaveData")?.GetValue(readResult) as SerializableRun;
            if (!success || saveData?.Players == null || saveData.Players.Count == 0)
            {
                return null;
            }
            var characterId = saveData.Players[0]?.CharacterId?.Entry ?? string.Empty;
            if (string.IsNullOrWhiteSpace(characterId))
            {
                return null;
            }
            return new Dictionary<string, object?>(StringComparer.Ordinal)
            {
                ["character_id"] = characterId
            };
        }
        catch
        {
            return null;
        }
    }

    public static Dictionary<string, object?>? BuildSingleplayerMenuPayload(IScreenContext? currentScreen)
    {
        if (currentScreen is not NSingleplayerSubmenu submenu ||
            !GodotObject.IsInstanceValid(submenu) ||
            !submenu.IsVisibleInTree())
        {
            return null;
        }

        var modes = GetSingleplayerSubmenuButtons(submenu)
            .Select(entry =>
            {
                var button = entry.Button;
                var title = TryRead(() => button?.GetNodeOrNull<MegaLabel>("%Title")?.Text ?? string.Empty, string.Empty);
                var description = TryRead(() => button?.GetNodeOrNull<MegaRichTextLabel>("%Description")?.Text ?? string.Empty, string.Empty);
                return (object)new Dictionary<string, object?>(StringComparer.Ordinal)
                {
                    ["index"] = entry.Index,
                    ["mode"] = entry.Mode,
                    ["title"] = title,
                    ["description"] = description,
                    ["is_locked"] = button == null || !button.IsEnabled,
                    ["is_visible"] = button != null && GodotObject.IsInstanceValid(button) && button.IsVisibleInTree(),
                    ["is_supported"] = entry.Mode != "daily"
                };
            })
            .ToArray();

        return new Dictionary<string, object?>(StringComparer.Ordinal)
        {
            ["can_go_back"] = CanCloseMainMenuSubmenu(currentScreen),
            ["modes"] = modes
        };
    }

    public static NSubmenu? GetRunLobbyScreen(IScreenContext? currentScreen)
    {
        return RunLobbyScreenMode(currentScreen) != null ? currentScreen as NSubmenu : null;
    }

    public static string? RunLobbyScreenMode(IScreenContext? currentScreen)
    {
        if (currentScreen is NCharacterSelectScreen)
        {
            return "standard";
        }
        if (currentScreen is NCustomRunScreen)
        {
            return "custom";
        }
        if (currentScreen != null && BlitzScreenType?.IsInstanceOfType(currentScreen) == true)
        {
            return "blitz";
        }
        if (currentScreen != null && DreadScreenType?.IsInstanceOfType(currentScreen) == true)
        {
            return "dread";
        }
        return null;
    }

    public static StartRunLobby? GetRunLobby(IScreenContext? currentScreen)
    {
        return currentScreen switch
        {
            NCharacterSelectScreen screen => screen.Lobby,
            NCustomRunScreen screen => screen.Lobby,
            _ => RunLobbyScreenMode(currentScreen) switch
            {
                "blitz" => BlitzLobbyProperty?.GetValue(currentScreen) as StartRunLobby,
                "dread" => DreadLobbyProperty?.GetValue(currentScreen) as StartRunLobby,
                _ => null
            }
        };
    }

    public static IReadOnlyList<NCharacterSelectButton> GetCharacterSelectButtons(IScreenContext? currentScreen)
    {
        var screen = GetRunLobbyScreen(currentScreen);
        if (screen == null)
        {
            return Array.Empty<NCharacterSelectButton>();
        }
        return FindDescendants<NCharacterSelectButton>(screen)
            .Where(node => GodotObject.IsInstanceValid(node) && node.Character != null)
            .OrderBy(node => node.GlobalPosition.Y)
            .ThenBy(node => node.GlobalPosition.X)
            .ToArray();
    }

    public static NConfirmButton? GetCharacterEmbarkButton(IScreenContext? currentScreen)
    {
        return GetRunLobbyScreen(currentScreen)?.GetNodeOrNull<NConfirmButton>("ConfirmButton");
    }

    public static NBackButton? GetCharacterUnreadyButton(IScreenContext? currentScreen)
    {
        return GetRunLobbyScreen(currentScreen)?.GetNodeOrNull<NBackButton>("UnreadyButton");
    }

    public static bool CanSelectCharacter(IScreenContext? currentScreen)
    {
        if (CanUnready(currentScreen))
        {
            return false;
        }
        var lobby = GetRunLobby(currentScreen);
        if (lobby != null && lobby.LocalPlayer.isReady)
        {
            return false;
        }
        return GetCharacterSelectButtons(currentScreen)
            .Any(button => !button.IsLocked && button.IsEnabled && button.IsVisibleInTree());
    }

    public static bool CanEmbark(IScreenContext? currentScreen)
    {
        var button = GetCharacterEmbarkButton(currentScreen);
        return button != null && GodotObject.IsInstanceValid(button) && button.IsEnabled && button.IsVisibleInTree();
    }

    public static bool CanUnready(IScreenContext? currentScreen)
    {
        var button = GetCharacterUnreadyButton(currentScreen);
        return button != null && GodotObject.IsInstanceValid(button) && button.IsEnabled && button.IsVisibleInTree();
    }

    public static bool CanIncreaseAscension(IScreenContext? currentScreen)
    {
        return CanAdjustAscension(currentScreen, 1);
    }

    public static bool CanDecreaseAscension(IScreenContext? currentScreen)
    {
        return CanAdjustAscension(currentScreen, -1);
    }

    private static bool CanAdjustAscension(IScreenContext? currentScreen, int delta)
    {
        var lobby = GetRunLobby(currentScreen);
        if (lobby == null || lobby.LocalPlayer.isReady)
        {
            return false;
        }
        var next = lobby.Ascension + delta;
        return next >= 0 && next <= lobby.MaxAscension;
    }

    public static bool CanCloseMainMenuSubmenu(IScreenContext? currentScreen)
    {
        if (currentScreen is NCapstoneSubmenuStack)
        {
            return GetClosableCapstonePage(currentScreen) != null;
        }
        if (currentScreen is not NSubmenu submenu || !GodotObject.IsInstanceValid(submenu) || !submenu.IsVisibleInTree())
        {
            return false;
        }
        if (GetRunLobbyScreen(currentScreen) != null &&
            (RunManager.Instance?.IsInProgress == true ||
             (GetRunLobby(currentScreen) is { } lobby && lobby.LocalPlayer.isReady) ||
             (!CanSelectCharacter(currentScreen) && !CanEmbark(currentScreen) && !CanUnready(currentScreen))))
        {
            return false;
        }
        return GetSubmenuStack(submenu)?.SubmenusOpen == true;
    }

    public static NSubmenuStack? GetSubmenuStack(Node? node)
    {
        var current = node;
        while (current != null)
        {
            if (current is NSubmenuStack stack)
            {
                return stack;
            }
            current = current.GetParent();
        }
        return null;
    }

    public static Dictionary<string, object?>? BuildCharacterSelectPayload(IScreenContext? currentScreen)
    {
        var screen = GetRunLobbyScreen(currentScreen);
        if (screen == null)
        {
            return null;
        }

        var buttons = GetCharacterSelectButtons(currentScreen);
        var characters = buttons.Select((button, index) => (object)new Dictionary<string, object?>(StringComparer.Ordinal)
        {
            ["index"] = index,
            ["character_id"] = TryRead(() => button.Character.Id.Entry, string.Empty),
            ["name"] = TryRead(() => button.Character.Title.GetFormattedText(), string.Empty),
            ["is_locked"] = TryRead(() => button.IsLocked, false),
            ["is_selected"] = TryRead(() => button.IsSelected, false),
            ["is_random"] = TryRead(() => button.IsRandom, false)
        }).ToArray();

        try
        {
            var lobby = GetRunLobby(currentScreen);
            if (lobby == null)
            {
                return new Dictionary<string, object?>(StringComparer.Ordinal)
                {
                    ["selected_character_id"] = null,
                    ["mode"] = RunLobbyScreenMode(currentScreen),
                    ["is_multiplayer"] = false,
                    ["net_game_type"] = "Singleplayer",
                    ["can_embark"] = CanEmbark(currentScreen),
                    ["can_unready"] = CanUnready(currentScreen),
                    ["can_increase_ascension"] = CanIncreaseAscension(currentScreen),
                    ["can_decrease_ascension"] = CanDecreaseAscension(currentScreen),
                    ["local_ready"] = false,
                    ["is_waiting_for_players"] = false,
                    ["player_count"] = 0,
                    ["max_players"] = 0,
                    ["ascension"] = 0,
                    ["max_ascension"] = 0,
                    ["seed"] = null,
                    ["modifier_ids"] = Array.Empty<string>(),
                    ["players"] = Array.Empty<object>(),
                    ["characters"] = characters
                };
            }

            var localPlayer = lobby.LocalPlayer;
            var waitingPanel = screen.GetNodeOrNull<Control>("ReadyAndWaitingPanel");
            var players = lobby.Players
                .OrderBy(player => player.slotId)
                .Select(player => (object)new Dictionary<string, object?>(StringComparer.Ordinal)
                {
                    ["player_id"] = TryRead(() => player.id.ToString(), string.Empty),
                    ["slot_index"] = TryRead(() => player.slotId, 0),
                    ["is_local"] = TryRead(() => player.id == localPlayer.id, false),
                    ["character_id"] = TryRead(() => player.character?.Id.Entry, null),
                    ["character_name"] = TryRead(() => player.character?.Title.GetFormattedText(), null),
                    ["is_ready"] = TryRead(() => player.isReady, false),
                    ["max_multiplayer_ascension_unlocked"] = TryRead(() => lobby.MaxAscension, 0),
                    ["max_blitz_ascension"] = TryRead(() => lobby.MaxAscension, 0),
                    ["is_rotating_dread"] = false
                })
                .ToArray();

            return new Dictionary<string, object?>(StringComparer.Ordinal)
            {
                ["selected_character_id"] = TryRead(() => localPlayer.character?.Id.Entry, null),
                ["mode"] = RunLobbyScreenMode(currentScreen),
                ["is_multiplayer"] = TryRead(() => lobby.NetService.Type.IsMultiplayer(), false),
                ["net_game_type"] = TryRead(() => lobby.NetService.Type.ToString(), "Singleplayer"),
                ["can_embark"] = CanEmbark(currentScreen),
                ["can_unready"] = CanUnready(currentScreen),
                ["can_increase_ascension"] = CanIncreaseAscension(currentScreen),
                ["can_decrease_ascension"] = CanDecreaseAscension(currentScreen),
                ["local_ready"] = TryRead(() => localPlayer.isReady, false),
                ["is_waiting_for_players"] = TryRead(() => waitingPanel?.Visible ?? false, false),
                ["player_count"] = TryRead(() => lobby.Players.Count, 0),
                ["max_players"] = 0,
                ["ascension"] = TryRead(() => lobby.Ascension, 0),
                ["max_ascension"] = TryRead(() => lobby.MaxAscension, 0),
                ["seed"] = TryRead(() => lobby.Seed, null),
                ["modifier_ids"] = TryRead(() => lobby.Modifiers.Select(modifier => modifier.Id.Entry).ToArray(), Array.Empty<string>()),
                ["players"] = players,
                ["characters"] = characters
            };
        }
        catch
        {
            return new Dictionary<string, object?>(StringComparer.Ordinal)
            {
                ["selected_character_id"] = null,
                ["mode"] = RunLobbyScreenMode(currentScreen),
                ["is_multiplayer"] = false,
                ["net_game_type"] = "Singleplayer",
                ["can_embark"] = CanEmbark(currentScreen),
                ["can_unready"] = CanUnready(currentScreen),
                ["can_increase_ascension"] = CanIncreaseAscension(currentScreen),
                ["can_decrease_ascension"] = CanDecreaseAscension(currentScreen),
                ["local_ready"] = false,
                ["is_waiting_for_players"] = false,
                ["player_count"] = 0,
                ["max_players"] = 0,
                ["ascension"] = 0,
                ["max_ascension"] = 0,
                ["seed"] = null,
                ["modifier_ids"] = Array.Empty<string>(),
                ["players"] = Array.Empty<object>(),
                ["characters"] = characters
            };
        }
    }
}