using System.Reflection;
using Godot;
using MegaCrit.Sts2.Core.Logging;
using MegaCrit.Sts2.Core.Multiplayer;
using MegaCrit.Sts2.Core.Multiplayer.Game;
using MegaCrit.Sts2.Core.Nodes;
using MegaCrit.Sts2.Core.Nodes.Audio;
using MegaCrit.Sts2.Core.Nodes.Screens.MainMenu;
using MegaCrit.Sts2.Core.Nodes.Screens.PauseMenu;
using MegaCrit.Sts2.Core.Nodes.Screens.ScreenContext;
using MegaCrit.Sts2.Core.Runs;
using MegaCrit.Sts2.Core.Saves;

namespace Sts2Remote.Game;

internal static partial class ActionService
{
    private static int _quickReloading;

    private static async Task<ActionOutcome> ExecuteSaveAndQuitAsync()
    {
        var currentScreen = ActiveScreenContext.Instance.GetCurrentScreen();
        var runState = RunManager.Instance?.DebugOnlyGetState();
        if (!GameStateReader.CanSaveAndQuit(currentScreen, runState))
        {
            throw new ApiException(409, "invalid_action", "Action is not available in the current state.", new
            {
                action = "save_and_quit",
                screen = GameStateReader.ResolveScreen(currentScreen)
            });
        }

        var game = NGame.Instance;
        if (game == null || !GodotObject.IsInstanceValid(game))
        {
            throw new ApiException(503, "state_unavailable", "Game instance is unavailable.", new { action = "save_and_quit" }, retryable: true);
        }

        try
        {
            // Same path as the pause menu's "Save & Quit": stop music, clean up the run and
            // return to the main menu. The save itself is already on disk from the game's autosave.
            try
            {
                NRunMusicController.Instance?.StopMusic();
            }
            catch (Exception ex)
            {
                Log.Warn($"[{ModInfo.Id}] save_and_quit: failed to stop music: {ex.Message}");
            }

            RunManager.Instance!.IsPaused = false;
            await game.ReturnToMainMenu();
        }
        catch (Exception ex) when (ex is not ApiException)
        {
            Log.Error($"[{ModInfo.Id}] save_and_quit failed: {ex}");
            throw new ApiException(409, "invalid_action", $"Save and quit failed: {ex.Message}", new
            {
                action = "save_and_quit",
                screen = GameStateReader.ResolveScreen(ActiveScreenContext.Instance.GetCurrentScreen())
            });
        }

        var stable = await WaitForConditionAsync(() =>
        {
            var screen = ActiveScreenContext.Instance.GetCurrentScreen();
            return screen is NMainMenu mainMenu && mainMenu.IsVisibleInTree() && RunManager.Instance?.DebugOnlyGetState() == null;
        }, TimeSpan.FromSeconds(20));

        return stable
            ? ActionOutcome.Completed()
            : ActionOutcome.Pending("Returned to main menu but the screen is still transitioning.");
    }

    private static async Task<ActionOutcome> ExecuteQuickSlAsync()
    {
        var currentScreen = ActiveScreenContext.Instance.GetCurrentScreen();
        var runState = RunManager.Instance?.DebugOnlyGetState();
        if (!GameStateReader.CanQuickSl(currentScreen, runState))
        {
            throw new ApiException(409, "invalid_action", "Action is not available in the current state.", new
            {
                action = "quick_sl",
                screen = GameStateReader.ResolveScreen(currentScreen)
            });
        }

        if (Interlocked.Exchange(ref _quickReloading, 1) != 0)
        {
            throw new ApiException(409, "busy", "A quick SL reload is already running.", new { action = "quick_sl" }, retryable: true);
        }

        var game = NGame.Instance;
        if (game == null || !GodotObject.IsInstanceValid(game))
        {
            Interlocked.Exchange(ref _quickReloading, 0);
            throw new ApiException(503, "state_unavailable", "Game instance is unavailable.", new { action = "quick_sl" }, retryable: true);
        }

        try
        {
            var save = SaveManager.Instance;
            var pendingSave = save.CurrentRunSaveTask;
            if (pendingSave != null)
            {
                try
                {
                    await pendingSave;
                }
                catch (Exception ex)
                {
                    Log.Warn($"[{ModInfo.Id}] quick_sl: pending run save task failed: {ex.Message}");
                }
            }

            var read = save.LoadRunSave();
            if (!read.Success || read.SaveData == null)
            {
                throw new ApiException(409, "invalid_action", "Cannot read the current run save.", new
                {
                    action = "quick_sl",
                    status = read.Status,
                    error = read.ErrorMessage
                });
            }

            var saved = read.SaveData;
            var newState = RunState.FromSerializable(saved);

            await game.Transition.FadeOut(0.8f);
            try
            {
                NRunMusicController.Instance?.StopMusic();
            }
            catch (Exception ex)
            {
                Log.Warn($"[{ModInfo.Id}] quick_sl: failed to stop music: {ex.Message}");
            }

            var runManager = RunManager.Instance!;
            runManager.CleanUp();
            runManager.IsPaused = false;
            await runManager.SetUpSavedSingleplayer(newState, saved);
            game.ReactionContainer.InitializeNetworking(new NetSingleplayerGameService());
            await game.LoadRun(newState, saved.PreFinishedRoom);
            await game.Transition.FadeIn();
        }
        catch (Exception ex) when (ex is not ApiException)
        {
            Log.Error($"[{ModInfo.Id}] quick_sl failed: {ex}");
            try
            {
                var fallbackGame = NGame.Instance;
                if (fallbackGame != null && GodotObject.IsInstanceValid(fallbackGame) && fallbackGame.Transition.InTransition)
                {
                    await fallbackGame.Transition.FadeIn();
                }
            }
            catch (Exception fadeEx)
            {
                Log.Warn($"[{ModInfo.Id}] quick_sl: failed to fade back in after error: {fadeEx.Message}");
            }

            throw new ApiException(409, "invalid_action", $"Quick SL failed: {ex.Message}", new
            {
                action = "quick_sl",
                screen = GameStateReader.ResolveScreen(ActiveScreenContext.Instance.GetCurrentScreen())
            });
        }
        finally
        {
            Interlocked.Exchange(ref _quickReloading, 0);
        }

        var settled = await WaitForConditionAsync(() =>
        {
            var screen = GameStateReader.ResolveScreen(ActiveScreenContext.Instance.GetCurrentScreen());
            return screen != "UNKNOWN" && RunManager.Instance?.IsInProgress == true;
        }, TimeSpan.FromSeconds(5));

        if (settled && GameStateReader.ResolveScreen(ActiveScreenContext.Instance.GetCurrentScreen()) == "COMBAT")
        {
            await WaitForCombatSettledAsync(TimeSpan.FromSeconds(6));
        }

        return settled
            ? ActionOutcome.Completed()
            : ActionOutcome.Pending("Reloaded the run save but the screen is still transitioning.");
    }
}