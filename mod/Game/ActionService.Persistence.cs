using Godot;
using MegaCrit.Sts2.Core.Logging;
using MegaCrit.Sts2.Core.Nodes;
using MegaCrit.Sts2.Core.Nodes.Audio;
using MegaCrit.Sts2.Core.Nodes.Screens.MainMenu;
using MegaCrit.Sts2.Core.Nodes.Screens.ScreenContext;
using MegaCrit.Sts2.Core.Runs;

namespace Sts2Remote.Game;

internal static partial class ActionService
{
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

    private static async Task<ActionOutcome> ExecuteQuickSlAsync(ActionRequest request)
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

        var game = NGame.Instance;
        if (game == null || !GodotObject.IsInstanceValid(game))
        {
            throw new ApiException(503, "state_unavailable", "Game instance is unavailable.", new { action = "quick_sl" }, retryable: true);
        }

        // Shares the pause-menu 「快速 SL」 button implementation and its in-flight guard.
        var result = await QuickReloadFeature.TryQuickReloadAsync("api");
        if (!result.Ok)
        {
            if (result.Busy)
            {
                throw new ApiException(409, "busy", result.Message, new { action = "quick_sl" }, retryable: true);
            }

            throw new ApiException(409, "invalid_action", result.Message, new
            {
                action = "quick_sl",
                screen = GameStateReader.ResolveScreen(ActiveScreenContext.Instance.GetCurrentScreen())
            });
        }

        if (request.WaitSettled == false)
        {
            return ActionOutcome.Completed();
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