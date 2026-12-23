using Godot;
using MegaCrit.Sts2.Core.Helpers;
using MegaCrit.Sts2.Core.Multiplayer.Game;
using MegaCrit.Sts2.Core.Nodes;
using MegaCrit.Sts2.Core.Nodes.CommonUi;
using MegaCrit.Sts2.Core.Nodes.GodotExtensions;
using MegaCrit.Sts2.Core.Nodes.Screens;
using MegaCrit.Sts2.Core.Nodes.Screens.CharacterSelect;
using MegaCrit.Sts2.Core.Nodes.Screens.GameOverScreen;
using MegaCrit.Sts2.Core.Nodes.Screens.MainMenu;
using MegaCrit.Sts2.Core.Nodes.Screens.ScreenContext;
using MegaCrit.Sts2.Core.Saves;
using Sts2Remote.Core;

namespace Sts2Remote.Game;

internal static partial class ActionService
{
    private static async Task<ActionOutcome> ExecuteOpenSingleplayerMenuAsync()
    {
        var currentScreen = ActiveScreenContext.Instance.GetCurrentScreen();
        var screen = GameStateReader.ResolveScreen(currentScreen);
        if (currentScreen is not NMainMenu mainMenu || !GameStateReader.CanOpenSingleplayerMenu(currentScreen))
        {
            throw new ApiException(409, "invalid_action", "Action is not available in the current state.", new
            {
                action = "open_singleplayer_menu",
                screen
            });
        }

        var submenu = mainMenu.SubmenuStack?.GetSubmenuType<NSingleplayerSubmenu>()
            ?? throw new ApiException(503, "state_unavailable", "Singleplayer submenu is unavailable.", new
            {
                action = "open_singleplayer_menu",
                screen
            }, retryable: true);
        mainMenu.SubmenuStack!.Push(submenu);

        var stable = await WaitForMainMenuSubmenuOpenAsync<NSingleplayerSubmenu>(mainMenu, TimeSpan.FromSeconds(5));
        return stable ? ActionOutcome.Completed() : ActionOutcome.Pending();
    }

    private static async Task<ActionOutcome> ExecuteChooseSingleplayerModeAsync(ActionRequest request)
    {
        var currentScreen = ActiveScreenContext.Instance.GetCurrentScreen();
        var screen = GameStateReader.ResolveScreen(currentScreen);
        if (currentScreen is not NSingleplayerSubmenu submenu || !GameStateReader.CanChooseSingleplayerMode(currentScreen))
        {
            throw new ApiException(409, "invalid_action", "Action is not available in the current state.", new
            {
                action = "choose_singleplayer_mode",
                screen
            });
        }

        RequireIndex(request, "choose_singleplayer_mode");
        var modes = GameStateReader.GetSingleplayerSubmenuButtons(submenu);
        if (request.OptionIndex < 0 || request.OptionIndex >= modes.Count)
        {
            throw new ApiException(409, "invalid_target", "option_index is out of range.", new
            {
                action = "choose_singleplayer_mode",
                option_index = request.OptionIndex,
                option_count = modes.Count
            });
        }

        var entry = modes[request.OptionIndex!.Value];
        if (entry.Mode == "daily")
        {
            throw new ApiException(409, "invalid_action", "The daily run mode is not supported by the local API yet.", new
            {
                action = "choose_singleplayer_mode",
                option_index = request.OptionIndex,
                mode = entry.Mode,
                screen
            });
        }

        var button = entry.Button;
        if (button == null || !GodotObject.IsInstanceValid(button) || !button.IsVisibleInTree() || !button.IsEnabled)
        {
            throw new ApiException(409, "invalid_target", "The selected run mode is locked or hidden on this profile.", new
            {
                action = "choose_singleplayer_mode",
                option_index = request.OptionIndex,
                mode = entry.Mode,
                screen
            });
        }

        button.ForceClick();
        var stable = await WaitForCharacterSelectOpenAsync(TimeSpan.FromSeconds(10));
        return stable ? ActionOutcome.Completed() : ActionOutcome.Pending();
    }

    private static async Task<ActionOutcome> ExecuteOpenCharacterSelectAsync(ActionRequest request)
    {
        var currentScreen = ActiveScreenContext.Instance.GetCurrentScreen();
        var screen = GameStateReader.ResolveScreen(currentScreen);
        if (!GameStateReader.CanOpenCharacterSelect(currentScreen))
        {
            throw new ApiException(409, "invalid_action", "Action is not available in the current state.", new
            {
                action = "open_character_select",
                screen
            });
        }

        var mode = (request.Mode ?? "standard").Trim().ToLowerInvariant();
        if (mode is not ("standard" or "blitz" or "dread" or "custom"))
        {
            throw new ApiException(400, "invalid_request", $"mode must be standard/blitz/dread/custom, got '{mode}'.", new
            {
                action = "open_character_select",
                mode
            });
        }

        if (currentScreen is NSingleplayerSubmenu openSubmenu)
        {
            ClickSingleplayerModeButton(openSubmenu, mode, screen);
        }
        else if (currentScreen is NMainMenu mainMenu)
        {
            var submenu = mainMenu.SubmenuStack?.GetSubmenuType<NSingleplayerSubmenu>();
            if (submenu != null)
            {
                mainMenu.SubmenuStack!.Push(submenu);
                await WaitForMainMenuSubmenuOpenAsync<NSingleplayerSubmenu>(mainMenu, TimeSpan.FromSeconds(5));
                ClickSingleplayerModeButton(submenu, mode, screen);
            }
            else
            {
                var characterSelect = mainMenu.SubmenuStack?.GetSubmenuType<NCharacterSelectScreen>()
                    ?? throw new ApiException(503, "state_unavailable", "Character select screen is unavailable.", new
                    {
                        action = "open_character_select",
                        screen
                    }, retryable: true);
                characterSelect.InitializeSingleplayer();
                mainMenu.SubmenuStack!.Push(characterSelect);
            }
        }
        else
        {
            throw new ApiException(409, "invalid_action", "Action is not available in the current state.", new
            {
                action = "open_character_select",
                screen
            });
        }

        var stable = await WaitForCharacterSelectOpenAsync(TimeSpan.FromSeconds(10));
        return stable ? ActionOutcome.Completed() : ActionOutcome.Pending();
    }

    private static void ClickSingleplayerModeButton(NSingleplayerSubmenu submenu, string mode, string screen)
    {
        var button = GameStateReader.GetSingleplayerModeButton(submenu, mode);
        if (button == null)
        {
            if (mode == "standard")
            {
                submenu.Call(NSingleplayerSubmenu.MethodName.OpenCharacterSelect);
                return;
            }
            throw new ApiException(409, "invalid_action", $"The {mode} run mode is not unlocked on this profile yet.", new
            {
                action = "open_character_select",
                mode,
                screen
            });
        }
        button.ForceClick();
    }

    private static async Task<ActionOutcome> ExecuteSelectCharacterAsync(ActionRequest request)
    {
        var currentScreen = ActiveScreenContext.Instance.GetCurrentScreen();
        var screen = GameStateReader.ResolveScreen(currentScreen);
        if (GameStateReader.GetRunLobbyScreen(currentScreen) is not NSubmenu lobbyScreen ||
            GameStateReader.GetRunLobby(currentScreen) == null ||
            !GameStateReader.CanSelectCharacter(currentScreen))
        {
            throw new ApiException(409, "invalid_action", "Action is not available in the current state.", new
            {
                action = "select_character",
                screen
            });
        }

        RequireIndex(request, "select_character");
        var buttons = GameStateReader.GetCharacterSelectButtons(currentScreen);
        if (request.OptionIndex < 0 || request.OptionIndex >= buttons.Count)
        {
            throw new ApiException(409, "invalid_target", "option_index is out of range.", new
            {
                action = "select_character",
                option_index = request.OptionIndex,
                option_count = buttons.Count
            });
        }

        var button = buttons[request.OptionIndex!.Value];
        if (button.IsLocked)
        {
            throw new ApiException(409, "invalid_target", "The selected character is locked.", new
            {
                action = "select_character",
                option_index = request.OptionIndex,
                character_id = button.Character.Id.Entry
            });
        }
        if (!button.IsEnabled || !button.IsVisibleInTree())
        {
            throw new ApiException(409, "invalid_target", "The selected character cannot be chosen right now.", new
            {
                action = "select_character",
                option_index = request.OptionIndex,
                character_id = button.Character.Id.Entry
            });
        }

        button.Select();
        var stable = await WaitForCharacterSelectionAsync(lobbyScreen, button, TimeSpan.FromSeconds(5));
        return stable ? ActionOutcome.Completed() : ActionOutcome.Pending();
    }

    private static async Task<ActionOutcome> ExecuteEmbarkAsync()
    {
        var currentScreen = ActiveScreenContext.Instance.GetCurrentScreen();
        var screen = GameStateReader.ResolveScreen(currentScreen);
        if (!GameStateReader.CanEmbark(currentScreen) ||
            GameStateReader.GetRunLobbyScreen(currentScreen) is not NSubmenu lobbyScreen)
        {
            throw new ApiException(409, "invalid_action", "Action is not available in the current state.", new
            {
                action = "embark",
                screen
            });
        }

        var button = GameStateReader.GetCharacterEmbarkButton(currentScreen)
            ?? throw new ApiException(503, "state_unavailable", "Embark button is unavailable.", new
            {
                action = "embark",
                screen
            }, retryable: true);
        button.ForceClick();

        var stable = await WaitForLobbyDepartureAsync(lobbyScreen, TimeSpan.FromSeconds(10));
        return stable ? ActionOutcome.Completed() : ActionOutcome.Pending();
    }

    private static async Task<ActionOutcome> ExecuteUnreadyAsync()
    {
        var currentScreen = ActiveScreenContext.Instance.GetCurrentScreen();
        var screen = GameStateReader.ResolveScreen(currentScreen);
        if (!GameStateReader.CanUnready(currentScreen) ||
            GameStateReader.GetRunLobbyScreen(currentScreen) is not NSubmenu lobbyScreen ||
            GameStateReader.GetRunLobby(currentScreen) is not { } lobby)
        {
            throw new ApiException(409, "invalid_action", "Action is not available in the current state.", new
            {
                action = "unready",
                screen
            });
        }

        lobby.SetReady(ready: false);
        var stable = await WaitForLobbyReadyAsync(lobbyScreen, ready: false, TimeSpan.FromSeconds(5));
        return stable ? ActionOutcome.Completed() : ActionOutcome.Pending();
    }

    private static Task<ActionOutcome> ExecuteIncreaseAscensionAsync()
    {
        return ExecuteAdjustAscensionAsync(1, "increase_ascension");
    }

    private static Task<ActionOutcome> ExecuteDecreaseAscensionAsync()
    {
        return ExecuteAdjustAscensionAsync(-1, "decrease_ascension");
    }

    private static async Task<ActionOutcome> ExecuteAdjustAscensionAsync(int delta, string actionName)
    {
        var currentScreen = ActiveScreenContext.Instance.GetCurrentScreen();
        var screen = GameStateReader.ResolveScreen(currentScreen);
        var canAdjust = delta > 0
            ? GameStateReader.CanIncreaseAscension(currentScreen)
            : GameStateReader.CanDecreaseAscension(currentScreen);
        if (!canAdjust ||
            GameStateReader.GetRunLobbyScreen(currentScreen) is not NSubmenu lobbyScreen ||
            GameStateReader.GetRunLobby(currentScreen) is not { } lobby)
        {
            throw new ApiException(409, "invalid_action", "Action is not available in the current state.", new
            {
                action = actionName,
                screen
            });
        }

        var target = lobby.Ascension + delta;
        lobby.SyncAscensionChange(target);
        var stable = await WaitForLobbyAscensionAsync(lobbyScreen, target, TimeSpan.FromSeconds(5));
        return stable ? ActionOutcome.Completed() : ActionOutcome.Pending();
    }

    private static async Task<ActionOutcome> ExecuteCloseMainMenuSubmenuAsync()
    {
        var currentScreen = ActiveScreenContext.Instance.GetCurrentScreen();
        var screen = GameStateReader.ResolveScreen(currentScreen);
        if (!GameStateReader.CanCloseMainMenuSubmenu(currentScreen))
        {
            throw new ApiException(409, "invalid_action", "Action is not available in the current state.", new
            {
                action = "close_main_menu_submenu",
                screen
            });
        }

        if (currentScreen is NCapstoneSubmenuStack capstoneContainer &&
            GameStateReader.GetClosableCapstonePage(currentScreen) is { } capstonePage)
        {
            var capstoneStack = capstoneContainer.Stack
                ?? throw new ApiException(503, "state_unavailable", "Capstone submenu stack is unavailable.", new
                {
                    action = "close_main_menu_submenu",
                    screen
                }, retryable: true);
            capstoneStack.Pop();
            var capstoneStable = await WaitForConditionAsync(
                () => !GodotObject.IsInstanceValid(capstonePage) || !ReferenceEquals(capstoneStack.Peek(), capstonePage),
                TimeSpan.FromSeconds(10));
            return capstoneStable ? ActionOutcome.Completed() : ActionOutcome.Pending();
        }

        if (currentScreen is not NSubmenu submenu)
        {
            throw new ApiException(409, "invalid_action", "Action is not available in the current state.", new
            {
                action = "close_main_menu_submenu",
                screen
            });
        }

        var stack = GameStateReader.GetSubmenuStack(submenu)
            ?? throw new ApiException(503, "state_unavailable", "Main menu submenu stack is unavailable.", new
            {
                action = "close_main_menu_submenu",
                screen
            }, retryable: true);
        stack.Pop();
        var stable = await WaitForSubmenuClosedAsync(stack, submenu, TimeSpan.FromSeconds(10));
        return stable ? ActionOutcome.Completed() : ActionOutcome.Pending();
    }

    private static async Task<bool> WaitForMainMenuSubmenuOpenAsync<TSubmenu>(NMainMenu mainMenu, TimeSpan timeout)
        where TSubmenu : NSubmenu
    {
        var deadline = DateTime.UtcNow + timeout;
        while (DateTime.UtcNow < deadline)
        {
            await GameThread.WaitForFrameAsync();
            if (ActiveScreenContext.Instance.GetCurrentScreen() is TSubmenu)
            {
                return true;
            }
            if (!GodotObject.IsInstanceValid(mainMenu))
            {
                break;
            }
        }
        return ActiveScreenContext.Instance.GetCurrentScreen() is TSubmenu;
    }

    private static async Task<bool> WaitForCharacterSelectOpenAsync(TimeSpan timeout)
    {
        return await WaitForConditionAsync(
            () => GameStateReader.GetRunLobbyScreen(ActiveScreenContext.Instance.GetCurrentScreen()) != null &&
                  GameStateReader.GetOpenModal() == null,
            timeout);
    }

    private static async Task<bool> WaitForCharacterSelectionAsync(NSubmenu screen, NCharacterSelectButton button, TimeSpan timeout)
    {
        var deadline = DateTime.UtcNow + timeout;
        while (GodotObject.IsInstanceValid(screen) && GodotObject.IsInstanceValid(button) && DateTime.UtcNow < deadline)
        {
            if (button.IsSelected && GameStateReader.GetRunLobby(screen)?.LocalPlayer is { } local &&
                local.character?.Id == button.Character.Id)
            {
                return true;
            }
            await GameThread.WaitForFrameAsync();
        }
        return GodotObject.IsInstanceValid(screen) && GodotObject.IsInstanceValid(button) &&
               button.IsSelected && GameStateReader.GetRunLobby(screen)?.LocalPlayer is { } finalLocal &&
               finalLocal.character?.Id == button.Character.Id;
    }

    private static async Task<bool> WaitForLobbyReadyAsync(NSubmenu screen, bool ready, TimeSpan timeout)
    {
        var deadline = DateTime.UtcNow + timeout;
        while (DateTime.UtcNow < deadline)
        {
            await GameThread.WaitForFrameAsync();
            if (!GodotObject.IsInstanceValid(screen))
            {
                return false;
            }
            if (GameStateReader.GetRunLobby(screen)?.LocalPlayer.isReady == ready)
            {
                return true;
            }
        }
        return GodotObject.IsInstanceValid(screen) && GameStateReader.GetRunLobby(screen)?.LocalPlayer.isReady == ready;
    }

    private static async Task<bool> WaitForLobbyAscensionAsync(NSubmenu screen, int target, TimeSpan timeout)
    {
        var deadline = DateTime.UtcNow + timeout;
        while (DateTime.UtcNow < deadline)
        {
            await GameThread.WaitForFrameAsync();
            if (!GodotObject.IsInstanceValid(screen))
            {
                return false;
            }
            if (GameStateReader.GetRunLobby(screen)?.Ascension == target)
            {
                return true;
            }
        }
        return GodotObject.IsInstanceValid(screen) && GameStateReader.GetRunLobby(screen)?.Ascension == target;
    }

    private static async Task<bool> WaitForLobbyDepartureAsync(NSubmenu screen, TimeSpan timeout)
    {
        var deadline = DateTime.UtcNow + timeout;
        while (DateTime.UtcNow < deadline)
        {
            await GameThread.WaitForFrameAsync();
            var currentScreen = ActiveScreenContext.Instance.GetCurrentScreen();
            if (!ReferenceEquals(currentScreen, screen) || GameStateReader.GetOpenModal() != null)
            {
                return true;
            }
            if (GodotObject.IsInstanceValid(screen) &&
                GameStateReader.GetRunLobby(screen) is { } lobby &&
                lobby.NetService.Type.IsMultiplayer() && lobby.LocalPlayer.isReady)
            {
                return true;
            }
        }
        return false;
    }

    private static async Task<bool> WaitForSubmenuClosedAsync(NSubmenuStack stack, NSubmenu submenu, TimeSpan timeout)
    {
        var deadline = DateTime.UtcNow + timeout;
        while (DateTime.UtcNow < deadline)
        {
            await GameThread.WaitForFrameAsync();
            var currentScreen = ActiveScreenContext.Instance.GetCurrentScreen();
            if (!ReferenceEquals(currentScreen, submenu) || !stack.SubmenusOpen)
            {
                return true;
            }
        }
        var finalScreen = ActiveScreenContext.Instance.GetCurrentScreen();
        return !ReferenceEquals(finalScreen, submenu) || !stack.SubmenusOpen;
    }

    private static async Task<ActionOutcome> ExecuteSwitchProfileAsync(ActionRequest request)
    {
        var currentScreen = ActiveScreenContext.Instance.GetCurrentScreen();
        var screen = GameStateReader.ResolveScreen(currentScreen);
        if (!GameStateReader.CanSwitchProfile(currentScreen))
        {
            throw new ApiException(409, "invalid_action", "Action is not available in the current state.", new
            {
                action = "switch_profile",
                screen
            });
        }

        if (request.OptionIndex is not int profileId || profileId is < 1 or > 3)
        {
            throw new ApiException(400, "invalid_request", "switch_profile requires option_index in the range 1..3.", new
            {
                action = "switch_profile"
            });
        }

        var game = NGame.Instance;
        if (game == null || !GodotObject.IsInstanceValid(game))
        {
            throw new ApiException(503, "state_unavailable", "Game instance is unavailable.", new
            {
                action = "switch_profile",
                screen
            }, retryable: true);
        }

        NMainMenu? initialMainMenu = null;
        if (SaveManager.Instance.CurrentProfileId != profileId)
        {
            initialMainMenu = currentScreen as NMainMenu;
            SaveManager.Instance.SwitchProfileId(profileId);
            var prefsReadResult = SaveManager.Instance.InitPrefsData();
            var progressReadResult = SaveManager.Instance.InitProgressData();
            game.ReloadMainMenu();
            game.CheckShowSaveFileError(
                progressReadResult,
                prefsReadResult,
                new ReadSaveResult<SettingsSave>(new SettingsSave()));
        }

        var stable = await WaitForProfileSwitchAsync(initialMainMenu, profileId, TimeSpan.FromSeconds(15));
        return stable ? ActionOutcome.Completed() : ActionOutcome.Pending();
    }

    private static async Task<bool> WaitForProfileSwitchAsync(NMainMenu? initialMainMenu, int profileId, TimeSpan timeout)
    {
        var deadline = DateTime.UtcNow + timeout;
        while (DateTime.UtcNow < deadline)
        {
            await GameThread.WaitForFrameAsync();
            var currentScreen = ActiveScreenContext.Instance.GetCurrentScreen();
            if (SaveManager.Instance.CurrentProfileId == profileId &&
                currentScreen is NMainMenu mainMenu &&
                (initialMainMenu == null || !ReferenceEquals(mainMenu, initialMainMenu)) &&
                GodotObject.IsInstanceValid(mainMenu) &&
                mainMenu.IsInsideTree() &&
                mainMenu.IsVisibleInTree() &&
                mainMenu.SubmenuStack?.SubmenusOpen != true)
            {
                return true;
            }
        }
        return false;
    }

    private static async Task<ActionOutcome> ExecuteContinueGameOverAsync()
    {
        var currentScreen = ActiveScreenContext.Instance.GetCurrentScreen();
        var screen = GameStateReader.ResolveScreen(currentScreen);
        if (currentScreen is NGameOverScreen && GameStateReader.IsWaitingForOtherPlayers(currentScreen))
        {
            GameStateReader.HideWaitingForOtherPlayers(currentScreen);
            await WaitForGameOverContinueOrSummaryAsync(TimeSpan.FromSeconds(8));
            currentScreen = ActiveScreenContext.Instance.GetCurrentScreen();
            screen = GameStateReader.ResolveScreen(currentScreen);
        }

        if (currentScreen is not NGameOverScreen gameOver)
        {
            throw new ApiException(409, "invalid_action", "Action is not available in the current state.", new
            {
                action = "continue_game_over",
                screen
            });
        }

        if (GameStateReader.CanReturnToMainMenu(gameOver))
        {
            return ActionOutcome.Completed();
        }

        if (!GameStateReader.CanContinueGameOver(gameOver) &&
            !GameStateReader.IsGameOverSummaryStarted(gameOver))
        {
            await WaitForGameOverContinueOrSummaryAsync(TimeSpan.FromSeconds(8));
            currentScreen = ActiveScreenContext.Instance.GetCurrentScreen();
            if (currentScreen is not NGameOverScreen gameOverAfterIntro)
            {
                throw new ApiException(409, "invalid_action", "Action is not available in the current state.", new
                {
                    action = "continue_game_over",
                    screen = GameStateReader.ResolveScreen(currentScreen)
                });
            }
            gameOver = gameOverAfterIntro;
            if (GameStateReader.CanReturnToMainMenu(gameOver))
            {
                return ActionOutcome.Completed();
            }
        }

        if (!GameStateReader.IsGameOverSummaryStarted(gameOver))
        {
            var continueButton = GameStateReader.GetGameOverContinueButton(currentScreen)
                ?? throw new ApiException(503, "state_unavailable", "Game-over continue button is unavailable.", new
                {
                    action = "continue_game_over",
                    screen
                }, retryable: true);
            continueButton.Visible = true;
            continueButton.ForceClick();
        }

        var stable = await WaitForGameOverSummaryReadyAsync(gameOver, TimeSpan.FromSeconds(60));
        return stable ? ActionOutcome.Completed() : ActionOutcome.Pending();
    }

    private static async Task<ActionOutcome> ExecuteDismissGameOverWaitAsync()
    {
        var currentScreen = ActiveScreenContext.Instance.GetCurrentScreen();
        var screen = GameStateReader.ResolveScreen(currentScreen);
        if (currentScreen is not NGameOverScreen || !GameStateReader.IsWaitingForOtherPlayers(currentScreen))
        {
            throw new ApiException(409, "invalid_action", "Action is not available in the current state.", new
            {
                action = "dismiss_game_over_wait",
                screen
            });
        }

        GameStateReader.HideWaitingForOtherPlayers(currentScreen);
        var stable = await WaitForGameOverContinueOrSummaryAsync(TimeSpan.FromSeconds(8));
        return stable ? ActionOutcome.Completed() : ActionOutcome.Pending();
    }

    private static async Task<ActionOutcome> ExecuteReturnToMainMenuAsync()
    {
        var currentScreen = ActiveScreenContext.Instance.GetCurrentScreen();
        var screen = GameStateReader.ResolveScreen(currentScreen);
        if (currentScreen is not NGameOverScreen || !GameStateReader.CanReturnToMainMenu(currentScreen))
        {
            throw new ApiException(409, "invalid_action", "Action is not available in the current state.", new
            {
                action = "return_to_main_menu",
                screen
            });
        }

        var mainMenuButton = GameStateReader.GetGameOverMainMenuButton(currentScreen)
            ?? throw new ApiException(503, "state_unavailable", "Game-over main-menu button is unavailable.", new
            {
                action = "return_to_main_menu",
                screen
            }, retryable: true);
        mainMenuButton.ForceClick();
        var stable = await WaitForGameOverExitAsync(TimeSpan.FromSeconds(30));
        return stable ? ActionOutcome.Completed() : ActionOutcome.Pending();
    }

    private static async Task<bool> WaitForGameOverExitAsync(TimeSpan timeout)
    {
        var deadline = DateTime.UtcNow + timeout;
        while (DateTime.UtcNow < deadline)
        {
            await GameThread.WaitForFrameAsync();
            if (ActiveScreenContext.Instance.GetCurrentScreen() is not NGameOverScreen)
            {
                return true;
            }
        }
        return ActiveScreenContext.Instance.GetCurrentScreen() is not NGameOverScreen;
    }

    private static async Task<bool> WaitForGameOverContinueOrSummaryAsync(TimeSpan timeout)
    {
        var deadline = DateTime.UtcNow + timeout;
        while (DateTime.UtcNow < deadline)
        {
            await GameThread.WaitForFrameAsync();
            var currentScreen = ActiveScreenContext.Instance.GetCurrentScreen();
            if (GameStateReader.CanContinueGameOver(currentScreen) ||
                GameStateReader.CanReturnToMainMenu(currentScreen) ||
                currentScreen is not NGameOverScreen)
            {
                return true;
            }
        }
        var last = ActiveScreenContext.Instance.GetCurrentScreen();
        return GameStateReader.CanContinueGameOver(last) ||
               GameStateReader.CanReturnToMainMenu(last) ||
               last is not NGameOverScreen;
    }

    private static async Task<bool> WaitForGameOverSummaryReadyAsync(NGameOverScreen gameOver, TimeSpan timeout)
    {
        var deadline = DateTime.UtcNow + timeout;
        while (DateTime.UtcNow < deadline)
        {
            await GameThread.WaitForFrameAsync();
            var currentScreen = ActiveScreenContext.Instance.GetCurrentScreen();
            if (!GodotObject.IsInstanceValid(gameOver) || !ReferenceEquals(currentScreen, gameOver))
            {
                return true;
            }
            if (GameStateReader.CanReturnToMainMenu(currentScreen))
            {
                return true;
            }
        }
        return !GodotObject.IsInstanceValid(gameOver) ||
               !ReferenceEquals(ActiveScreenContext.Instance.GetCurrentScreen(), gameOver) ||
               GameStateReader.CanReturnToMainMenu(gameOver);
    }
}