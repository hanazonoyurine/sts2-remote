using Godot;
using MegaCrit.Sts2.Core.Nodes.Screens.Capstones;
using MegaCrit.Sts2.Core.Nodes.Screens.ScreenContext;
using MegaCrit.Sts2.Core.Runs;
using Sts2Remote.Core;

namespace Sts2Remote.Game;

internal static partial class ActionService
{
    private static async Task<ActionOutcome> ExecuteOpenPauseMenuAsync()
    {
        var currentScreen = ActiveScreenContext.Instance.GetCurrentScreen();
        var runState = RunManager.Instance?.DebugOnlyGetState();
        var screen = GameStateReader.ResolveScreen(currentScreen);
        if (!GameStateReader.CanOpenPauseMenu(currentScreen, runState))
        {
            throw new ApiException(409, "invalid_action", "Action is not available in the current state.", new
            {
                action = "open_pause_menu",
                screen
            });
        }

        var pauseButton = GameStateReader.GetTopBarPauseButton();
        if (pauseButton == null || !GodotObject.IsInstanceValid(pauseButton))
        {
            throw new ApiException(409, "invalid_action", "Top bar pause button is unavailable.", new { action = "open_pause_menu", screen });
        }

        // ForceClick goes straight through NTopBarPauseButton.OnRelease, which creates the pause menu
        // and initializes it with the current run state (same path as the in-game gear button).
        pauseButton.Initialize(runState!);
        pauseButton.ForceClick();

        var stable = await WaitForConditionAsync(() =>
            GameStateReader.GetPauseMenuStack() != null && GameStateReader.GetPauseMenuNode() != null,
            TimeSpan.FromSeconds(4));

        if (stable)
        {
            await GameThread.WaitForFrameAsync();
        }

        return stable ? ActionOutcome.Completed() : ActionOutcome.Pending("Opened pause menu but the screen is still settling.");
    }

    private static async Task<ActionOutcome> ExecuteClosePauseMenuAsync()
    {
        var currentScreen = ActiveScreenContext.Instance.GetCurrentScreen();
        var screen = GameStateReader.ResolveScreen(currentScreen);
        var stack = GameStateReader.GetPauseMenuStack();
        var container = NCapstoneContainer.Instance;
        if (stack == null || container == null || !GodotObject.IsInstanceValid(stack) || !GodotObject.IsInstanceValid(container))
        {
            throw new ApiException(409, "invalid_action", "Action is not available in the current state.", new { action = "close_pause_menu", screen });
        }

        // Same as NPauseMenu.OnBackOrResumeButtonPressed: close the capstone stack and sync the top bar gear state.
        container.Close();
        var pauseButton = GameStateReader.GetTopBarPauseButton();
        if (pauseButton != null && GodotObject.IsInstanceValid(pauseButton))
        {
            try
            {
                pauseButton.ToggleAnimState();
            }
            catch
            {
                // Visual gear sync is best effort; the pause menu is already closed.
            }
        }

        var stable = await WaitForConditionAsync(() => GameStateReader.GetPauseMenuStack() == null, TimeSpan.FromSeconds(3));
        if (stable)
        {
            await GameThread.WaitForFrameAsync();
        }

        return stable ? ActionOutcome.Completed() : ActionOutcome.Pending("Closed pause menu but the screen is still settling.");
    }
}