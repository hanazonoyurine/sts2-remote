using MegaCrit.Sts2.Core.Combat;
using MegaCrit.Sts2.Core.Nodes.Screens.ScreenContext;
using Sts2Remote.Core;

namespace Sts2Remote.Game;

internal static partial class ActionService
{
    private static async Task<ActionOutcome> ExecuteUndoEndTurnAsync()
    {
        var currentScreen = ActiveScreenContext.Instance.GetCurrentScreen();
        var combatState = CombatManager.Instance.DebugOnlyGetState();
        var screen = GameStateReader.ResolveScreen(currentScreen);
        var me = GameStateReader.GetLocalPlayer(combatState);
        if (me == null)
        {
            throw new ApiException(503, "state_unavailable", "Local player is unavailable.", new
            {
                action = "undo_end_turn",
                screen
            }, retryable: true);
        }

        if (!GameStateReader.CanUndoEndTurn(currentScreen, combatState))
        {
            throw new ApiException(409, "invalid_action", "Action is not available in the current state.", new
            {
                action = "undo_end_turn",
                screen
            });
        }

        if (CombatManager.Instance.IsPaused)
        {
            CombatManager.Instance.Unpause();
        }

        var endTurnButton = GameStateReader.GetEndTurnButton(currentScreen)
            ?? throw new ApiException(503, "state_unavailable", "End turn button is unavailable.", new
            {
                action = "undo_end_turn",
                screen
            }, retryable: true);

        endTurnButton.CallReleaseLogic();
        await GameThread.WaitForFrameAsync();

        var stable = await WaitForConditionAsync(() =>
        {
            var liveState = CombatManager.Instance.DebugOnlyGetState();
            if (liveState == null || !CombatManager.Instance.IsInProgress)
            {
                return true;
            }
            var liveMe = GameStateReader.GetLocalPlayer(liveState) ?? me;
            return !CombatManager.Instance.IsPlayerReadyToEndTurn(liveMe);
        }, TimeSpan.FromSeconds(5));

        if (!stable)
        {
            return ActionOutcome.Pending();
        }

        if (CombatManager.Instance.IsInProgress)
        {
            await WaitForCombatSettledAsync(TimeSpan.FromSeconds(5));
        }
        return ActionOutcome.Completed();
    }
}