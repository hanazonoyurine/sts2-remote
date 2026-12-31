using Godot;
using MegaCrit.Sts2.Core.Combat;
using MegaCrit.Sts2.Core.Context;
using MegaCrit.Sts2.Core.Map;
using MegaCrit.Sts2.Core.Nodes;
using MegaCrit.Sts2.Core.Nodes.Rooms;
using MegaCrit.Sts2.Core.Nodes.Screens;
using MegaCrit.Sts2.Core.Nodes.Screens.MainMenu;
using MegaCrit.Sts2.Core.Nodes.Screens.Map;
using MegaCrit.Sts2.Core.Nodes.Screens.ScreenContext;
using MegaCrit.Sts2.Core.Runs;
using Sts2Remote.Core;

namespace Sts2Remote.Game;

internal static partial class ActionService
{
    private static async Task<ActionOutcome> ExecuteProceedAsync()
    {
        var currentScreen = ActiveScreenContext.Instance.GetCurrentScreen();
        var screen = GameStateReader.ResolveScreen(currentScreen);
        var runState = RunManager.Instance.DebugOnlyGetState();
        if (runState == null)
        {
            throw new ApiException(409, "invalid_action", "No run is active.", new { action = "proceed", screen });
        }

        if (currentScreen is NEventRoom)
        {
            var task = NEventRoom.Proceed();
            var stableEvent = await WaitForResolvedScreenChangeAsync(currentScreen, TimeSpan.FromSeconds(6));
            if (!task.IsCompleted)
            {
                ObserveBackgroundTask(task, "proceed");
            }
            return stableEvent ? ActionOutcome.Completed() : ActionOutcome.Pending();
        }

        var button = GameStateReader.FindUsableProceedButton(currentScreen);
        if (button == null)
        {
            throw new ApiException(409, "invalid_action", "Action is not available in the current state.", new { action = "proceed", screen });
        }

        button.ForceClick();
        var stable = await WaitForResolvedScreenChangeAsync(currentScreen, TimeSpan.FromSeconds(8));
        return stable ? ActionOutcome.Completed() : ActionOutcome.Pending();
    }

    private static async Task<bool> WaitForCombatSettledAsync(TimeSpan timeout)
    {
        var deadline = DateTime.UtcNow + timeout;
        var okSince = DateTime.MinValue;
        var lastHand = -1;
        while (DateTime.UtcNow < deadline)
        {
            var nowScreen = ActiveScreenContext.Instance.GetCurrentScreen();
            var resolved = GameStateReader.ResolveScreen(nowScreen);
            var state = CombatManager.Instance.DebugOnlyGetState();
            var local = GameStateReader.GetLocalPlayer(state);
            var hand = TryReadHandCount(local);
            var ok = resolved == "COMBAT" && state != null && local != null && hand > 0
                && CombatManager.Instance.IsInProgress
                && GameStateReader.ComputeCombatActionsUsable(nowScreen, state, local, out _);
            if (!ok || hand != lastHand)
            {
                lastHand = hand;
                okSince = ok ? DateTime.UtcNow : DateTime.MinValue;
            }
            else if (okSince != DateTime.MinValue && DateTime.UtcNow - okSince >= TimeSpan.FromMilliseconds(600))
            {
                return true;
            }
            await GameThread.WaitForFrameAsync();
        }
        return false;
    }

    private static int TryReadHandCount(MegaCrit.Sts2.Core.Entities.Players.Player? player)
    {
        try
        {
            return player?.PlayerCombatState?.Hand.Cards.Count ?? 0;
        }
        catch
        {
            return 0;
        }
    }

    private static async Task<bool> WaitForResolvedScreenChangeAsync(IScreenContext? beforeScreen, TimeSpan timeout)
    {
        var before = GameStateReader.ResolveScreen(beforeScreen);
        var deadline = DateTime.UtcNow + timeout;
        var candidate = "";
        var hits = 0;
        while (DateTime.UtcNow < deadline)
        {
            await GameThread.WaitForFrameAsync();
            var nowScreen = ActiveScreenContext.Instance.GetCurrentScreen();
            var resolved = GameStateReader.ResolveScreen(nowScreen);
            if (resolved != "UNKNOWN" && resolved != before)
            {
                if (resolved == candidate)
                {
                    hits++;
                }
                else
                {
                    candidate = resolved;
                    hits = 1;
                }
                if (hits >= 2)
                {
                    if (resolved == "COMBAT")
                    {
                        await WaitForCombatSettledAsync(TimeSpan.FromSeconds(5));
                    }
                    await GameThread.WaitForFrameAsync();
                    return true;
                }
            }
            else
            {
                candidate = "";
                hits = 0;
            }
        }
        return false;
    }

    private static async Task<ActionOutcome> ExecuteContinueRunAsync(ActionRequest request)
    {
        var currentScreen = ActiveScreenContext.Instance.GetCurrentScreen();
        var screen = GameStateReader.ResolveScreen(currentScreen);
        if (currentScreen is not NMainMenu mainMenu)
        {
            throw new ApiException(409, "invalid_action", "Action is not available in the current state.", new { action = "continue_run", screen });
        }
        var button = mainMenu.GetNodeOrNull<NMainMenuTextButton>("MainMenuTextButtons/ContinueButton");
        if (button == null || !GodotObject.IsInstanceValid(button) || !button.IsVisibleInTree() || !button.IsEnabled)
        {
            throw new ApiException(409, "invalid_action", "Action is not available in the current state.", new { action = "continue_run", screen });
        }
        button.ForceClick();
        if (request.WaitSettled == false)
        {
            return ActionOutcome.Pending("Continue run requested; loading continues in background.");
        }

        var stable = await WaitForResolvedScreenChangeAsync(mainMenu, TimeSpan.FromSeconds(18));
        return stable ? ActionOutcome.Completed() : ActionOutcome.Pending();
    }

    private static async Task<ActionOutcome> ExecuteAbandonRunAsync()
    {
        var currentScreen = ActiveScreenContext.Instance.GetCurrentScreen();
        var screen = GameStateReader.ResolveScreen(currentScreen);
        if (GameStateReader.IsPauseMenuOpen(currentScreen))
        {
            var giveUpButton = GameStateReader.FindPauseMenuButton(GameStateReader.GetPauseMenuNode(), "GiveUp");
            if (!GameStateReader.IsPauseMenuButtonUsable(giveUpButton))
            {
                throw new ApiException(409, "invalid_action", "Action is not available in the current state.", new { action = "abandon_run", screen });
            }

            giveUpButton!.ForceClick();
            var pauseStable = await WaitForModalOpenAsync(TimeSpan.FromSeconds(10));
            return pauseStable ? ActionOutcome.Completed() : ActionOutcome.Pending();
        }

        if (currentScreen is not NMainMenu mainMenu)
        {
            throw new ApiException(409, "invalid_action", "Action is not available in the current state.", new { action = "abandon_run", screen });
        }
        var button = mainMenu.GetNodeOrNull<NMainMenuTextButton>("MainMenuTextButtons/AbandonRunButton");
        if (button == null || !GodotObject.IsInstanceValid(button) || !button.IsVisibleInTree() || !button.IsEnabled)
        {
            throw new ApiException(409, "invalid_action", "Action is not available in the current state.", new { action = "abandon_run", screen });
        }
        button.ForceClick();
        var stable = await WaitForModalOpenAsync(TimeSpan.FromSeconds(10));
        return stable ? ActionOutcome.Completed() : ActionOutcome.Pending();
    }

    private static async Task<ActionOutcome> ExecuteConfirmModalAsync()
    {
        return await ExecuteModalButtonAsync("confirm_modal", isConfirm: true);
    }

    private static async Task<ActionOutcome> ExecuteDismissModalAsync()
    {
        return await ExecuteModalButtonAsync("dismiss_modal", isConfirm: false);
    }

    private static async Task<ActionOutcome> ExecuteModalButtonAsync(string actionName, bool isConfirm)
    {
        var previousModal = GameStateReader.GetOpenModal();
        var screen = GameStateReader.ResolveScreen(ActiveScreenContext.Instance.GetCurrentScreen());
        if (previousModal == null)
        {
            throw new ApiException(409, "invalid_action", "Action is not available in the current state.", new { action = actionName, screen });
        }

        var button = isConfirm ? GameStateReader.GetModalConfirmButton() : GameStateReader.GetModalCancelButton();
        if (button == null)
        {
            throw new ApiException(409, "invalid_action", "Action is not available in the current state.", new { action = actionName, screen });
        }

        button.ForceClick();
        var stable = await WaitForModalClosedAsync(previousModal, TimeSpan.FromSeconds(2));
        return stable ? ActionOutcome.Completed() : ActionOutcome.Pending();
    }

    private static async Task<bool> WaitForModalOpenAsync(TimeSpan timeout)
    {
        var deadline = DateTime.UtcNow + timeout;
        while (DateTime.UtcNow < deadline)
        {
            await GameThread.WaitForFrameAsync();
            if (GameStateReader.GetOpenModal() != null)
            {
                return true;
            }
        }
        return GameStateReader.GetOpenModal() != null;
    }

    private static async Task<bool> WaitForModalClosedAsync(IScreenContext previousModal, TimeSpan timeout)
    {
        var deadline = DateTime.UtcNow + timeout;
        while (DateTime.UtcNow < deadline)
        {
            await GameThread.WaitForFrameAsync();
            var currentModal = GameStateReader.GetOpenModal();
            if (currentModal == null || !ReferenceEquals(currentModal, previousModal))
            {
                return true;
            }
        }
        var lastModal = GameStateReader.GetOpenModal();
        return lastModal == null || !ReferenceEquals(lastModal, previousModal);
    }

    private static async Task<ActionOutcome> ExecuteChooseMapNodeAsync(ActionRequest request)
    {
        var currentScreen = ActiveScreenContext.Instance.GetCurrentScreen();
        var screen = GameStateReader.ResolveScreen(currentScreen);
        var runState = RunManager.Instance.DebugOnlyGetState();
        if (currentScreen is not NMapScreen || runState?.Map == null)
        {
            throw new ApiException(409, "invalid_action", "Action is not available in the current state.", new { action = "choose_map_node", screen });
        }
        RequireIndex(request, "choose_map_node");

        var available = GetAvailableMapPoints(runState);
        var index = request.OptionIndex!.Value;
        if (index < 0 || index >= available.Count)
        {
            throw new ApiException(409, "invalid_target", "option_index is out of range.", new
            {
                action = "choose_map_node",
                option_index = index,
                option_count = available.Count
            });
        }

        var target = available[index];
        var mapPoints = FindMapPointNodes((Node)currentScreen);
        var node = mapPoints.FirstOrDefault(point => point.Point.coord == target.coord);
        if (node == null || !GodotObject.IsInstanceValid(node))
        {
            throw new ApiException(409, "invalid_target", "The selected map node is not clickable.", new
            {
                action = "choose_map_node",
                row = target.coord.row,
                col = target.coord.col
            });
        }

        node.ForceClick();
        if (request.WaitSettled == false)
        {
            return ActionOutcome.Pending("Map node selected; travel continues in background.");
        }
        var stable = await WaitForResolvedScreenChangeAsync(currentScreen, TimeSpan.FromSeconds(9));
        return stable ? ActionOutcome.Completed() : ActionOutcome.Pending();
    }

    private static List<MapPoint> GetAvailableMapPoints(RunState runState)
    {
        var result = new List<MapPoint>();
        var map = runState.Map;
        if (map == null)
        {
            return result;
        }
        var currentCoord = runState.CurrentMapCoord;
        var visited = new HashSet<MapCoord>(runState.VisitedMapCoords);
        MapPoint? origin = null;
        if (currentCoord.HasValue)
        {
            origin = map.GetAllMapPoints().FirstOrDefault(point => point.coord == currentCoord.Value);
        }
        origin ??= map.StartingMapPoint;
        if (origin == null)
        {
            return result;
        }
        result.AddRange(origin.Children
            .Where(child => child != null && !visited.Contains(child.coord))
            .OrderBy(child => child.coord.row)
            .ThenBy(child => child.coord.col));
        return result;
    }

    private static List<NMapPoint> FindMapPointNodes(Node root)
    {
        var result = new List<NMapPoint>();
        void Walk(Node node)
        {
            if (node is NMapPoint point)
            {
                result.Add(point);
            }
            foreach (var child in node.GetChildren())
            {
                Walk(child);
            }
        }
        Walk(root);
        return result;
    }
}