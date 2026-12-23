using Sts2Remote.Core;

namespace Sts2Remote.Game;

internal static partial class ActionService
{
    private static Task<ActionOutcome> ExecuteSetGameWindowHiddenAsync(bool hidden)
    {
        try
        {
            if (hidden)
            {
                WindowVisibilityService.Hide();
            }
            else
            {
                WindowVisibilityService.Show();
            }
        }
        catch (Exception ex) when (ex is not ApiException)
        {
            throw new ApiException(409, "window_error", $"Window visibility change failed: {ex.Message}", new
            {
                action = hidden ? "hide_game_window" : "show_game_window"
            });
        }

        return Task.FromResult(ActionOutcome.Completed(hidden
            ? "Game window hidden."
            : "Game window shown."));
    }

    private static Task<ActionOutcome> ExecuteToggleGameWindowAsync()
    {
        try
        {
            WindowVisibilityService.Toggle();
        }
        catch (Exception ex) when (ex is not ApiException)
        {
            throw new ApiException(409, "window_error", $"Window visibility change failed: {ex.Message}", new
            {
                action = "toggle_game_window"
            });
        }

        return Task.FromResult(ActionOutcome.Completed(WindowVisibilityService.IsHidden
            ? "Game window hidden."
            : "Game window shown."));
    }
}