using Godot;
using MegaCrit.Sts2.Core.Events.Custom.CrystalSphereEvent;
using MegaCrit.Sts2.Core.Nodes.GodotExtensions;
using MegaCrit.Sts2.Core.Nodes.Screens;
using MegaCrit.Sts2.Core.Nodes.Screens.CardSelection;
using MegaCrit.Sts2.Core.Nodes.Screens.ScreenContext;
using Sts2Remote.Core;

namespace Sts2Remote.Game;

internal static partial class ActionService
{
    private static async Task<ActionOutcome> ExecuteCrystalSetToolAsync(ActionRequest request)
    {
        var currentScreen = ActiveScreenContext.Instance.GetCurrentScreen();
        var screen = GameStateReader.ResolveScreen(currentScreen);
        if (!GameStateReader.CanPlayCrystalSphere(currentScreen))
        {
            throw new ApiException(409, "invalid_action", "Action is not available in the current state.", new
            {
                action = "crystal_set_tool",
                screen
            });
        }

        var tool = ParseCrystalSphereTool(request.Tool, "crystal_set_tool");
        if (!GameStateReader.TrySetCrystalSphereTool(currentScreen, tool))
        {
            throw new ApiException(503, "state_unavailable", "Crystal Sphere tool controls are unavailable.", new
            {
                action = "crystal_set_tool",
                screen
            }, retryable: true);
        }

        await GameThread.WaitForFrameAsync();
        var confirmed = GameStateReader.GetCrystalSphereMinigame(ActiveScreenContext.Instance.GetCurrentScreen())
            is { } liveMinigame && liveMinigame.CrystalSphereTool == tool;
        return confirmed
            ? ActionOutcome.Completed($"Crystal sphere tool set to {tool.ToString().ToLowerInvariant()}.")
            : ActionOutcome.Pending($"Crystal sphere tool was not observed as {tool.ToString().ToLowerInvariant()} after the request.");
    }

    private static async Task<ActionOutcome> ExecuteCrystalClearCellAsync(ActionRequest request)
    {
        var currentScreen = ActiveScreenContext.Instance.GetCurrentScreen();
        var screen = GameStateReader.ResolveScreen(currentScreen);
        var minigame = GameStateReader.GetCrystalSphereMinigame(currentScreen);
        if (minigame == null || minigame.IsFinished)
        {
            throw new ApiException(409, "invalid_action", "Action is not available in the current state.", new
            {
                action = "crystal_clear_cell",
                screen
            });
        }

        if (request.X is not int x || request.Y is not int y)
        {
            throw new ApiException(400, "invalid_request", "Parameters 'x' and 'y' are required.", new
            {
                action = "crystal_clear_cell",
                screen
            });
        }

        var grid = minigame.GridSize;
        if (x < 0 || x >= grid.X || y < 0 || y >= grid.Y)
        {
            throw new ApiException(400, "invalid_request",
                $"Cell ({x},{y}) is outside the {grid.X}x{grid.Y} crystal sphere grid.", new
                {
                    action = "crystal_clear_cell",
                    screen,
                    x,
                    y
                });
        }

        if (!string.IsNullOrWhiteSpace(request.Tool))
        {
            var tool = ParseCrystalSphereTool(request.Tool, "crystal_clear_cell");
            if (!GameStateReader.TrySetCrystalSphereTool(currentScreen, tool))
            {
                throw new ApiException(503, "state_unavailable", "Crystal Sphere tool controls are unavailable.", new
                {
                    action = "crystal_clear_cell",
                    screen
                }, retryable: true);
            }
        }

        var divinationsBefore = minigame.DivinationCount;
        var cellTimeout = TimeSpan.FromSeconds(10);
        var cellClickTask = minigame.CellClicked(minigame.cells[x, y]);
        var deadline = DateTime.UtcNow + cellTimeout;
        while (!cellClickTask.IsCompleted && DateTime.UtcNow < deadline)
        {
            await GameThread.WaitForFrameAsync();
        }

        if (cellClickTask.IsFaulted)
        {
            throw new ApiException(409, "invalid_action",
                $"Crystal sphere cell clear failed: {cellClickTask.Exception?.GetBaseException().Message}.", new
                {
                    action = "crystal_clear_cell",
                    screen,
                    x,
                    y
                });
        }

        if (!cellClickTask.IsCompleted)
        {
            ObserveBackgroundTask(cellClickTask, "crystal_clear_cell");
        }

        var stable = await WaitForConditionAsync(() =>
        {
            var live = ActiveScreenContext.Instance.GetCurrentScreen();
            var liveMinigame = GameStateReader.GetCrystalSphereMinigame(live);
            return !ReferenceEquals(live, currentScreen) ||
                   liveMinigame == null ||
                   liveMinigame.DivinationCount != divinationsBefore ||
                   liveMinigame.IsFinished ||
                   GameStateReader.FindUsableProceedButton(live) != null;
        }, cellTimeout);
        return stable ? ActionOutcome.Completed() : ActionOutcome.Pending();
    }

    private static CrystalSphereMinigame.CrystalSphereToolType ParseCrystalSphereTool(string? rawTool, string action)
    {
        return rawTool?.Trim().ToLowerInvariant() switch
        {
            "big" => CrystalSphereMinigame.CrystalSphereToolType.Big,
            "small" => CrystalSphereMinigame.CrystalSphereToolType.Small,
            _ => throw new ApiException(
                400,
                "invalid_request",
                "Parameter 'tool' must be \"big\" or \"small\".",
                new { action, tool = rawTool })
        };
    }

    private static async Task<ActionOutcome> ExecuteChooseBundleAsync(ActionRequest request)
    {
        var currentScreen = ActiveScreenContext.Instance.GetCurrentScreen();
        var screen = GameStateReader.ResolveScreen(currentScreen);
        if (!GameStateReader.CanChooseBundle(currentScreen))
        {
            throw new ApiException(409, "invalid_action", "Action is not available in the current state.", new
            {
                action = "choose_bundle",
                screen
            });
        }

        RequireIndex(request, "choose_bundle");
        var bundles = GameStateReader.GetBundleOptions(currentScreen);
        var optionIndex = request.OptionIndex!.Value;
        if (optionIndex < 0 || optionIndex >= bundles.Count)
        {
            throw new ApiException(409, "invalid_target", "option_index is out of range.", new
            {
                action = "choose_bundle",
                option_index = optionIndex,
                bundle_count = bundles.Count
            });
        }

        var bundle = bundles[optionIndex];
        if (currentScreen is not NChooseABundleSelectionScreen bundleScreen)
        {
            throw new ApiException(409, "invalid_action", "Action is not available in the current state.", new
            {
                action = "choose_bundle",
                screen
            });
        }

        ((Node)bundleScreen).Call(NChooseABundleSelectionScreen.MethodName.OnBundleClicked, bundle);
        var stable = await WaitForConditionAsync(() =>
        {
            var live = ActiveScreenContext.Instance.GetCurrentScreen();
            return live is not NChooseABundleSelectionScreen || GameStateReader.CanConfirmBundle(live);
        }, TimeSpan.FromSeconds(10));
        return stable ? ActionOutcome.Completed() : ActionOutcome.Pending();
    }

    private static async Task<ActionOutcome> ExecuteConfirmBundleAsync()
    {
        var currentScreen = ActiveScreenContext.Instance.GetCurrentScreen();
        var screen = GameStateReader.ResolveScreen(currentScreen);
        if (!GameStateReader.CanConfirmBundle(currentScreen))
        {
            throw new ApiException(409, "invalid_action", "Action is not available in the current state.", new
            {
                action = "confirm_bundle",
                screen
            });
        }

        var buttons = GameStateReader.GetBundleConfirmButtons(currentScreen);
        if (buttons.Count == 0)
        {
            throw new ApiException(409, "invalid_action", "No confirm button found.", new
            {
                action = "confirm_bundle",
                screen
            });
        }

        buttons[0].ForceClick();
        var stable = await WaitForConditionAsync(
            () => ActiveScreenContext.Instance.GetCurrentScreen() is not NChooseABundleSelectionScreen,
            TimeSpan.FromSeconds(5));
        return stable ? ActionOutcome.Completed() : ActionOutcome.Pending();
    }

    private static async Task<ActionOutcome> ExecuteChooseCapstoneOptionAsync(ActionRequest request)
    {
        var currentScreen = ActiveScreenContext.Instance.GetCurrentScreen();
        var screen = GameStateReader.ResolveScreen(currentScreen);
        if (!GameStateReader.CanChooseCapstoneOption(currentScreen))
        {
            throw new ApiException(409, "invalid_action", "Action is not available in the current state.", new
            {
                action = "choose_capstone_option",
                screen
            });
        }

        RequireIndex(request, "choose_capstone_option");
        var buttons = GameStateReader.GetCapstoneButtons(currentScreen);
        var optionIndex = request.OptionIndex!.Value;
        if (optionIndex < 0 || optionIndex >= buttons.Count)
        {
            throw new ApiException(409, "invalid_target", "option_index is out of range.", new
            {
                action = "choose_capstone_option",
                option_index = optionIndex,
                option_count = buttons.Count
            });
        }

        buttons[optionIndex].ForceClick();
        var stable = await WaitForConditionAsync(
            () => ActiveScreenContext.Instance.GetCurrentScreen() is not NCapstoneSubmenuStack,
            TimeSpan.FromSeconds(10));
        return stable ? ActionOutcome.Completed() : ActionOutcome.Pending();
    }
}